"""
Llaves de pago del gimnasio (decisión 8 de Juan, 02-dic-2026).

Los socios le pagan al GIMNASIO a una llave que él configura: Nequi, Daviplata, Bre-B u otra llave. Se muestra
al cobrar (caja web y estación), en el recibo y en el portal/app del socio. Nunca en la landing pública.
El cobro se registra con el medio que confirma el personal, como cualquier otro: aquí no hay enlace de pago.
"""
import hashlib
import re
from typing import List, Optional
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditService
from app.core.contexto_gimnasio import fijar_gimnasio
from app.modules.llaves_pago.schemas import GuardarLlaveRequest, LlavePagoDto, LlavesPortalDto
from app.modules.my_gym.service import MAX_BYTES_IMAGEN, MyGymService

_CELULAR = re.compile(r"3\d{9}")
_CORREO = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
_ALFANUMERICA = re.compile(r"@[A-Za-z0-9._-]{3,20}")
_NUMERICA = re.compile(r"\d{6,15}")

_COLUMNAS = """
    id, tipo, valor, titular, metodo, orden, activa,
    CASE WHEN qr IS NULL THEN NULL ELSE '/api/v1/pagos/llaves/' || id || '/qr?v=' || qr_version END AS qr_url
"""


def _error(codigo: str, mensaje: str, http: int = status.HTTP_422_UNPROCESSABLE_ENTITY) -> HTTPException:
    return HTTPException(status_code=http, detail={"codigo": codigo, "mensaje": mensaje})


def validar_valor(tipo: str, valor: str) -> str:
    v = valor.strip()
    if tipo in ("nequi", "daviplata"):
        v = re.sub(r"[\s-]", "", v)
        if not _CELULAR.fullmatch(v):
            raise _error("LLAVE_INVALIDA", "Escribe el celular de 10 dígitos que empieza por 3.")
    elif tipo == "breb":
        compacto = re.sub(r"[\s-]", "", v)
        if _CELULAR.fullmatch(compacto) or _NUMERICA.fullmatch(compacto):
            v = compacto
        elif not (_CORREO.fullmatch(v) or _ALFANUMERICA.fullmatch(v)):
            raise _error(
                "LLAVE_INVALIDA",
                "Una llave Bre-B es un celular, un número de documento, un correo o una llave que empieza por @.",
            )
    elif len(v) < 3:
        raise _error("LLAVE_INVALIDA", "Escribe la llave (mínimo 3 caracteres).")
    return v


