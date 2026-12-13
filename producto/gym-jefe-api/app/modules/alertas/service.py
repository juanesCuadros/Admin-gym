"""
Alertas internas (decisión 9 de Juan, 02-dic-2026). Sin correo ni WhatsApp: se ven en la web y en el escritorio
cada vez que se abre la app.

Se calculan al consultarlas a partir del estado actual, así nunca quedan viejas. Solo se guarda quién atendió
cada una (`alertas_atendidas`). La clave lleva el hecho que la origina: si el hecho cambia (otra fecha de
vencimiento, otro último ingreso, otro intento fallido), es otra alerta y vuelve a aparecer.

Cada alerta dice qué permiso hace falta para verla. La web filtra con el permiso de quien consulta; la estación
recibe todas y filtra con la matriz de permisos que ya descarga.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditService
from app.core.config import settings
from app.core.timezone import LOCAL_TZ, today_local
from app.modules.alertas.schemas import AlertaDto, AlertasResponse, PermisoRequerido

TIPOS = (
    "membresia_por_vencer", "membresia_en_gracia", "membresia_vencida", "socio_inactivo", "producto_agotado",
    "factura_dian_con_problema", "nota_credito_dian_con_problema", "resolucion_dian", "turno_por_revisar",
    "estacion_por_revisar",
)
PERMISOS = {
    "membresia_por_vencer": ("membresias", "leer"),
    "membresia_en_gracia": ("membresias", "leer"),
    "membresia_vencida": ("membresias", "leer"),
    "socio_inactivo": ("deportistas", "leer"),
    "producto_agotado": ("inventario", "leer"),
    "factura_dian_con_problema": ("facturacion", "leer"),
    "nota_credito_dian_con_problema": ("facturacion", "leer"),
    "resolucion_dian": ("facturacion", "leer"),
    "turno_por_revisar": ("caja", "editar"),
    "estacion_por_revisar": ("jefe", "jefe"),
}


def _plural(n: int, uno: str, varios: str) -> str:
    return f"{n} {uno if n == 1 else varios}"


def _alerta(tipo: str, clave: str, severidad: str, titulo: str, detalle: str, entidad: str, entidad_id: Any,
            fecha: Optional[date] = None, dias: Optional[int] = None, datos: Optional[dict] = None) -> AlertaDto:
    sub, acc = PERMISOS[tipo]
    return AlertaDto(
        clave=clave, tipo=tipo, severidad=severidad, titulo=titulo, detalle=detalle, entidad=entidad,
        entidad_id=str(entidad_id) if entidad_id is not None else None, fecha_referencia=fecha, dias=dias,
        datos=datos or {}, permiso_requerido=PermisoRequerido(submodulo=sub, accion=acc),
    )


class AlertasService:
    @staticmethod
    async def _parametros(session: AsyncSession, gym_id: UUID) -> dict:
        fila = (await session.execute(
            text("""
                SELECT dias_gracia_mora, dias_umbral_por_vencer, dias_alerta_inactividad, dias_alerta_vencidas
                FROM platform.tenant WHERE id = :g
            """),
            {"g": gym_id},
        )).mappings().one()
        return dict(fila)

    @classmethod
    async def _membresias(cls, session: AsyncSession, gym_id: UUID, p: dict, hoy: date) -> List[AlertaDto]:
        gracia, umbral, vencidas = p["dias_gracia_mora"], p["dias_umbral_por_vencer"], p["dias_alerta_vencidas"]
        filas = (await session.execute(
            text("""
                SELECT m.id, m.deportista_id, m.fecha_vencimiento, d.nombre, d.telefono, pl.nombre AS plan
                FROM platform.membresias m
                JOIN platform.deportistas d ON d.id = m.deportista_id
                JOIN platform.planes pl ON pl.id = m.plan_id
                WHERE m.gimnasio_id = :g AND m.cancelada = false
                  AND d.activo = true AND d.deleted_at IS NULL
                  AND m.fecha_vencimiento BETWEEN :desde AND :hasta
                  AND NOT EXISTS (
                    SELECT 1 FROM platform.membresias n
                    WHERE n.deportista_id = m.deportista_id AND n.cancelada = false
                      AND n.fecha_vencimiento > m.fecha_vencimiento
                  )
                  AND NOT EXISTS (SELECT 1 FROM platform.congelamientos c WHERE c.membresia_id = m.id AND c.fecha_fin IS NULL)
                ORDER BY m.fecha_vencimiento, d.nombre
            """),
            {"g": gym_id, "desde": hoy - timedelta(days=gracia + vencidas), "hasta": hoy + timedelta(days=umbral)},
        )).mappings().all()
        alertas = []
        for f in filas:
            dias = (f["fecha_vencimiento"] - hoy).days
            datos = {"deportista_id": str(f["deportista_id"]), "deportista_nombre": f["nombre"],
                     "telefono": f["telefono"], "plan": f["plan"], "fecha_vencimiento": f["fecha_vencimiento"].isoformat()}
            if dias >= 0:
                tipo, sev = "membresia_por_vencer", "aviso"
                titulo = f"La membresía de {f['nombre']} vence " + ("hoy" if dias == 0 else f"en {_plural(dias, 'día', 'días')}")
            elif -dias <= gracia:
                tipo, sev = "membresia_en_gracia", "aviso"
                titulo = f"{f['nombre']} está en días de gracia (venció hace {_plural(-dias, 'día', 'días')})"
            else:
                tipo, sev = "membresia_vencida", "info"
                titulo = f"La membresía de {f['nombre']} venció hace {_plural(-dias, 'día', 'días')} y no ha renovado"
            alertas.append(_alerta(
                tipo, f"{tipo}:{f['id']}:{f['fecha_vencimiento'].isoformat()}", sev, titulo,
                f"Plan {f['plan']}. Vence el {f['fecha_vencimiento'].strftime('%d/%m/%Y')}.",
                "membresias", f["id"], f["fecha_vencimiento"], dias, datos,
            ))
        return alertas

    @staticmethod
    async def _inactivos(session: AsyncSession, gym_id: UUID, p: dict, hoy: date) -> List[AlertaDto]:
        n = p["dias_alerta_inactividad"]
        corte = datetime.combine(hoy - timedelta(days=n), datetime.min.time(), tzinfo=LOCAL_TZ)
        filas = (await session.execute(
            text("""
                SELECT d.id, d.nombre, d.telefono, m.fecha_inicio, m.fecha_vencimiento, pl.nombre AS plan,
                       (SELECT max(c.ts_utc) FROM platform.checkins c
                        WHERE c.gimnasio_id = :g AND c.deportista_id = d.id AND c.resultado IN ('abrio','alerta_mora')) AS ultimo
                FROM platform.membresias m
                JOIN platform.deportistas d ON d.id = m.deportista_id
                JOIN platform.planes pl ON pl.id = m.plan_id
                WHERE m.gimnasio_id = :g AND m.cancelada = false AND d.activo = true AND d.deleted_at IS NULL
                  AND m.fecha_inicio <= :hoy AND m.fecha_vencimiento >= :desde_gracia
                  AND NOT EXISTS (
                    SELECT 1 FROM platform.membresias n
                    WHERE n.deportista_id = m.deportista_id AND n.cancelada = false
                      AND n.fecha_vencimiento > m.fecha_vencimiento AND n.fecha_inicio <= :hoy
                  )
                  AND NOT EXISTS (SELECT 1 FROM platform.congelamientos c WHERE c.membresia_id = m.id AND c.fecha_fin IS NULL)
            """),
            {"g": gym_id, "hoy": hoy, "desde_gracia": hoy - timedelta(days=p["dias_gracia_mora"])},
        )).mappings().all()
        alertas = []
        for f in filas:
            ultimo = f["ultimo"]
            if ultimo is None:
                if (hoy - f["fecha_inicio"]).days < n:
                    continue
                dias = (hoy - f["fecha_inicio"]).days
                titulo = f"{f['nombre']} no ha venido desde que empezó su membresía ({_plural(dias, 'día', 'días')})"
                marca = "nunca"
            else:
                if ultimo >= corte:
                    continue
                dias = (hoy - ultimo.astimezone(LOCAL_TZ).date()).days
                titulo = f"{f['nombre']} lleva {_plural(dias, 'día', 'días')} sin venir"
                marca = ultimo.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%S")
            alertas.append(_alerta(
                "socio_inactivo", f"socio_inactivo:{f['id']}:{marca}", "info", titulo,
                f"Plan {f['plan']}, vigente hasta el {f['fecha_vencimiento'].strftime('%d/%m/%Y')}.",
                "deportistas", f["id"], f["fecha_vencimiento"], dias,
                {"deportista_nombre": f["nombre"], "telefono": f["telefono"],
                 "ultimo_ingreso": ultimo.isoformat() if ultimo else None},
            ))
        alertas.sort(key=lambda a: -(a.dias or 0))
        return alertas

    @staticmethod
    async def _agotados(session: AsyncSession, gym_id: UUID) -> List[AlertaDto]:
        filas = (await session.execute(
            text("""
                SELECT id, nombre, updated_at FROM platform.productos
                WHERE gimnasio_id = :g AND activo = true AND stock <= 0 ORDER BY nombre
            """),
            {"g": gym_id},
        )).mappings().all()
        return [
            _alerta("producto_agotado", f"producto_agotado:{f['id']}:{f['updated_at'].strftime('%Y%m%dT%H%M%S')}", "aviso",
                    f"Se acabó {f['nombre']}", "El producto está activo y sin unidades: no se puede vender.",
                    "productos", f["id"])
            for f in filas
        ]

    @staticmethod
    async def _dian(session: AsyncSession, gym_id: UUID, hoy: date) -> List[AlertaDto]:
        alertas: List[AlertaDto] = []
        maximo = settings.FACTUS_MAX_INTENTOS
        for tabla, tipo, nombre in (
            ("facturas_electronicas", "factura_dian_con_problema", "La factura"),
            ("notas_credito_electronicas", "nota_credito_dian_con_problema", "La nota crédito"),
        ):
            columna_cliente = "cliente->>'nombre'" if tabla == "facturas_electronicas" else "NULL"
            filas = (await session.execute(
                text(f"""
                    SELECT id, estado, motivo, intentos, round(total)::bigint AS total, created_at, ultimo_intento_en,
                           {columna_cliente} AS cliente
                    FROM platform.{tabla}
                    WHERE gimnasio_id = :g
                      AND (estado = 'rechazada'
                           OR (estado IN ('pendiente','en_transmision')
                               AND (intentos >= :max OR created_at < now() - interval '1 hour')))
                    ORDER BY created_at
                """),
                {"g": gym_id, "max": maximo},
            )).mappings().all()
            for f in filas:
                marca = (f["ultimo_intento_en"] or f["created_at"]).strftime("%Y%m%dT%H%M%S")
                quien = f" de {f['cliente']}" if f["cliente"] else ""
                if f["estado"] == "rechazada":
                    titulo = f"{nombre}{quien} fue rechazada"
                else:
                    titulo = f"{nombre}{quien} no ha llegado a la DIAN"
                alertas.append(_alerta(
                    tipo, f"{tipo}:{f['id']}:{marca}", "critica", titulo, (f["motivo"] or "Sin respuesta de Factus todavía.")[:300],
                    tabla, f["id"], f["created_at"].astimezone(LOCAL_TZ).date(), None,
                    {"estado": f["estado"], "intentos": f["intentos"], "total": f["total"]},
                ))
        cfg = (await session.execute(
            text("""
                SELECT habilitada, resolucion_vence, rango_desde, rango_hasta, rango_actual, rango_prefijo
                FROM platform.facturacion_config WHERE gimnasio_id = :g
            """),
            {"g": gym_id},
        )).mappings().first()
        if cfg and cfg["habilitada"]:
            vence = cfg["resolucion_vence"]
            if vence and (vence - hoy).days <= 30:
                dias = (vence - hoy).days
                alertas.append(_alerta(
                    "resolucion_dian", f"resolucion_dian:vence:{vence.isoformat()}", "critica",
                    "La resolución de facturación vence " + ("hoy" if dias == 0 else (f"en {_plural(dias, 'día', 'días')}" if dias > 0 else "ya venció")),
                    "Pide a GymDesk que tramite una resolución nueva con la DIAN antes de que venza.",
                    "facturacion_config", gym_id, vence, dias,
                ))
            d, h, a = cfg["rango_desde"], cfg["rango_hasta"], cfg["rango_actual"]
            if d is not None and h and a and h > d and (a - d) >= 0.9 * (h - d):
                alertas.append(_alerta(
                    "resolucion_dian", f"resolucion_dian:rango:{h}", "critica",
                    f"Quedan {max(h - a, 0)} números de factura",
                    f"El rango {cfg['rango_prefijo'] or ''} {d}–{h} está por agotarse. Pide a GymDesk uno nuevo.",
                    "facturacion_config", gym_id, None, None, {"desde": d, "hasta": h, "actual": a},
                ))
        return alertas

    @staticmethod
    async def _revisiones(session: AsyncSession, gym_id: UUID) -> List[AlertaDto]:
        alertas = []
        turnos = (await session.execute(
            text("""
                SELECT t.id, t.cerrado_en, round(t.diferencia)::bigint AS diferencia, s.nombre
                FROM platform.turnos_caja t LEFT JOIN platform.staff s ON s.id = t.staff_id
                WHERE t.gimnasio_id = :g AND t.estado = 'cerrado' AND t.diferencia IS NOT NULL AND t.diferencia <> 0
                  AND t.estado_revision IS DISTINCT FROM 'revisado'
                ORDER BY t.cerrado_en DESC LIMIT 50
            """),
            {"g": gym_id},
        )).mappings().all()
        for t in turnos:
            signo = "sobrante" if t["diferencia"] > 0 else "faltante"
            alertas.append(_alerta(
                "turno_por_revisar", f"turno_por_revisar:{t['id']}", "aviso",
                f"Turno de {t['nombre'] or 'caja'} cerró con {signo} de ${abs(t['diferencia']):,}".replace(",", "."),
                "Revísalo en Caja → Historial de turnos.", "turnos_caja", t["id"],
                t["cerrado_en"].astimezone(LOCAL_TZ).date() if t["cerrado_en"] else None, None, {"diferencia": t["diferencia"]},
            ))
        n = (await session.execute(
            text("SELECT count(*) FROM platform.sync_revisiones WHERE gimnasio_id = :g AND estado_revision = 'pendiente_revision'"),
            {"g": gym_id},
        )).scalar_one()
        if n:
            ultima = (await session.execute(
                text("SELECT max(created_at) FROM platform.sync_revisiones WHERE gimnasio_id = :g AND estado_revision = 'pendiente_revision'"),
                {"g": gym_id},
            )).scalar_one()
            alertas.append(_alerta(
                "estacion_por_revisar", f"estacion_por_revisar:{ultima.strftime('%Y%m%dT%H%M%S')}", "aviso",
                f"{_plural(n, 'registro', 'registros')} de las estaciones por revisar",
                "Revísalos en Configuración → Estaciones → Por revisar.", "sync_revisiones", None, None, None, {"total": n},
            ))
        return alertas

    @classmethod
    async def calcular(cls, session: AsyncSession, gym_id: UUID, incluir_atendidas: bool = False) -> List[AlertaDto]:
        hoy = today_local()
        p = await cls._parametros(session, gym_id)
        alertas = (
            await cls._dian(session, gym_id, hoy)
            + await cls._revisiones(session, gym_id)
            + await cls._membresias(session, gym_id, p, hoy)
            + await cls._agotados(session, gym_id)
            + await cls._inactivos(session, gym_id, p, hoy)
        )
        atendidas = {
            r["clave"]: r for r in (await session.execute(
                text("""
                    SELECT a.clave, a.created_at, s.nombre FROM platform.alertas_atendidas a
                    LEFT JOIN platform.staff s ON s.id = a.atendida_por WHERE a.gimnasio_id = :g
                """),
                {"g": gym_id},
            )).mappings().all()
        }
        resultado = []
        for a in alertas:
            fila = atendidas.get(a.clave)
            if fila:
                if not incluir_atendidas:
                    continue
                a.atendida, a.atendida_en, a.atendida_por = True, fila["created_at"], fila["nombre"]
            resultado.append(a)
        return resultado

    @staticmethod
    def respuesta(alertas: List[AlertaDto]) -> AlertasResponse:
        por_tipo: Dict[str, int] = {}
        for a in alertas:
            if not a.atendida:
                por_tipo[a.tipo] = por_tipo.get(a.tipo, 0) + 1
        return AlertasResponse(
            generado_en=datetime.now(timezone.utc), total=sum(por_tipo.values()), por_tipo=por_tipo, items=alertas
        )

    @classmethod
    async def atender(
        cls, session: AsyncSession, gym_id: UUID, clave: str, nota: Optional[str], staff_id: UUID, staff_nombre: str,
        puede, estacion_id: Optional[UUID] = None,
    ) -> None:
        """`puede(submodulo, accion) -> bool` decide con los permisos de quien atiende."""
        alertas = await cls.calcular(session, gym_id, incluir_atendidas=True)
        alerta = next((a for a in alertas if a.clave == clave), None)
        if alerta is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "ALERTA_NO_ENCONTRADA", "mensaje": "La alerta ya no está vigente."},
            )
        sub = alerta.permiso_requerido.submodulo
        if not await puede(sub, "jefe" if sub == "jefe" else "editar"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={"codigo": "STAFF_SIN_PERMISO", "mensaje": "No tienes permiso para atender esta alerta."},
            )
        if alerta.atendida:
            return
        await session.execute(
            text("""
                INSERT INTO platform.alertas_atendidas (gimnasio_id, clave, nota, atendida_por, estacion_id)
                VALUES (:g, :c, :n, :s, :e) ON CONFLICT (gimnasio_id, clave) DO NOTHING
            """),
            {"g": gym_id, "c": clave, "n": nota, "s": staff_id, "e": estacion_id},
        )
        if alerta.tipo.startswith("membresia_"):
            # Igual que el botón "Avisado" de Avisos de vencimiento.
            await session.execute(
                text("""
                    INSERT INTO platform.avisos_vencimiento (gimnasio_id, membresia_id, fecha_vencimiento, avisado_por)
                    VALUES (:g, :m, :f, :s)
                """),
                {"g": gym_id, "m": UUID(alerta.entidad_id), "f": alerta.fecha_referencia, "s": staff_id},
            )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion="ATENDER_ALERTA",
            entidad="alertas_atendidas", entidad_id=clave[:200], detalle={"tipo": alerta.tipo, "nota": nota,
                                                                        "estacion_id": str(estacion_id) if estacion_id else None},
        )
