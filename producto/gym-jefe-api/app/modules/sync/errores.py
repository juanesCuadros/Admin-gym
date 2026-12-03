"""
Registro de errores de las estaciones (fase 6). La estación sube, agrupados, los errores técnicos que anotó.
Se aceptan aunque el gimnasio esté bloqueado (sirven para soporte). Nunca se guarda un dato personal: el
servidor vuelve a limpiar correos, números largos y cadenas que pueden ser claves, igual que la estación.
"""
import re
from datetime import datetime
from typing import List
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.sync.dependencias import EstacionAutenticada

_CORREO = re.compile(r"\S+@\S+\.\S+")
_NUMERO = re.compile(r"\d[\d\s.\-]{4,}\d")
_CLAVE = re.compile(r"[A-Za-z0-9_\-+/=]{24,}")


def limpiar(texto: str, largo: int = 500) -> str:
    t = _CORREO.sub("[correo]", texto)
    t = _CLAVE.sub("[clave]", t)
    t = _NUMERO.sub(lambda m: "[número]" if sum(c.isdigit() for c in m.group()) >= 6 else m.group(), t)
    t = " ".join(t.split())
    return t[:largo]


class ErrorEstacion(BaseModel):
    origen: str = Field(..., min_length=1, max_length=40)
    codigo: str = Field(..., min_length=1, max_length=80)
    mensaje: str = Field("", max_length=1000)
    veces: int = Field(1, ge=1, le=100000)
    primera_vez: datetime
    ultima_vez: datetime


class SubirErroresRequest(BaseModel):
    version_app: str = Field(..., min_length=1, max_length=20)
    errores: List[ErrorEstacion] = Field(..., max_length=50)


class SubirErroresResponse(BaseModel):
    recibidos: int


class ErrorEstacionDto(BaseModel):
    version_app: str
    origen: str
    codigo: str
    mensaje: str
    veces: int
    primera_vez: datetime
    ultima_vez: datetime


async def subir(session: AsyncSession, estacion: EstacionAutenticada, data: SubirErroresRequest) -> SubirErroresResponse:
    for e in data.errores:
        await session.execute(
            text("""
                INSERT INTO platform.estacion_errores
                  (gimnasio_id, estacion_id, version_app, origen, codigo, mensaje, veces, primera_vez, ultima_vez)
                VALUES (:g, :e, :v, :o, :c, :m, :n, :p, :u)
                ON CONFLICT (estacion_id, version_app, origen, codigo, mensaje) DO UPDATE
                  SET veces = platform.estacion_errores.veces + EXCLUDED.veces,
                      primera_vez = LEAST(platform.estacion_errores.primera_vez, EXCLUDED.primera_vez),
                      ultima_vez = GREATEST(platform.estacion_errores.ultima_vez, EXCLUDED.ultima_vez),
                      recibido_en = now()
            """),
            {"g": estacion.gimnasio_id, "e": estacion.id, "v": limpiar(data.version_app, 20), "o": limpiar(e.origen, 40),
             "c": limpiar(e.codigo, 80), "m": limpiar(e.mensaje), "n": e.veces, "p": e.primera_vez, "u": e.ultima_vez},
        )
    return SubirErroresResponse(recibidos=len(data.errores))


async def listar(session: AsyncSession, gym_id: UUID, estacion_id: UUID, limite: int = 50) -> List[ErrorEstacionDto]:
    res = await session.execute(
        text("""
            SELECT version_app, origen, codigo, mensaje, veces, primera_vez, ultima_vez
            FROM platform.estacion_errores
            WHERE gimnasio_id = :g AND estacion_id = :e
            ORDER BY ultima_vez DESC LIMIT :n
        """),
        {"g": gym_id, "e": estacion_id, "n": limite},
    )
    return [ErrorEstacionDto(**dict(f)) for f in res.mappings().all()]