class LlavesPagoService:
    @staticmethod
    async def listar(session: AsyncSession, gym_id: UUID, solo_activas: bool = False) -> List[LlavePagoDto]:
        filtro = "AND activa" if solo_activas else ""
        res = await session.execute(
            text(f"SELECT {_COLUMNAS} FROM platform.llaves_pago WHERE gimnasio_id = :g {filtro} ORDER BY orden, created_at"),
            {"g": gym_id},
        )
        return [LlavePagoDto(**dict(f)) for f in res.mappings().all()]

    @staticmethod
    async def _una(session: AsyncSession, gym_id: UUID, llave_id: UUID) -> LlavePagoDto:
        fila = (await session.execute(
            text(f"SELECT {_COLUMNAS} FROM platform.llaves_pago WHERE id = :id AND gimnasio_id = :g"),
            {"id": llave_id, "g": gym_id},
        )).mappings().first()
        if not fila:
            raise _error("LLAVE_NO_ENCONTRADA", "La llave no existe en este gimnasio.", status.HTTP_404_NOT_FOUND)
        return LlavePagoDto(**dict(fila))

    @staticmethod
    async def _validar_metodo(session: AsyncSession, gym_id: UUID, metodo: str) -> str:
        metodos = (await session.execute(text("SELECT metodos_pago FROM platform.tenant WHERE id = :g"), {"g": gym_id})).scalar() or []
        m = metodo.strip().lower()
        if m not in [str(x).strip().lower() for x in metodos]:
            raise _error(
                "METODO_NO_CONFIGURADO",
                f"'{metodo}' no está en los métodos de pago del gimnasio. Agrégalo primero en Métodos de pago.",
            )
        return m

    @classmethod
    async def guardar(
        cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, data: GuardarLlaveRequest,
        llave_id: Optional[UUID] = None,
    ) -> LlavePagoDto:
        valor = validar_valor(data.tipo, data.valor)
        metodo = await cls._validar_metodo(session, gym_id, data.metodo)
        params = {"g": gym_id, "tipo": data.tipo, "valor": valor, "titular": data.titular, "metodo": metodo,
                  "orden": data.orden, "activa": data.activa, "staff": staff_id}
        duplicada = (await session.execute(
            text("""
                SELECT id FROM platform.llaves_pago
                WHERE gimnasio_id = :g AND tipo = :tipo AND lower(valor) = lower(:valor) AND id IS DISTINCT FROM :id
            """),
            {**params, "id": llave_id},
        )).scalar()
        if duplicada:
            raise _error("LLAVE_REPETIDA", "Esa llave ya está registrada.", status.HTTP_409_CONFLICT)
        if llave_id is None:
            llave_id = (await session.execute(
                text("""
                    INSERT INTO platform.llaves_pago (gimnasio_id, tipo, valor, titular, metodo, orden, activa, creada_por)
                    VALUES (:g, :tipo, :valor, :titular, :metodo, :orden, :activa, :staff) RETURNING id
                """),
                params,
            )).scalar_one()
            accion = "CREAR_LLAVE_PAGO"
        else:
            await cls._una(session, gym_id, llave_id)
            await session.execute(
                text("""
                    UPDATE platform.llaves_pago
                    SET tipo = :tipo, valor = :valor, titular = :titular, metodo = :metodo, orden = :orden,
                        activa = :activa, updated_at = now()
                    WHERE id = :id AND gimnasio_id = :g
                """),
                {**params, "id": llave_id},
            )
            accion = "EDITAR_LLAVE_PAGO"
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion=accion,
            entidad="llaves_pago", entidad_id=str(llave_id),
            detalle={"tipo": data.tipo, "valor": valor, "titular": data.titular, "metodo": metodo, "activa": data.activa},
        )
        return await cls._una(session, gym_id, llave_id)

    @classmethod
    async def eliminar(cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, llave_id: UUID) -> None:
        llave = await cls._una(session, gym_id, llave_id)
        await session.execute(text("DELETE FROM platform.llaves_pago WHERE id = :id AND gimnasio_id = :g"), {"id": llave_id, "g": gym_id})
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion="ELIMINAR_LLAVE_PAGO",
            entidad="llaves_pago", entidad_id=str(llave_id), detalle={"tipo": llave.tipo, "valor": llave.valor},
        )

    @classmethod
    async def subir_qr(
        cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, llave_id: UUID, contenido: bytes
    ) -> LlavePagoDto:
        await cls._una(session, gym_id, llave_id)
        if len(contenido) > MAX_BYTES_IMAGEN:
            raise _error("IMAGEN_MUY_GRANDE", "La imagen no puede pesar más de 3 MB.", status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        media = MyGymService._tipo_de_imagen(contenido)
        if not media:
            raise _error("IMAGEN_NO_VALIDA", "Sube una imagen PNG, JPG o WEBP.")
        await session.execute(
            text("""
                UPDATE platform.llaves_pago SET qr = :qr, qr_media_type = :m, qr_version = :v, updated_at = now()
                WHERE id = :id AND gimnasio_id = :g
            """),
            {"qr": contenido, "m": media, "v": hashlib.sha256(contenido).hexdigest()[:12], "id": llave_id, "g": gym_id},
        )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion="SUBIR_QR_LLAVE_PAGO",
            entidad="llaves_pago", entidad_id=str(llave_id), detalle={"media_type": media, "bytes": len(contenido)},
        )
        return await cls._una(session, gym_id, llave_id)

    @classmethod
    async def quitar_qr(cls, session: AsyncSession, gym_id: UUID, staff_id: UUID, staff_nombre: str, llave_id: UUID) -> LlavePagoDto:
        await cls._una(session, gym_id, llave_id)
        await session.execute(
            text("UPDATE platform.llaves_pago SET qr = NULL, qr_media_type = NULL, qr_version = NULL, updated_at = now() WHERE id = :id"),
            {"id": llave_id},
        )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=staff_id, actor_nombre=staff_nombre, accion="QUITAR_QR_LLAVE_PAGO",
            entidad="llaves_pago", entidad_id=str(llave_id),
        )
        return await cls._una(session, gym_id, llave_id)

    @staticmethod
    async def qr_publico(session: AsyncSession, llave_id: UUID):
        gym_id = (await session.execute(text("SELECT platform.gimnasio_id_por_llave_pago(:id)"), {"id": llave_id})).scalar()
        if gym_id is None:
            raise _error("QR_NO_ENCONTRADO", "Esa llave no tiene QR.", status.HTTP_404_NOT_FOUND)
        await fijar_gimnasio(session, gym_id)
        fila = (await session.execute(
            text("SELECT qr, qr_media_type FROM platform.llaves_pago WHERE id = :id AND qr IS NOT NULL"), {"id": llave_id}
        )).mappings().first()
        if not fila:
            raise _error("QR_NO_ENCONTRADO", "Esa llave no tiene QR.", status.HTTP_404_NOT_FOUND)
        return bytes(fila["qr"]), fila["qr_media_type"]

    @classmethod
    async def para_portal(cls, session: AsyncSession, gym_id: UUID, gimnasio_nombre: str) -> LlavesPortalDto:
        return LlavesPortalDto(gimnasio_nombre=gimnasio_nombre, llaves=await cls.listar(session, gym_id, solo_activas=True))
