"""
Ayudas de transmisión manual (web y estación), en sesiones propias.

La sesión de cada petición confirma DESPUÉS de enviar la respuesta (dependencia con yield de FastAPI).
Quien cobra recibe el 201 y llama enseguida a `transmitir`: por unos milisegundos la factura puede no
estar confirmada todavía. `transmitir_con_espera` la espera un momento antes de responder 404.
"""
import asyncio
from uuid import UUID

from sqlalchemy import text

from app.core.contexto_gimnasio import fijar_gimnasio
from app.core.database import async_session_maker
from app.modules.facturacion.schemas import FacturaResumenDto
from app.modules.facturacion.service import FacturacionService

ESPERAS = (0.15, 0.3, 0.6)


async def _existe(gym_id: UUID, factura_id: UUID) -> bool:
    async with async_session_maker() as s:
        async with s.begin():
            await fijar_gimnasio(s, gym_id)
            res = await s.execute(
                text("SELECT 1 FROM platform.facturas_electronicas WHERE id = :id AND gimnasio_id = :g"),
                {"id": factura_id, "g": gym_id},
            )
            return res.scalar() is not None


async def transmitir_con_espera(gym_id: UUID, factura_id: UUID) -> FacturaResumenDto:
    for espera in ESPERAS:
        if await _existe(gym_id, factura_id):
            break
        await asyncio.sleep(espera)
    return await FacturacionService.transmitir_factura(gym_id, factura_id)


async def reabrir_para_reintento(gym_id: UUID, doc_id: UUID, tabla: str = "facturas_electronicas") -> None:
    """Reintento manual: una rechazada vuelve a la cola y los intentos vuelven a cero (también si se agotaron)."""
    async with async_session_maker() as s:
        async with s.begin():
            await fijar_gimnasio(s, gym_id)
            await s.execute(
                text(f"""
                    UPDATE platform.{tabla}
                    SET estado = 'pendiente', intentos = 0
                    WHERE id = :id AND gimnasio_id = :g AND estado IN ('pendiente','rechazada')
                """),
                {"id": doc_id, "g": gym_id},
            )
