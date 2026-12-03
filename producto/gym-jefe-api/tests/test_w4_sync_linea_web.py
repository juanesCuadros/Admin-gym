"""Escritorio: facturación, llaves de pago y alertas por sincronización (contrato §5.1 del plan de la línea web)."""
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient

from tests.conftest import Fabrica
from tests.factus_falso import FactusFalso, admin_sql, habilitar_facturacion
from tests.sync_util import API, estacion_activa, sql
from tests.test_e9_sync_caja import abrir, enviar, item_producto, producto, venta

pytestmark = pytest.mark.asyncio
CLIENTE = {"tipo_documento": "CC", "documento": "1032456789", "nombre": "Ana Pérez"}


@pytest_asyncio.fixture
async def factus_falso():
    f = FactusFalso()
    f.instalar()
    yield f
    FactusFalso.quitar()


async def _turno(cliente, headers_est, jefe):
    t = abrir(jefe["id"])
    assert (await enviar(cliente, headers_est, t))[0]["resultado"] == "aplicada"
    return t


async def _pull_todo(cliente: AsyncClient, headers_est: dict) -> dict:
    cambios: dict = {}
    cursor = None
    for _ in range(20):
        r = await cliente.get(f"{API}/sync/pull", params={"cursor": cursor} if cursor else {}, headers=headers_est)
        assert r.status_code == 200, r.text
        for k, v in r.json()["cambios"].items():
            cambios.setdefault(k, []).extend(v)
        cursor = r.json()["cursor"]
        if not r.json()["hay_mas"]:
            break
    return cambios


