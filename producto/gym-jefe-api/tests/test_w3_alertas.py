"""Alertas internas (decisión 9 de Juan, 02-dic-2026)."""
from datetime import timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient

from app.core.timezone import today_local
from tests.conftest import Fabrica, login
from tests.factus_falso import admin_sql


async def _headers(cliente: AsyncClient, gym, staff) -> dict:
    tok = (await login(cliente, gym, staff)).json()["access_token"]
    return {"Authorization": f"Bearer {tok}"}


async def _gym(cliente: AsyncClient, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    jefe = await fabrica.crear_staff(gym, rol="jefe")
    h = await _headers(cliente, gym, jefe)
    assert (await cliente.post("/api/v1/caja/turnos/abrir", json={"base_inicial": 0}, headers=h)).status_code == 201
    plan = await cliente.post("/api/v1/planes", json={"nombre": f"P{uuid4().hex[:5]}", "precio": 100000, "duracion_dias": 30, "tipo": "individual"}, headers=h)
    return gym, h, plan.json()["id"]


async def _socio(cliente: AsyncClient, h: dict, plan_id: str, nombre: str, vence_en: int, inicio_hace: int = 60) -> dict:
    dep = await cliente.post(
        "/api/v1/deportistas",
        json={"tipo_documento": "CC", "documento": uuid4().hex[:10], "nombre": nombre, "telefono": "3001234567", "consentimiento_1581": True},
        headers=h,
    )
    r = await cliente.post(
        "/api/v1/membresias/asignar",
        json={"deportista_id": dep.json()["id"], "plan_id": plan_id, "pago": {"monto": 100000, "metodo": "efectivo", "tipo_medio": "efectivo"}},
        headers={**h, "X-Idempotency-Key": str(uuid4())},
    )
    hoy = today_local()
    await admin_sql(
        "UPDATE platform.membresias SET fecha_inicio = :i, fecha_vencimiento = :v WHERE id = :m",
        i=hoy - timedelta(days=inicio_hace), v=hoy + timedelta(days=vence_en), m=r.json()["id"],
    )
    return {"deportista_id": dep.json()["id"], "membresia_id": r.json()["id"]}


async def _ingreso(deportista_id: str, gym_id, hace_dias: int, hora_local: str = "19:30"):
    await admin_sql(
        "INSERT INTO platform.checkins (gimnasio_id, deportista_id, tipo, metodo, resultado, ts_utc) "
        "VALUES (:g, :d, 'ingreso', 'manual', 'abrio', ((current_date - CAST(:n AS integer))::text || ' ' || CAST(:h AS text))::timestamp AT TIME ZONE 'America/Bogota')",
        g=gym_id, d=deportista_id, n=hace_dias, h=hora_local,
    )


def _por_tipo(r) -> dict:
    out: dict = {}
    for a in r.json()["items"]:
        out.setdefault(a["tipo"], []).append(a)
    return out


@pytest.mark.asyncio
async def test_alertas_de_membresia_e_inactividad(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, plan = await _gym(cliente, fabrica)
    por_vencer = await _socio(cliente, h, plan, "Por Vencer", 2)
    gracia = await _socio(cliente, h, plan, "En Gracia", -1)
    vencida = await _socio(cliente, h, plan, "Vencida", -20)
    muy_vieja = await _socio(cliente, h, plan, "Muy Vieja", -60)
    al_dia = await _socio(cliente, h, plan, "Al Dia", 20)
    # Al día y vino ayer a las 19:30 hora de Bogotá (00:30 UTC del día siguiente): no está inactivo.
    await _ingreso(al_dia["deportista_id"], gym.id, 1)
    # Por vencer vino hace 20 días: inactivo.
    await _ingreso(por_vencer["deportista_id"], gym.id, 20)

    r = await cliente.get("/api/v1/alertas", headers=h)
    assert r.status_code == 200, r.text
    t = _por_tipo(r)
    assert [a["datos"]["deportista_nombre"] for a in t["membresia_por_vencer"]] == ["Por Vencer"]
    assert [a["datos"]["deportista_nombre"] for a in t["membresia_en_gracia"]] == ["En Gracia"]
    assert [a["datos"]["deportista_nombre"] for a in t["membresia_vencida"]] == ["Vencida"]
    inactivos = {a["datos"]["deportista_nombre"] for a in t["socio_inactivo"]}
    # En gracia también tiene derecho a entrar y nunca vino: cuenta.
    assert inactivos == {"Por Vencer", "En Gracia"}
    assert t["socio_inactivo"][0]["permiso_requerido"] == {"submodulo": "deportistas", "accion": "leer"}
    assert r.json()["total"] == sum(r.json()["por_tipo"].values())
    _ = (vencida, muy_vieja)

    resumen = (await cliente.get("/api/v1/alertas/resumen", headers=h)).json()
    assert resumen["total"] == r.json()["total"] and resumen["items"] == []


@pytest.mark.asyncio
async def test_renovada_o_congelada_no_alerta_y_atendida_vuelve_si_cambia(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, plan = await _gym(cliente, fabrica)
    s = await _socio(cliente, h, plan, "Ana", 3)
    await _ingreso(s["deportista_id"], gym.id, 0)
    clave = next(a["clave"] for a in (await cliente.get("/api/v1/alertas", headers=h)).json()["items"] if a["tipo"] == "membresia_por_vencer")

    r = await cliente.post("/api/v1/alertas/atender", json={"clave": clave, "nota": "Le escribí por WhatsApp"}, headers=h)
    assert r.status_code == 204, r.text
    items = (await cliente.get("/api/v1/alertas", headers=h)).json()["items"]
    assert all(a["clave"] != clave for a in items)
    con_atendidas = (await cliente.get("/api/v1/alertas", params={"incluir_atendidas": True}, headers=h)).json()["items"]
    assert next(a for a in con_atendidas if a["clave"] == clave)["atendida"] is True
    # Igual que el botón "Avisado".
    avisos = await admin_sql("SELECT count(*) AS n FROM platform.avisos_vencimiento WHERE membresia_id = :m", m=s["membresia_id"])
    assert avisos[0]["n"] == 1

    # Si cambia el vencimiento es otra alerta.
    await admin_sql("UPDATE platform.membresias SET fecha_vencimiento = fecha_vencimiento + 1 WHERE id = :m", m=s["membresia_id"])
    items = (await cliente.get("/api/v1/alertas", headers=h)).json()["items"]
    assert any(a["tipo"] == "membresia_por_vencer" for a in items)

    # Congelada: no vence, no alerta.
    await admin_sql(
        "INSERT INTO platform.congelamientos (gimnasio_id, membresia_id, fecha_inicio) VALUES (:g, :m, current_date)",
        g=gym.id, m=s["membresia_id"],
    )
    items = (await cliente.get("/api/v1/alertas", headers=h)).json()["items"]
    assert not any(a["tipo"].startswith("membresia_") for a in items)


@pytest.mark.asyncio
async def test_cada_rol_ve_solo_lo_que_su_permiso_deja(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, plan = await _gym(cliente, fabrica)
    await _socio(cliente, h, plan, "Ana", 2)
    await cliente.post("/api/v1/inventario/productos", json={"nombre": "Agua", "precio": 3000, "stock_inicial": 0, "activo": True}, headers=h)
    await admin_sql(
        "INSERT INTO platform.facturacion_config (gimnasio_id, habilitada, resolucion_vence) VALUES (:g, true, current_date + 10)",
        g=gym.id,
    )
    tipos_jefe = set((await cliente.get("/api/v1/alertas", headers=h)).json()["por_tipo"])
    assert {"membresia_por_vencer", "producto_agotado", "resolucion_dian"} <= tipos_jefe

    entrenador = await fabrica.crear_staff(gym, rol="entrenador")
    he = await _headers(cliente, gym, entrenador)
    tipos = set((await cliente.get("/api/v1/alertas", headers=he)).json()["por_tipo"])
    # El entrenador no tiene membresías, inventario ni facturación por defecto.
    assert not tipos & {"membresia_por_vencer", "producto_agotado", "resolucion_dian"}

    recepcion = await fabrica.crear_staff(gym, rol="recepcionista")
    hr = await _headers(cliente, gym, recepcion)
    r = (await cliente.get("/api/v1/alertas", headers=hr)).json()
    assert "membresia_por_vencer" in r["por_tipo"] and "resolucion_dian" not in r["por_tipo"]
    # No puede atender lo que no ve.
    clave_dian = next(a["clave"] for a in (await cliente.get("/api/v1/alertas", headers=h)).json()["items"] if a["tipo"] == "resolucion_dian")
    assert (await cliente.post("/api/v1/alertas/atender", json={"clave": clave_dian}, headers=hr)).status_code == 403


@pytest.mark.asyncio
async def test_alertas_no_cruzan_gimnasios(cliente: AsyncClient, fabrica: Fabrica):
    _, h, plan = await _gym(cliente, fabrica)
    await _socio(cliente, h, plan, "Ana", 2)
    clave = (await cliente.get("/api/v1/alertas", headers=h)).json()["items"][0]["clave"]
    _, h_otro, _ = await _gym(cliente, fabrica)
    assert (await cliente.get("/api/v1/alertas", headers=h_otro)).json()["total"] == 0
    assert (await cliente.post("/api/v1/alertas/atender", json={"clave": clave}, headers=h_otro)).status_code == 404
