"""Facturación electrónica: MVC carga credenciales, prueba la conexión, elige rangos y habilita (decisión 3, 02-dic-2026)."""
import json

import httpx
import pytest
from sqlalchemy import text

from app.core.cifrado_factus import descifrar
from app.presentation.api.v1.endpoints import facturacion
from tests.postgres.pg_utilidades import como_superusuario, crear_gimnasio

RANGOS = {"data": [
    {"id": 8, "document": "Factura de Venta", "prefix": "SETP", "from": 990000000, "to": 995000000,
     "current": 990000010, "resolution_number": "18760000001", "end_date": "2027-12-31", "is_active": 1},
    {"id": 9, "document": "Nota Crédito", "prefix": "NC", "from": 1, "to": 100000, "current": 1, "is_active": 1},
]}


@pytest.fixture
def factus():
    llamadas = []

    def manejar(req: httpx.Request) -> httpx.Response:
        llamadas.append(req)
        if req.url.path == "/oauth/token":
            cuerpo = dict(x.split("=") for x in req.content.decode().split("&"))
            if cuerpo.get("password") != "clave-buena":
                return httpx.Response(401, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": "tok"})
        if req.url.path == "/v2/numbering-ranges":
            return httpx.Response(200, json=RANGOS)
        return httpx.Response(404)

    facturacion.TRANSPORTE = httpx.MockTransport(manejar)
    yield llamadas
    facturacion.TRANSPORTE = None


CRED = {"client_id": "id-1", "client_secret": "secreto-1", "username": "juan@gymdesk.co", "password": "clave-buena"}


def test_flujo_completo_y_credenciales_nunca_salen(pg_client, pg_headers, pg_session, factus):
    gym = crear_gimnasio(pg_client, pg_headers, tipo="cliente_activo")
    base = f"/api/v1/admin/gyms/{gym}/facturacion"

    r = pg_client.get(base, headers=pg_headers)
    assert r.status_code == 200, r.text
    assert r.json()["habilitada"] is False and "CREDENCIALES" in r.json()["faltantes"]

    # Sin credenciales no se habilita.
    r = pg_client.put(base, json={"ambiente": "pruebas", "habilitada": True}, headers=pg_headers)
    assert r.status_code == 422 and r.json()["codigo"] == "FACTURACION_INCOMPLETA"

    r = pg_client.put(f"{base}/credenciales", json=CRED, headers=pg_headers)
    assert r.status_code == 200, r.text
    cuerpo = json.dumps(r.json())
    assert "secreto-1" not in cuerpo and "clave-buena" not in cuerpo and "id-1" not in cuerpo
    assert r.json()["credenciales_cargadas"] is True
    assert r.json()["usuario_factus"] == "ju***@gymdesk.co"

    # En la base quedan cifradas y atadas al gimnasio.
    with como_superusuario(pg_session):
        fila = pg_session.execute(
            text("""SELECT f.cred_password, f.gimnasio_id::text AS tenant FROM platform.facturacion_config f
                    JOIN superadmin.gimnasios g ON g.gimnasio_id = f.gimnasio_id WHERE g.id = :id"""),
            {"id": gym},
        ).mappings().one()
        auditoria = pg_session.execute(
            text("SELECT detalle::text AS d FROM superadmin.auditoria WHERE accion LIKE 'FACTUS%'")
        ).mappings().all()
    assert b"clave-buena" not in bytes(fila["cred_password"])
    assert descifrar(fila["cred_password"], fila["tenant"]) == "clave-buena"
    assert all("clave-buena" not in a["d"] and "secreto-1" not in a["d"] for a in auditoria)

    r = pg_client.post(f"{base}/probar-conexion", headers=pg_headers)
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True and [x["id"] for x in r.json()["rangos"]] == [8, 9]

    r = pg_client.put(base, json={"ambiente": "pruebas", "nit": "900123456", "dv": "7", "razon_social": "Gym SAS",
                                  "rango_factura_id": 8, "rango_nota_credito_id": 9, "habilitada": True}, headers=pg_headers)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["habilitada"] is True and d["faltantes"] == []
    assert d["rango_prefijo"] == "SETP" and d["resolucion_vence"] == "2027-12-31" and d["rango_actual"] == 990000010

    # Cargar credenciales nuevas obliga a probar otra vez y deshabilita.
    r = pg_client.put(f"{base}/credenciales", json={**CRED, "password": "otra"}, headers=pg_headers)
    assert r.json()["habilitada"] is False and "CONEXION" in r.json()["faltantes"]
    r = pg_client.post(f"{base}/probar-conexion", headers=pg_headers)
    assert r.json()["ok"] is False and "no aceptó" in r.json()["mensaje"]


def test_sin_sesion_o_gimnasio_inexistente(pg_client, pg_headers):
    assert pg_client.get("/api/v1/admin/gyms/00000000-0000-0000-0000-000000000000/facturacion", headers=pg_headers).status_code == 404
    assert pg_client.get("/api/v1/admin/gyms/00000000-0000-0000-0000-000000000000/facturacion").status_code in (401, 403)
