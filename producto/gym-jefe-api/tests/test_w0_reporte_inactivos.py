"""Reporte de inactivos: un socio en gracia también tiene derecho a entrar y cuenta como inactivo.

Antes el reporte filtraba el estado `mora`, que el dominio ya no devuelve (se llama `en_gracia`), y además
solo miraba membresías con vencimiento desde hoy. Un socio en gracia nunca salía.
"""
from datetime import timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.timezone import today_local
from tests.conftest import ADMIN_URL, Fabrica, login


async def _sql(sentencia: str, **params):
    engine = create_async_engine(ADMIN_URL)
    async with engine.begin() as con:
        await con.execute(text("SET session_replication_role = replica"))
        await con.execute(text(sentencia), params)
    await engine.dispose()


async def _jefe(cliente: AsyncClient, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    jefe = await fabrica.crear_staff(gym, rol="jefe")
    tok = (await login(cliente, gym, jefe)).json()["access_token"]
    headers = {"Authorization": f"Bearer {tok}"}
    r = await cliente.post("/api/v1/caja/turnos/abrir", json={"base_inicial": 0}, headers=headers)
    assert r.status_code == 201, r.text
    return headers


async def _membresia(cliente: AsyncClient, headers: dict, plan_id: str, nombre: str) -> str:
    dep = await cliente.post(
        "/api/v1/deportistas",
        json={"tipo_documento": "CC", "documento": uuid4().hex[:10], "nombre": nombre, "telefono": "3001234567", "consentimiento_1581": True},
        headers=headers,
    )
    assert dep.status_code == 201, dep.text
    r = await cliente.post(
        "/api/v1/membresias/asignar",
        json={"deportista_id": dep.json()["id"], "plan_id": plan_id, "pago": {"monto": 100000, "metodo": "efectivo", "tipo_medio": "efectivo"}},
        headers={**headers, "X-Idempotency-Key": str(uuid4())},
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


@pytest.mark.asyncio
async def test_socio_en_gracia_sin_ingresos_sale_como_inactivo(cliente: AsyncClient, fabrica: Fabrica):
    headers = await _jefe(cliente, fabrica)
    plan = await cliente.post(
        "/api/v1/planes", json={"nombre": f"P{uuid4().hex[:5]}", "precio": 100000, "duracion_dias": 30, "tipo": "individual"}, headers=headers
    )
    assert plan.status_code == 201, plan.text
    en_gracia = await _membresia(cliente, headers, plan.json()["id"], "Gracia")
    vigente = await _membresia(cliente, headers, plan.json()["id"], "Vigente")
    vencida = await _membresia(cliente, headers, plan.json()["id"], "Vencida")
    hoy = today_local()
    # Gracia por defecto = 3 días: vencida ayer está en gracia; hace 10 días ya está vencida.
    for memb, venc in ((en_gracia, hoy - timedelta(days=1)), (vigente, hoy + timedelta(days=10)), (vencida, hoy - timedelta(days=10))):
        await _sql(
            "UPDATE platform.membresias SET fecha_inicio = :i, fecha_vencimiento = :v WHERE id = :m",
            i=hoy - timedelta(days=60), v=venc, m=memb,
        )

    r = await cliente.get("/api/v1/reportes/deportistas-inactivos", params={"dias_sin_asistencia": 15}, headers=headers)
    assert r.status_code == 200, r.text
    por_nombre = {i["nombre"]: i for i in r.json()["items"]}
    assert por_nombre["Gracia"]["estado_membresia"] == "en_gracia"
    assert por_nombre["Vigente"]["estado_membresia"] == "activo"
    assert "Vencida" not in por_nombre
    assert r.json()["total"] == 2


@pytest.mark.asyncio
async def test_socio_que_renovo_no_sale_dos_veces(cliente: AsyncClient, fabrica: Fabrica):
    headers = await _jefe(cliente, fabrica)
    plan = await cliente.post(
        "/api/v1/planes", json={"nombre": f"P{uuid4().hex[:5]}", "precio": 100000, "duracion_dias": 30, "tipo": "individual"}, headers=headers
    )
    memb = await _membresia(cliente, headers, plan.json()["id"], "Renovo")
    hoy = today_local()
    # Una membresía vieja en el rango de gracia y la actual vigente, del mismo socio.
    await _sql(
        "INSERT INTO platform.membresias (gimnasio_id, deportista_id, plan_id, fecha_inicio, fecha_vencimiento) "
        "SELECT gimnasio_id, deportista_id, plan_id, :i, :v FROM platform.membresias WHERE id = :m",
        i=hoy - timedelta(days=61), v=hoy - timedelta(days=1), m=memb,
    )
    await _sql(
        "UPDATE platform.membresias SET fecha_inicio = :i WHERE id = :m", i=hoy - timedelta(days=30), m=memb,
    )
    r = await cliente.get("/api/v1/reportes/deportistas-inactivos", params={"dias_sin_asistencia": 15}, headers=headers)
    assert r.status_code == 200, r.text
    assert [i["nombre"] for i in r.json()["items"]] == ["Renovo"]
