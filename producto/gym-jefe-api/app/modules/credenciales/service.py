"""
QR firmado de entrada (E-44): cuándo se emite y cuándo se reemplaza.

Regla única: el QR vigente de un socio lleva el vencimiento de su membresía más reciente sin cancelar
(la misma que usa la regla de acceso). Si ese vencimiento cambia (pago, renovación, anulación del pago,
congelamiento), se emite la serie siguiente y la anterior queda reemplazada. Si no cambió, no se hace nada:
llamar a `actualizar` de más no tiene efecto.

Se llama en la misma transacción del cobro (caja y estación) y, de respaldo, al abrir el QR en el portal:
así también lo tienen los socios de la carga inicial o con un congelamiento.

No se audita aparte: el cambio de la membresía ya queda en la auditoría, y la tabla es su propio historial
(serie, emitida_en y reemplazada_en nunca se borran).
"""
from dataclasses import dataclass
from datetime import date
from typing import Iterable, Optional
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class CredencialVigente:
    id: UUID
    deportista_id: UUID
    serie: int
    vence: date


class CredencialService:
    @staticmethod
    async def actualizar(session: AsyncSession, gym_id: UUID, deportista_id: UUID) -> Optional[CredencialVigente]:
        """Deja el QR del socio al día con su membresía. Devuelve el vigente, o None si nunca tuvo membresía."""
        # Bloquea al socio: dos cobros simultáneos no pueden emitir la misma serie.
        res = await session.execute(
            text("SELECT id FROM platform.deportistas WHERE id = :d AND gimnasio_id = :g FOR UPDATE"),
            {"d": deportista_id, "g": gym_id},
        )
        if res.first() is None:
            return None

        res = await session.execute(
            text("""
                SELECT id, fecha_vencimiento FROM platform.membresias
                WHERE gimnasio_id = :g AND deportista_id = :d AND cancelada = false
                ORDER BY fecha_vencimiento DESC, created_at DESC LIMIT 1
            """),
            {"g": gym_id, "d": deportista_id},
        )
        memb = res.mappings().first()

        res = await session.execute(
            text("""
                SELECT id, serie, vence FROM platform.credenciales_qr
                WHERE gimnasio_id = :g AND deportista_id = :d AND reemplazada_en IS NULL
            """),
            {"g": gym_id, "d": deportista_id},
        )
        vigente = res.mappings().first()

        if memb is None:
            # Sin membresía vigente no hay vencimiento que firmar. El QR anterior se deja como está:
            # la estación igual niega la entrada con su regla de acceso (sabe que se canceló).
            return CredencialVigente(vigente["id"], deportista_id, vigente["serie"], vigente["vence"]) if vigente else None
        if vigente and vigente["vence"] == memb["fecha_vencimiento"]:
            return CredencialVigente(vigente["id"], deportista_id, vigente["serie"], vigente["vence"])

        if vigente:
            await session.execute(
                text("UPDATE platform.credenciales_qr SET reemplazada_en = now() WHERE id = :id"), {"id": vigente["id"]}
            )
        res = await session.execute(
            text("""
                INSERT INTO platform.credenciales_qr (gimnasio_id, deportista_id, membresia_id, serie, vence)
                VALUES (:g, :d, :m,
                        COALESCE((SELECT max(serie) FROM platform.credenciales_qr WHERE gimnasio_id = :g AND deportista_id = :d), 0) + 1,
                        :v)
                RETURNING id, serie, vence
            """),
            {"g": gym_id, "d": deportista_id, "m": memb["id"], "v": memb["fecha_vencimiento"]},
        )
        nueva = res.mappings().one()
        return CredencialVigente(nueva["id"], deportista_id, nueva["serie"], nueva["vence"])

    @classmethod
    async def actualizar_por_membresias(cls, session: AsyncSession, gym_id: UUID, membresia_ids: Iterable[UUID]) -> None:
        """Igual que `actualizar`, para los socios de esas membresías (un paquete grupal tiene varias)."""
        ids = [str(m) for m in membresia_ids if m is not None]
        if not ids:
            return
        res = await session.execute(
            text("""
                SELECT DISTINCT deportista_id FROM platform.membresias
                WHERE gimnasio_id = :g AND id = ANY(CAST(:ids AS uuid[]))
                ORDER BY deportista_id
            """),
            {"g": gym_id, "ids": ids},
        )
        for (deportista_id,) in res.all():
            await cls.actualizar(session, gym_id, deportista_id)


def svg_del_qr(codigo: str) -> str:
    """QR en SVG. Margen de 4 módulos y corrección media: así lo lee bien un lector desde la pantalla de un celular."""
    import io

    import qrcode
    import qrcode.image.svg

    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=4)
    qr.add_data(codigo)
    qr.make(fit=True)
    buf = io.BytesIO()
    qr.make_image(image_factory=qrcode.image.svg.SvgPathImage).save(buf)
    return buf.getvalue().decode("utf-8")
