"""Escritorio · fase 3B (parte 2): cuadre mensual desde la estación, igual al reporte de la web (E-35)."""
from datetime import timedelta

import pytest
from httpx import AsyncClient

from tests.conftest import Fabrica
from tests.sync_util import API, estacion_activa, sql
from tests.test_e9_sync_caja import abrir, enviar, item_pase, venta
from tests.test_e10_sync_membresias import hoy

pytestmark = pytest.mark.asyncio

CUADRE = f"{API}/sync/reportes/resultado"


async def test_el_cuadre_de_la_estacion_es_el_mismo_de_la_web(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    t = abrir(jefe["id"], base=0)
    res = await enviar(cliente, he, t, venta(jefe["id"], t, [item_pase("pase_clase", 12000)]),
                       venta(jefe["id"], t, [item_pase("pase_clase", 8000)], tipo_medio="otro", metodo="Nequi"))
    assert {r["resultado"] for r in res} == {"aplicada"}, res
    desde, hasta = hoy().replace(day=1), hoy()
    params = {"desde": desde.isoformat(), "hasta": hasta.isoformat()}

    web = await cliente.get(f"{API}/gastos/resultado", params=params, headers=hj)
    assert web.status_code == 200, web.text
    r = await cliente.get(CUADRE, params={**params, "staff_id": jefe["id"]}, headers=he)
    assert r.status_code == 200, r.text
    assert r.json() == web.json()
    assert float(r.json()["ingresos"]) >= 20000


async def test_sin_permiso_de_gastos_no_se_ve_el_cuadre(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    recep = await fabrica.crear_staff(gym, rol="recepcionista")
    await sql(gym.id, "DELETE FROM platform.permisos_rol WHERE rol = 'recepcionista' AND submodulo = 'gastos'")
    params = {"desde": (hoy() - timedelta(days=5)).isoformat(), "hasta": hoy().isoformat(), "staff_id": str(recep["id"])}
    r = await cliente.get(CUADRE, params=params, headers=he)
    assert r.status_code == 403 and r.json()["error"]["codigo"] == "PERMISO_DENEGADO"

    await sql(gym.id, "UPDATE platform.staff SET activo = false WHERE id = :s", {"s": recep["id"]})
    r = await cliente.get(CUADRE, params=params, headers=he)
    assert r.status_code == 403 and r.json()["error"]["codigo"] == "STAFF_NO_AUTORIZADO"
