"""Escritorio · fase 6: registro de errores de las estaciones, sin datos personales."""
from datetime import datetime, timedelta, timezone

import pytest
from httpx import AsyncClient

from tests.conftest import Fabrica
from tests.sync_util import API, estacion_activa, sql
from tests import sync_util as u

pytestmark = pytest.mark.asyncio


def _error(codigo: str, mensaje: str, veces: int = 1) -> dict:
    ahora = datetime.now(timezone.utc)
    return {"origen": "base", "codigo": codigo, "mensaje": mensaje, "veces": veces,
            "primera_vez": (ahora - timedelta(hours=1)).isoformat(), "ultima_vez": ahora.isoformat()}


async def test_los_errores_se_agrupan_y_no_guardan_datos_personales(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    cuerpo = {"version_app": "0.2.0", "errores": [
        _error("ERROR_BASE_LOCAL", "disk I/O error guardando a 1002003004 de ana.ruiz@correo.co", veces=3),
        _error("PANICO", "token eyJhbGciOiJIUzI1NiJ9abcdefghijkl en caja.rs:120"),
    ]}
    r = await cliente.post(f"{API}/sync/errores", json=cuerpo, headers=he)
    assert r.status_code == 200 and r.json()["recibidos"] == 2, r.text
    # El mismo error vuelve a llegar: suma sus veces, no se repite.
    r = await cliente.post(f"{API}/sync/errores", json={"version_app": "0.2.0", "errores": [cuerpo["errores"][0]]}, headers=he)
    assert r.status_code == 200

    filas = await sql(gym.id, "SELECT codigo, mensaje, veces FROM platform.estacion_errores ORDER BY codigo")
    assert [(f["codigo"], f["veces"]) for f in filas] == [("ERROR_BASE_LOCAL", 6), ("PANICO", 1)]
    todo = " ".join(f["mensaje"] for f in filas)
    assert "1002003004" not in todo and "ana.ruiz" not in todo and "eyJhbGciOiJIUzI1NiJ9" not in todo
    assert "[número]" in todo and "[correo]" in todo and "[clave]" in todo and "caja.rs:120" in todo

    lista = await cliente.get(f"{API}/estaciones/{estacion['id']}/errores", headers=hj)
    assert lista.status_code == 200 and {e["codigo"] for e in lista.json()} == {"ERROR_BASE_LOCAL", "PANICO"}


async def test_con_el_gimnasio_bloqueado_los_errores_igual_se_reciben(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    await u.bloquear_gimnasio(fabrica, gym)
    r = await cliente.post(f"{API}/sync/errores", json={"version_app": "0.2.0", "errores": [_error("X", "y")]}, headers=he)
    assert r.status_code == 200, r.text
    # Otro gimnasio no ve los errores de esta estación.
    _, _, hj2, _, _ = await estacion_activa(cliente, fabrica)
    r = await cliente.get(f"{API}/estaciones/{estacion['id']}/errores", headers=hj2)
    assert r.status_code == 200 and r.json() == []
