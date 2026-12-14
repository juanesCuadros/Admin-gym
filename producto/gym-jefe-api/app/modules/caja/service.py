import json
import logging
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Dict, List, Literal, Optional, Tuple
from uuid import UUID
from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from zoneinfo import ZoneInfo

from app.core.audit import AuditService
from app.core.timezone import get_local_day_range_utc, now_local, today_local
from app.modules.caja.reglas import calcular_vencimiento_renovacion_c2
from app.modules.credenciales.service import CredencialService
from app.modules.facturacion.mapeo import NoFacturable
from app.modules.facturacion.service import FacturacionService, no_facturable_a_http
from app.modules.caja.schemas import (
    MedioPagoDto,
    ListadoTurnosResponse,
    TurnoHistorialDto,
    AbrirTurnoRequest,
    AnularPagoMembresiaRequest,
    AnularVentaRequest,
    CerrarTurnoAjenoRequest,
    CerrarTurnoRequest,
    EgresoResponseDto,
    HistorialMovimientosTurnoResponse,
    MovimientoCajaItemDto,
    PagoMembresiaResponseDto,
    RegistrarEgresoRequest,
    RegistrarPagoMembresiaRequest,
    RegistrarVentaRequest,
    TurnoResumenDto,
    VentaItemResponseDto,
    VentaResponseDto,
)

logger = logging.getLogger(__name__)


def _clave_idempotencia_en_uso(
    mensaje: str = "Esta venta ya se está registrando o ya se registró. Recarga para ver el resultado.",
) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"codigo": "CLAVE_IDEMPOTENCIA_EN_USO", "mensaje": mensaje},
    )


def _caja_en_estacion(fila) -> HTTPException:
    """Decisión A1 (22-nov): mientras una estación tenga su turno abierto, la web no cobra ni anula contra él."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "codigo": "CAJA_EN_ESTACION",
            "mensaje": f"La caja está abierta en la estación {fila['estacion_nombre']}",
            "detalles": {
                "turno_id": str(fila["id"]),
                "estacion_nombre": fila["estacion_nombre"],
                "abierto_por_nombre": fila["staff_nombre"],
                "abierto_en": fila["abierto_en"].isoformat(),
            },
        },
    )


def _limpiar_clave(idempotency_key: Optional[str]) -> Optional[str]:
    """X-Idempotency-Key es opcional en turnos, egresos y anulaciones: sin clave, la operación no se deduplica."""
    if idempotency_key is None:
        return None
    return idempotency_key.strip() or None


CLAVE_DE_OTRA_OPERACION = "Esta clave de envío ya se usó en otra operación. Recarga e inténtalo de nuevo."

SELECT_TURNO_CON_NOMBRES = """
    SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre AS staff_nombre, t.base_inicial,
           t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia,
           t.cerrado_por, c.nombre AS cerrado_por_nombre
    FROM platform.turnos_caja t
    JOIN platform.staff s ON s.id = t.staff_id
    LEFT JOIN platform.staff c ON c.id = t.cerrado_por
