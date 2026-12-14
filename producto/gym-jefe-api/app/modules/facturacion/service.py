"""
Facturación electrónica DIAN con Factus (docs/PLAN-LINEA-WEB-2026-12.md).

Flujo:
1. El cobro (web o estación) crea la factura `pendiente` EN LA MISMA TRANSACCIÓN, ya armada para Factus.
   Si algo impide facturar (facturación inactiva, IVA o código DIAN sin configurar), la web no cobra y
   muestra el motivo; la estación registra el cobro igual y deja la revisión `FACTURA_NO_EMITIDA`.
2. La transmisión ocurre FUERA de esa transacción: quien cobró llama a `transmitir` (POS web, estación) y
   el trabajo de reintento recoge lo que nadie transmitió. Una reserva por fila (`en_transmision`) evita
   que dos procesos la envíen a la vez. Un Factus lento nunca bloquea la caja.
3. Anular un cobro facturado (solo el Jefe): si la DIAN ya la aceptó nace la nota crédito; si no, la
   factura queda `cancelada` y no se transmite. Si se estaba transmitiendo, la nota nace al aceptarse.
   La anulación nunca espera a Factus.
"""
import logging
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditService
from app.core.contexto_gimnasio import fijar_gimnasio
from app.core.database import async_session_maker
from app.core.timezone import LOCAL_TZ, today_local
from app.modules.facturacion import factus, mapeo
from app.modules.facturacion.cifrado import CifradoNoDisponible, descifrar
from app.modules.facturacion.schemas import (
    ActualizarFacturacionGymRequest,
    EstadoFacturacionDto,
    FacturaDetalleDto,
    FacturaListaItemDto,
    FacturaResumenDto,
    FacturasPaginadasDto,
    FaltanteDto,
    NotaCreditoDto,
)

logger = logging.getLogger(__name__)

RESERVA = timedelta(minutes=2)
_COLUMNAS_RESUMEN = """
    id, estado, numero, cufe, qr_url, public_url, motivo, observaciones_dian, venta_id, pago_membresia_id,
    round(total)::bigint AS total, created_at
"""


def _error(codigo: str, mensaje: str, http: int = status.HTTP_422_UNPROCESSABLE_ENTITY, detalles=None) -> HTTPException:
    detail: Dict[str, Any] = {"codigo": codigo, "mensaje": mensaje}
    if detalles:
        detail["detalles"] = detalles
    return HTTPException(status_code=http, detail=detail)


def total_factus_de_items(items: List[Dict[str, Any]]) -> Decimal:
    """Lo que Factus calcula: por línea, base (precio × cantidad) más su impuesto, cada uno a 2 decimales."""
    total = Decimal("0")
    for it in items:
        bruto = (Decimal(it["price"]) * Decimal(it["quantity"])).quantize(mapeo.DOS, rounding=ROUND_HALF_UP)
        tasa = Decimal(it["taxes"][0]["rate"])
        total += bruto + (bruto * tasa / 100).quantize(mapeo.DOS, rounding=ROUND_HALF_UP)
    return total


