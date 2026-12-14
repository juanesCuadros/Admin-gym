"""
Alertas del socio en la app (decisión 7 de Juan, 2-dic-2026). Se calculan al pedirlas, no se guardan.

Salen del mismo estado que muestra el perfil (requisitos GW, "Estado del deportista"), con los parámetros de cada
gimnasio: `dias_umbral_por_vencer` (p) y `dias_gracia_mora` (g). No hay correo, WhatsApp ni push: la app las muestra
al abrirse. Las alertas del personal (agente web) son otras y no se exponen al portal.
"""
from datetime import date, datetime, timedelta
from typing import List, Literal, Optional
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import AuthenticatedDeportista


class AlertaSocioDto(BaseModel):
    codigo: Literal[
        "MEMBRESIA_POR_VENCER",
        "MEMBRESIA_EN_GRACIA",
        "MEMBRESIA_VENCIDA",
        "MEMBRESIA_CONGELADA",
        "MEMBRESIA_CANCELADA",
        "SIN_MEMBRESIA",
    ]
    nivel: Literal["info", "aviso", "urgente"]
    titulo: str
    mensaje: str
    fecha_referencia: Optional[date] = None
    dias: Optional[int] = None


class AlertasSocioResponse(BaseModel):
    estado: str
    alertas: List[AlertaSocioDto]


def _fecha(d: date) -> str:
    meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre",
             "noviembre", "diciembre"]
    return f"{d.day} de {meses[d.month - 1]}"


def _dias_txt(n: int) -> str:
    return "1 día" if n == 1 else f"{n} días"


async def calcular(session: AsyncSession, dep: AuthenticatedDeportista, perfil) -> AlertasSocioResponse:
    """`perfil` es el PerfilDeportistaResponse ya calculado (mismo estado que ve el socio en Inicio)."""
    estado = perfil.estado_general
    m = perfil.membresia_actual
    alertas: List[AlertaSocioDto] = []

    if estado == "sin_membresia" or m is None:
        alertas.append(AlertaSocioDto(
            codigo="SIN_MEMBRESIA", nivel="info", titulo="No tienes un plan activo",
            mensaje="Pregunta en recepción por los planes del gimnasio.",
        ))
    elif estado == "cancelado":
        alertas.append(AlertaSocioDto(
            codigo="MEMBRESIA_CANCELADA", nivel="urgente", titulo="Tu plan fue cancelado",
            mensaje="Pregunta en recepción si necesitas un plan nuevo.",
        ))
    elif estado == "congelado":
        res = await session.execute(
            text("""
                SELECT c.fecha_fin FROM platform.congelamientos c
                WHERE c.membresia_id = :m AND c.gimnasio_id = :g
                  AND c.fecha_inicio <= :hoy AND (c.fecha_fin IS NULL OR c.fecha_fin >= :hoy)
                ORDER BY c.fecha_inicio DESC LIMIT 1
            """),
            {"m": m.id, "g": dep.gimnasio_id, "hoy": datetime.now(ZoneInfo("America/Bogota")).date()},
        )
        fin = res.scalar()
        alertas.append(AlertaSocioDto(
            codigo="MEMBRESIA_CONGELADA", nivel="info", titulo="Tu plan está congelado",
            mensaje=(f"Tu plan está congelado hasta el {_fecha(fin)}." if fin
                     else "Tu plan está congelado. Mientras siga así no puedes entrar."),
            fecha_referencia=fin,
        ))
    elif estado == "vencido":
        alertas.append(AlertaSocioDto(
            codigo="MEMBRESIA_VENCIDA", nivel="urgente", titulo="Tu plan venció",
            mensaje=f"Tu plan {m.plan_nombre} venció el {_fecha(m.fecha_vencimiento)}. Renuévalo para volver a entrar.",
            fecha_referencia=m.fecha_vencimiento, dias=m.dias_restantes,
        ))
    elif estado == "en_gracia":
        res = await session.execute(
            text("SELECT dias_gracia_mora FROM platform.tenant WHERE id = :g"), {"g": dep.gimnasio_id}
        )
        gracia = res.scalar()
        limite = m.fecha_vencimiento + timedelta(days=gracia) if gracia is not None else None
        alertas.append(AlertaSocioDto(
            codigo="MEMBRESIA_EN_GRACIA", nivel="urgente", titulo="Tu plan ya venció",
            mensaje=(f"Tu plan {m.plan_nombre} venció el {_fecha(m.fecha_vencimiento)}. Puedes seguir entrando hasta "
                     f"el {_fecha(limite)}; renuévalo antes." if limite
                     else f"Tu plan {m.plan_nombre} venció el {_fecha(m.fecha_vencimiento)}. Renuévalo."),
            fecha_referencia=limite or m.fecha_vencimiento, dias=m.dias_restantes,
        ))
    elif estado == "por_vencer":
        n = m.dias_restantes
        alertas.append(AlertaSocioDto(
            codigo="MEMBRESIA_POR_VENCER", nivel="aviso",
            titulo="Tu plan vence hoy" if n == 0 else f"Tu plan vence en {_dias_txt(n)}",
            mensaje=f"Tu plan {m.plan_nombre} vence el {_fecha(m.fecha_vencimiento)}. Renuévalo a tiempo.",
            fecha_referencia=m.fecha_vencimiento, dias=n,
        ))

    return AlertasSocioResponse(estado=estado, alertas=alertas)