async def test_venta_de_la_estacion_con_factura_se_emite_y_baja(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, jefe, _, _, h_est = await estacion_activa(cliente, fabrica)
    await habilitar_facturacion(gym.id, medios={"efectivo": "10"})
    t = await _turno(cliente, h_est, jefe)
    prod = await producto(gym.id, precio=11900)
    v = venta(jefe["id"], t, [item_producto(prod, precio=11900)], factura={"cliente": CLIENTE})
    res = (await enviar(cliente, h_est, v))[0]
    assert res["resultado"] == "aplicada", res
    assert res["datos"]["factura_estado"] == "pendiente"
    fid = res["datos"]["factura_id"]

    # Reenvío: la misma factura.
    dup = (await enviar(cliente, h_est, v))[0]
    assert dup["resultado"] == "duplicada" and dup["datos"]["factura_id"] == fid

    r = await cliente.post(f"{API}/sync/facturas/{fid}/transmitir", headers={**h_est, "X-Idempotency-Key": str(uuid4())})
    assert r.status_code == 200, r.text
    assert r.json()["estado"] == "aceptada" and r.json()["cufe"]
    assert (await cliente.get(f"{API}/sync/facturas/{fid}", headers=h_est)).json()["estado"] == "aceptada"
    filas = await admin_sql("SELECT origen, estacion_id FROM platform.facturas_electronicas WHERE id = :id", id=fid)
    assert filas[0]["origen"] == "estacion" and filas[0]["estacion_id"]

    cambios = await _pull_todo(cliente, h_est)
    assert [f["id"] for f in cambios["facturas"]] == [fid]
    assert cambios["facturas"][0]["estado"] == "aceptada"
    fac = cambios["facturacion"][0]
    assert fac["activa"] is True and fac["faltantes"] == []
    assert fac["impuestos"] == {"membresia": "19", "pase": "excluido", "producto": "19"}
    assert not any(k.startswith("cred") or k.startswith("_") for k in fac)
    assert "clave-factus" not in str(cambios)

    # Otra estación de otro gimnasio no ve la factura.
    _, _, _, _, h_otro = await estacion_activa(cliente, fabrica)
    assert (await cliente.get(f"{API}/sync/facturas/{fid}", headers=h_otro)).status_code == 404


async def test_sin_facturacion_activa_el_cobro_queda_y_se_revisa(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, jefe, _, _, h_est = await estacion_activa(cliente, fabrica)
    t = await _turno(cliente, h_est, jefe)
    prod = await producto(gym.id)
    res = (await enviar(cliente, h_est, venta(jefe["id"], t, [item_producto(prod)], factura={"cliente": CLIENTE})))[0]
    assert res["resultado"] == "pendiente_revision", res
    assert res["revision"]["motivo_codigo"] == "FACTURA_NO_EMITIDA"
    assert "factura_id" not in res["datos"]
    rev = await sql(gym.id, "SELECT detalle FROM platform.sync_revisiones WHERE entidad = 'ventas'")
    assert rev[0]["detalle"]["motivo_factura"] == "FACTURACION_INACTIVA"
    assert (await sql(gym.id, "SELECT count(*) AS n FROM platform.ventas"))[0]["n"] == 1

    # Comprador mal escrito: el cobro igual queda.
    await habilitar_facturacion(gym.id, medios={"efectivo": "10"})
    res = (await enviar(cliente, h_est, venta(jefe["id"], t, [item_producto(prod)], factura={"cliente": {"tipo_documento": "CC", "documento": "x"}})))[0]
    assert res["resultado"] == "pendiente_revision" and res["revision"]["motivo_codigo"] == "FACTURA_NO_EMITIDA"
    assert (await sql(gym.id, "SELECT count(*) AS n FROM platform.ventas"))[0]["n"] == 2


async def test_llaves_de_pago_bajan_a_la_estacion(cliente: AsyncClient, fabrica: Fabrica):
    gym, _, h_jefe, _, h_est = await estacion_activa(cliente, fabrica)
    await admin_sql("UPDATE platform.tenant SET metodos_pago = '[\"efectivo\",\"nequi\"]'::jsonb WHERE id = :g", g=gym.id)
    llave = (await cliente.post(f"{API}/pagos/llaves", json={"tipo": "nequi", "valor": "3001234567", "titular": "Gym", "metodo": "nequi"}, headers=h_jefe)).json()
    cambios = await _pull_todo(cliente, h_est)
    assert [(l["id"], l["valor"], l["metodo"], l["qr_url"]) for l in cambios["llaves_pago"]] == [(llave["id"], "3001234567", "nequi", None)]

    r = await cliente.get(f"{API}/sync/pull", headers=h_est)
    cursor = r.json()["cursor"]
    while r.json()["hay_mas"]:
        r = await cliente.get(f"{API}/sync/pull", params={"cursor": cursor}, headers=h_est)
        cursor = r.json()["cursor"]
    await cliente.delete(f"{API}/pagos/llaves/{llave['id']}", headers=h_jefe)
    r = await cliente.get(f"{API}/sync/pull", params={"cursor": cursor}, headers=h_est)
    assert {"tabla": "llaves_pago", "id": llave["id"]} in r.json()["eliminados"]


async def test_alertas_en_la_estacion_y_atender_con_permiso(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, h_jefe, _, h_est = await estacion_activa(cliente, fabrica)
    await cliente.post(f"{API}/inventario/productos", json={"nombre": "Agua", "precio": 3000, "stock_inicial": 0, "activo": True}, headers=h_jefe)
    r = await cliente.get(f"{API}/sync/alertas", headers=h_est)
    assert r.status_code == 200, r.text
    alerta = next(a for a in r.json()["items"] if a["tipo"] == "producto_agotado")
    assert alerta["permiso_requerido"] == {"submodulo": "inventario", "accion": "leer"}

    entrenador = await fabrica.crear_staff(gym, rol="entrenador")
    r = await cliente.post(f"{API}/sync/alertas/atender", json={"clave": alerta["clave"], "staff_id": str(entrenador["id"])}, headers=h_est)
    assert r.status_code == 403
    r = await cliente.post(f"{API}/sync/alertas/atender", json={"clave": alerta["clave"], "staff_id": str(jefe["id"]), "nota": "Pedí más"}, headers=h_est)
    assert r.status_code == 204, r.text
    assert all(a["clave"] != alerta["clave"] for a in (await cliente.get(f"{API}/sync/alertas", headers=h_est)).json()["items"])
    filas = await admin_sql("SELECT estacion_id FROM platform.alertas_atendidas WHERE gimnasio_id = :g", g=gym.id)
    assert filas[0]["estacion_id"]
