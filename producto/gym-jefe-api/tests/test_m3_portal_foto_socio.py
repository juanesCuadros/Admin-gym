"""
Línea móvil · foto propia del socio, aparte de la de recepción (decisión 2 de Juan, migración 111).

La foto que toma recepción (E-41, `deportista_fotos`) solo la cambia el personal. El socio sube, ve y borra su
propia foto (`socio_fotos`), comprimida a WebP. Subir y borrar quedan en auditoría.
"""
import base64
import io

from PIL import Image
from sqlalchemy import text

from tests.conftest import Fabrica
from tests.portal_util import API, auth, cod, crear_socio, entrar


def _png(lado: int = 900) -> str:
    img = Image.new("RGB", (lado, lado // 2), (200, 30, 30))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode()


async def _foto_recepcion(fabrica: Fabrica, gym_id, dep_id) -> bytes:
    contenido = b"\xff\xd8\xff\xe0" + b"\x00" * 100
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO platform.deportista_fotos (deportista_id, gimnasio_id, contenido, media_type) VALUES (:d, :g, :c, 'image/jpeg')"),
            {"d": dep_id, "g": gym_id, "c": contenido},
        )
    return contenido


async def test_el_socio_sube_su_foto_sin_tocar_la_de_recepcion(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    original = await _foto_recepcion(fabrica, gym.id, socio.id)
    token = (await entrar(cliente, socio))["access_token"]

    # La foto de recepción no se le muestra como suya.
    r = await cliente.get(f"{API}/portal/perfil/foto", headers=auth(token))
    assert r.status_code == 200 and r.json()["tiene_foto"] is False
    assert (await cliente.get(f"{API}/portal/perfil", headers=auth(token))).json()["tiene_foto"] is False

    r = await cliente.put(f"{API}/portal/perfil/foto", json={"foto_base64": _png()}, headers=auth(token))
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["tiene_foto"] and j["media_type"] == "image/webp" and 0 < j["bytes_size"] <= 64 * 1024
    assert (await cliente.get(f"{API}/portal/perfil", headers=auth(token))).json()["tiene_foto"] is True

    r = await cliente.delete(f"{API}/portal/perfil/foto", headers=auth(token))
    assert r.status_code == 200 and r.json()["tiene_foto"] is False

    async with fabrica.admin_engine.begin() as conn:
        recepcion = (await conn.execute(
            text("SELECT contenido, media_type FROM platform.deportista_fotos WHERE deportista_id = :d"), {"d": socio.id}
        )).mappings().one()
        acciones = [a for (a,) in (await conn.execute(
            text("SELECT accion FROM platform.auditoria_gym WHERE gimnasio_id = :g ORDER BY created_at"), {"g": gym.id}
        )).all()]
    assert bytes(recepcion["contenido"]) == original and recepcion["media_type"] == "image/jpeg"
    assert "ACTUALIZAR_FOTO_PERFIL_PORTAL" in acciones and "ELIMINAR_FOTO_PERFIL_PORTAL" in acciones


async def test_foto_que_no_es_imagen(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    token = (await entrar(cliente, socio))["access_token"]
    r = await cliente.put(
        f"{API}/portal/perfil/foto",
        json={"foto_base64": base64.b64encode(b"no es una imagen, solo texto").decode()},
        headers=auth(token),
    )
    assert r.status_code == 422 and cod(r) == "FOTO_NO_VALIDA"


async def test_un_socio_no_ve_la_foto_de_otro(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    a = await crear_socio(gym)
    b = await crear_socio(gym)
    ta = (await entrar(cliente, a))["access_token"]
    tb = (await entrar(cliente, b))["access_token"]
    assert (await cliente.put(f"{API}/portal/perfil/foto", json={"foto_base64": _png()}, headers=auth(ta))).status_code == 200
    r = await cliente.get(f"{API}/portal/perfil/foto", headers=auth(tb))
    assert r.json()["tiene_foto"] is False