class FacturacionService:
    # ------------------------------------------------------------------
    # Configuración
    # ------------------------------------------------------------------
    @staticmethod
    async def _config(session: AsyncSession, gym_id: UUID, bloquear: bool = False) -> Optional[dict]:
        res = await session.execute(
            text(f"SELECT * FROM platform.facturacion_config WHERE gimnasio_id = :g {'FOR UPDATE' if bloquear else ''}"),
            {"g": gym_id},
        )
        fila = res.mappings().first()
        return dict(fila) if fila else None

    @staticmethod
    async def _metodos_pago(session: AsyncSession, gym_id: UUID) -> List[str]:
        res = await session.execute(text("SELECT metodos_pago FROM platform.tenant WHERE id = :g"), {"g": gym_id})
        valor = res.scalar() or []
        return [str(m).strip().lower() for m in valor if str(m).strip()]

    @staticmethod
    def faltantes(cfg: Optional[dict], metodos: List[str]) -> List[FaltanteDto]:
        f: List[FaltanteDto] = []
        if not cfg or not cfg["habilitada"]:
            f.append(FaltanteDto(codigo="NO_HABILITADA", mensaje="GymDesk todavía no habilita la facturación electrónica de este gimnasio."))
        if not cfg or not all(cfg[c] for c in ("cred_client_id", "cred_client_secret", "cred_username", "cred_password")):
            f.append(FaltanteDto(codigo="SIN_CREDENCIALES", mensaje="Faltan las credenciales de Factus (las carga GymDesk)."))
        elif not cfg["conexion_verificada_en"]:
            f.append(FaltanteDto(codigo="CONEXION_SIN_VERIFICAR", mensaje="La conexión con Factus no se ha verificado."))
        if not cfg or not cfg["rango_factura_id"]:
            f.append(FaltanteDto(codigo="SIN_RANGO_FACTURA", mensaje="Falta el rango de numeración de facturas."))
        if not cfg or not cfg["rango_nota_credito_id"]:
            f.append(FaltanteDto(codigo="SIN_RANGO_NOTA_CREDITO", mensaje="Falta el rango de numeración de notas crédito."))
        medios = (cfg or {}).get("medios_dian") or {}
        for metodo in metodos:
            if metodo not in medios:
                f.append(FaltanteDto(codigo="MEDIO_SIN_CODIGO_DIAN", mensaje=f"El medio de pago '{metodo}' no tiene código DIAN."))
        return f

    @classmethod
    async def estado(cls, session: AsyncSession, gym_id: UUID) -> EstadoFacturacionDto:
        cfg = await cls._config(session, gym_id)
        metodos = await cls._metodos_pago(session, gym_id)
        faltan = cls.faltantes(cfg, metodos)
        impuestos = {t: ((cfg or {}).get("impuestos") or {}).get(t) for t in mapeo.TIPOS_ITEM}
        return EstadoFacturacionDto(
            activa=not faltan,
            habilitada=bool(cfg and cfg["habilitada"]),
            ambiente=(cfg or {}).get("ambiente") or "pruebas",
            nit=(cfg or {}).get("nit"),
            razon_social=(cfg or {}).get("razon_social"),
            rango_prefijo=(cfg or {}).get("rango_prefijo"),
            resolucion_vence=(cfg or {}).get("resolucion_vence"),
            impuestos=impuestos,
            medios_dian=dict((cfg or {}).get("medios_dian") or {}),
            metodos_pago=metodos,
            faltantes=faltan,
            tipos_sin_iva=[t for t, v in impuestos.items() if v is None],
            codigos_medio=mapeo.CODIGOS_MEDIO_DIAN,
            version=(cfg or {}).get("version") or 0,
        )

    @classmethod
    async def actualizar_config_gym(
        cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, data: ActualizarFacturacionGymRequest
    ) -> EstadoFacturacionDto:
        """El Jefe pone el IVA por tipo de ítem y el código DIAN de cada medio. Lo demás es del Super-Admin."""
        import json

        cfg = await cls._config(session, gym_id, bloquear=True)
        version_actual = cfg["version"] if cfg else 0
        if data.version != version_actual:
            raise _error("CONFLICTO_CONCURRENCIA", "La configuración cambió mientras la editabas. Recarga e inténtalo de nuevo.", status.HTTP_409_CONFLICT)
        impuestos = {k: v for k, v in data.impuestos.items()}
        if cfg is None:
            await session.execute(
                text("""
                    INSERT INTO platform.facturacion_config (gimnasio_id, impuestos, medios_dian)
                    VALUES (:g, CAST(:i AS jsonb), CAST(:m AS jsonb))
                """),
                {"g": gym_id, "i": json.dumps(impuestos), "m": json.dumps(data.medios_dian)},
            )
        else:
            await session.execute(
                text("""
                    UPDATE platform.facturacion_config
                    SET impuestos = CAST(:i AS jsonb), medios_dian = CAST(:m AS jsonb),
                        version = version + 1, updated_at = now()
                    WHERE gimnasio_id = :g
                """),
                {"g": gym_id, "i": json.dumps(impuestos), "m": json.dumps(data.medios_dian)},
            )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre,
            accion="ACTUALIZAR_FACTURACION_GIMNASIO", entidad="facturacion_config", entidad_id=str(gym_id),
            detalle={"impuestos": impuestos, "medios_dian": data.medios_dian,
                     "antes": {"impuestos": (cfg or {}).get("impuestos"), "medios_dian": (cfg or {}).get("medios_dian")}},
        )
        return await cls.estado(session, gym_id)

    # ------------------------------------------------------------------
    # Emisión
    # ------------------------------------------------------------------
    @staticmethod
    async def cliente_de_deportista(session: AsyncSession, gym_id: UUID, deportista_id: Optional[UUID]) -> Optional[dict]:
        if deportista_id is None:
            return None
        res = await session.execute(
            text("""
                SELECT tipo_documento, documento, nombre, correo::text AS correo, telefono
                FROM platform.deportistas WHERE id = :d AND gimnasio_id = :g
            """),
            {"d": deportista_id, "g": gym_id},
        )
        fila = res.mappings().first()
        if not fila:
            return None
        from app.modules.facturacion.schemas import ClienteFacturaDto

        try:
            return ClienteFacturaDto(**dict(fila)).model_dump(mode="json")
        except Exception:
            return None

    @staticmethod
    async def _cobro(session: AsyncSession, gym_id: UUID, venta_id: Optional[UUID], pago_id: Optional[UUID]) -> dict:
        """Lee el cobro y lo describe: ítems (tipo, nombre, cantidad, precio final), medios y total."""
        if venta_id is not None:
            v = (await session.execute(
                text("""
                    SELECT id, deportista_id, round(total)::bigint AS total, metodo, tipo_medio, anulada AS anulado, created_at
                    FROM platform.ventas WHERE id = :id AND gimnasio_id = :g
                """),
                {"id": venta_id, "g": gym_id},
            )).mappings().first()
            if not v:
                raise _error("COBRO_NO_ENCONTRADO", "La venta no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
            filas = (await session.execute(
                text("""
                    SELECT tipo, producto_id, descripcion, cantidad, subtotal FROM platform.venta_items
                    WHERE venta_id = :id ORDER BY id
                """),
                {"id": venta_id},
            )).mappings().all()
            items = [
                {
                    "tipo": mapeo.tipo_de_item(f["tipo"]),
                    "codigo": str(f["producto_id"]) if f["producto_id"] else f["tipo"],
                    "nombre": f["descripcion"],
                    "cantidad": f["cantidad"],
                    "precio": Decimal(f["subtotal"]) / f["cantidad"],
                }
                for f in filas
            ]
            destino = {"venta_id": venta_id}
        else:
            v = (await session.execute(
                text("""
                    SELECT pm.id, round(pm.monto)::bigint AS total, pm.metodo, pm.tipo_medio, pm.anulado, pm.created_at,
                           COALESCE(m.deportista_id, pq.titular_id) AS deportista_id,
                           COALESCE(pl.nombre, plq.nombre) AS plan_nombre, COALESCE(pl.id, plq.id) AS plan_id,
                           pm.paquete_id
                    FROM platform.pagos_membresia pm
                    LEFT JOIN platform.membresias m ON m.id = pm.membresia_id
                    LEFT JOIN platform.planes pl ON pl.id = m.plan_id
                    LEFT JOIN platform.paquetes pq ON pq.id = pm.paquete_id
                    LEFT JOIN platform.planes plq ON plq.id = pq.plan_id
                    WHERE pm.id = :id AND pm.gimnasio_id = :g
                """),
                {"id": pago_id, "g": gym_id},
            )).mappings().first()
            if not v:
                raise _error("COBRO_NO_ENCONTRADO", "El pago de membresía no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
            nombre = f"Membresía {v['plan_nombre']}" + (" (plan grupal)" if v["paquete_id"] else "")
            items = [{"tipo": "membresia", "codigo": str(v["plan_id"]), "nombre": nombre, "cantidad": 1, "precio": Decimal(v["total"])}]
            destino = {"pago_membresia_id": pago_id}

        if v["tipo_medio"] == "mixto":
            columna = "venta_id" if venta_id is not None else "pago_membresia_id"
            medios = [
                (f["metodo"], Decimal(f["monto"]))
                for f in (await session.execute(
                    text(f"SELECT metodo, monto FROM platform.cobro_medios WHERE {columna} = :id ORDER BY created_at, id"),
                    {"id": venta_id or pago_id},
                )).mappings().all()
            ]
        else:
            medios = [(v["metodo"], Decimal(v["total"]))]
        return {**destino, "deportista_id": v["deportista_id"], "total": int(v["total"]), "anulado": v["anulado"],
                "created_at": v["created_at"], "items": items, "medios": medios}

    @classmethod
    async def crear_para_cobro(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        *,
        venta_id: Optional[UUID] = None,
        pago_membresia_id: Optional[UUID] = None,
        cliente: Optional[dict],
        staff_id: Optional[UUID],
        staff_nombre: str,
        origen: str = "web",
        estacion_id: Optional[UUID] = None,
        idempotency_key: Optional[str] = None,
    ) -> FacturaResumenDto:
        """Crea la factura `pendiente`, armada para Factus. Lanza `mapeo.NoFacturable` si no se puede."""
        cfg = await cls._config(session, gym_id)
        metodos = await cls._metodos_pago(session, gym_id)
        if cls.faltantes(cfg, metodos):
            raise mapeo.NoFacturable(
                "FACTURACION_INACTIVA",
                "La facturación electrónica no está activa en este gimnasio. Revisa Configuración → Facturación.",
            )
        cobro = await cls._cobro(session, gym_id, venta_id, pago_membresia_id)
        if cobro["anulado"]:
            raise mapeo.NoFacturable("COBRO_ANULADO", "El cobro está anulado: no se puede facturar.")
        if cobro["total"] <= 0:
            raise mapeo.NoFacturable("COBRO_SIN_VALOR", "Un cobro en cero no lleva factura electrónica.")
        if cliente is None:
            cliente = await cls.cliente_de_deportista(session, gym_id, cobro["deportista_id"])
        if cliente is None:
            raise mapeo.NoFacturable(
                "CLIENTE_FACTURA_INVALIDO", "Escribe el documento y el nombre de quien pide la factura."
            )
        impuestos = cfg.get("impuestos") or {}
        items, total_factus = [], Decimal("0")
        for it in cobro["items"]:
            tarifa = impuestos.get(it["tipo"])
            try:
                item, linea = mapeo.item_factus(it["codigo"], it["nombre"], it["cantidad"], it["precio"], tarifa)
            except mapeo.NoFacturable as exc:
                exc.detalles = {"tipo_item": it["tipo"]}
                exc.mensaje = f"El IVA de {_NOMBRE_TIPO[it['tipo']]} no está configurado. El Jefe lo configura en Configuración → Facturación."
                raise
            items.append(item)
            total_factus += linea
        pagos = mapeo.pagos_factus(cobro["medios"], cfg.get("medios_dian") or {})
        mapeo.redondeo(Decimal(cobro["total"]), total_factus)

        import json

        fid = uuid4()
        await session.execute(
            text("""
                INSERT INTO platform.facturas_electronicas
                  (id, gimnasio_id, venta_id, pago_membresia_id, reference_code, cliente, items, pagos, total,
                   origen, estacion_id, idempotency_key, solicitada_por)
                VALUES (:id, :g, :v, :p, :ref, CAST(:cliente AS jsonb), CAST(:items AS jsonb), CAST(:pagos AS jsonb),
                        :total, :origen, :estacion, :clave, :staff)
            """),
            {
                "id": fid, "g": gym_id, "v": venta_id, "p": pago_membresia_id, "ref": f"GD-{fid.hex[:16].upper()}",
                "cliente": json.dumps(cliente), "items": json.dumps(items), "pagos": json.dumps(pagos),
                "total": cobro["total"], "origen": origen, "estacion": estacion_id, "clave": idempotency_key,
                "staff": staff_id,
            },
        )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre,
            accion="SOLICITAR_FACTURA_ELECTRONICA", entidad="facturas_electronicas", entidad_id=str(fid),
            detalle={"venta_id": str(venta_id) if venta_id else None,
                     "pago_membresia_id": str(pago_membresia_id) if pago_membresia_id else None,
                     "total": cobro["total"], "cliente_documento": cliente["documento"], "origen": origen},
        )
        return await cls.resumen(session, gym_id, fid)

    @staticmethod
    async def resumen(session: AsyncSession, gym_id: UUID, factura_id: UUID) -> FacturaResumenDto:
        fila = (await session.execute(
            text(f"SELECT {_COLUMNAS_RESUMEN} FROM platform.facturas_electronicas WHERE id = :id AND gimnasio_id = :g"),
            {"id": factura_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("FACTURA_NO_ENCONTRADA", "La factura no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        return FacturaResumenDto(**dict(fila))

    @staticmethod
    async def resumen_de_cobro(
        session: AsyncSession, gym_id: UUID, *, venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None
    ) -> Optional[FacturaResumenDto]:
        columna, valor = ("venta_id", venta_id) if venta_id is not None else ("pago_membresia_id", pago_membresia_id)
        fila = (await session.execute(
            text(f"SELECT {_COLUMNAS_RESUMEN} FROM platform.facturas_electronicas WHERE {columna} = :id AND gimnasio_id = :g"),
            {"id": valor, "g": gym_id},
        )).mappings().first()
        return FacturaResumenDto(**dict(fila)) if fila else None

    # ------------------------------------------------------------------
    # Transmisión (fuera de la transacción del cobro)
    # ------------------------------------------------------------------
    @staticmethod
    def _credenciales(cfg: dict, gym_id: UUID) -> factus.Credenciales:
        return factus.Credenciales(
            client_id=descifrar(cfg["cred_client_id"], gym_id),
            client_secret=descifrar(cfg["cred_client_secret"], gym_id),
            username=descifrar(cfg["cred_username"], gym_id),
            password=descifrar(cfg["cred_password"], gym_id),
            ambiente=cfg["ambiente"],
        )

    @classmethod
    async def _reservar(cls, gym_id: UUID, tabla: str, doc_id: UUID) -> Tuple[Optional[dict], Optional[dict]]:
        """Toma la reserva del documento. Devuelve (documento, config) o (None, None) si no le toca."""
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                fila = (await s.execute(
                    text(f"""
                        UPDATE platform.{tabla}
                        SET estado = 'en_transmision', en_transmision_desde = now(),
                            intentos = intentos + 1, ultimo_intento_en = now()
                        WHERE id = :id AND gimnasio_id = :g
                          AND (estado = 'pendiente'
                               OR (estado = 'en_transmision' AND en_transmision_desde < now() - make_interval(secs => :reserva)))
                        RETURNING *
                    """),
                    {"id": doc_id, "g": gym_id, "reserva": int(RESERVA.total_seconds())},
                )).mappings().first()
                if not fila:
                    return None, None
                cfg = await cls._config(s, gym_id)
                return dict(fila), cfg

    @staticmethod
    async def _devolver_pendiente(gym_id: UUID, tabla: str, doc_id: UUID, motivo: str) -> None:
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                await s.execute(
                    text(f"""
                        UPDATE platform.{tabla} SET estado = 'pendiente', en_transmision_desde = NULL, motivo = :m
                        WHERE id = :id AND gimnasio_id = :g AND estado = 'en_transmision'
                    """),
                    {"id": doc_id, "g": gym_id, "m": motivo[:2000]},
                )

    @classmethod
    async def transmitir_factura(cls, gym_id: UUID, factura_id: UUID) -> FacturaResumenDto:
        doc, cfg = await cls._reservar(gym_id, "facturas_electronicas", factura_id)
        if doc is not None:
            await cls._enviar_factura(gym_id, doc, cfg)
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                return await cls.resumen(s, gym_id, factura_id)

    @classmethod
    async def _enviar_factura(cls, gym_id: UUID, doc: dict, cfg: Optional[dict]) -> None:
        fid = doc["id"]
        if not cfg or not cfg["habilitada"] or not cfg["rango_factura_id"]:
            await cls._devolver_pendiente(gym_id, "facturas_electronicas", fid, "La facturación electrónica no está activa.")
            return
        try:
            cred = cls._credenciales(cfg, gym_id)
        except CifradoNoDisponible as exc:
            logger.warning("Factura %s sin credenciales utilizables: %s", fid, exc)
            await cls._devolver_pendiente(gym_id, "facturas_electronicas", fid, "Las credenciales de Factus no se pudieron leer en el servidor.")
            return
        redondeo = Decimal(doc["total"]) - total_factus_de_items(doc["items"])
        cuerpo = mapeo.cuerpo_factura(doc["reference_code"], cfg["rango_factura_id"], doc["cliente"], doc["items"], doc["pagos"], redondeo)
        resultado = await factus.validar_factura(cred, cuerpo)
        await cls._guardar_resultado_factura(gym_id, fid, resultado, cfg)

    @classmethod
    async def _guardar_resultado_factura(cls, gym_id: UUID, fid: UUID, r: factus.Resultado, cfg: dict) -> None:
        import json

        nota_id: Optional[UUID] = None
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                if r.tipo == "fallo_temporal":
                    await s.execute(
                        text("""
                            UPDATE platform.facturas_electronicas
                            SET estado = CASE WHEN anular_al_aceptar THEN estado ELSE 'pendiente' END,
                                en_transmision_desde = NULL, motivo = :m
                            WHERE id = :id AND estado = 'en_transmision'
                        """),
                        {"id": fid, "m": (r.mensaje or "")[:2000]},
                    )
                    # Con la anulación de por medio queda `en_transmision` sin reserva vigente: el reintento la vuelve a
                    # tomar cuando la reserva vence, y si la DIAN no la acepta se cancela.
                    return
                if r.tipo == "rechazado":
                    await s.execute(
                        text("""
                            UPDATE platform.facturas_electronicas
                            SET estado = CASE WHEN anular_al_aceptar THEN 'cancelada' ELSE 'rechazada' END,
                                en_transmision_desde = NULL, motivo = :m, observaciones_dian = :o
                            WHERE id = :id AND estado = 'en_transmision'
                        """),
                        {"id": fid, "m": (r.mensaje or "")[:2000], "o": r.observaciones},
                    )
                    return
                fila = (await s.execute(
                    text("""
                        UPDATE platform.facturas_electronicas
                        SET estado = 'aceptada', en_transmision_desde = NULL, motivo = NULL, numero = :numero,
                            cufe = :cufe, qr_url = :qr, public_url = :pub, totales_dian = CAST(:tot AS jsonb),
                            observaciones_dian = :o, aceptada_en = now()
                        WHERE id = :id AND estado = 'en_transmision'
                        RETURNING anular_al_aceptar, motivo_anulacion, total, gimnasio_id
                    """),
                    {"id": fid, "numero": r.numero, "cufe": r.cufe, "qr": r.qr_url, "pub": r.public_url,
                     "tot": json.dumps(r.totales) if r.totales is not None else None, "o": r.observaciones},
                )).mappings().first()
                await cls._actualizar_rango(s, gym_id, cfg, r.numero)
                if fila and fila["anular_al_aceptar"]:
                    nota_id = await cls._crear_nota(s, gym_id, fid, fila["motivo_anulacion"] or "Anulación", fila["total"], None)
        if nota_id:
            await cls.transmitir_nota(gym_id, nota_id)

    @staticmethod
    async def _actualizar_rango(s: AsyncSession, gym_id: UUID, cfg: dict, numero: Optional[str]) -> None:
        """El consecutivo aceptado alimenta la alerta de rango por agotarse."""
        prefijo = cfg.get("rango_prefijo") or ""
        if not numero or not numero.startswith(prefijo):
            return
        resto = numero[len(prefijo):]
        if resto.isdigit():
            await s.execute(
                text("""
                    UPDATE platform.facturacion_config SET rango_actual = GREATEST(COALESCE(rango_actual, 0), :n)
                    WHERE gimnasio_id = :g
                """),
                {"n": int(resto), "g": gym_id},
            )

    # ------------------------------------------------------------------
    # Notas crédito
    # ------------------------------------------------------------------
    @staticmethod
    async def _crear_nota(
        s: AsyncSession, gym_id: UUID, factura_id: UUID, motivo: str, total: Any, staff_id: Optional[UUID]
    ) -> UUID:
        nid = uuid4()
        await s.execute(
            text("""
                INSERT INTO platform.notas_credito_electronicas
                  (id, gimnasio_id, factura_id, reference_code, motivo_anulacion, total, solicitada_por)
                VALUES (:id, :g, :f, :ref, :motivo, :total, :staff)
                ON CONFLICT (factura_id) DO NOTHING
            """),
            {"id": nid, "g": gym_id, "f": factura_id, "ref": f"GD-NC-{nid.hex[:16].upper()}", "motivo": motivo[:255],
             "total": total, "staff": staff_id},
        )
        existente = (await s.execute(
            text("SELECT id FROM platform.notas_credito_electronicas WHERE factura_id = :f"), {"f": factura_id}
        )).scalar_one()
        return existente

    @classmethod
    async def transmitir_nota(cls, gym_id: UUID, nota_id: UUID) -> NotaCreditoDto:
        doc, cfg = await cls._reservar(gym_id, "notas_credito_electronicas", nota_id)
        if doc is not None:
            await cls._enviar_nota(gym_id, doc, cfg)
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                return await cls._nota(s, gym_id, nota_id)

    @classmethod
    async def _enviar_nota(cls, gym_id: UUID, doc: dict, cfg: Optional[dict]) -> None:
        nid = doc["id"]
        if not cfg or not cfg["rango_nota_credito_id"]:
            await cls._devolver_pendiente(gym_id, "notas_credito_electronicas", nid, "Falta el rango de notas crédito.")
            return
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                factura = (await s.execute(
                    text("SELECT numero, items, pagos FROM platform.facturas_electronicas WHERE id = :f"),
                    {"f": doc["factura_id"]},
                )).mappings().one()
        try:
            cred = cls._credenciales(cfg, gym_id)
        except CifradoNoDisponible:
            await cls._devolver_pendiente(gym_id, "notas_credito_electronicas", nid, "Las credenciales de Factus no se pudieron leer en el servidor.")
            return
        cuerpo = mapeo.cuerpo_nota_credito(
            doc["reference_code"], cfg["rango_nota_credito_id"], factura["numero"], factura["items"], factura["pagos"],
            f"Anulación: {doc['motivo_anulacion']}",
        )
        r = await factus.validar_nota_credito(cred, cuerpo)
        async with async_session_maker() as s:
            async with s.begin():
                await fijar_gimnasio(s, gym_id)
                if r.tipo == "aceptado":
                    await s.execute(
                        text("""
                            UPDATE platform.notas_credito_electronicas
                            SET estado = 'aceptada', en_transmision_desde = NULL, motivo = NULL, numero = :n, cufe = :c,
                                qr_url = :q, public_url = :p, observaciones_dian = :o, aceptada_en = now()
                            WHERE id = :id AND estado = 'en_transmision'
                        """),
                        {"id": nid, "n": r.numero, "c": r.cufe, "q": r.qr_url, "p": r.public_url, "o": r.observaciones},
                    )
                else:
                    await s.execute(
                        text("""
                            UPDATE platform.notas_credito_electronicas
                            SET estado = :e, en_transmision_desde = NULL, motivo = :m, observaciones_dian = :o
                            WHERE id = :id AND estado = 'en_transmision'
                        """),
                        {"id": nid, "e": "rechazada" if r.tipo == "rechazado" else "pendiente",
                         "m": (r.mensaje or "")[:2000], "o": r.observaciones},
                    )

    @staticmethod
    async def _nota(s: AsyncSession, gym_id: UUID, nota_id: UUID) -> NotaCreditoDto:
        fila = (await s.execute(
            text("""
                SELECT id, estado, numero, cufe, qr_url, motivo, motivo_anulacion, round(total)::bigint AS total,
                       intentos, created_at
                FROM platform.notas_credito_electronicas WHERE id = :id AND gimnasio_id = :g
            """),
            {"id": nota_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("NOTA_CREDITO_NO_ENCONTRADA", "La nota crédito no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        return NotaCreditoDto(**dict(fila))

    # ------------------------------------------------------------------
    # Anulación del cobro
    # ------------------------------------------------------------------
    @staticmethod
    async def factura_viva(
        session: AsyncSession, gym_id: UUID, *, venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None
    ) -> Optional[dict]:
        columna, valor = ("venta_id", venta_id) if venta_id is not None else ("pago_membresia_id", pago_membresia_id)
        fila = (await session.execute(
            text(f"""
                SELECT id, estado FROM platform.facturas_electronicas
                WHERE {columna} = :id AND gimnasio_id = :g AND estado <> 'cancelada'
            """),
            {"id": valor, "g": gym_id},
        )).mappings().first()
        return dict(fila) if fila else None

    @classmethod
    async def exigir_anulacion_permitida(
        cls, session: AsyncSession, gym_id: UUID, rol: str, *, venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None
    ) -> None:
        """Decisión 4: un cobro facturado solo lo anula el Jefe, desde la web."""
        viva = await cls.factura_viva(session, gym_id, venta_id=venta_id, pago_membresia_id=pago_membresia_id)
        if viva and rol != "jefe":
            raise _error(
                "ANULACION_FACTURADA_SOLO_JEFE",
                "Este cobro tiene factura electrónica: solo el Jefe puede anularlo.",
                status.HTTP_403_FORBIDDEN,
            )

    @classmethod
    async def al_anular_cobro(
        cls, session: AsyncSession, gym_id: UUID, *, venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None,
        motivo: str, staff_id: UUID, staff_nombre: str,
    ) -> Optional[UUID]:
        """En la transacción de la anulación. Devuelve la nota crédito creada (si hay que transmitirla)."""
        columna, valor = ("venta_id", venta_id) if venta_id is not None else ("pago_membresia_id", pago_membresia_id)
        f = (await session.execute(
            text(f"""
                SELECT id, estado, round(total)::bigint AS total FROM platform.facturas_electronicas
                WHERE {columna} = :id AND gimnasio_id = :g FOR UPDATE
            """),
            {"id": valor, "g": gym_id},
        )).mappings().first()
        if not f or f["estado"] == "cancelada":
            return None
        nota_id = None
        if f["estado"] == "aceptada":
            previa = (await session.execute(
                text("SELECT id FROM platform.notas_credito_electronicas WHERE factura_id = :f"), {"f": f["id"]}
            )).scalar()
            if previa:  # reintento de la misma anulación
                return previa
            nota_id = await cls._crear_nota(session, gym_id, f["id"], motivo, f["total"], staff_id)
            accion = "NOTA_CREDITO_SOLICITADA"
        elif f["estado"] == "en_transmision":
            await session.execute(
                text("UPDATE platform.facturas_electronicas SET anular_al_aceptar = true, motivo_anulacion = :m WHERE id = :id"),
                {"id": f["id"], "m": motivo[:255]},
            )
            accion = "FACTURA_ANULAR_AL_ACEPTAR"
        else:  # pendiente o rechazada: nunca llegó a la DIAN
            await session.execute(
                text("""
                    UPDATE platform.facturas_electronicas
                    SET estado = 'cancelada', motivo_anulacion = :m, en_transmision_desde = NULL
                    WHERE id = :id
                """),
                {"id": f["id"], "m": motivo[:255]},
            )
            accion = "FACTURA_CANCELADA"
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion=accion,
            entidad="facturas_electronicas", entidad_id=str(f["id"]),
            detalle={"motivo": motivo, "estado_factura": f["estado"], "nota_credito_id": str(nota_id) if nota_id else None},
        )
        return nota_id

    # ------------------------------------------------------------------
    # Consultas y acciones de la pantalla de facturas
    # ------------------------------------------------------------------
    @staticmethod
    async def listar(
        session: AsyncSession, gym_id: UUID, estado: Optional[str], desde, hasta, q: Optional[str], limit: int, offset: int
    ) -> FacturasPaginadasDto:
        from datetime import datetime, time

        condiciones = ["f.gimnasio_id = :g"]
        params: Dict[str, Any] = {"g": gym_id, "limit": limit, "offset": offset}
        if estado:
            condiciones.append("f.estado = :estado")
            params["estado"] = estado
        if desde:
            condiciones.append("f.created_at >= :desde")
            params["desde"] = datetime.combine(desde, time.min, tzinfo=LOCAL_TZ)
        if hasta:
            condiciones.append("f.created_at <= :hasta")
            params["hasta"] = datetime.combine(hasta, time.max, tzinfo=LOCAL_TZ)
        if q:
            condiciones.append("(f.cliente->>'documento' ILIKE :q OR f.cliente->>'nombre' ILIKE :q OR f.numero ILIKE :q)")
            params["q"] = f"%{q.strip()}%"
        where = " AND ".join(condiciones)
        total = (await session.execute(text(f"SELECT count(*) FROM platform.facturas_electronicas f WHERE {where}"), params)).scalar_one()
        filas = (await session.execute(
            text(f"""
                SELECT f.id, f.estado, f.numero, f.cufe, f.qr_url, f.public_url, f.motivo, f.observaciones_dian,
                       f.venta_id, f.pago_membresia_id, round(f.total)::bigint AS total, f.created_at, f.intentos,
                       f.cliente->>'nombre' AS cliente_nombre, f.cliente->>'documento' AS cliente_documento,
                       n.estado AS nota_credito_estado
                FROM platform.facturas_electronicas f
                LEFT JOIN platform.notas_credito_electronicas n ON n.factura_id = f.id
                WHERE {where}
                ORDER BY f.created_at DESC
                LIMIT :limit OFFSET :offset
            """),
            params,
        )).mappings().all()
        return FacturasPaginadasDto(items=[FacturaListaItemDto(**dict(f)) for f in filas], total=total)

    @classmethod
    async def detalle(cls, session: AsyncSession, gym_id: UUID, factura_id: UUID) -> FacturaDetalleDto:
        fila = (await session.execute(
            text("""
                SELECT f.id, f.estado, f.numero, f.cufe, f.qr_url, f.public_url, f.motivo, f.observaciones_dian,
                       f.venta_id, f.pago_membresia_id, round(f.total)::bigint AS total, f.created_at,
                       f.cliente, f.items, f.pagos, f.intentos, f.ultimo_intento_en, f.aceptada_en, f.origen,
                       s.nombre AS solicitada_por_nombre
                FROM platform.facturas_electronicas f
                LEFT JOIN platform.staff s ON s.id = f.solicitada_por
                WHERE f.id = :id AND f.gimnasio_id = :g
            """),
            {"id": factura_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("FACTURA_NO_ENCONTRADA", "La factura no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        nota_id = (await session.execute(
            text("SELECT id FROM platform.notas_credito_electronicas WHERE factura_id = :f"), {"f": factura_id}
        )).scalar()
        nota = await cls._nota(session, gym_id, nota_id) if nota_id else None
        return FacturaDetalleDto(**dict(fila), nota_credito=nota)

    @classmethod
    async def facturar_despues(
        cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, clave: str,
        venta_id: Optional[UUID], pago_membresia_id: Optional[UUID], cliente: dict,
    ) -> FacturaResumenDto:
        """Decisión 5: un cobro ya hecho se factura el mismo día (Bogotá), con el permiso `facturacion`."""
        repetida = (await session.execute(
            text("SELECT id FROM platform.facturas_electronicas WHERE gimnasio_id = :g AND idempotency_key = :k"),
            {"g": gym_id, "k": clave},
        )).scalar()
        if repetida:
            return await cls.resumen(session, gym_id, repetida)
        existente = await cls.resumen_de_cobro(session, gym_id, venta_id=venta_id, pago_membresia_id=pago_membresia_id)
        if existente and existente.estado != "cancelada":
            raise _error("YA_FACTURADO", "Este cobro ya tiene factura electrónica.", status.HTTP_409_CONFLICT)
        if existente:
            raise _error("COBRO_ANULADO", "El cobro está anulado: no se puede facturar.")
        cobro = await cls._cobro(session, gym_id, venta_id, pago_membresia_id)
        if cobro["created_at"].astimezone(LOCAL_TZ).date() != today_local():
            raise _error("FUERA_DE_PLAZO", "Solo se puede facturar un cobro el mismo día en que se hizo.")
        try:
            return await cls.crear_para_cobro(
                session, gym_id, venta_id=venta_id, pago_membresia_id=pago_membresia_id, cliente=cliente,
                staff_id=staff_id, staff_nombre=staff_nombre, idempotency_key=clave,
            )
        except mapeo.NoFacturable as exc:
            raise _error(exc.codigo, exc.mensaje, detalles=exc.detalles)

    @classmethod
    async def corregir_cliente(
        cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, factura_id: UUID, cliente: dict
    ) -> FacturaResumenDto:
        """Solo una factura que la DIAN no aceptó. Vuelve a `pendiente` con los intentos en cero."""
        import json

        fila = (await session.execute(
            text("SELECT estado, cliente FROM platform.facturas_electronicas WHERE id = :id AND gimnasio_id = :g FOR UPDATE"),
            {"id": factura_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("FACTURA_NO_ENCONTRADA", "La factura no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        if fila["estado"] not in ("pendiente", "rechazada"):
            raise _error("FACTURA_NO_EDITABLE", "Solo se corrige una factura pendiente o rechazada.", status.HTTP_409_CONFLICT)
        await session.execute(
            text("""
                UPDATE platform.facturas_electronicas
                SET cliente = CAST(:c AS jsonb), estado = 'pendiente', intentos = 0, motivo = NULL
                WHERE id = :id
            """),
            {"id": factura_id, "c": json.dumps(cliente)},
        )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre,
            accion="CORREGIR_CLIENTE_FACTURA", entidad="facturas_electronicas", entidad_id=str(factura_id),
            detalle={"antes": fila["cliente"], "despues": cliente},
        )
        return await cls.resumen(session, gym_id, factura_id)

    @classmethod
    async def enviar_correo(cls, session: AsyncSession, gym_id: UUID, factura_id: UUID, correo: Optional[str]) -> str:
        fila = (await session.execute(
            text("SELECT estado, numero, cliente->>'correo' AS correo FROM platform.facturas_electronicas WHERE id = :id AND gimnasio_id = :g"),
            {"id": factura_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("FACTURA_NO_ENCONTRADA", "La factura no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        if fila["estado"] != "aceptada":
            raise _error("FACTURA_NO_ACEPTADA", "La DIAN todavía no acepta esta factura.", status.HTTP_409_CONFLICT)
        destino = correo or fila["correo"]
        if not destino:
            raise _error("SIN_CORREO", "Escribe el correo al que se envía la factura.")
        cfg = await cls._config(session, gym_id)
        try:
            cred = cls._credenciales(cfg, gym_id)
        except (CifradoNoDisponible, TypeError):
            raise _error("FACTUS_NO_DISPONIBLE", "Las credenciales de Factus no se pudieron leer.", status.HTTP_502_BAD_GATEWAY)
        motivo = await factus.enviar_correo(cred, fila["numero"], destino)
        if motivo:
            raise _error("FACTUS_NO_DISPONIBLE", motivo, status.HTTP_502_BAD_GATEWAY)
        return destino


_NOMBRE_TIPO = {"membresia": "las membresías", "pase": "los pases", "producto": "los productos"}


def no_facturable_a_http(exc: mapeo.NoFacturable) -> HTTPException:
    return _error(exc.codigo, exc.mensaje, detalles=exc.detalles)

