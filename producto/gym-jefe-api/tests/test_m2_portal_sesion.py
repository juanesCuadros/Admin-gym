"""
Línea móvil · sesión de 30 días de la app (decisión 5 de Juan, migración 110).

El login y la creación de contraseña entregan un refresh. Con él la app pide un access token nuevo sin la
contraseña; cada uso lo rota y reusar uno viejo revoca la sesión entera.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from app.core.security import hash_token
from tests.conftest import Fabrica
from tests.portal_util import API, auth, cod, crear_socio, entrar, poner_pin


async def test_login_entrega_refresh_que_dura_30_dias(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    datos = await entrar(cliente, socio)
    assert datos["refresh_token"]
    async with fabrica.admin_engine.begin() as conn:
        expira = (await conn.execute(
            text("SELECT expira_en FROM platform.sesiones_deportista WHERE refresh_hash = :h"),
            {"h": hash_token(datos["refresh_token"])},
        )).scalar()
    dias = (expira - datetime.now(timezone.utc)).total_seconds() / 86400
    assert 29.9 < dias <= 30


async def test_crear_contrasena_tambien_entrega_refresh(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym, con_cuenta=False)
    pin = await poner_pin(socio)
    ok = await cliente.post(f"{API}/portal/auth/validar-pin", json={"correo": socio.correo, "pin": pin})
    r = await cliente.post(
        f"{API}/portal/auth/establecer-password",
        json={"setup_token": ok.json()["setup_token"], "password": "Nueva-Clave-9!", "password_confirmacion": "Nueva-Clave-9!"},
    )
    assert r.status_code == 200 and r.json()["refresh_token"]


async def test_refresh_rota_y_da_un_token_que_sirve(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]

    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert r.status_code == 200, r.text
    nuevo = r.json()
    assert nuevo["refresh_token"] != r1
    perfil = await cliente.get(f"{API}/portal/perfil", headers=auth(nuevo["access_token"]))
    assert perfil.status_code == 200 and perfil.json()["id"] == str(socio.id)

    # El nuevo también sirve (se renueva sola).
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": nuevo["refresh_token"]})
    assert r.status_code == 200


async def test_reusar_un_refresh_rotado_revoca_toda_la_sesion(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]
    r2 = (await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})).json()["refresh_token"]

    robo = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert robo.status_code == 401 and cod(robo) == "SESION_REVOCADA"
    # El legítimo también quedó revocado.
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r2})
    assert r.status_code == 401 and cod(r) == "SESION_INVALIDA"
    async with fabrica.admin_engine.begin() as conn:
        n = (await conn.execute(
            text("SELECT count(*) FROM platform.auditoria_gym WHERE gimnasio_id = :g AND accion = 'REVOCAR_SESION_PORTAL'"),
            {"g": gym.id},
        )).scalar()
    assert n == 1


async def test_refresh_vencido_o_inventado(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(
            text("UPDATE platform.sesiones_deportista SET expira_en = :e WHERE refresh_hash = :h"),
            {"e": datetime.now(timezone.utc) - timedelta(minutes=1), "h": hash_token(r1)},
        )
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert r.status_code == 401 and cod(r) == "SESION_INVALIDA"
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": "x" * 64})
    assert r.status_code == 401 and cod(r) == "SESION_INVALIDA"


async def test_socio_desactivado_no_renueva(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(text("UPDATE platform.deportistas SET activo = false WHERE id = :d"), {"d": socio.id})
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert r.status_code == 403 and cod(r) == "USUARIO_INACTIVO"


async def test_gimnasio_suspendido_no_renueva(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(text("UPDATE superadmin.gimnasios SET estado = 'suspendido' WHERE gimnasio_id = :g"), {"g": gym.id})
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert r.status_code == 403


async def test_logout_cierra_la_sesion_del_celular(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r1 = (await entrar(cliente, socio))["refresh_token"]
    r = await cliente.post(f"{API}/portal/auth/logout", json={"refresh_token": r1})
    assert r.status_code == 204
    r = await cliente.post(f"{API}/portal/auth/refresh", json={"refresh_token": r1})
    assert r.status_code == 401
    # Un refresh que no existe también da 204: no se revela nada.
    r = await cliente.post(f"{API}/portal/auth/logout", json={"refresh_token": "y" * 64})
    assert r.status_code == 204


async def test_un_gimnasio_no_ve_las_sesiones_de_otro(fabrica: Fabrica):
    from app.core.contexto_gimnasio import fijar_gimnasio
    from app.core.database import async_session_maker

    gym_a = await fabrica.crear_gimnasio()
    gym_b = await fabrica.crear_gimnasio()
    socio_b = await crear_socio(gym_b)
    async with async_session_maker() as s:
        await fijar_gimnasio(s, gym_b.id)
        from app.modules.portal_deportista import sesion
        await sesion.emitir_refresh(s, gym_b.id, socio_b.cuenta_id)
        await s.commit()
    async with async_session_maker() as s:
        await fijar_gimnasio(s, gym_a.id)
        n = (await s.execute(
            text("SELECT count(*) FROM platform.sesiones_deportista WHERE gimnasio_id = :g"), {"g": gym_b.id}
        )).scalar()
    assert n == 0
