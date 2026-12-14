"""
Mi rutina (decisión 8 de Juan): el socio ve, solo para leer, las rutinas activas que le asignó el personal desde la
web (`rutinas_asignadas`, copia congelada de la plantilla). Registrar entrenamientos queda para después.
"""
from datetime import datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import AuthenticatedDeportista


class EjercicioRutinaDto(BaseModel):
    id: UUID
    nombre: str
    instrucciones: Optional[str] = None
    grupo_muscular: Optional[str] = None
    equipo: Optional[str] = None
    archivo_url: Optional[str] = None


class ItemRutinaDto(BaseModel):
    orden: int
    series: Optional[int] = None
    reps: Optional[str] = None
    peso_sugerido: Optional[str] = None
    descanso_seg: Optional[int] = None
    ejercicio: EjercicioRutinaDto


class RutinaPortalDto(BaseModel):
    id: UUID
    nombre: str
    asignada_en: datetime
    entrenador_nombre: Optional[str] = None
    items: List[ItemRutinaDto]


class RutinasPortalResponse(BaseModel):
    rutinas: List[RutinaPortalDto]


async def obtener(session: AsyncSession, dep: AuthenticatedDeportista) -> RutinasPortalResponse:
    """Solo las del socio del token y activas, la más reciente primero. Sin rutina: lista vacía."""
    res = await session.execute(
        text("""
            SELECT ra.id, ra.nombre, ra.asignada_en, s.nombre AS entrenador_nombre
            FROM platform.rutinas_asignadas ra
            LEFT JOIN platform.staff s ON s.id = ra.entrenador_id
            WHERE ra.deportista_id = :d AND ra.gimnasio_id = :g AND ra.activa = true
            ORDER BY ra.asignada_en DESC
        """),
        {"d": dep.deportista_id, "g": dep.gimnasio_id},
    )
    rutinas = [dict(r) for r in res.mappings().all()]
    if not rutinas:
        return RutinasPortalResponse(rutinas=[])

    res = await session.execute(
        text("""
            SELECT i.rutina_asignada_id, i.orden, i.series, i.reps, i.peso_sugerido, i.descanso_seg,
                   e.id AS ejercicio_id, e.nombre_es, e.instrucciones, e.grupo_muscular, e.equipo, e.archivo_url
            FROM platform.rutina_asignada_items i
            JOIN platform.ejercicios e ON e.id = i.ejercicio_id
            WHERE i.rutina_asignada_id = ANY(:ids) AND i.gimnasio_id = :g
            ORDER BY i.orden, i.id
        """),
        {"ids": [r["id"] for r in rutinas], "g": dep.gimnasio_id},
    )
    por_rutina: dict = {r["id"]: [] for r in rutinas}
    for it in res.mappings().all():
        por_rutina[it["rutina_asignada_id"]].append(ItemRutinaDto(
            orden=it["orden"],
            series=it["series"],
            reps=it["reps"],
            peso_sugerido=it["peso_sugerido"],
            descanso_seg=it["descanso_seg"],
            ejercicio=EjercicioRutinaDto(
                id=it["ejercicio_id"],
                nombre=it["nombre_es"],
                instrucciones=it["instrucciones"],
                grupo_muscular=it["grupo_muscular"],
                equipo=it["equipo"],
                archivo_url=it["archivo_url"],
            ),
        ))
    return RutinasPortalResponse(rutinas=[
        RutinaPortalDto(
            id=r["id"], nombre=r["nombre"], asignada_en=r["asignada_en"],
            entrenador_nombre=r["entrenador_nombre"], items=por_rutina[r["id"]],
        )
        for r in rutinas
    ])
