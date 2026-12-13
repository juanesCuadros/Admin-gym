"""F1 · El método de pago guarda el medio elegido: "efectivo" solo con tipo efectivo, y otro medio nunca figura como efectivo."""
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from tests.conftest import ADMIN_URL, Fabrica, login


async def _sql(sentencia: str, **params):
    engine = create_async_engine(ADMIN_URL)
    async with engine.begin() as con:
        res = await con.execute(text(sentencia), params)
        filas = [dict(f) for f in res.mappings().all()] if res.returns_rows else []
    await engine.dispose()
    return filas


async def _preparar(cliente: AsyncClient, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    jefe = await fabrica.crear_staff(gym, rol="jefe")
    h = {"Authorization": f"Bearer {(await login(cliente, gym, jefe)).json()['access_token']}"}
    assert (await cliente.post("/api/v1/caja/turnos/abrir", json={"base_inicial": 50000}, headers=h)).status_code == 201
    producto = uuid4()
    await _sql(
        "INSERT INTO platform.productos (id, gimnasio_id, nombre, precio, stock, activo) VALUES (:i, :g, 'Agua', 3000, 20, true)",
        i=producto, g=gym.id,
    )
    plan = (await cliente.post(
        "/api/v1/planes", json={"nombre": f"Plan {uuid4().hex[:5]}", "precio": 80000, "duracion_dias": 30, "tipo": "individual"}, headers=h
    )).json()
    dep = (await cliente.post(
        "/api/v1/deportistas",
        json={"tipo_documento": "CC", "documento": uuid4().hex[:10], "nombre": "Cliente", "consentimiento_1581": True},
        headers=h,
    )).json()
    return gym, h, str(producto), plan["id"], dep["id"]


def _venta(producto: str, metodo: str, tipo: str, **extra) -> dict:
    return {
        "metodo": metodo, "tipo_medio": tipo,
        "items": [{"tipo": "producto", "producto_id": producto, "descripcion": "Agua", "cantidad": 1}], **extra,
    }


async def _vender(cliente, h, cuerpo):
    return await cliente.post("/api/v1/caja/ventas", json=cuerpo, headers={**h, "X-Idempotency-Key": str(uuid4())})


@pytest.mark.asyncio
async def test_venta_de_mostrador_guarda_el_medio_elegido(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, producto, _, _ = await _preparar(cliente, fabrica)

    r = await _vender(cliente, h, _venta(producto, "nequi", "otro"))
    assert r.status_code == 201, r.text
    r = await _vender(cliente, h, _venta(producto, " Efectivo ", "efectivo"))
    assert r.status_code == 201, r.text

    filas = await _sql("SELECT metodo, tipo_medio FROM platform.ventas WHERE gimnasio_id = :g ORDER BY created_at", g=gym.id)
    assert [(f["metodo"], f["tipo_medio"]) for f in filas] == [("nequi", "otro"), ("Efectivo", "efectivo")]
    turno = (await cliente.get("/api/v1/caja/turnos/actual", headers=h)).json()
    assert float(turno["total_esperado_efectivo"]) == 53000  # base + solo la venta en efectivo


@pytest.mark.asyncio
async def test_venta_rechaza_un_metodo_que_contradice_el_tipo_de_medio(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, producto, _, _ = await _preparar(cliente, fabrica)

    # "efectivo" marcado como otro medio: era lo que dejaba el formulario al cambiar de tipo.
    r = await _vender(cliente, h, _venta(producto, "efectivo", "otro"))
    assert r.status_code == 422, r.text
    # nequi marcado como efectivo: entraría al arqueo sin ser efectivo.
    r = await _vender(cliente, h, _venta(producto, "nequi", "efectivo"))
    assert r.status_code == 422, r.text
    # una parte de un pago mixto con el mismo error
    cuerpo = _venta(producto, "mixto", "mixto", pagos=[
        {"metodo": "efectivo", "tipo_medio": "otro", "monto": 1000},
        {"metodo": "nequi", "tipo_medio": "otro", "monto": 2000},
    ])
    r = await _vender(cliente, h, cuerpo)
    assert r.status_code == 422, r.text

    assert (await _sql("SELECT count(*) n FROM platform.ventas WHERE gimnasio_id = :g", g=gym.id))[0]["n"] == 0


@pytest.mark.asyncio
async def test_asignar_y_renovar_membresia_guardan_el_medio_elegido(cliente: AsyncClient, fabrica: Fabrica):
    gym, h, _, plan, dep = await _preparar(cliente, fabrica)
    asignar = lambda pago: cliente.post(  # noqa: E731
        "/api/v1/membresias/asignar",
        json={"deportista_id": dep, "plan_id": plan, "pago": {"monto": 80000, **pago}},
        headers={**h, "X-Idempotency-Key": str(uuid4())},
    )

    assert (await asignar({"metodo": "efectivo", "tipo_medio": "otro"})).status_code == 422
    assert (await asignar({"metodo": "nequi", "tipo_medio": "efectivo"})).status_code == 422
    r = await asignar({"metodo": "nequi", "tipo_medio": "otro"})
    assert r.status_code == 201, r.text
    membresia = r.json()["id"]

    renovar = lambda cuerpo: cliente.post(  # noqa: E731
        "/api/v1/caja/pagos-membresia",
        json={"membresia_id": membresia, "monto": 80000, "dias_agregados": 30, **cuerpo},
        headers={**h, "X-Idempotency-Key": str(uuid4())},
    )
    assert (await renovar({"metodo": "efectivo", "tipo_medio": "otro"})).status_code == 422
    assert (await renovar({"metodo": "tarjeta", "tipo_medio": "efectivo"})).status_code == 422
    r = await renovar({"metodo": "Tarjeta", "tipo_medio": "otro"})
    assert r.status_code == 201, r.text

    filas = await _sql("SELECT metodo, tipo_medio FROM platform.pagos_membresia WHERE gimnasio_id = :g ORDER BY created_at", g=gym.id)
    assert [(f["metodo"], f["tipo_medio"]) for f in filas] == [("nequi", "otro"), ("Tarjeta", "otro")]
    turno = (await cliente.get("/api/v1/caja/turnos/actual", headers=h)).json()
    assert float(turno["total_esperado_efectivo"]) == 50000  # ningún pago con otro medio entró al arqueo
