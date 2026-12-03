"""Llaves de pago del gimnasio (decisión 8 de Juan, 02-dic-2026)."""
from uuid import uuid4

import pytest
from httpx import AsyncClient

from tests.conftest import Fabrica, login
from tests.factus_falso import admin_sql

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


async def _headers(cliente: AsyncClient, gym, staff) -> dict:
    tok = (await login(cliente, gym, staff)).json()["access_token"]
    return {"Authorization": f"Bearer {tok}"}


async def _gym(cliente: AsyncClient, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    jefe = await fabrica.crear_staff(gym, rol="jefe")
    await admin_sql("UPDATE platform.tenant SET metodos_pago = '[\"efectivo\",\"nequi\",\"transferencia\"]'::jsonb WHERE id = :g", g=gym.id)
    return gym, await _headers(cliente, gym, jefe)


@pytest.mark.asyncio
async def test_lista_de_llaves_con_validacion_y_qr(cliente: AsyncClient, fabrica: Fabrica):
    gym, h = await _gym(cliente, fabrica)
    r = await cliente.post("/api/v1/pagos/llaves", json={"tipo": "nequi", "valor": "300 123 4567", "titular": "Gym SAS", "metodo": "Nequi"}, headers=h)
    assert r.status_code == 201, r.text
    nequi = r.json()
    assert nequi["valor"] == "3001234567" and nequi["metodo"] == "nequi" and nequi["qr_url"] is None

    # Validación por tipo.
    assert (await cliente.post("/api/v1/pagos/llaves", json={"tipo": "nequi", "valor": "12345", "metodo": "nequi"}, headers=h)).status_code == 422
    assert (await cliente.post("/api/v1/pagos/llaves", json={"tipo": "breb", "valor": "mi llave", "metodo": "transferencia"}, headers=h)).status_code == 422
    r = await cliente.post("/api/v1/pagos/llaves", json={"tipo": "breb", "valor": "@gymcentro", "metodo": "transferencia", "orden": 1}, headers=h)
    assert r.status_code == 201, r.text
    # El medio tiene que existir en los métodos de pago.
    r = await cliente.post("/api/v1/pagos/llaves", json={"tipo": "daviplata", "valor": "3109876543", "metodo": "daviplata"}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["codigo"] == "METODO_NO_CONFIGURADO"
    # Repetida.
    r = await cliente.post("/api/v1/pagos/llaves", json={"tipo": "nequi", "valor": "3001234567", "metodo": "nequi"}, headers=h)
    assert r.status_code == 409

    r = await cliente.post(f"/api/v1/pagos/llaves/{nequi['id']}/qr", files={"archivo": ("qr.png", PNG, "image/png")}, headers=h)
    assert r.status_code == 200, r.text
    qr_url = r.json()["qr_url"]
    assert qr_url.startswith(f"/api/v1/pagos/llaves/{nequi['id']}/qr?v=")
    # Imagen pública, sin sesión.
    r = await cliente.get(qr_url)
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.content == PNG
    r = await cliente.post(f"/api/v1/pagos/llaves/{nequi['id']}/qr", files={"archivo": ("x.svg", b"<svg/>", "image/svg+xml")}, headers=h)
    assert r.status_code == 422

    lista = (await cliente.get("/api/v1/pagos/llaves", headers=h)).json()
    assert [l["tipo"] for l in lista] == ["nequi", "breb"]

    # Recepción las ve (se muestran al cobrar) pero no las cambia.
    recepcion = await fabrica.crear_staff(gym, rol="recepcionista")
    hr = await _headers(cliente, gym, recepcion)
    assert len((await cliente.get("/api/v1/pagos/llaves", headers=hr)).json()) == 2
    assert (await cliente.post("/api/v1/pagos/llaves", json={"tipo": "llave", "valor": "abc123", "metodo": "nequi"}, headers=hr)).status_code == 403

    # Desactivar y borrar; quedan auditados.
    r = await cliente.put(f"/api/v1/pagos/llaves/{nequi['id']}", json={**{k: nequi[k] for k in ("tipo", "valor", "titular", "metodo")}, "activa": False}, headers=h)
    assert r.status_code == 200 and r.json()["activa"] is False
    assert (await cliente.get(qr_url)).status_code == 404  # una llave inactiva no se muestra
    assert (await cliente.delete(f"/api/v1/pagos/llaves/{nequi['id']}", headers=h)).status_code == 204
    filas = await admin_sql("SELECT accion FROM platform.auditoria_gym WHERE gimnasio_id = :g AND entidad = 'llaves_pago'", g=gym.id)
    assert {"CREAR_LLAVE_PAGO", "SUBIR_QR_LLAVE_PAGO", "EDITAR_LLAVE_PAGO", "ELIMINAR_LLAVE_PAGO"} <= {f["accion"] for f in filas}
    borradas = await admin_sql("SELECT count(*) AS n FROM platform.sync_eliminados WHERE gimnasio_id = :g AND tabla = 'llaves_pago'", g=gym.id)
    assert borradas[0]["n"] == 1


@pytest.mark.asyncio
async def test_llaves_no_cruzan_gimnasios(cliente: AsyncClient, fabrica: Fabrica):
    _, h = await _gym(cliente, fabrica)
    llave = (await cliente.post("/api/v1/pagos/llaves", json={"tipo": "nequi", "valor": "3001234567", "metodo": "nequi"}, headers=h)).json()
    _, h_otro = await _gym(cliente, fabrica)
    assert (await cliente.get("/api/v1/pagos/llaves", headers=h_otro)).json() == []
    r = await cliente.put(f"/api/v1/pagos/llaves/{llave['id']}", json={"tipo": "nequi", "valor": "3001234568", "metodo": "nequi"}, headers=h_otro)
    assert r.status_code == 404
    assert (await cliente.delete(f"/api/v1/pagos/llaves/{llave['id']}", headers=h_otro)).status_code == 404


@pytest.mark.asyncio
async def test_portal_ve_solo_las_llaves_activas_de_su_gimnasio(cliente: AsyncClient, fabrica: Fabrica):
    gym, h = await _gym(cliente, fabrica)
    await cliente.post("/api/v1/pagos/llaves", json={"tipo": "nequi", "valor": "3001234567", "titular": "Gym", "metodo": "nequi"}, headers=h)
    await cliente.post("/api/v1/pagos/llaves", json={"tipo": "breb", "valor": "@gym", "metodo": "transferencia", "activa": False}, headers=h)
    # Sin token de deportista no hay acceso.
    assert (await cliente.get("/api/v1/pagos/llaves-portal")).status_code in (401, 403)
    # Un token del personal no sirve en el portal.
    assert (await cliente.get("/api/v1/pagos/llaves-portal", headers=h)).status_code == 401

    # Con una cuenta del portal real: solo las activas de su gimnasio.
    from app.modules.portal_deportista.service import _crear_token_portal
    dep = await cliente.post(
        "/api/v1/deportistas",
        json={"tipo_documento": "CC", "documento": uuid4().hex[:10], "nombre": "Socio", "telefono": "3001234567", "consentimiento_1581": True},
        headers=h,
    )
    dep_id = dep.json()["id"]
    cuenta = await admin_sql(
        "INSERT INTO platform.cuentas_app (gimnasio_id, deportista_id, correo, hash_password) VALUES (:g, :d, :c, 'x') RETURNING id",
        g=gym.id, d=dep_id, c=f"socio-{uuid4().hex[:6]}@correo.co",
    )
    tok = _crear_token_portal(deportista_id=dep_id, cuenta_id=cuenta[0]["id"], gym_id=gym.id)
    r = await cliente.get("/api/v1/pagos/llaves-portal", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200, r.text
    assert r.json()["gimnasio_nombre"] == gym.nombre
    assert [(l["tipo"], l["valor"]) for l in r.json()["llaves"]] == [("nequi", "3001234567")]
