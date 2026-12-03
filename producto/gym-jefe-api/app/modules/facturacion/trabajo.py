"""
Reintento de los documentos DIAN que nadie transmitió o que fallaron por algo pasajero.

Cada `FACTUS_REINTENTO_CADA` segundos toma las facturas y notas crédito `pendiente` (o con la reserva
vencida) con menos de `FACTUS_MAX_INTENTOS` intentos y más de 2 minutos de creadas, gimnasio por
gimnasio. Con RLS forzado, la lista de gimnasios sale de una función SECURITY DEFINER que devuelve solo
ids (migración 091). La reserva por fila hace que dos procesos (o dos workers de uvicorn) no transmitan
lo mismo. Agotados los intentos, el documento se queda quieto con su motivo y aparece como alerta.
"""
import asyncio
import logging
from typing import List
from uuid import UUID

from sqlalchemy import text

from app.core.config import settings
from app.core.contexto_gimnasio import fijar_gimnasio
from app.core.database import async_session_maker
from app.modules.facturacion.service import FacturacionService

logger = logging.getLogger(__name__)


async def _ids(gym_id: UUID, tabla: str) -> List[UUID]:
    async with async_session_maker() as s:
        async with s.begin():
            await fijar_gimnasio(s, gym_id)
            res = await s.execute(
                text(f"""
                    SELECT id FROM platform.{tabla}
                    WHERE gimnasio_id = :g AND intentos < :max
                      AND created_at < now() - interval '2 minutes'
                      AND (estado = 'pendiente'
                           OR (estado = 'en_transmision' AND en_transmision_desde < now() - interval '2 minutes'))
                    ORDER BY created_at
                    LIMIT 50
                """),
                {"g": gym_id, "max": settings.FACTUS_MAX_INTENTOS},
            )
            return [r[0] for r in res.all()]


async def una_ronda() -> int:
    """Una pasada completa. Devuelve cuántos documentos intentó."""
    async with async_session_maker() as s:
        res = await s.execute(
            text("SELECT platform.gimnasios_con_documentos_dian_pendientes(:max)"),
            {"max": settings.FACTUS_MAX_INTENTOS},
        )
        gimnasios = [r[0] for r in res.all()]
    intentados = 0
    for gym_id in gimnasios:
        try:
            for fid in await _ids(gym_id, "facturas_electronicas"):
                await FacturacionService.transmitir_factura(gym_id, fid)
                intentados += 1
            for nid in await _ids(gym_id, "notas_credito_electronicas"):
                await FacturacionService.transmitir_nota(gym_id, nid)
                intentados += 1
        except Exception as exc:  # un gimnasio con problemas no frena a los demás
            logger.warning("Reintento DIAN del gimnasio %s interrumpido: %s", gym_id, type(exc).__name__)
    return intentados


async def bucle() -> None:
    await asyncio.sleep(120)
    while True:
        try:
            await una_ronda()
        except Exception as exc:
            logger.warning("Ronda de reintento DIAN fallida: %s", type(exc).__name__)
        await asyncio.sleep(settings.FACTUS_REINTENTO_CADA)
