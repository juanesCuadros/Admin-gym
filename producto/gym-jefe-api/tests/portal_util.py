"""Ayudas para las pruebas del portal del deportista y de la app móvil (línea móvil, m*)."""
import secrets
from dataclasses import dataclass
from typing import Optional
from uuid import UUID, uuid4

from httpx import AsyncClient
from sqlalchemy import text

from app.core.database import async_session_maker
from app.core.security import hash_password, hash_token
from tests.conftest import Gimnasio

API = "/api/v1"
PASSWORD_SOCIO = "Clave-Socio-123!"


@dataclass
class Socio:
    id: UUID
    gym: Gimnasio
    correo: str
    password: Optional[str]
    cuenta_id: Optional[UUID] = None


def correo_nuevo(prefijo: str = "socio") -> str:
    return f"{prefijo}-{uuid4().hex[:10]}@m-gymos.com"


async def crear_socio(
    gym: Gimnasio,
    *,
    correo: Optional[str] = None,
    con_cuenta: bool = True,
    password: str = PASSWORD_SOCIO,
    nombre: str = "Socio Prueba",
) -> Socio:
    """Ficha activa del deportista y, si `con_cuenta`, su cuenta de la app con contraseña."""
    dep_id = uuid4()
    correo = correo or correo_nuevo()
    cuenta_id = None
    async with async_session_maker() as s:
        await s.execute(text("SELECT set_config('app.gimnasio_id', :g, true)"), {"g": str(gym.id)})
        await s.execute(
            text("""
                INSERT INTO platform.deportistas (id, gimnasio_id, documento, nombre, correo)
                VALUES (:id, :g, :doc, :nombre, :correo)
            """),
            {"id": dep_id, "g": gym.id, "doc": str(secrets.randbelow(10**9)), "nombre": nombre, "correo": correo},
        )
        if con_cuenta:
            cuenta_id = uuid4()
            await s.execute(
                text("""
                    INSERT INTO platform.cuentas_app (id, gimnasio_id, deportista_id, correo, hash_password, activa)
                    VALUES (:id, :g, :d, :correo, :h, true)
                """),
                {"id": cuenta_id, "g": gym.id, "d": dep_id, "correo": correo, "h": hash_password(password)},
            )
        await s.commit()
    return Socio(id=dep_id, gym=gym, correo=correo, password=password if con_cuenta else None, cuenta_id=cuenta_id)


async def poner_pin(socio: Socio, pin: str = "246810") -> str:
    """Deja un PIN pendiente conocido, igual al que `iniciar_acceso` habría enviado por correo."""
    codigo = f"{hash_token(f'pin:{socio.gym.id}:{socio.id}:{pin}')}:0:{secrets.token_hex(6)}"
    async with async_session_maker() as s:
        await s.execute(text("SELECT set_config('app.gimnasio_id', :g, true)"), {"g": str(socio.gym.id)})
        await s.execute(
            text("""
                INSERT INTO platform.invitaciones_app (gimnasio_id, deportista_id, codigo_hash, estado, expira_en)
                VALUES (:g, :d, :c, 'pendiente', now() + interval '15 minutes')
            """),
            {"g": socio.gym.id, "d": socio.id, "c": codigo},
        )
        await s.commit()
    return pin


async def entrar(cliente: AsyncClient, socio: Socio) -> dict:
    """Login de la app (sin subdominio). Devuelve el JSON de la respuesta."""
    r = await cliente.post(f"{API}/portal/auth/login", json={"correo": socio.correo, "password": socio.password})
    assert r.status_code == 200, r.text
    return r.json()


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def cod(r) -> Optional[str]:
    """Código de error, venga en `detail` (HTTPException) o en `error` (manejador global)."""
    j = r.json()
    if isinstance(j.get("detail"), dict):
        return j["detail"].get("codigo")
    if isinstance(j.get("error"), dict):
        return j["error"].get("codigo")
    return j.get("codigo")