"""


class CajaService:
    """Orquestador de turnos de caja, punto de venta atómico, control de inventario e idempotencia."""

    @staticmethod
    async def turno_de_estacion_abierto(session: AsyncSession, gym_id: UUID) -> Optional[dict]:
        """El turno abierto de una estación de escritorio, si hay alguno."""
        res = await session.execute(
            text("""
                SELECT t.id, t.abierto_en, s.nombre AS staff_nombre, e.nombre AS estacion_nombre
                FROM platform.turnos_caja t
                JOIN platform.staff s ON s.id = t.staff_id
                JOIN platform.estaciones e ON e.id = t.estacion_id
                WHERE t.gimnasio_id = :gym_id AND t.estado = 'abierto' AND t.estacion_id IS NOT NULL
                ORDER BY t.abierto_en
                LIMIT 1
            """),
            {"gym_id": gym_id},
        )
        fila = res.mappings().first()
        return dict(fila) if fila else None

    @classmethod
    async def _sin_turno_web(cls, session: AsyncSession, gym_id: UUID, error: HTTPException) -> HTTPException:
        """Error para quien no tiene turno en la web: si la caja está en una estación, se lo dice."""
        estacion = await cls.turno_de_estacion_abierto(session, gym_id)
        return _caja_en_estacion(estacion) if estacion else error

    @staticmethod
    async def bloquear_apertura(session: AsyncSession, gym_id: UUID) -> None:
        """Ordena las aperturas de turno de un gimnasio (web y estaciones): ver P-13 y A1."""
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext('turno_caja:' || :g))"), {"g": str(gym_id)})

    # =========================================================================
    # 1. GESTIÓN DE TURNOS DE CAJA (RF-08, RF-09, RF-10)
    # =========================================================================

    @classmethod
    async def abrir_turno(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        staff_nombre: str,
        data: AbrirTurnoRequest,
        idempotency_key: Optional[str] = None,
    ) -> TurnoResumenDto:
        # 0. Idempotencia: el reintento con la misma clave devuelve el turno que ya se abrió.
        clave = _limpiar_clave(idempotency_key)
        if clave:
            existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_apertura", clave, staff_id)
            if existente:
                return existente

        # 1. Validar si ya hay un turno abierto en el gimnasio (GW-RF-08, Contrato 1.1).
        # Con red hay uno solo, también contando los de las estaciones (P-13, decisión A1).
        await cls.bloquear_apertura(session, gym_id)
        # Un envío simultáneo con la misma clave esperó el bloqueo: el primero ya abrió el turno.
        if clave:
            existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_apertura", clave, staff_id)
            if existente:
                return existente
        check_query = text("""
            SELECT t.id, t.staff_id, s.nombre as staff_nombre, t.abierto_en, e.nombre AS estacion_nombre
            FROM platform.turnos_caja t
            JOIN platform.staff s ON s.id = t.staff_id
            LEFT JOIN platform.estaciones e ON e.id = t.estacion_id
            WHERE t.gimnasio_id = :gym_id AND t.estado = 'abierto'
            ORDER BY (t.estacion_id IS NULL) DESC
        """)
        res_check = await session.execute(check_query, {"gym_id": gym_id})
        turno_existente = res_check.mappings().first()
        if turno_existente and turno_existente["estacion_nombre"]:
            raise _caja_en_estacion(turno_existente)
        if turno_existente:
            if turno_existente["staff_id"] == staff_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={"codigo": "TURNO_YA_ABIERTO", "mensaje": "Ya posee un turno de caja abierto actualmente"}
                )
            else:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "codigo": "TURNO_AJENO_ABIERTO",
                        "mensaje": f"Existe un turno de caja abierto por {turno_existente['staff_nombre']}",
                        "detalles": {
                            "turno_id": str(turno_existente["id"]),
                            "abierto_por_nombre": turno_existente["staff_nombre"],
                            "abierto_en": turno_existente["abierto_en"].isoformat()
                        }
                    }
                )

        # 2. Inserción con Savepoint para prevenir condiciones de carrera (TOCTOU) ante requests simultáneos
        try:
            async with session.begin_nested():
                insert_query = text("""
                    INSERT INTO platform.turnos_caja (
                        gimnasio_id, staff_id, base_inicial, estado, abierto_en, idempotency_key_apertura
                    ) VALUES (
                        :gym_id, :staff_id, :base_inicial, 'abierto', now(), :clave
                    ) RETURNING id, abierto_en
                """)
                res_insert = await session.execute(insert_query, {
                    "gym_id": gym_id,
                    "staff_id": staff_id,
                    "base_inicial": data.base_inicial,
                    "clave": clave,
                })
                row = res_insert.mappings().one()
                turno_id = row["id"]
                abierto_en = row["abierto_en"]
        except IntegrityError:
            # Doble envío simultáneo: el primero ya abrió el turno con esta clave.
            if clave:
                existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_apertura", clave, staff_id)
                if existente:
                    return existente
            res_carrera = await session.execute(check_query, {"gym_id": gym_id})
            t_carrera = res_carrera.mappings().first()
            if t_carrera and t_carrera["staff_id"] != staff_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "codigo": "TURNO_AJENO_ABIERTO",
                        "mensaje": f"Existe un turno de caja abierto por {t_carrera['staff_nombre']}",
                        "detalles": {
                            "turno_id": str(t_carrera["id"]),
                            "abierto_por_nombre": t_carrera["staff_nombre"],
                            "abierto_en": t_carrera["abierto_en"].isoformat()
                        }
                    }
                )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"codigo": "TURNO_YA_ABIERTO", "mensaje": "Ya posee un turno de caja abierto actualmente"}
            )

        # 3. Auditoría append-only
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=staff_nombre,
            accion="ABRIR_TURNO_CAJA",
            entidad="turnos_caja",
            entidad_id=str(turno_id),
            detalle={"base_inicial": float(data.base_inicial)}
        )

        return TurnoResumenDto(
            id=turno_id,
            gimnasio_id=gym_id,
            staff_id=staff_id,
            staff_nombre=staff_nombre,
            base_inicial=data.base_inicial,
            abierto_en=abierto_en,
            estado="abierto",
            total_esperado_efectivo=data.base_inicial,
            es_propio=True,
            abierto_por_nombre=staff_nombre
        )

    @classmethod
    async def obtener_turno_actual(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID
    ) -> TurnoResumenDto:
        query = text("""
            SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre as staff_nombre, t.base_inicial,
                   t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia,
                   t.estacion_id, e.nombre AS estacion_nombre
            FROM platform.turnos_caja t
            JOIN platform.staff s ON s.id = t.staff_id
            LEFT JOIN platform.estaciones e ON e.id = t.estacion_id
            WHERE t.gimnasio_id = :gym_id AND t.estado = 'abierto'
            ORDER BY (t.estacion_id IS NULL) DESC, t.abierto_en
            LIMIT 1
        """)
        res = await session.execute(query, {"gym_id": gym_id})
        turno_dict = res.mappings().first()

        if not turno_dict:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "No hay un turno de caja abierto actualmente en este gimnasio"}
            )

        turno = dict(turno_dict)
        # Un turno de estación nunca es "propio" en la web, aunque lo haya abierto la misma persona.
        turno["es_propio"] = turno["staff_id"] == staff_id and turno["estacion_id"] is None
        turno["abierto_por_nombre"] = turno["staff_nombre"]
        return await cls._calcular_acumulados_turno(session, turno)

    @classmethod
    async def listar_turnos(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_actual_id: UUID,
        desde: date,
        hasta: date,
        estado: str = "cerrado",
        staff_id: Optional[UUID] = None,
        con_descuadre: bool = False,
        pagina: int = 1,
        limite: int = 20,
    ) -> ListadoTurnosResponse:
        """Turnos del gimnasio por el día de Bogotá en que se abrieron (GW-RF-10, GW-RF-13)."""
        if hasta < desde:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"codigo": "RANGO_FECHAS_INVALIDO", "mensaje": "La fecha inicial no puede ser posterior a la final."}
            )
        inicio_utc, _ = get_local_day_range_utc(desde)
        _, fin_utc = get_local_day_range_utc(hasta)

        condiciones = [
            "t.gimnasio_id = :gym_id",
            "t.estado = :estado",
            "t.abierto_en BETWEEN :inicio_utc AND :fin_utc",
        ]
        params: Dict[str, object] = {"gym_id": gym_id, "estado": estado, "inicio_utc": inicio_utc, "fin_utc": fin_utc}
        if staff_id is not None:
            condiciones.append("t.staff_id = :staff_id")
            params["staff_id"] = staff_id
        if con_descuadre:
            condiciones.append("t.diferencia IS NOT NULL AND t.diferencia <> 0")
        where = " AND ".join(condiciones)

        total = (
            await session.execute(text(f"SELECT COUNT(*) FROM platform.turnos_caja t WHERE {where}"), params)
        ).scalar_one()

        filas = await session.execute(
            text(f"""
                SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre as staff_nombre, t.base_inicial,
                       t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia,
                       t.estado_revision, t.revisado_en, t.nota_revision, rev.nombre as revisado_por_nombre,
                       t.estacion_id, e.nombre AS estacion_nombre
                FROM platform.turnos_caja t
                JOIN platform.staff s ON s.id = t.staff_id
                LEFT JOIN platform.staff rev ON rev.id = t.revisado_por
                LEFT JOIN platform.estaciones e ON e.id = t.estacion_id
                WHERE {where}
                ORDER BY t.abierto_en DESC
                LIMIT :limite OFFSET :desplazamiento
            """),
            {**params, "limite": limite, "desplazamiento": (pagina - 1) * limite},
        )

        items: List[TurnoHistorialDto] = []
        for fila in filas.mappings().all():
            turno = dict(fila)
            turno["es_propio"] = turno["staff_id"] == staff_actual_id
            turno["abierto_por_nombre"] = turno["staff_nombre"]
            resumen = await cls._calcular_acumulados_turno(session, turno)
            items.append(
                TurnoHistorialDto(
                    **{**resumen.model_dump(), "revisado_en": turno["revisado_en"]},
                    estado_revision=turno["estado_revision"],
                    revisado_por_nombre=turno["revisado_por_nombre"],
                    nota_revision=turno["nota_revision"],
                )
            )

        return ListadoTurnosResponse(
            items=items,
            total=total,
            pagina=pagina,
            limite=limite,
            total_paginas=max(1, (total + limite - 1) // limite),
        )

    @classmethod
    async def revisar_turno(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        staff_nombre: str,
        turno_id: UUID,
        nota: str,
    ) -> None:
        """GW-RF-10 CA2: el Jefe revisa un descuadre y deja una nota. Los valores del arqueo no cambian."""
        fila = (
            await session.execute(
                text("""
                    SELECT estado, diferencia, estado_revision FROM platform.turnos_caja
                    WHERE id = :id AND gimnasio_id = :gym_id
                    FOR UPDATE
                """),
                {"id": turno_id, "gym_id": gym_id},
            )
        ).mappings().first()
        if not fila:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "TURNO_NO_ENCONTRADO", "mensaje": "El turno no existe en este gimnasio."},
            )
        if fila["estado"] != "cerrado" or fila["diferencia"] is None or fila["diferencia"] == 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"codigo": "TURNO_SIN_DESCUADRE", "mensaje": "Solo se revisan turnos cerrados con descuadre."},
            )
        if fila["estado_revision"] == "revisado":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"codigo": "TURNO_YA_REVISADO", "mensaje": "Este descuadre ya fue revisado."},
            )
        await session.execute(
            text("""
                UPDATE platform.turnos_caja
                SET estado_revision = 'revisado', revisado_por = :staff_id, revisado_en = now(), nota_revision = :nota
                WHERE id = :id AND gimnasio_id = :gym_id
            """),
            {"staff_id": staff_id, "nota": nota.strip(), "id": turno_id, "gym_id": gym_id},
        )
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=staff_nombre,
            accion="REVISAR_DESCUADRE",
            entidad="turnos_caja",
            entidad_id=str(turno_id),
            detalle={"diferencia": float(fila["diferencia"]), "nota": nota.strip()},
        )

    @classmethod
    async def cerrar_turno(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        actor_nombre: str,
        data: CerrarTurnoRequest,
        idempotency_key: Optional[str] = None,
    ) -> TurnoResumenDto:
        clave = _limpiar_clave(idempotency_key)
        if clave:
            existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_cierre", clave, staff_id)
            if existente:
                return existente

        # 1. Bloqueo pesimista del turno abierto propio
        query = text("""
            SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre as staff_nombre, t.base_inicial,
                   t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia
            FROM platform.turnos_caja t
            JOIN platform.staff s ON s.id = t.staff_id
            WHERE t.gimnasio_id = :gym_id AND t.staff_id = :staff_id AND t.estado = 'abierto'
              AND t.estacion_id IS NULL
            FOR UPDATE OF t
        """)
        res = await session.execute(query, {"gym_id": gym_id, "staff_id": staff_id})
        turno = res.mappings().first()

        if not turno:
            # Doble envío simultáneo: el primero ya lo cerró con esta clave.
            if clave:
                existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_cierre", clave, staff_id)
                if existente:
                    return existente
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "No tiene un turno de caja abierto para cerrar"}
            ))

        # 2. Calcular acumulados y diferencia (permite cierre con descuadre, RF-10)
        resumen = await cls._calcular_acumulados_turno(session, turno)
        diferencia = data.efectivo_contado - resumen.total_esperado_efectivo

        # 3. Actualizar estado a cerrado
        now_dt = now_local()
        update_query = text("""
            UPDATE platform.turnos_caja
            SET estado = 'cerrado', cerrado_en = :now_dt,
                efectivo_contado = :contado, diferencia = :diff,
                cerrado_por = :staff_id, idempotency_key_cierre = :clave
            WHERE id = :turno_id
        """)
        await session.execute(update_query, {
            "turno_id": turno["id"],
            "now_dt": now_dt,
            "contado": data.efectivo_contado,
            "diff": diferencia,
            "staff_id": staff_id,
            "clave": clave,
        })

        # 4. Auditoría
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=actor_nombre,
            accion="CERRAR_TURNO_CAJA",
            entidad="turnos_caja",
            entidad_id=str(turno["id"]),
            detalle={
                "total_esperado_efectivo": float(resumen.total_esperado_efectivo),
                "efectivo_contado": float(data.efectivo_contado),
                "diferencia": float(diferencia),
                "descuadre": diferencia != Decimal("0.0")
            }
        )

        resumen.estado = "cerrado"
        resumen.cerrado_en = now_dt
        resumen.efectivo_contado = data.efectivo_contado
        resumen.diferencia = diferencia
        resumen.cerrado_por_nombre = actor_nombre
        resumen.es_propio = True
        return resumen

    @classmethod
    async def cerrar_turno_ajeno(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        turno_id: UUID,
        actor_id: UUID,
        actor_nombre: str,
        data: CerrarTurnoAjenoRequest,
        idempotency_key: Optional[str] = None,
    ) -> TurnoResumenDto:
        """
        Cierra un turno ajeno abierto fijando el conteo de efectivo y atribuyendo el descuadre
        al staff que abrió el turno (GW-RF-08, Contrato 1.1).
        """
        clave = _limpiar_clave(idempotency_key)
        existente = await cls._cierre_repetido(session, gym_id, turno_id, clave, actor_id)
        if existente:
            return existente
        # 1. Bloqueo pesimista del turno ajeno
        query = text("""
            SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre as staff_nombre, t.base_inicial,
                   t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia,
                   t.estacion_id, e.nombre AS estacion_nombre
            FROM platform.turnos_caja t
            JOIN platform.staff s ON s.id = t.staff_id
            LEFT JOIN platform.estaciones e ON e.id = t.estacion_id
            WHERE t.id = :turno_id AND t.gimnasio_id = :gym_id
            FOR UPDATE OF t
        """)
        res = await session.execute(query, {"turno_id": turno_id, "gym_id": gym_id})
        turno = res.mappings().first()

        if not turno:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "TURNO_NO_ENCONTRADO", "mensaje": "El turno de caja especificado no existe"}
            )
        if turno["estado"] != "abierto":
            existente = await cls._cierre_repetido(session, gym_id, turno_id, clave, actor_id)
            if existente:
                return existente
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "TURNO_YA_CERRADO", "mensaje": "El turno de caja ya se encuentra cerrado"}
            )
        if turno["estacion_id"] is not None:
            # A1: cada turno se cierra con su propio arqueo; el efectivo está en la estación.
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "codigo": "TURNO_DE_ESTACION",
                    "mensaje": f"Ese turno es de la estación {turno['estacion_nombre']}: se cierra allí, con su arqueo.",
                },
            )

        # 2. Calcular acumulados y diferencia
        resumen = await cls._calcular_acumulados_turno(session, turno)
        diferencia = data.conteo_efectivo - resumen.total_esperado_efectivo

        # 3. Cerrar turno ajeno registrando cerrado_por y nota
        now_dt = now_local()
        update_query = text("""
            UPDATE platform.turnos_caja
            SET estado = 'cerrado', cerrado_en = :now_dt,
                efectivo_contado = :contado, diferencia = :diff,
                cerrado_por = :actor_id, nota_cierre = :nota, idempotency_key_cierre = :clave
            WHERE id = :turno_id
        """)
        await session.execute(update_query, {
            "turno_id": turno["id"],
            "now_dt": now_dt,
            "contado": data.conteo_efectivo,
            "diff": diferencia,
            "actor_id": actor_id,
            "nota": data.nota,
            "clave": clave,
        })

        # 4. Auditoría append-only
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=actor_id,
            actor_nombre=actor_nombre,
            accion="CERRAR_TURNO_AJENO",
            entidad="turnos_caja",
            entidad_id=str(turno["id"]),
            detalle={
                "staff_titular_id": str(turno["staff_id"]),
                "staff_titular_nombre": turno["staff_nombre"],
                "total_esperado_efectivo": float(resumen.total_esperado_efectivo),
                "conteo_efectivo": float(data.conteo_efectivo),
                "diferencia": float(diferencia),
                "descuadre_atribuido_a": turno["staff_nombre"],
                "nota": data.nota
            }
        )

        resumen.estado = "cerrado"
        resumen.cerrado_en = now_dt
        resumen.efectivo_contado = data.conteo_efectivo
        resumen.diferencia = diferencia
        resumen.cerrado_por_nombre = actor_nombre
        resumen.descuadre_atribuido_a_nombre = turno["staff_nombre"]
        resumen.es_propio = (turno["staff_id"] == actor_id)
        resumen.abierto_por_nombre = turno["staff_nombre"]
        return resumen

    @classmethod
    async def cerrar_turno_forzado(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        turno_id: UUID,
        actor_id: UUID,
        actor_nombre: str,
        motivo: str,
        efectivo_contado: Optional[Decimal] = None,
        idempotency_key: Optional[str] = None,
    ) -> TurnoResumenDto:
        """
        Método reutilizable para forzar el cierre de turno.
        Puede ser invocado por el endpoint HTTP del Jefe o directamente por el Módulo 9 (Personal)
        al desactivar a un recepcionista con turno pendiente (RF-39).
        """
        clave = _limpiar_clave(idempotency_key)
        existente = await cls._cierre_repetido(session, gym_id, turno_id, clave, actor_id)
        if existente:
            return existente
        # 1. Bloqueo pesimista del turno
        query = text("""
            SELECT t.id, t.gimnasio_id, t.staff_id, s.nombre as staff_nombre, t.base_inicial,
                   t.abierto_en, t.cerrado_en, t.estado, t.cierre_forzado, t.efectivo_contado, t.diferencia
            FROM platform.turnos_caja t
            JOIN platform.staff s ON s.id = t.staff_id
            WHERE t.id = :turno_id AND t.gimnasio_id = :gym_id
            FOR UPDATE
        """)
        res = await session.execute(query, {"turno_id": turno_id, "gym_id": gym_id})
        turno = res.mappings().first()

        if not turno:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "TURNO_NO_ENCONTRADO", "mensaje": "El turno de caja especificado no existe"}
            )
        if turno["estado"] != "abierto":
            existente = await cls._cierre_repetido(session, gym_id, turno_id, clave, actor_id)
            if existente:
                return existente
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "TURNO_YA_CERRADO", "mensaje": "El turno ya se encuentra cerrado"}
            )

        # 2. Calcular acumulados y diferencia si se ingresó conteo
        resumen = await cls._calcular_acumulados_turno(session, turno)
        diferencia = (efectivo_contado - resumen.total_esperado_efectivo) if efectivo_contado is not None else None

        now_dt = now_local()
        update_query = text("""
            UPDATE platform.turnos_caja
            SET estado = 'cerrado', cerrado_en = :now_dt, cierre_forzado = true,
                efectivo_contado = :contado, diferencia = :diff, idempotency_key_cierre = :clave
            WHERE id = :turno_id
        """)
        await session.execute(update_query, {
            "turno_id": turno_id,
            "now_dt": now_dt,
            "contado": efectivo_contado,
            "diff": diferencia,
            "clave": clave,
        })

        # 3. Auditoría append-only
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=actor_id,
            actor_nombre=actor_nombre,
            accion="CIERRE_FORZADO_TURNO",
            entidad="turnos_caja",
            entidad_id=str(turno_id),
            detalle={
                "motivo": motivo,
                "staff_afectado_id": str(turno["staff_id"]),
                "staff_afectado_nombre": turno["staff_nombre"],
                "total_esperado_efectivo": float(resumen.total_esperado_efectivo),
                "efectivo_contado": float(efectivo_contado) if efectivo_contado is not None else None,
                "diferencia": float(diferencia) if diferencia is not None else None
            }
        )

        resumen.estado = "cerrado"
        resumen.cerrado_en = now_dt
        resumen.cierre_forzado = True
        resumen.efectivo_contado = efectivo_contado
        resumen.diferencia = diferencia
        return resumen

    @classmethod
    async def _validar_y_calcular_descuento(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_rol: str,
        precio_lista: Decimal,
        precio_cobrado: Optional[Decimal],
        motivo_descuento: Optional[str]
    ) -> Tuple[Decimal, Decimal, Optional[str]]:
        """
        Valida y calcula el descuento aplicable según GW-RF-53 y Contrato 1.2:
        Retorna (precio_cobrado_final, descuento_pct, motivo_final).
        - Si precio_cobrado is None: se cobra precio_lista, descuento_pct = 0, motivo = None.
        - Si precio_cobrado >= precio_lista: se cobra precio_cobrado, descuento_pct = 0, motivo = None.
        - Si precio_cobrado < precio_lista:
          1. Validar tenant.permitir_descuentos -> 403 DESCUENTOS_DESHABILITADOS
          2. Validar permiso de descuento (staff_rol == 'jefe' o permisos_rol.puede_editar en 'caja') -> 403 SIN_PERMISO_DESCUENTO
          3. Validar motivo obligatorio y no vacío -> 422 MOTIVO_DESCUENTO_REQUERIDO
          4. Calcular descuento_pct = round(((precio_lista - precio_cobrado) / precio_lista) * Decimal("100"), 2)
          5. Validar que descuento_pct <= tenant.tope_descuento_pct -> 422 DESCUENTO_SUPERA_TOPE
        """
        if precio_cobrado is None:
            return (precio_lista, Decimal("0.0"), None)

        if precio_cobrado >= precio_lista:
            return (precio_cobrado, Decimal("0.0"), None)

        # Precio cobrado menor a precio de lista -> Aplica regla de descuento (GW-RF-53, Contrato 1.2)
        q_t = text("SELECT permitir_descuentos, tope_descuento_pct FROM platform.tenant WHERE id = :gym_id")
        res_t = await session.execute(q_t, {"gym_id": gym_id})
        row_t = res_t.mappings().first()
        # Sin configuración legible, los descuentos quedan cerrados (fail-closed), nunca abiertos al 100 %.
        permitir_descuentos = bool(row_t and row_t["permitir_descuentos"])
        tope_descuento_pct = Decimal(str(row_t["tope_descuento_pct"])) if (row_t and row_t["tope_descuento_pct"] is not None) else Decimal("0")

        if not permitir_descuentos:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={"codigo": "DESCUENTOS_DESHABILITADOS", "mensaje": "Los descuentos se encuentran deshabilitados para este gimnasio"}
            )

        if staff_rol != "jefe":
            q_p = text("""
                SELECT puede_editar
                FROM platform.permisos_rol
                WHERE gimnasio_id = :gym_id AND rol = :rol AND submodulo = 'caja'
            """)
            res_p = await session.execute(q_p, {"gym_id": gym_id, "rol": staff_rol})
            puede_editar = bool(res_p.scalar_one_or_none())
            if not puede_editar:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail={"codigo": "SIN_PERMISO_DESCUENTO", "mensaje": "No tiene permisos para autorizar o aplicar descuentos en caja"}
                )

        if not motivo_descuento or not motivo_descuento.strip():
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"codigo": "MOTIVO_DESCUENTO_REQUERIDO", "mensaje": "Debe proporcionar una justificación o motivo para el descuento aplicado"}
            )

        if precio_lista > 0:
            descuento_pct = round(((precio_lista - precio_cobrado) / precio_lista) * Decimal("100"), 2)
        else:
            descuento_pct = Decimal("0.0")

        if descuento_pct > tope_descuento_pct:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "codigo": "DESCUENTO_SUPERA_TOPE",
                    "mensaje": f"El descuento aplicado ({descuento_pct}%) supera el tope máximo permitido ({tope_descuento_pct}%)",
                    "detalles": {
                        "tope_pct": float(tope_descuento_pct),
                        "descuento_pct": float(descuento_pct)
                    }
                }
            )

        return (precio_cobrado, descuento_pct, motivo_descuento.strip())

    # =========================================================================
    # 2. PUNTO DE VENTA ATÓMICO Y KARDEX (RF-11, RF-12)
    # =========================================================================

    @classmethod
    async def precios_pases(cls, session: AsyncSession, gym_id: UUID) -> Dict[str, Optional[int]]:
        """Precio configurado del pase de día y del pase de clase (COP); None = sin configurar."""
        res = await session.execute(
            text("SELECT precio_pase_dia, precio_pase_clase FROM platform.tenant WHERE id = :gym_id"),
            {"gym_id": gym_id},
        )
        row = res.mappings().first() or {}
        dia, clase = row.get("precio_pase_dia"), row.get("precio_pase_clase")
        return {
            "pase_dia": int(dia) if dia is not None else None,
            "pase_clase": int(clase) if clase is not None else None,
        }

    @staticmethod
    async def _factura_del_cobro(
        session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, solicitud, clave: str,
        venta_id: Optional[UUID] = None, pago_membresia_id: Optional[UUID] = None,
    ):
        """Factura electrónica pedida por el cliente: en la misma transacción del cobro. Si no se puede, no se cobra."""
        if solicitud is None:
            return None
        try:
            return await FacturacionService.crear_para_cobro(
                session, gym_id, venta_id=venta_id, pago_membresia_id=pago_membresia_id,
                cliente=solicitud.cliente.model_dump(mode="json") if solicitud.cliente else None,
                staff_id=staff_id, staff_nombre=staff_nombre, idempotency_key=None,
            )
        except NoFacturable as exc:
            raise no_facturable_a_http(exc)


    @classmethod
    async def registrar_venta(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        staff_rol: str,
        staff_nombre: str,
        idempotency_key: str,
        data: RegistrarVentaRequest
    ) -> VentaResponseDto:
        clean_key = idempotency_key.strip()

        # 1. Chequeo de Idempotencia previo (Camino HIT rápido)
        existente = await cls._consultar_venta_existente_por_idempotency_key(session, gym_id, clean_key)
        if existente:
            return existente

        # 2. Exigir turno de caja abierto para el staff logueado (RF-09)
        turno_query = text("""
            SELECT id FROM platform.turnos_caja
            WHERE gimnasio_id = :gym_id AND staff_id = :staff_id AND estado = 'abierto'
              AND estacion_id IS NULL
            FOR UPDATE
        """)
        res_turno = await session.execute(turno_query, {"gym_id": gym_id, "staff_id": staff_id})
        turno = res_turno.mappings().first()
        if not turno:
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "Debe abrir un turno de caja para registrar ventas"}
            ))
        turno_id = turno["id"]

        # GW-RF-17 CA3: el visitante con pase de día queda con registro mínimo (nombre, documento y consentimiento).
        if data.deportista_id is None and any(it.tipo == "pase_dia" for it in data.items):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "codigo": "PASE_DIA_REQUIERE_CLIENTE",
                    "mensaje": "El pase de día necesita un cliente registrado. Búscalo o regístralo con nombre, documento y consentimiento.",
                },
            )

        # 3. Extracción y Bloqueo Pesimista Ordenado de Productos (Prevención de Deadlocks)
        items_producto = [it for it in data.items if it.tipo == "producto"]
        for it in items_producto:
            if not it.producto_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={"codigo": "PRODUCTO_ID_REQUERIDO", "mensaje": f"Elige el producto del inventario para '{it.descripcion}'."}
                )

        product_ids_sorted = sorted(list({it.producto_id for it in items_producto}))
        productos_map: Dict[UUID, dict] = {}

        if product_ids_sorted:
            prod_query = text("""
                SELECT id, nombre, precio, stock, activo
                FROM platform.productos
                WHERE gimnasio_id = :gym_id AND id = ANY(:ids)
                ORDER BY id
                FOR UPDATE
            """)
            res_prods = await session.execute(prod_query, {"gym_id": gym_id, "ids": product_ids_sorted})
            for row in res_prods.mappings():
                productos_map[row["id"]] = dict(row)

            # Verificar que todos los productos existan y estén activos
            for pid in product_ids_sorted:
                if pid not in productos_map:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail={"codigo": "PRODUCTO_NO_ENCONTRADO", "mensaje": "Uno de los productos ya no está en el inventario. Recarga e inténtalo de nuevo."}
                    )
                if not productos_map[pid]["activo"]:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail={"codigo": "PRODUCTO_INACTIVO", "mensaje": f"El producto '{productos_map[pid]['nombre']}' se encuentra desactivado"}
                    )

            # Verificar stock suficiente acumulado
            cantidades_acumuladas: Dict[UUID, int] = {}
            for it in items_producto:
                cantidades_acumuladas[it.producto_id] = cantidades_acumuladas.get(it.producto_id, 0) + it.cantidad

            for pid, qty_solicitada in cantidades_acumuladas.items():
                stock_actual = productos_map[pid]["stock"]
                if stock_actual < qty_solicitada:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail={
                            "codigo": "STOCK_INSUFICIENTE",
                            "mensaje": f"Stock insuficiente para '{productos_map[pid]['nombre']}'. Disponible: {stock_actual}, solicitado: {qty_solicitada}"
                        }
                    )

        # 4. Cálculo de Precios Autoritativos, Descuentos y Subtotales
        items_procesados = []
        total_calculado = Decimal("0.0")
        precios_pases = await cls.precios_pases(session, gym_id)

        for it in data.items:
            if it.tipo == "producto":
                # REGLA DE SEGURIDAD: Precio lista tomado directo de platform.productos.precio
                precio_lista = Decimal(str(productos_map[it.producto_id]["precio"]))
            elif precios_pases[it.tipo] is not None:
                # Precio del pase configurado por el gimnasio: es el precio de lista, como el de un producto.
                precio_lista = Decimal(precios_pases[it.tipo])
            else:
                # Pase sin precio configurado: se toma el valor que escribe quien cobra
                if it.precio_unitario is None:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail={"codigo": "PRECIO_UNITARIO_REQUERIDO", "mensaje": f"Escribe el precio de '{it.descripcion}'."}
                    )
                precio_lista = it.precio_unitario

            precio_cobrado_unit, desc_pct, mot_desc = await cls._validar_y_calcular_descuento(
                session=session,
                gym_id=gym_id,
                staff_rol=staff_rol,
                precio_lista=precio_lista,
                precio_cobrado=it.precio_cobrado,
                motivo_descuento=it.motivo_descuento
            )

            subtotal = precio_cobrado_unit * it.cantidad
            total_calculado += subtotal

            items_procesados.append({
                "tipo": it.tipo,
                "producto_id": it.producto_id,
                "descripcion": it.descripcion.strip(),
                "cantidad": it.cantidad,
                "precio_unitario": precio_cobrado_unit,
                "subtotal": subtotal,
                "precio_lista": precio_lista,
                "precio_cobrado": precio_cobrado_unit,
                "descuento_pct": desc_pct,
                "motivo_descuento": mot_desc
            })

        # 5. Validación de Pago en Efectivo y Cambio
        cambio_devuelto = None
        if data.tipo_medio == "mixto":
            cambio_devuelto = cls._validar_pago_mixto(data.pagos, total_calculado, data.valor_recibido)
        elif data.tipo_medio == "efectivo" and data.valor_recibido is not None:
            if data.valor_recibido < total_calculado:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={"codigo": "PAGO_INSUFICIENTE", "mensaje": f"El valor recibido ({data.valor_recibido}) es menor al total a pagar ({total_calculado})"}
                )
            cambio_devuelto = data.valor_recibido - total_calculado

        # 6. Inserción con Savepoint para manejar condición de carrera en Idempotencia
        try:
            async with session.begin_nested():
                insert_v_query = text("""
                    INSERT INTO platform.ventas (
                        gimnasio_id, turno_id, deportista_id, total, metodo, tipo_medio,
                        valor_recibido, idempotency_key, registrada_por, created_at
                    ) VALUES (
                        :gym_id, :turno_id, :deportista_id, :total, :metodo, :tipo_medio,
                        :valor_recibido, :idempotency_key, :registrada_por, now()
                    ) RETURNING id, created_at
                """)
                res_v = await session.execute(insert_v_query, {
                    "gym_id": gym_id,
                    "turno_id": turno_id,
                    "deportista_id": data.deportista_id,
                    "total": total_calculado,
                    "metodo": data.metodo.strip(),
                    "tipo_medio": data.tipo_medio,
                    "valor_recibido": data.valor_recibido,
                    "idempotency_key": clean_key,
                    "registrada_por": staff_id
                })
                row_v = res_v.mappings().one()
                venta_id = row_v["id"]
                created_at = row_v["created_at"]
        except IntegrityError:
            # Carrera simultánea: otra transacción completó el INSERT con la misma llave
            existente_carrera = await cls._consultar_venta_existente_por_idempotency_key(session, gym_id, clean_key)
            if existente_carrera:
                return existente_carrera
            raise

        await cls._guardar_medios(session, gym_id, data.pagos, venta_id=venta_id)

        # 7. Inserción de ítems y Descuento de Stock en Kardex
        items_response = []
        for it in items_procesados:
            insert_item_query = text("""
                INSERT INTO platform.venta_items (
                    gimnasio_id, venta_id, tipo, producto_id, descripcion, cantidad, precio_unitario, subtotal,
                    precio_lista, precio_cobrado, descuento_pct, motivo_descuento
                ) VALUES (
                    :gym_id, :venta_id, :tipo, :producto_id, :descripcion, :cantidad, :precio_unitario, :subtotal,
                    :precio_lista, :precio_cobrado, :descuento_pct, :motivo_descuento
                ) RETURNING id
            """)
            res_it = await session.execute(insert_item_query, {
                "gym_id": gym_id,
                "venta_id": venta_id,
                "tipo": it["tipo"],
                "producto_id": it["producto_id"],
                "descripcion": it["descripcion"],
                "cantidad": it["cantidad"],
                "precio_unitario": it["precio_unitario"],
                "subtotal": it["subtotal"],
                "precio_lista": it["precio_lista"],
                "precio_cobrado": it["precio_cobrado"],
                "descuento_pct": it["descuento_pct"],
                "motivo_descuento": it["motivo_descuento"]
            })
            item_id = res_it.scalar_one()

            # Descontar stock y registrar movimiento en kardex SOLO para productos físicos
            if it["tipo"] == "producto":
                pid = it["producto_id"]
                await session.execute(text("""
                    UPDATE platform.productos 
                    SET stock = stock - :qty, updated_at = now()
                    WHERE id = :pid AND gimnasio_id = :gym_id
                """), {"qty": it["cantidad"], "pid": pid, "gym_id": gym_id})

                await session.execute(text("""
                    INSERT INTO platform.stock_movimientos (
                        gimnasio_id, producto_id, tipo, cantidad, motivo, registrado_por, created_at
                    ) VALUES (
                        :gym_id, :pid, 'venta', :neg_qty, :motivo, :staff_id, now()
                    )
                """), {
                    "gym_id": gym_id,
                    "pid": pid,
                    "neg_qty": -it["cantidad"],
                    "motivo": f"Venta POS {venta_id}",
                    "staff_id": staff_id
                })

            items_response.append(VentaItemResponseDto(
                id=item_id,
                tipo=it["tipo"],
                producto_id=it["producto_id"],
                descripcion=it["descripcion"],
                cantidad=it["cantidad"],
                precio_unitario=it["precio_unitario"],
                subtotal=it["subtotal"],
                precio_lista=it["precio_lista"],
                precio_cobrado=it["precio_cobrado"],
                descuento_pct=it["descuento_pct"],
                motivo_descuento=it["motivo_descuento"]
            ))

        factura = await cls._factura_del_cobro(
            session, gym_id, staff_id, staff_nombre, data.factura, clean_key, venta_id=venta_id
        )

        return VentaResponseDto(
            factura=factura,
            id=venta_id,
            turno_id=turno_id,
            deportista_id=data.deportista_id,
            total=total_calculado,
            metodo=data.metodo.strip(),
            tipo_medio=data.tipo_medio,
            medios=data.pagos,
            valor_recibido=data.valor_recibido,
            cambio_devuelto=cambio_devuelto,
            anulada=False,
            motivo_anulacion=None,
            idempotency_key=clean_key,
            items=items_response,
            created_at=created_at,
            idempotente_reintento=False
        )

    @classmethod
    async def anular_venta(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        venta_id: UUID,
        staff_id: UUID,
        staff_nombre: str,
        data: AnularVentaRequest,
        idempotency_key: Optional[str] = None,
    ) -> None:
        # 0. Idempotencia: el reintento de la misma anulación no devuelve el dinero dos veces.
        clave = _limpiar_clave(idempotency_key)
        if await cls._anulacion_repetida(session, gym_id, "ventas", venta_id, clave):
            return

        # 1. Exigir turno abierto del cajero que efectúa la devolución (RF-12: el efectivo sale del turno actual)
        turno_query = text("""
            SELECT id FROM platform.turnos_caja
            WHERE gimnasio_id = :gym_id AND staff_id = :staff_id AND estado = 'abierto'
              AND estacion_id IS NULL
            FOR UPDATE
        """)
        res_turno = await session.execute(turno_query, {"gym_id": gym_id, "staff_id": staff_id})
        turno_actual = res_turno.mappings().first()
        if not turno_actual:
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "Debe tener un turno de caja abierto para registrar la devolución de una venta"}
            ))
        turno_devolucion_id = turno_actual["id"]

        # 2. Bloqueo de la venta
        v_query = text("""
            SELECT id, turno_id, total, anulada
            FROM platform.ventas
            WHERE id = :venta_id AND gimnasio_id = :gym_id
            FOR UPDATE
        """)
        res_v = await session.execute(v_query, {"venta_id": venta_id, "gym_id": gym_id})
        venta = res_v.mappings().first()

        if not venta:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "VENTA_NO_ENCONTRADA", "mensaje": "Venta no encontrada"}
            )
        if venta["anulada"]:
            # Doble envío simultáneo: el primero ya la anuló con esta clave.
            if await cls._anulacion_repetida(session, gym_id, "ventas", venta_id, clave):
                return
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "VENTA_YA_ANULADA", "mensaje": "La venta ya se encuentra anulada"}
            )

        # 3. Obtener ítems de la venta
        items_query = text("""
            SELECT id, tipo, producto_id, cantidad, descripcion
            FROM platform.venta_items
            WHERE venta_id = :venta_id AND gimnasio_id = :gym_id
        """)
        res_items = await session.execute(items_query, {"venta_id": venta_id, "gym_id": gym_id})
        items = res_items.mappings().all()

        # 4. Reintegro de inventario SOLO para ítems con tipo == 'producto' (RF-12)
        items_prod = [it for it in items if it["tipo"] == "producto" and it["producto_id"] is not None]
        prod_ids_sorted = sorted(list({it["producto_id"] for it in items_prod}))

        if prod_ids_sorted:
            # Bloqueo pesimista ordenado de productos antes de reingresar stock
            await session.execute(text("""
                SELECT id FROM platform.productos
                WHERE gimnasio_id = :gym_id AND id = ANY(:ids)
                ORDER BY id
                FOR UPDATE
            """), {"gym_id": gym_id, "ids": prod_ids_sorted})

            for it in items_prod:
                pid = it["producto_id"]
                qty = it["cantidad"]
                await session.execute(text("""
                    UPDATE platform.productos 
                    SET stock = stock + :qty, updated_at = now()
                    WHERE id = :pid AND gimnasio_id = :gym_id
                """), {"qty": qty, "pid": pid, "gym_id": gym_id})

                await session.execute(text("""
                    INSERT INTO platform.stock_movimientos (
                        gimnasio_id, producto_id, tipo, cantidad, motivo, registrado_por, created_at
                    ) VALUES (
                        :gym_id, :pid, 'devolucion', :qty, :motivo, :staff_id, now()
                    )
                """), {
                    "gym_id": gym_id,
                    "pid": pid,
                    "qty": qty,
                    "motivo": f"Anulación Venta {venta_id}: {data.motivo.strip()}",
                    "staff_id": staff_id
                })

        # 5. Insertar registro contable en platform.devoluciones.
        # Un pago mixto devuelve a cada medio lo que se pagó con él: así el arqueo sigue cuadrando.
        medios = await cls._medios_del_cobro(session, venta_id=venta_id)
        reembolsos = medios or [{"monto": venta["total"], "tipo_medio": data.tipo_medio_reembolso}]
        for reembolso in reembolsos:
            await session.execute(text("""
                INSERT INTO platform.devoluciones (
                    gimnasio_id, venta_original_id, turno_venta_original_id, turno_devolucion_id,
                    monto, tipo_medio_reembolso, motivo, registrada_por, created_at
                ) VALUES (
                    :gym_id, :venta_id, :turno_orig_id, :turno_dev_id,
                    :monto, :tipo_medio_reembolso, :motivo, :staff_id, now()
                )
            """), {
                "gym_id": gym_id,
                "venta_id": venta_id,
                "turno_orig_id": venta["turno_id"],
                "turno_dev_id": turno_devolucion_id,
                "monto": reembolso["monto"],
                "tipo_medio_reembolso": reembolso["tipo_medio"],
                "motivo": data.motivo.strip(),
                "staff_id": staff_id
            })

        # 6. Marcar venta como anulada
        now_dt = now_local()
        await session.execute(text("""
            UPDATE platform.ventas
            SET anulada = true, motivo_anulacion = :motivo,
                anulada_por = :staff_id, anulada_en = :now_dt, idempotency_key_anulacion = :clave
            WHERE id = :venta_id
        """), {
            "venta_id": venta_id,
            "motivo": data.motivo.strip(),
            "staff_id": staff_id,
            "now_dt": now_dt,
            "clave": clave,
        })

        # 7. Auditoría inmutable con hash-chain
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=staff_nombre,
            accion="ANULAR_VENTA",
            entidad="ventas",
            entidad_id=str(venta_id),
            detalle={
                "total_reversado": float(venta["total"]),
                "turno_devolucion_id": str(turno_devolucion_id),
                "tipo_medio_reembolso": "mixto" if medios else data.tipo_medio_reembolso,
                "motivo": data.motivo.strip(),
                "productos_reintegrados": len(items_prod)
            }
        )

    @classmethod
    async def registrar_pago_membresia(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        staff_rol: str,
        staff_nombre: str,
        idempotency_key: str,
        data: RegistrarPagoMembresiaRequest,
        venta: bool = False,
    ) -> PagoMembresiaResponseDto:
        """
        Cobro de membresía ligado al turno.
        - Renovación (`venta=False`): suma los días al vencimiento con la regla C2.
        - Venta (`venta=True`): lo invoca membresías al vender un plan, en la misma transacción que crea la
          membresía. No suma días (la vigencia ya es inicio + duración) y queda con `es_venta = true`.
        """
        clean_key = idempotency_key.strip()

        # 1. Idempotencia HIT previa (en una venta el llamador ya la consultó con la fila bloqueada)
        existente = await cls._consultar_pago_membresia_existente_por_key(session, gym_id, clean_key)
        if existente:
            if venta:
                raise _clave_idempotencia_en_uso()
            return existente

        # 2. Exigir turno abierto
        turno_query = text("""
            SELECT id FROM platform.turnos_caja
            WHERE gimnasio_id = :gym_id AND staff_id = :staff_id AND estado = 'abierto'
              AND estacion_id IS NULL
            FOR UPDATE
        """)
        res_turno = await session.execute(turno_query, {"gym_id": gym_id, "staff_id": staff_id})
        turno = res_turno.mappings().first()
        if not turno:
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "Debe tener un turno de caja abierto para registrar pagos de membresía"}
            ))
        turno_id = turno["id"]

        # 3. Validación de destino: membresía individual o paquete grupal (GW-RF-52, Contrato 1.3)
        if not data.membresia_id and not data.paquete_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "DESTINO_PAGO_REQUERIDO", "mensaje": "Elige la membresía o el paquete que se va a pagar."}
            )
        if data.membresia_id and data.paquete_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "DESTINO_PAGO_AMBIGUO", "mensaje": "Elige solo una cosa para pagar: la membresía o el paquete."}
            )

        hoy = today_local()
        # Consultar días de gracia del tenant
        q_tenant_gracia = text("SELECT dias_gracia_mora FROM platform.tenant WHERE id = :gym_id")
        res_tg = await session.execute(q_tenant_gracia, {"gym_id": gym_id})
        dias_gracia_cfg = res_tg.scalar()
        # 0 es un valor válido (sin gracia): no usar `or`, que lo convertiría en 3.
        dias_gracia = dias_gracia_cfg if dias_gracia_cfg is not None else 3

        if data.membresia_id:
            # --- Caso A: Pago de Membresía Individual ---
            memb_query = text("""
                SELECT m.id, m.deportista_id, m.fecha_inicio, m.fecha_vencimiento, m.cancelada,
                       m.plan_precio_vendido, p.precio as plan_precio, p.duracion_dias as plan_duracion
                FROM platform.membresias m
                JOIN platform.planes p ON p.id = m.plan_id
                WHERE m.id = :membresia_id AND m.gimnasio_id = :gym_id
                FOR UPDATE
            """)
            res_memb = await session.execute(memb_query, {"membresia_id": data.membresia_id, "gym_id": gym_id})
            memb = res_memb.mappings().first()

            if not memb:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail={"codigo": "MEMBRESIA_NO_ENCONTRADA", "mensaje": "La membresía especificada no existe"}
                )
            if memb["cancelada"]:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={"codigo": "MEMBRESIA_CANCELADA", "mensaje": "No se pueden registrar pagos a una membresía cancelada"}
                )

            precio_lista = Decimal(str(memb["plan_precio_vendido"] or memb["plan_precio"] or data.monto))
            precio_evaluar = data.precio_cobrado if data.precio_cobrado is not None else data.monto
            precio_cobrado_final, desc_pct, mot_desc = await cls._validar_y_calcular_descuento(
                session=session,
                gym_id=gym_id,
                staff_rol=staff_rol,
                precio_lista=precio_lista,
                precio_cobrado=precio_evaluar,
                motivo_descuento=data.motivo_descuento
            )
            monto_a_cobrar = precio_cobrado_final if data.precio_cobrado is not None else data.monto

            venc_actual: date = memb["fecha_vencimiento"]
            dias_sumar = data.dias_agregados if data.dias_agregados > 0 else (memb["plan_duracion"] or 30)

            tuvo_checkin_en_gracia = False
            if not venta and venc_actual < hoy:
                f_desde_gracia = venc_actual + timedelta(days=1)
                f_hasta_gracia = venc_actual + timedelta(days=dias_gracia)
                q_chk = text("""
                    SELECT EXISTS(
                        SELECT 1 FROM platform.checkins
                        WHERE gimnasio_id = :gym_id
                          AND deportista_id = :dep_id
                          AND tipo = 'ingreso'
                          AND resultado IN ('abrio', 'alerta_mora')
                          AND CAST(ts_utc AT TIME ZONE 'America/Bogota' AS date) BETWEEN :f_desde AND :f_hasta
                    )
                """)
                res_chk = await session.execute(q_chk, {
                    "gym_id": gym_id,
                    "dep_id": memb["deportista_id"],
                    "f_desde": f_desde_gracia,
                    "f_hasta": f_hasta_gracia
                })
                tuvo_checkin_en_gracia = bool(res_chk.scalar())

            if venta:
                nueva_fecha_venc = venc_actual
            else:
                _, nueva_fecha_venc = calcular_vencimiento_renovacion_c2(
                    venc_actual=venc_actual,
                    hoy=hoy,
                    dias_duracion=dias_sumar,
                    dias_gracia_mora=dias_gracia,
                    tuvo_checkin_en_gracia=tuvo_checkin_en_gracia
                )

                # Actualizar vencimiento en platform.membresias
                await session.execute(text("""
                    UPDATE platform.membresias
                    SET fecha_vencimiento = :nueva_fecha, updated_at = now()
                    WHERE id = :membresia_id
                """), {"nueva_fecha": nueva_fecha_venc, "membresia_id": data.membresia_id})

        else:
            # --- Caso B: Pago de Paquete Grupal (un solo pago cubre N membresías, GW-RF-52) ---
            q_paq = text("""
                SELECT pq.id, pq.plan_id, p.nombre as plan_nombre, p.precio as plan_precio, p.duracion_dias
                FROM platform.paquetes pq
                JOIN platform.planes p ON p.id = pq.plan_id
                WHERE pq.id = :paquete_id AND pq.gimnasio_id = :gym_id
            """)
            res_paq = await session.execute(q_paq, {"paquete_id": data.paquete_id, "gym_id": gym_id})
            paq = res_paq.mappings().first()
            if not paq:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail={"codigo": "PAQUETE_NO_ENCONTRADO", "mensaje": "El paquete de membresías especificado no existe"}
                )

            q_membs = text("""
                SELECT m.id, m.deportista_id, m.fecha_inicio, m.fecha_vencimiento, m.cancelada
                FROM platform.membresias m
                WHERE m.paquete_id = :paquete_id AND m.gimnasio_id = :gym_id
                ORDER BY m.id
                FOR UPDATE
            """)
            res_membs = await session.execute(q_membs, {"paquete_id": data.paquete_id, "gym_id": gym_id})
            membs = res_membs.mappings().all()
            if not membs:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail={"codigo": "MEMBRESIAS_PAQUETE_NO_ENCONTRADAS", "mensaje": "No se encontraron membresías asociadas a este paquete"}
                )

            precio_lista = Decimal(str(paq["plan_precio"]))
            precio_evaluar = data.precio_cobrado if data.precio_cobrado is not None else data.monto
            precio_cobrado_final, desc_pct, mot_desc = await cls._validar_y_calcular_descuento(
                session=session,
                gym_id=gym_id,
                staff_rol=staff_rol,
                precio_lista=precio_lista,
                precio_cobrado=precio_evaluar,
                motivo_descuento=data.motivo_descuento
            )
            monto_a_cobrar = precio_cobrado_final if data.precio_cobrado is not None else data.monto
            dias_sumar = data.dias_agregados if data.dias_agregados > 0 else paq["duracion_dias"]

            nueva_fecha_venc = None
            # Extender cada membresía del paquete con Regla C2 (una venta no extiende)
            for m in membs:
                v_act: date = m["fecha_vencimiento"]
                if venta:
                    nueva_fecha_venc = v_act
                    continue
                chk_gracia = False
                if v_act < hoy:
                    f_d = v_act + timedelta(days=1)
                    f_h = v_act + timedelta(days=dias_gracia)
                    q_chk = text("""
                        SELECT EXISTS(
                            SELECT 1 FROM platform.checkins
                            WHERE gimnasio_id = :gym_id
                              AND deportista_id = :dep_id
                              AND tipo = 'ingreso'
                              AND resultado IN ('abrio', 'alerta_mora')
                              AND CAST(ts_utc AT TIME ZONE 'America/Bogota' AS date) BETWEEN :f_desde AND :f_hasta
                        )
                    """)
                    res_c = await session.execute(q_chk, {
                        "gym_id": gym_id,
                        "dep_id": m["deportista_id"],
                        "f_desde": f_d,
                        "f_hasta": f_h
                    })
                    chk_gracia = bool(res_c.scalar())

                _, nv = calcular_vencimiento_renovacion_c2(
                    venc_actual=v_act,
                    hoy=hoy,
                    dias_duracion=dias_sumar,
                    dias_gracia_mora=dias_gracia,
                    tuvo_checkin_en_gracia=chk_gracia
                )
                await session.execute(text("""
                    UPDATE platform.membresias
                    SET fecha_vencimiento = :nv, updated_at = now()
                    WHERE id = :mid
                """), {"nv": nv, "mid": m["id"]})
                nueva_fecha_venc = nv

        # 5. Cálculo de cambio
        cambio_devuelto = None
        if data.tipo_medio == "mixto":
            cambio_devuelto = cls._validar_pago_mixto(data.pagos, monto_a_cobrar, data.valor_recibido)
        elif data.tipo_medio == "efectivo" and data.valor_recibido is not None:
            if data.valor_recibido < monto_a_cobrar:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail={"codigo": "PAGO_INSUFICIENTE", "mensaje": f"El valor recibido ({data.valor_recibido}) es menor al valor a pagar ({monto_a_cobrar})"}
                )
            cambio_devuelto = data.valor_recibido - monto_a_cobrar

        # 6. Inserción con Savepoint ante carreras simultáneas de idempotencia
        try:
            async with session.begin_nested():
                insert_pago = text("""
                    INSERT INTO platform.pagos_membresia (
                        gimnasio_id, turno_id, membresia_id, paquete_id, monto, metodo, tipo_medio,
                        dias_agregados, idempotency_key, registrado_por, created_at,
                        precio_lista, precio_cobrado, descuento_pct, motivo_descuento, es_venta
                    ) VALUES (
                        :gym_id, :turno_id, :membresia_id, :paquete_id, :monto, :metodo, :tipo_medio,
                        :dias_agregados, :idempotency_key, :registrado_por, now(),
                        :precio_lista, :precio_cobrado, :descuento_pct, :motivo_descuento, :es_venta
                    ) RETURNING id, created_at
                """)
                res_p = await session.execute(insert_pago, {
                    "gym_id": gym_id,
                    "turno_id": turno_id,
                    "membresia_id": data.membresia_id,
                    "paquete_id": data.paquete_id,
                    "monto": monto_a_cobrar,
                    "metodo": data.metodo.strip(),
                    "tipo_medio": data.tipo_medio,
                    # Se guardan los días que realmente sumó: el recálculo tras una anulación los repite.
                    "dias_agregados": dias_sumar,
                    "idempotency_key": clean_key,
                    "registrado_por": staff_id,
                    "precio_lista": precio_lista,
                    "precio_cobrado": precio_cobrado_final,
                    "descuento_pct": desc_pct,
                    "motivo_descuento": mot_desc,
                    "es_venta": venta,
                })
                row_p = res_p.mappings().one()
                pago_id = row_p["id"]
                created_at = row_p["created_at"]
        except IntegrityError:
            existente_carrera = await cls._consultar_pago_membresia_existente_por_key(session, gym_id, clean_key)
            if existente_carrera:
                if venta:
                    # La membresía de esta venta ya se insertó: hay que deshacer toda la transacción.
                    raise _clave_idempotencia_en_uso()
                return existente_carrera
            raise

        await cls._guardar_medios(session, gym_id, data.pagos, pago_membresia_id=pago_id)

        # QR de entrada (E-44): el pago cambia el vencimiento, así que el QR anterior queda reemplazado.
        await CredencialService.actualizar_por_membresias(
            session, gym_id, [data.membresia_id] if data.membresia_id else [m["id"] for m in membs]
        )

        factura = await cls._factura_del_cobro(
            session, gym_id, staff_id, staff_nombre, data.factura, clean_key, pago_membresia_id=pago_id
        )

        return PagoMembresiaResponseDto(
            factura=factura,
            id=pago_id,
            turno_id=turno_id,
            membresia_id=data.membresia_id,
            paquete_id=data.paquete_id,
            monto=monto_a_cobrar,
            metodo=data.metodo.strip(),
            tipo_medio=data.tipo_medio,
            dias_agregados=dias_sumar,
            nueva_fecha_vencimiento=nueva_fecha_venc,
            precio_lista=precio_lista,
            precio_cobrado=precio_cobrado_final,
            descuento_pct=desc_pct,
            motivo_descuento=mot_desc,
            valor_recibido=data.valor_recibido,
            cambio_devuelto=cambio_devuelto,
            anulado=False,
            motivo_anulacion=None,
            idempotency_key=clean_key,
            created_at=created_at,
            idempotente_reintento=False
        )

    @classmethod
    async def tuvo_checkin_en_gracia(
        cls, session: AsyncSession, gym_id: UUID, deportista_id: UUID, venc: date, dias_gracia: int
    ) -> bool:
        """Regla C2: ¿el deportista entró en algún día de gracia (venc+1 … venc+g)?"""
        res = await session.execute(
            text("""
                SELECT EXISTS(
                    SELECT 1 FROM platform.checkins
                    WHERE gimnasio_id = :gym_id
                      AND deportista_id = :dep_id
                      AND tipo = 'ingreso'
                      AND resultado IN ('abrio', 'alerta_mora')
                      AND CAST(ts_utc AT TIME ZONE 'America/Bogota' AS date) BETWEEN :f_desde AND :f_hasta
                )
            """),
            {
                "gym_id": gym_id,
                "dep_id": deportista_id,
                "f_desde": venc + timedelta(days=1),
                "f_hasta": venc + timedelta(days=dias_gracia),
            },
        )
        return bool(res.scalar())

    @classmethod
    async def _recalcular_vencimiento_membresia_desde_historial(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        membresia_id: UUID
    ) -> date:
        """
        Recalcula la fecha de vencimiento autoritativa desde el historial completo:
        1. Base: fecha_inicio + plan_duracion_dias_vendida (o duración del plan).
        2. Replay secuencial de eventos (congelamientos y pagos vigentes no anulados).
        3. Aplica Regla C2 para cada pago según los check-ins reales en ventana de gracia.
        """
        # 1. Obtener membresía y duración base
        q_m = text("""
            SELECT m.fecha_inicio, m.plan_duracion_dias_vendida, m.deportista_id, m.paquete_id, p.duracion_dias as plan_duracion
            FROM platform.membresias m
            JOIN platform.planes p ON p.id = m.plan_id
            WHERE m.id = :m_id AND m.gimnasio_id = :gym_id
        """)
        res_m = await session.execute(q_m, {"m_id": membresia_id, "gym_id": gym_id})
        m = res_m.mappings().first()
        if not m:
            return today_local()

        duracion_ini = m["plan_duracion_dias_vendida"] or m["plan_duracion"] or 30
        # Si la membresía se vendió con pago (es_venta) y ese pago está anulado, la venta no cuenta y la
        # membresía queda sin vigencia propia. Las migradas y las anteriores a la 021 no tienen pago de venta.
        q_venta = text("""
            SELECT count(*) AS total, count(*) FILTER (WHERE NOT anulado) AS vigentes
            FROM platform.pagos_membresia
            WHERE gimnasio_id = :gym_id AND es_venta = true
              AND (membresia_id = :m_id OR (paquete_id IS NOT NULL AND paquete_id = :paq_id))
        """)
        venta_row = (await session.execute(
            q_venta, {"gym_id": gym_id, "m_id": membresia_id, "paq_id": m["paquete_id"]}
        )).mappings().one()
        if venta_row["total"] > 0 and venta_row["vigentes"] == 0:
            duracion_ini = 0
        curr_venc: date = m["fecha_inicio"] + timedelta(days=duracion_ini)
        dep_id = m["deportista_id"]
        paq_id = m["paquete_id"]

        # 2. Configuración de gracia del tenant
        q_tg = text("SELECT dias_gracia_mora FROM platform.tenant WHERE id = :gym_id")
        res_tg = await session.execute(q_tg, {"gym_id": gym_id})
        dias_gracia_cfg = res_tg.scalar()
        # 0 es un valor válido (sin gracia): no usar `or`, que lo convertiría en 3.
        dias_gracia = dias_gracia_cfg if dias_gracia_cfg is not None else 3

        # 3. Pagos activos no anulados (excluye el pago recién anulado, incluye pagos de paquete)
        if paq_id is not None:
            q_pagos = text("""
                SELECT id, dias_agregados,
                       CAST(created_at AT TIME ZONE 'America/Bogota' AS date) as fecha_pago,
                       created_at
                FROM platform.pagos_membresia
                WHERE gimnasio_id = :gym_id 
                  AND (membresia_id = :m_id OR paquete_id = :paq_id)
                  AND anulado = false AND es_venta = false
                ORDER BY created_at ASC
            """)
            res_p = await session.execute(q_pagos, {"gym_id": gym_id, "m_id": membresia_id, "paq_id": paq_id})
        else:
            q_pagos = text("""
                SELECT id, dias_agregados,
                       CAST(created_at AT TIME ZONE 'America/Bogota' AS date) as fecha_pago,
                       created_at
                FROM platform.pagos_membresia
                WHERE gimnasio_id = :gym_id 
                  AND membresia_id = :m_id
                  AND anulado = false AND es_venta = false
                ORDER BY created_at ASC
            """)
            res_p = await session.execute(q_pagos, {"gym_id": gym_id, "m_id": membresia_id})
        pagos = res_p.mappings().all()

        # 4. Congelamientos cerrados ordenados cronológicamente
        q_cong = text("""
            SELECT id, fecha_inicio, fecha_fin, dias, created_at
            FROM platform.congelamientos
            WHERE gimnasio_id = :gym_id AND membresia_id = :m_id AND fecha_fin IS NOT NULL
            ORDER BY fecha_inicio ASC
        """)
        res_c = await session.execute(q_cong, {"gym_id": gym_id, "m_id": membresia_id})
        congelamientos = res_c.mappings().all()

        # 5. Mezclar eventos en orden cronológico
        eventos = []
        for p in pagos:
            eventos.append(("pago", p["fecha_pago"], p["created_at"], p))
        for c in congelamientos:
            eventos.append(("congelamiento", c["fecha_inicio"], c["created_at"], c))

        # Ordenar por fecha del evento y timestamp
        eventos.sort(key=lambda x: (x[1], x[2]))

        # 6. Replay secuencial de eventos
        for tipo, fecha_ev, _, data in eventos:
            if tipo == "congelamiento":
                # Si inició mientras la membresía aún estaba vigente
                if data["fecha_inicio"] <= curr_venc:
                    dias_ext = data["dias"] or 0
                    curr_venc = curr_venc + timedelta(days=dias_ext)
            elif tipo == "pago":
                p_fecha = data["fecha_pago"]
                dias_dur = data["dias_agregados"]
                tuvo_checkin = False
                if curr_venc < p_fecha:
                    f_desde_gracia = curr_venc + timedelta(days=1)
                    f_hasta_gracia = curr_venc + timedelta(days=dias_gracia)
                    q_chk = text("""
                        SELECT EXISTS(
                            SELECT 1 FROM platform.checkins
                            WHERE gimnasio_id = :gym_id
                              AND deportista_id = :dep_id
                              AND tipo = 'ingreso'
                              AND resultado IN ('abrio', 'alerta_mora')
                              AND CAST(ts_utc AT TIME ZONE 'America/Bogota' AS date) BETWEEN :f_desde AND :f_hasta
                        )
                    """)
                    res_chk = await session.execute(q_chk, {
                        "gym_id": gym_id,
                        "dep_id": dep_id,
                        "f_desde": f_desde_gracia,
                        "f_hasta": f_hasta_gracia
                    })
                    tuvo_checkin = bool(res_chk.scalar())

                _, curr_venc = calcular_vencimiento_renovacion_c2(
                    venc_actual=curr_venc,
                    hoy=p_fecha,
                    dias_duracion=dias_dur,
                    dias_gracia_mora=dias_gracia,
                    tuvo_checkin_en_gracia=tuvo_checkin
                )

        return curr_venc

    @classmethod
    async def anular_pago_membresia(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        pago_id: UUID,
        staff_id: UUID,
        staff_nombre: str,
        data: AnularPagoMembresiaRequest,
        idempotency_key: Optional[str] = None,
    ) -> None:
        clave = _limpiar_clave(idempotency_key)
        if await cls._anulacion_repetida(session, gym_id, "pagos_membresia", pago_id, clave):
            return

        # 1. Validar turno de caja abierto actual en el gimnasio (GW-RF-16 CA3)
        q_turno = text("""
            SELECT id FROM platform.turnos_caja
            WHERE gimnasio_id = :gym_id AND estado = 'abierto' AND estacion_id IS NULL
        """)
        res_t = await session.execute(q_turno, {"gym_id": gym_id})
        t_row = res_t.mappings().first()
        if not t_row:
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "Se requiere un turno de caja abierto actualmente para registrar el reverso contable de la anulación"}
            ))
        turno_actual_id = t_row["id"]

        # 2. Bloqueo pesimista del pago
        pago_query = text("""
            SELECT id, turno_id, membresia_id, paquete_id, monto, tipo_medio, dias_agregados, anulado
            FROM platform.pagos_membresia
            WHERE id = :pago_id AND gimnasio_id = :gym_id
            FOR UPDATE
        """)
        res_p = await session.execute(pago_query, {"pago_id": pago_id, "gym_id": gym_id})
        pago = res_p.mappings().first()

        if not pago:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "PAGO_NO_ENCONTRADO", "mensaje": "Pago de membresía no encontrado"}
            )
        if pago["anulado"]:
            if await cls._anulacion_repetida(session, gym_id, "pagos_membresia", pago_id, clave):
                return
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"codigo": "PAGO_YA_ANULADO", "mensaje": "El pago de membresía ya se encuentra anulado"}
            )

        # 3. Marcar pago como anulado
        now_dt = now_local()
        await session.execute(text("""
            UPDATE platform.pagos_membresia
            SET anulado = true, motivo_anulacion = :motivo,
                anulado_por = :staff_id, anulado_en = :now_dt, idempotency_key_anulacion = :clave
            WHERE id = :pago_id
        """), {
            "pago_id": pago_id,
            "motivo": data.motivo.strip(),
            "staff_id": staff_id,
            "now_dt": now_dt,
            "clave": clave,
        })

        # 4. Registrar reverso contable en platform.devoluciones ligado al turno actual (GW-RF-16 CA3)
        medios = await cls._medios_del_cobro(session, pago_membresia_id=pago_id)
        for reembolso in medios or [{"monto": pago["monto"], "tipo_medio": pago["tipo_medio"]}]:
            await session.execute(text("""
                INSERT INTO platform.devoluciones (
                    gimnasio_id, pago_membresia_id, turno_pago_original_id, turno_devolucion_id,
                    monto, tipo_medio_reembolso, motivo, registrada_por, created_at
                ) VALUES (
                    :gym_id, :pago_id, :turno_orig_id, :turno_dev_id,
                    :monto, :tipo_medio_reembolso, :motivo, :staff_id, now()
                )
            """), {
                "gym_id": gym_id,
                "pago_id": pago_id,
                "turno_orig_id": pago["turno_id"],
                "turno_dev_id": turno_actual_id,
                "monto": reembolso["monto"],
                "tipo_medio_reembolso": reembolso["tipo_medio"],
                "motivo": data.motivo.strip(),
                "staff_id": staff_id
            })

        # 5. Recalcular fecha de vencimiento desde el historial (GW-RF-16 CA1)
        membresias_a_recalcular: List[UUID] = []
        if pago["membresia_id"]:
            membresias_a_recalcular.append(pago["membresia_id"])
        elif pago.get("paquete_id"):
            q_paq_membs = text("SELECT id FROM platform.membresias WHERE paquete_id = :paq_id AND gimnasio_id = :gym_id")
            res_pm = await session.execute(q_paq_membs, {"paq_id": pago["paquete_id"], "gym_id": gym_id})
            membresias_a_recalcular.extend([r["id"] for r in res_pm.mappings().all()])

        for m_id in membresias_a_recalcular:
            nueva_venc = await cls._recalcular_vencimiento_membresia_desde_historial(session, gym_id, m_id)
            await session.execute(text("""
                UPDATE platform.membresias
                SET fecha_vencimiento = :recalculada, updated_at = now()
                WHERE id = :m_id
            """), {"recalculada": nueva_venc, "m_id": m_id})
        await CredencialService.actualizar_por_membresias(session, gym_id, membresias_a_recalcular)

        # 6. Auditoría append-only
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=staff_nombre,
            accion="ANULAR_PAGO_MEMBRESIA",
            entidad="pagos_membresia",
            entidad_id=str(pago_id),
            detalle={
                "membresia_id": str(pago["membresia_id"]) if pago["membresia_id"] else None,
                "paquete_id": str(pago["paquete_id"]) if pago.get("paquete_id") else None,
                "monto_anulado": float(pago["monto"]),
                "turno_reverso_id": str(turno_actual_id),
                "motivo": data.motivo.strip()
            }
        )

    # =========================================================================
    # 4. EGRESOS Y VALES DE CAJA (RF-14)
    # =========================================================================

    @classmethod
    async def registrar_egreso(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        staff_id: UUID,
        staff_nombre: str,
        data: RegistrarEgresoRequest,
        idempotency_key: Optional[str] = None,
    ) -> EgresoResponseDto:
        # 0. Idempotencia: el reintento devuelve el egreso ya registrado, aunque el turno se haya cerrado después.
        clave = _limpiar_clave(idempotency_key)
        if clave:
            existente = await cls._egreso_por_clave(session, gym_id, clave)
            if existente:
                return existente

        # 1. Exigir turno abierto
        turno_query = text("""
            SELECT id FROM platform.turnos_caja
            WHERE gimnasio_id = :gym_id AND staff_id = :staff_id AND estado = 'abierto'
              AND estacion_id IS NULL
            FOR UPDATE
        """)
        res_turno = await session.execute(turno_query, {"gym_id": gym_id, "staff_id": staff_id})
        turno = res_turno.mappings().first()
        if not turno:
            raise await cls._sin_turno_web(session, gym_id, HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"codigo": "NO_HAY_TURNO_ABIERTO", "mensaje": "Debe tener un turno de caja abierto para registrar egresos"}
            ))
        turno_id = turno["id"]

        # El bloqueo del turno ordena los envíos simultáneos: el segundo ve el egreso del primero.
        if clave:
            existente = await cls._egreso_por_clave(session, gym_id, clave)
            if existente:
                return existente

        # 2. Insertar egreso (RF-14: puede dejar la caja en saldo negativo sin bloquear)
        insert_query = text("""
            INSERT INTO platform.egresos_caja (
                gimnasio_id, turno_id, motivo, monto, registrado_por, created_at, idempotency_key
            ) VALUES (
                :gym_id, :turno_id, :motivo, :monto, :staff_id, now(), :clave
            ) RETURNING id, created_at
        """)
        try:
            async with session.begin_nested():
                res_eg = await session.execute(insert_query, {
                    "gym_id": gym_id,
                    "turno_id": turno_id,
                    "motivo": data.motivo.strip(),
                    "monto": data.monto,
                    "staff_id": staff_id,
                    "clave": clave,
                })
                row_eg = res_eg.mappings().one()
        except IntegrityError:
            existente = await cls._egreso_por_clave(session, gym_id, clave) if clave else None
            if existente:
                return existente
            raise _clave_idempotencia_en_uso("Este egreso ya se está registrando. Recarga para ver el resultado.")

        # 3. Auditoría append-only
        await AuditService.registrar(
            session=session,
            gimnasio_id=gym_id,
            actor_id=staff_id,
            actor_nombre=staff_nombre,
            accion="REGISTRAR_EGRESO_CAJA",
            entidad="egresos_caja",
            entidad_id=str(row_eg["id"]),
            detalle={"turno_id": str(turno_id), "monto": float(data.monto), "motivo": data.motivo.strip()}
        )

        return EgresoResponseDto(
            id=row_eg["id"],
            turno_id=turno_id,
            monto=data.monto,
            motivo=data.motivo.strip(),
            registrado_por_nombre=staff_nombre,
            created_at=row_eg["created_at"]
        )

    # =========================================================================
    # 5. HISTORIAL Y MOVIMIENTOS DEL TURNO (RF-13)
    # =========================================================================

    @classmethod
    async def obtener_movimientos_turno(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        turno_id: UUID
    ) -> HistorialMovimientosTurnoResponse:
        movimientos: List[MovimientoCajaItemDto] = []

        # 1. Ventas del turno
        v_res = await session.execute(text("""
            SELECT id, total, metodo, tipo_medio, anulada, created_at
            FROM platform.ventas
            WHERE turno_id = :turno_id AND gimnasio_id = :gym_id
        """), {"turno_id": turno_id, "gym_id": gym_id})
        for v in v_res.mappings():
            movimientos.append(MovimientoCajaItemDto(
                id=str(v["id"]),
                tipo_movimiento="venta",
                monto=v["total"],
                metodo=v["metodo"],
                tipo_medio=v["tipo_medio"],
                concepto=f"Venta POS ({await cls._describir_medios(session, v, venta_id=v['id'])})",
                anulado=v["anulada"],
                ts=v["created_at"]
            ))

        # 2. Pagos de membresía del turno
        p_res = await session.execute(text("""
            SELECT id, monto, metodo, tipo_medio, anulado, created_at
            FROM platform.pagos_membresia
            WHERE turno_id = :turno_id AND gimnasio_id = :gym_id
        """), {"turno_id": turno_id, "gym_id": gym_id})
        for p in p_res.mappings():
            movimientos.append(MovimientoCajaItemDto(
                id=str(p["id"]),
                tipo_movimiento="pago_membresia",
                monto=p["monto"],
                metodo=p["metodo"],
                tipo_medio=p["tipo_medio"],
                concepto=f"Pago Membresía ({await cls._describir_medios(session, p, pago_membresia_id=p['id'])})",
                anulado=p["anulado"],
                ts=p["created_at"]
            ))

        # 3. Egresos del turno
        e_res = await session.execute(text("""
            SELECT id, monto, motivo, created_at
            FROM platform.egresos_caja
            WHERE turno_id = :turno_id AND gimnasio_id = :gym_id
        """), {"turno_id": turno_id, "gym_id": gym_id})
        for e in e_res.mappings():
            movimientos.append(MovimientoCajaItemDto(
                id=str(e["id"]),
                tipo_movimiento="egreso",
                monto=e["monto"],
                metodo="efectivo",
                tipo_medio="efectivo",
                concepto=f"Egreso/Vale: {e['motivo']}",
                anulado=False,
                ts=e["created_at"]
            ))

        # 4. Devoluciones del turno
        d_res = await session.execute(text("""
            SELECT id, monto, tipo_medio_reembolso, motivo, created_at
            FROM platform.devoluciones
            WHERE turno_devolucion_id = :turno_id AND gimnasio_id = :gym_id
        """), {"turno_id": turno_id, "gym_id": gym_id})
        for d in d_res.mappings():
            tipo_reembolso = d.get("tipo_medio_reembolso", "efectivo")
            movimientos.append(MovimientoCajaItemDto(
                id=str(d["id"]),
                tipo_movimiento="devolucion",
                monto=d["monto"],
                metodo=tipo_reembolso,
                tipo_medio=tipo_reembolso,
                concepto=f"Reverso/Devolución ({tipo_reembolso}): {d['motivo']}",
                anulado=False,
                ts=d["created_at"]
            ))

        # 5. Reintegros: efectivo de gastos anulados que volvió a esta caja
        r_res = await session.execute(text("""
            SELECT r.id, r.monto, r.motivo, r.created_at, g.categoria, g.beneficiario_nombre
            FROM platform.reintegros_caja r JOIN platform.gastos g ON g.id = r.gasto_id
            WHERE r.turno_id = :turno_id AND r.gimnasio_id = :gym_id
        """), {"turno_id": turno_id, "gym_id": gym_id})
        for r in r_res.mappings():
            movimientos.append(MovimientoCajaItemDto(
                id=str(r["id"]),
                tipo_movimiento="reintegro",
                monto=r["monto"],
                metodo="efectivo",
                tipo_medio="efectivo",
                concepto=f"Gasto anulado ({r['categoria']}: {r['beneficiario_nombre']}): {r['motivo']}",
                anulado=False,
                ts=r["created_at"]
            ))

        # Ordenar cronológicamente descendente
        movimientos.sort(key=lambda m: m.ts, reverse=True)

        return HistorialMovimientosTurnoResponse(
            turno_id=turno_id,
            total_movimientos=len(movimientos),
            items=movimientos
        )

    # =========================================================================
    # 6. HELPERS INTERNOS DE CÁLCULO E IDEMPOTENCIA
    # =========================================================================

    @staticmethod
    async def _egreso_por_clave(session: AsyncSession, gym_id: UUID, clave: str) -> Optional[EgresoResponseDto]:
        fila = (
            await session.execute(
                text("""
                    SELECT e.id, e.turno_id, e.monto, e.motivo, e.created_at, s.nombre AS registrado_por_nombre
                    FROM platform.egresos_caja e
                    LEFT JOIN platform.staff s ON s.id = e.registrado_por
                    WHERE e.gimnasio_id = :gym_id AND e.idempotency_key = :clave
                """),
                {"gym_id": gym_id, "clave": clave},
            )
        ).mappings().first()
        return EgresoResponseDto(**dict(fila)) if fila else None

    @staticmethod
    async def _anulacion_repetida(
        session: AsyncSession,
        gym_id: UUID,
        tabla: Literal["ventas", "pagos_membresia"],
        registro_id: UUID,
        clave: Optional[str],
    ) -> bool:
        """True si esta clave ya anuló este mismo registro. Si anuló otro, la clave se reusó por error: 409."""
        if not clave:
            return False
        if tabla not in ("ventas", "pagos_membresia"):
            raise ValueError(tabla)
        anulado_id = (
            await session.execute(
                text(f"SELECT id FROM platform.{tabla} WHERE gimnasio_id = :gym_id AND idempotency_key_anulacion = :clave"),
                {"gym_id": gym_id, "clave": clave},
            )
        ).scalar()
        if anulado_id is None:
            return False
        if anulado_id != registro_id:
            raise _clave_idempotencia_en_uso(CLAVE_DE_OTRA_OPERACION)
        return True

    @classmethod
    async def _turno_por_clave(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        columna: Literal["idempotency_key_apertura", "idempotency_key_cierre"],
        clave: str,
        actor_id: UUID,
    ) -> Optional[TurnoResumenDto]:
        """Resumen del turno que ya se abrió o cerró con esta clave (reintento idempotente)."""
        columnas = {"idempotency_key_apertura", "idempotency_key_cierre"}
        if columna not in columnas:
            raise ValueError(columna)
        fila = (
            await session.execute(
                text(SELECT_TURNO_CON_NOMBRES + f" WHERE t.gimnasio_id = :gym_id AND t.{columna} = :clave"),
                {"gym_id": gym_id, "clave": clave},
            )
        ).mappings().first()
        if not fila:
            return None
        turno = dict(fila)
        turno["es_propio"] = turno["staff_id"] == actor_id
        if turno["cerrado_por"] is not None and turno["cerrado_por"] != turno["staff_id"]:
            turno["descuadre_atribuido_a_nombre"] = turno["staff_nombre"]
        return await cls._calcular_acumulados_turno(session, turno)

    @classmethod
    async def _cierre_repetido(
        cls, session: AsyncSession, gym_id: UUID, turno_id: UUID, clave: Optional[str], actor_id: UUID
    ) -> Optional[TurnoResumenDto]:
        """El mismo turno ya se cerró con esta clave. Si la clave cerró otro turno, es un error del cliente."""
        if not clave:
            return None
        existente = await cls._turno_por_clave(session, gym_id, "idempotency_key_cierre", clave, actor_id)
        if existente is None:
            return None
        if existente.id != turno_id:
            raise _clave_idempotencia_en_uso(CLAVE_DE_OTRA_OPERACION)
        return existente

    @staticmethod
    async def _calcular_acumulados_turno(session: AsyncSession, turno: dict) -> TurnoResumenDto:
        turno_id = turno["id"]

        # Ventas activas por tipo_medio
        v_query = text("""
            SELECT 
                COALESCE(SUM(total) FILTER (WHERE tipo_medio = 'efectivo'), 0) as v_efectivo,
                COALESCE(SUM(total) FILTER (WHERE tipo_medio = 'otro'), 0) as v_otro
            FROM platform.ventas
            WHERE turno_id = :turno_id AND anulada = false
        """)
        v_res = await session.execute(v_query, {"turno_id": turno_id})
        v_st = v_res.mappings().one()

        # Pagos membresía activos por tipo_medio
        p_query = text("""
            SELECT 
                COALESCE(SUM(monto) FILTER (WHERE tipo_medio = 'efectivo'), 0) as p_efectivo,
                COALESCE(SUM(monto) FILTER (WHERE tipo_medio = 'otro'), 0) as p_otro
            FROM platform.pagos_membresia
            WHERE turno_id = :turno_id AND anulado = false
        """)
        p_res = await session.execute(p_query, {"turno_id": turno_id})
        p_st = p_res.mappings().one()

        # Egresos en efectivo
        e_query = text("SELECT COALESCE(SUM(monto), 0) FROM platform.egresos_caja WHERE turno_id = :turno_id")
        e_res = await session.execute(e_query, {"turno_id": turno_id})
        egresos_total = Decimal(str(e_res.scalar() or 0))

        # Devoluciones en efectivo (únicamente las reembolsadas con tipo_medio_reembolso = 'efectivo')
        d_query = text("""
            SELECT COALESCE(SUM(monto) FILTER (WHERE tipo_medio_reembolso = 'efectivo'), 0)
            FROM platform.devoluciones
            WHERE turno_devolucion_id = :turno_id
        """)
        d_res = await session.execute(d_query, {"turno_id": turno_id})
        devoluciones_total = Decimal(str(d_res.scalar() or 0))

        # Reintegros: el efectivo de un gasto anulado que volvió a esta caja (B1, P-11).
        r_res = await session.execute(
            text("SELECT COALESCE(SUM(monto), 0) FROM platform.reintegros_caja WHERE turno_id = :turno_id"), {"turno_id": turno_id}
        )
        reintegros_total = Decimal(str(r_res.scalar() or 0))

        # Pagos mixtos: cada parte suma en su medio. Solo la parte en efectivo llega al efectivo esperado.
        m_query = text("""
            SELECT
                COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_medio = 'efectivo' AND v.id IS NOT NULL), 0) AS v_efectivo,
                COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_medio = 'otro' AND v.id IS NOT NULL), 0) AS v_otro,
                COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_medio = 'efectivo' AND p.id IS NOT NULL), 0) AS p_efectivo,
                COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_medio = 'otro' AND p.id IS NOT NULL), 0) AS p_otro
            FROM platform.cobro_medios m
            LEFT JOIN platform.ventas v
              ON v.id = m.venta_id AND v.turno_id = :turno_id AND v.anulada = false
            LEFT JOIN platform.pagos_membresia p
              ON p.id = m.pago_membresia_id AND p.turno_id = :turno_id AND p.anulado = false
        """)
        m_st = (await session.execute(m_query, {"turno_id": turno_id})).mappings().one()

        base = Decimal(str(turno["base_inicial"]))
        v_efectivo = Decimal(str(v_st["v_efectivo"])) + Decimal(str(m_st["v_efectivo"]))
        v_otro = Decimal(str(v_st["v_otro"])) + Decimal(str(m_st["v_otro"]))
        p_efectivo = Decimal(str(p_st["p_efectivo"])) + Decimal(str(m_st["p_efectivo"]))
        p_otro = Decimal(str(p_st["p_otro"])) + Decimal(str(m_st["p_otro"]))

        total_esperado = base + v_efectivo + p_efectivo - egresos_total - devoluciones_total + reintegros_total

        return TurnoResumenDto(
            id=turno["id"],
            gimnasio_id=turno["gimnasio_id"],
            staff_id=turno["staff_id"],
            staff_nombre=turno.get("staff_nombre"),
            base_inicial=base,
            abierto_en=turno["abierto_en"],
            cerrado_en=turno["cerrado_en"],
            estado=turno["estado"],
            ventas_efectivo=v_efectivo,
            ventas_otro=v_otro,
            pagos_membresia_efectivo=p_efectivo,
            pagos_membresia_otro=p_otro,
            egresos_efectivo=egresos_total,
            devoluciones_efectivo=devoluciones_total,
            reintegros_efectivo=reintegros_total,
            total_esperado_efectivo=total_esperado,
            efectivo_contado=Decimal(str(turno["efectivo_contado"])) if turno.get("efectivo_contado") is not None else None,
            diferencia=Decimal(str(turno["diferencia"])) if turno.get("diferencia") is not None else None,
            cierre_forzado=bool(turno.get("cierre_forzado", False)),
            es_propio=turno.get("es_propio", True),
            abierto_por_nombre=turno.get("abierto_por_nombre") or turno.get("staff_nombre"),
            cerrado_por_nombre=turno.get("cerrado_por_nombre"),
            descuadre_atribuido_a_nombre=turno.get("descuadre_atribuido_a_nombre"),
            estacion_id=turno.get("estacion_id"),
            estacion_nombre=turno.get("estacion_nombre"),
        )

    @staticmethod
    def _validar_pago_mixto(
        pagos: Optional[List[MedioPagoDto]],
        total: Decimal,
        valor_recibido: Optional[Decimal],
    ) -> Optional[Decimal]:
        """El reparto debe sumar el total exacto. Devuelve el cambio, que solo sale de la parte en efectivo."""
        medios = pagos or []
        suma = sum((m.monto for m in medios), Decimal("0"))
        if suma != Decimal(str(total)):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "codigo": "MEDIOS_NO_SUMAN_TOTAL",
                    "mensaje": f"Los medios de pago suman {suma} y el total a cobrar es {total}.",
                },
            )
        en_efectivo = sum((m.monto for m in medios if m.tipo_medio == "efectivo"), Decimal("0"))
        if valor_recibido is None or en_efectivo == 0:
            return None
        if valor_recibido < en_efectivo:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "codigo": "PAGO_INSUFICIENTE",
                    "mensaje": f"El efectivo recibido ({valor_recibido}) es menor a la parte en efectivo ({en_efectivo}).",
                },
            )
        return valor_recibido - en_efectivo

    @staticmethod
    async def _guardar_medios(
        session: AsyncSession,
        gym_id: UUID,
        pagos: Optional[List[MedioPagoDto]],
        venta_id: Optional[UUID] = None,
        pago_membresia_id: Optional[UUID] = None,
    ) -> None:
        for medio in pagos or []:
            await session.execute(
                text("""
                    INSERT INTO platform.cobro_medios (gimnasio_id, venta_id, pago_membresia_id, metodo, tipo_medio, monto)
                    VALUES (:gym_id, :venta_id, :pago_id, :metodo, :tipo_medio, :monto)
                """),
                {
                    "gym_id": gym_id,
                    "venta_id": venta_id,
                    "pago_id": pago_membresia_id,
                    "metodo": medio.metodo.strip(),
                    "tipo_medio": medio.tipo_medio,
                    "monto": medio.monto,
                },
            )

    @staticmethod
    async def _medios_del_cobro(
        session: AsyncSession,
        venta_id: Optional[UUID] = None,
        pago_membresia_id: Optional[UUID] = None,
    ) -> List[dict]:
        if venta_id is not None:
            filtro, valor = "venta_id = :id", venta_id
        else:
            filtro, valor = "pago_membresia_id = :id", pago_membresia_id
        res = await session.execute(
            text(f"SELECT metodo, tipo_medio, monto FROM platform.cobro_medios WHERE {filtro} ORDER BY tipo_medio, monto DESC"),
            {"id": valor},
        )
        return [dict(fila) for fila in res.mappings().all()]

    @classmethod
    async def _describir_medios(cls, session: AsyncSession, fila, **destino) -> str:
        if fila["tipo_medio"] != "mixto":
            return fila["metodo"]
        medios = await cls._medios_del_cobro(session, **destino)
        return " + ".join(f"{m['metodo']} ${int(m['monto']):,}".replace(",", ".") for m in medios)

    @classmethod
    async def _consultar_venta_existente_por_idempotency_key(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        idempotency_key: str
    ) -> Optional[VentaResponseDto]:
        v_query = text("""
            SELECT id, turno_id, deportista_id, total, metodo, tipo_medio,
                   valor_recibido, anulada, motivo_anulacion, idempotency_key, created_at
            FROM platform.ventas
            WHERE gimnasio_id = :gym_id AND idempotency_key = :key
        """)
        res_v = await session.execute(v_query, {"gym_id": gym_id, "key": idempotency_key})
        v = res_v.mappings().first()
        if not v:
            return None

        # Consultar ítems de la venta previa
        it_query = text("""
            SELECT id, tipo, producto_id, descripcion, cantidad, precio_unitario, subtotal,
                   precio_lista, precio_cobrado, descuento_pct, motivo_descuento
            FROM platform.venta_items
            WHERE venta_id = :venta_id AND gimnasio_id = :gym_id
        """)
        res_it = await session.execute(it_query, {"venta_id": v["id"], "gym_id": gym_id})
        items_dto = [
            VentaItemResponseDto(
                id=r["id"],
                tipo=r["tipo"],
                producto_id=r["producto_id"],
                descripcion=r["descripcion"],
                cantidad=r["cantidad"],
                precio_unitario=Decimal(str(r["precio_unitario"])),
                subtotal=Decimal(str(r["subtotal"])),
                precio_lista=Decimal(str(r["precio_lista"])) if r["precio_lista"] is not None else None,
                precio_cobrado=Decimal(str(r["precio_cobrado"])) if r["precio_cobrado"] is not None else None,
                descuento_pct=Decimal(str(r["descuento_pct"])) if r["descuento_pct"] is not None else None,
                motivo_descuento=r["motivo_descuento"]
            ) for r in res_it.mappings()
        ]

        cambio = None
        if v["tipo_medio"] == "efectivo" and v["valor_recibido"] is not None:
            cambio = Decimal(str(v["valor_recibido"])) - Decimal(str(v["total"]))

        factura_previa = await FacturacionService.resumen_de_cobro(session, gym_id, venta_id=v["id"])
        return VentaResponseDto(
            factura=factura_previa,
            id=v["id"],
            turno_id=v["turno_id"],
            deportista_id=v["deportista_id"],
            total=Decimal(str(v["total"])),
            metodo=v["metodo"],
            tipo_medio=v["tipo_medio"],
            valor_recibido=Decimal(str(v["valor_recibido"])) if v["valor_recibido"] is not None else None,
            cambio_devuelto=cambio,
            anulada=v["anulada"],
            motivo_anulacion=v["motivo_anulacion"],
            idempotency_key=v["idempotency_key"],
            items=items_dto,
            created_at=v["created_at"],
            idempotente_reintento=True
        )

    @classmethod
    async def _consultar_pago_membresia_existente_por_key(
        cls,
        session: AsyncSession,
        gym_id: UUID,
        idempotency_key: str
    ) -> Optional[PagoMembresiaResponseDto]:
        p_query = text("""
            SELECT p.id, p.turno_id, p.membresia_id, p.paquete_id, p.monto, p.metodo, p.tipo_medio,
                   p.dias_agregados, p.anulado, p.motivo_anulacion, p.idempotency_key, p.created_at,
                   p.precio_lista, p.precio_cobrado, p.descuento_pct, p.motivo_descuento,
                   m.fecha_vencimiento
            FROM platform.pagos_membresia p
            LEFT JOIN platform.membresias m ON m.id = p.membresia_id
            WHERE p.gimnasio_id = :gym_id AND p.idempotency_key = :key
        """)
        res_p = await session.execute(p_query, {"gym_id": gym_id, "key": idempotency_key})
        p = res_p.mappings().first()
        if not p:
            return None

        factura_previa = await FacturacionService.resumen_de_cobro(session, gym_id, pago_membresia_id=p["id"])
        return PagoMembresiaResponseDto(
            factura=factura_previa,
            id=p["id"],
            turno_id=p["turno_id"],
            membresia_id=p["membresia_id"],
            paquete_id=p["paquete_id"],
            monto=Decimal(str(p["monto"])),
            metodo=p["metodo"],
            tipo_medio=p["tipo_medio"],
            dias_agregados=p["dias_agregados"],
            nueva_fecha_vencimiento=p["fecha_vencimiento"],
            precio_lista=Decimal(str(p["precio_lista"])) if p["precio_lista"] is not None else None,
            precio_cobrado=Decimal(str(p["precio_cobrado"])) if p["precio_cobrado"] is not None else None,
            descuento_pct=Decimal(str(p["descuento_pct"])) if p["descuento_pct"] is not None else None,
            motivo_descuento=p["motivo_descuento"],
            valor_recibido=None,
            cambio_devuelto=None,
            anulado=p["anulado"],
            motivo_anulacion=p["motivo_anulacion"],
            idempotency_key=p["idempotency_key"],
            created_at=p["created_at"],
            idempotente_reintento=True
        )
