"""
Cuadre mensual desde la estación (fase 3B, E-35): exige conexión y lee el mismo reporte de ingresos menos
gastos que ve la web (`GET /gastos/resultado`). La persona que lo pide debe seguir activa y tener permiso de
leer gastos; sin fila de permiso, no lo tiene (fail-closed). El Jefe siempre puede.
"""
from datetime import date
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.gastos.schemas import ReporteResultadoResponse
from app.modules.gastos.service import GastosService
from app.modules.sync.dependencias import EstacionAutenticada


def _error(codigo: str, mensaje: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"codigo": codigo, "mensaje": mensaje})


async def resultado(session: AsyncSession, estacion: EstacionAutenticada, desde: date, hasta: date, staff_id: UUID) -> ReporteResultadoResponse:
    res = await session.execute(
        text("SELECT id, rol, activo, deleted_at FROM platform.staff WHERE id = :s AND gimnasio_id = :g"),
        {"s": staff_id, "g": estacion.gimnasio_id},
    )
    staff = res.mappings().first()
    if not staff or not staff["activo"] or staff["deleted_at"] is not None:
        raise _error("STAFF_NO_AUTORIZADO", "Tu usuario no está activo en este gimnasio. Pídele ayuda al Jefe.")
    if staff["rol"] != "jefe":
        res = await session.execute(
            text("SELECT puede_leer FROM platform.permisos_rol WHERE gimnasio_id = :g AND rol = :r AND submodulo = 'gastos'"),
            {"g": estacion.gimnasio_id, "r": staff["rol"]},
        )
        if not res.scalar_one_or_none():
            raise _error("PERMISO_DENEGADO", "No tienes permiso para ver el cuadre del mes. Pídeselo al Jefe.")
    return await GastosService.reporte_resultado(session, estacion.gimnasio_id, desde, hasta)
