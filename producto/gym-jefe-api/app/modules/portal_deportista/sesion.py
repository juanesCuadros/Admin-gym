"""
Sesión larga del socio en la app (migración 110). Decisión de Juan (2-dic-2026): 30 días que se renuevan solos.

- El access token del portal dura PORTAL_TOKEN_HORAS (12 h). Con el refresh se pide otro sin la contraseña.
- Cada refresh dura SESION_DIAS desde que se emite y rota en cada uso: mientras el socio abra la app al menos una
  vez cada 30 días, no vuelve a escribir la contraseña.
- Reusar un refresh ya rotado revoca toda la familia (alguien tiene una copia) y queda en auditoría.
- Igual que `sesiones_staff` del Sistema Web.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditService
from app.core.contexto_gimnasio import fijar_gimnasio
from app.core.dependencies import gimnasio_suspendido_exception, verificar_suscripcion_operativa
from app.core.security import generate_secure_token, hash_token

logger = logging.getLogger(__name__)

SESION_DIAS = 30


def _sesion_invalida() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"codigo": "SESION_INVALIDA", "mensaje": "Tu sesión terminó. Vuelve a ingresar con tu contraseña."},
    )


async def emitir_refresh(
    session: AsyncSession,
    gym_id: UUID,
    cuenta_id: UUID,
    familia_id: Optional[UUID] = None,
) -> str:
    """Crea un refresh nuevo (familia nueva en el login). Devuelve el valor en claro; en la base queda el hash."""
    raw = generate_secure_token(48)
    await session.execute(
        text("""
            INSERT INTO platform.sesiones_deportista (gimnasio_id, cuenta_app_id, refresh_hash, familia_id, expira_en)
            VALUES (:g, :c, :h, :f, :exp)
        """),
        {
            "g": gym_id,
            "c": cuenta_id,
            "h": hash_token(raw),
            "f": familia_id or uuid4(),
            "exp": datetime.now(timezone.utc) + timedelta(days=SESION_DIAS),
        },
    )
    return raw


async def _revocar_familia_y_confirmar(
    session: AsyncSession, gym_id: UUID, familia_id: UUID, actor_nombre: str, motivo: str
) -> None:
    """Revoca la familia y confirma antes de responder 401 (el request hará rollback por la excepción)."""
    await fijar_gimnasio(session, gym_id)
    await session.execute(
        text("UPDATE platform.sesiones_deportista SET revocado_en = now() WHERE familia_id = :f AND revocado_en IS NULL"),
        {"f": familia_id},
    )
    await AuditService.registrar(
        session=session,
        gimnasio_id=gym_id,
        actor_id=None,
        actor_nombre=actor_nombre,
        accion="REVOCAR_SESION_PORTAL",
        entidad="sesiones_deportista",
        entidad_id=str(familia_id),
        detalle={"motivo": motivo},
    )
    await session.commit()


async def _sesion_por_refresh(session: AsyncSession, refresh_token: str) -> Optional[dict]:
    refresh_hash = hash_token(refresh_token)
    res = await session.execute(
        text("SELECT platform.gimnasio_id_por_refresh_deportista(:h)"), {"h": refresh_hash}
    )
    gym_id = res.scalar()
    if gym_id is None:
        return None
    await fijar_gimnasio(session, gym_id)
    res = await session.execute(
        text("""
            SELECT sd.id, sd.gimnasio_id, sd.cuenta_app_id, sd.familia_id, sd.expira_en, sd.rotado_en, sd.revocado_en,
                   ca.activa AS cuenta_activa, ca.deportista_id,
                   d.activo AS deportista_activo, d.deleted_at, d.nombre,
                   t.activo AS tenant_activo
            FROM platform.sesiones_deportista sd
            JOIN platform.cuentas_app ca ON ca.id = sd.cuenta_app_id
            JOIN platform.deportistas d ON d.id = ca.deportista_id
            JOIN platform.tenant t ON t.id = sd.gimnasio_id
            WHERE sd.refresh_hash = :h
            FOR UPDATE OF sd
        """),
        {"h": refresh_hash},
    )
    row = res.mappings().first()
    return dict(row) if row else None


async def rotar(session: AsyncSession, refresh_token: str) -> tuple[dict, str]:
    """
    Valida el refresh y lo rota. Devuelve (fila de la sesión, refresh nuevo). Quien llama emite el access token.
    Errores: 401 SESION_INVALIDA (no existe, revocado o vencido), 401 SESION_REVOCADA (reuso de uno rotado),
    403 USUARIO_INACTIVO (cuenta o ficha desactivada) y el 403 de gimnasio suspendido.
    """
    row = await _sesion_por_refresh(session, refresh_token)
    if not row or row["revocado_en"] is not None:
        raise _sesion_invalida()

    if row["rotado_en"] is not None:
        await _revocar_familia_y_confirmar(
            session, row["gimnasio_id"], row["familia_id"], f"Deportista: {row['nombre']}", "refresh_reutilizado"
        )
        logger.warning("Refresh del portal reutilizado: familia %s revocada", row["familia_id"])
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "codigo": "SESION_REVOCADA",
                "mensaje": "Por seguridad cerramos tu sesión. Vuelve a ingresar con tu contraseña.",
            },
        )

    if row["expira_en"] <= datetime.now(timezone.utc):
        raise _sesion_invalida()
    if not row["cuenta_activa"] or not row["deportista_activo"] or row["deleted_at"] is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"codigo": "USUARIO_INACTIVO", "mensaje": "Tu cuenta de deportista se encuentra inactiva"},
        )
    if not row["tenant_activo"]:
        raise gimnasio_suspendido_exception("suspendido")
    await verificar_suscripcion_operativa(session, row["gimnasio_id"])

    await session.execute(
        text("UPDATE platform.sesiones_deportista SET rotado_en = now() WHERE id = :id"), {"id": row["id"]}
    )
    nuevo = await emitir_refresh(session, row["gimnasio_id"], row["cuenta_app_id"], row["familia_id"])
    return row, nuevo


async def cerrar(session: AsyncSession, refresh_token: str) -> None:
    """Cierra la sesión de este celular (revoca la familia). No revela si el refresh existía."""
    row = await _sesion_por_refresh(session, refresh_token)
    if not row:
        return
    await session.execute(
        text("UPDATE platform.sesiones_deportista SET revocado_en = now() WHERE familia_id = :f AND revocado_en IS NULL"),
        {"f": row["familia_id"]},
    )
