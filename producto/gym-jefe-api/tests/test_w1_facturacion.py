"""Facturación electrónica DIAN con Factus (docs/PLAN-LINEA-WEB-2026-12.md, decisiones del 02-dic-2026)."""
from decimal import Decimal
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient

from app.modules.facturacion import trabajo
from app.modules.facturacion.cifrado import CifradoNoDisponible, cifrar, descifrar
from tests.conftest import Fabrica, login
from tests.factus_falso import FactusFalso, admin_sql, habilitar_facturacion

CLIENTE = {"tipo_documento": "CC", "documento": "1032456789", "nombre": "Ana Pérez", "correo": "ana@correo.co"}


@pytest_asyncio.fixture
async def factus_falso():
    f = FactusFalso()
    f.instalar()
    yield f
    FactusFalso.quitar()


async def _headers(cliente: AsyncClient, gym, staff) -> dict:
    tok = (await login(cliente, gym, staff)).json()["access_token"]
    return {"Authorization": f"Bearer {tok}"}


async def _gimnasio(cliente: AsyncClient, fabrica: Fabrica, habilitar: bool = True, **kw):
    gym = await fabrica.crear_gimnasio()
    jefe = await fabrica.crear_staff(gym, rol="jefe")
    h = await _headers(cliente, gym, jefe)
    r = await cliente.post("/api/v1/caja/turnos/abrir", json={"base_inicial": 0}, headers=h)
    assert r.status_code == 201, r.text
    if habilitar:
        await habilitar_facturacion(gym.id, **kw)
    return gym, h


async def _producto(cliente: AsyncClient, h: dict, precio: int = 11900) -> str:
    r = await cliente.post(
        "/api/v1/inventario/productos",
        json={"nombre": f"Agua {uuid4().hex[:5]}", "precio": precio, "stock_inicial": 50, "activo": True},
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _vender(cliente: AsyncClient, h: dict, producto_id: str, *, factura=True, metodo="efectivo", clave=None, cantidad=1, extra=None):
    cuerpo = {
        "metodo": metodo,
        "tipo_medio": "efectivo" if metodo == "efectivo" else "otro",
        "items": [{"tipo": "producto", "producto_id": producto_id, "descripcion": "Agua", "cantidad": cantidad}],
    }
    if factura:
        cuerpo["factura"] = {"cliente": CLIENTE}
    cuerpo.update(extra or {})
    return await cliente.post("/api/v1/caja/ventas", json=cuerpo, headers={**h, "X-Idempotency-Key": clave or str(uuid4())})


async def _transmitir(cliente: AsyncClient, h: dict, factura_id: str):
    return await cliente.post(
        f"/api/v1/facturacion/facturas/{factura_id}/transmitir", headers={**h, "X-Idempotency-Key": str(uuid4())}
    )


# ---------------------------------------------------------------------------------------------------------------
# Configuración y estado
# ---------------------------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_sin_habilitar_no_se_factura_y_el_cobro_no_se_registra(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica, habilitar=False)
    estado = (await cliente.get("/api/v1/facturacion/estado", headers=h)).json()
    assert estado["activa"] is False
    assert {"NO_HABILITADA", "SIN_CREDENCIALES", "SIN_RANGO_FACTURA", "SIN_RANGO_NOTA_CREDITO"} <= {f["codigo"] for f in estado["faltantes"]}
    prod = await _producto(cliente, h)
    r = await _vender(cliente, h, prod)
    assert r.status_code == 422
    assert r.json()["error"]["codigo"] == "FACTURACION_INACTIVA"
    # La venta se deshizo con la factura: no queda cobrada a medias.
    filas = await admin_sql("SELECT count(*) AS n FROM platform.ventas WHERE gimnasio_id = :g", g=gym.id)
    assert filas[0]["n"] == 0


@pytest.mark.asyncio
async def test_estado_nunca_expone_credenciales_y_el_jefe_configura_iva_y_medios(cliente: AsyncClient, fabrica: Fabrica):
    gym, h = await _gimnasio(cliente, fabrica, impuestos={}, medios={"efectivo": "10"})
    estado = (await cliente.get("/api/v1/facturacion/estado", headers=h)).json()
    texto = str(estado)
    assert "secreto" not in texto and "clave-factus" not in texto and "cred_" not in texto
    assert estado["activa"] is True
    assert set(estado["tipos_sin_iva"]) == {"membresia", "pase", "producto"}

    # Medio nuevo sin código DIAN: la facturación deja de estar activa (decisión 7).
    await admin_sql("UPDATE platform.tenant SET metodos_pago = '[\"efectivo\",\"nequi\"]'::jsonb WHERE id = :g", g=gym.id)
    estado = (await cliente.get("/api/v1/facturacion/estado", headers=h)).json()
    assert estado["activa"] is False
    assert any(f["codigo"] == "MEDIO_SIN_CODIGO_DIAN" for f in estado["faltantes"])

    r = await cliente.put(
        "/api/v1/facturacion/config",
        json={"version": estado["version"], "impuestos": {"membresia": "19", "pase": "5", "producto": "excluido"},
              "medios_dian": {"Efectivo": "10", "nequi": "47"}},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["activa"] is True
    assert r.json()["medios_dian"] == {"efectivo": "10", "nequi": "47"}
    # Versión vieja: conflicto.
    r = await cliente.put(
        "/api/v1/facturacion/config",
        json={"version": estado["version"], "impuestos": {}, "medios_dian": {}}, headers=h,
    )
    assert r.status_code == 409
    # Código que no está en el catálogo de la DIAN.
    r = await cliente.put(
        "/api/v1/facturacion/config",
        json={"version": estado["version"] + 1, "impuestos": {}, "medios_dian": {"nequi": "42x"}}, headers=h,
    )
    assert r.status_code == 422

    recepcion = await fabrica.crear_staff(gym, rol="recepcionista")
    hr = await _headers(cliente, gym, recepcion)
    r = await cliente.put("/api/v1/facturacion/config", json={"version": 2, "impuestos": {}, "medios_dian": {}}, headers=hr)
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_credenciales_cifradas_y_atadas_al_gimnasio():
    a, b = uuid4(), uuid4()
    dato = cifrar("secreto", a)
    assert b"secreto" not in dato
    assert descifrar(dato, a) == "secreto"
    with pytest.raises(CifradoNoDisponible):
        descifrar(dato, b)


# ---------------------------------------------------------------------------------------------------------------
# Emisión
# ---------------------------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_venta_con_factura_se_transmite_y_queda_aceptada(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h, precio=11900)
    r = await _vender(cliente, h, prod, cantidad=2)
    assert r.status_code == 201, r.text
    factura = r.json()["factura"]
    assert factura["estado"] == "pendiente" and factura["total"] == 23800

    r = await _transmitir(cliente, h, factura["id"])
    assert r.status_code == 200, r.text
    assert r.json()["estado"] == "aceptada"
    assert r.json()["numero"].startswith("SETP") and r.json()["cufe"] and r.json()["qr_url"]

    cuerpo = factus_falso.facturas()[0]
    assert cuerpo["numbering_range_id"] == 8
    assert "allowance_charges" not in cuerpo
    assert cuerpo["document"] == "01" and cuerpo["operation_type"] == "10"
    assert cuerpo["payment_details"] == [{"payment_form": "1", "payment_method_code": "10", "amount": "23800.00"}]
    item = cuerpo["items"][0]
    assert item["price"] == "10000.00" and item["quantity"] == "2.00"
    assert item["taxes"] == [{"code": "01", "rate": "19.00"}]
    assert cuerpo["cash_rounding_amount"] == "0.00"
    assert cuerpo["customer"]["identification_document_code"] == "13"
    assert cuerpo["customer"]["names"] == "Ana Pérez" and cuerpo["customer"]["legal_organization_code"] == "2"
    assert factus_falso.recibidos[0]["auth"] == "Bearer token-de-prueba"

    # Lo aceptado queda guardado en la base (lección de CaféPOS V47).
    filas = await admin_sql("SELECT estado, numero, cufe, aceptada_en FROM platform.facturas_electronicas WHERE id = :id", id=factura["id"])
    assert filas[0]["estado"] == "aceptada" and filas[0]["cufe"] and filas[0]["aceptada_en"]

    # Transmitir otra vez no la reenvía.
    r = await _transmitir(cliente, h, factura["id"])
    assert r.json()["estado"] == "aceptada"
    assert len(factus_falso.facturas()) == 1


@pytest.mark.asyncio
async def test_precio_con_iva_que_no_divide_exacto_usa_redondeo(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h, precio=10000)
    r = await _vender(cliente, h, prod)
    await _transmitir(cliente, h, r.json()["factura"]["id"])
    cuerpo = factus_falso.facturas()[0]
    assert cuerpo["items"][0]["price"] == "8403.36"
    # 8403.36 + 1596.64 = 10000.00
    assert Decimal(cuerpo["cash_rounding_amount"]) == Decimal("0.00")


@pytest.mark.asyncio
async def test_factura_aceptada_con_observaciones_las_guarda(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    factus_falso.modo_factura = "observaciones"
    r = await _vender(cliente, h, await _producto(cliente, h))
    r = await _transmitir(cliente, h, r.json()["factura"]["id"])
    assert r.json()["estado"] == "aceptada"
    assert "FAJ44b" in r.json()["observaciones_dian"]


@pytest.mark.asyncio
async def test_rechazo_queda_con_motivo_y_caida_queda_pendiente(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h)
    factus_falso.modo_factura = "caer_500"
    f1 = (await _vender(cliente, h, prod)).json()["factura"]
    r = await _transmitir(cliente, h, f1["id"])
    assert r.json()["estado"] == "pendiente" and "no está disponible" in r.json()["motivo"]

    factus_falso.modo_factura = "rechazar_422"
    f2 = (await _vender(cliente, h, prod)).json()["factura"]
    r = await _transmitir(cliente, h, f2["id"])
    assert r.json()["estado"] == "rechazada"
    assert "customer.identification" in r.json()["motivo"]

    # El Jefe corrige el comprador y la vuelve a enviar.
    r = await cliente.patch(
        f"/api/v1/facturacion/facturas/{f2['id']}/cliente",
        json={"cliente": {**CLIENTE, "documento": "79123456"}}, headers=h,
    )
    assert r.status_code == 200 and r.json()["estado"] == "pendiente"
    factus_falso.modo_factura = "aceptar"
    r = await _transmitir(cliente, h, f2["id"])
    assert r.json()["estado"] == "aceptada"
    assert factus_falso.facturas()[-1]["customer"]["identification"] == "79123456"


@pytest.mark.asyncio
async def test_iva_sin_configurar_o_medio_sin_codigo_no_cobra(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica, impuestos={"membresia": "19"})
    prod = await _producto(cliente, h)
    r = await _vender(cliente, h, prod)
    assert r.status_code == 422
    assert r.json()["error"]["codigo"] == "IVA_NO_CONFIGURADO"
    assert "productos" in r.json()["error"]["mensaje"]
    # Sin pedir factura, la venta sigue igual que siempre.
    assert (await _vender(cliente, h, prod, factura=False)).status_code == 201


@pytest.mark.asyncio
async def test_pago_mixto_manda_cada_medio_con_su_codigo(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h, precio=20000)
    r = await _vender(
        cliente, h, prod, metodo="mixto",
        extra={"tipo_medio": "mixto", "pagos": [
            {"metodo": "efectivo", "tipo_medio": "efectivo", "monto": 5000},
            {"metodo": "nequi", "tipo_medio": "otro", "monto": 15000},
        ]},
    )
    assert r.status_code == 201, r.text
    await _transmitir(cliente, h, r.json()["factura"]["id"])
    pagos = factus_falso.facturas()[0]["payment_details"]
    assert {(p["payment_method_code"], p["amount"]) for p in pagos} == {("10", "5000.00"), ("47", "15000.00")}


@pytest.mark.asyncio
async def test_reintento_del_cobro_no_duplica_la_factura(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h)
    clave = str(uuid4())
    a = await _vender(cliente, h, prod, clave=clave)
    b = await _vender(cliente, h, prod, clave=clave)
    assert a.json()["factura"]["id"] == b.json()["factura"]["id"]
    filas = await admin_sql("SELECT count(*) AS n FROM platform.facturas_electronicas WHERE gimnasio_id = :g", g=gym.id)
    assert filas[0]["n"] == 1


@pytest.mark.asyncio
async def test_membresia_vendida_con_factura(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    plan = await cliente.post("/api/v1/planes", json={"nombre": f"Mensual {uuid4().hex[:4]}", "precio": 119000, "duracion_dias": 30, "tipo": "individual"}, headers=h)
    dep = await cliente.post("/api/v1/deportistas", json={"tipo_documento": "CE", "documento": "E123456", "nombre": "Luis Gómez", "telefono": "3001234567", "consentimiento_1581": True}, headers=h)
    r = await cliente.post(
        "/api/v1/membresias/asignar",
        json={"deportista_id": dep.json()["id"], "plan_id": plan.json()["id"],
              "pago": {"monto": 119000, "metodo": "nequi", "tipo_medio": "otro", "factura": {}}},
        headers={**h, "X-Idempotency-Key": str(uuid4())},
    )
    assert r.status_code == 201, r.text
    factura = r.json()["pago"]["factura"]
    assert factura and factura["estado"] == "pendiente"
    r = await _transmitir(cliente, h, factura["id"])
    assert r.json()["estado"] == "aceptada"
    cuerpo = factus_falso.facturas()[0]
    # Sin datos explícitos, el comprador es el deportista.
    assert cuerpo["customer"]["identification_document_code"] == "22" and cuerpo["customer"]["identification"] == "E123456"
    assert cuerpo["items"][0]["name"].startswith("Membresía Mensual")
    assert cuerpo["items"][0]["price"] == "100000.00"
    assert cuerpo["payment_details"][0]["payment_method_code"] == "47"


@pytest.mark.asyncio
async def test_factura_a_empresa_con_nit(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    prod = await _producto(cliente, h)
    r = await _vender(cliente, h, prod, extra={"factura": {"cliente": {"tipo_documento": "NIT", "documento": "900555111", "dv": "3", "nombre": "Empresa SAS"}}})
    assert r.status_code == 201, r.text
    await _transmitir(cliente, h, r.json()["factura"]["id"])
    c = factus_falso.facturas()[0]["customer"]
    assert c == {"identification_document_code": "31", "identification": "900555111", "legal_organization_code": "1",
                 "tribute_code": "ZZ", "company": "Empresa SAS", "dv": "3"}
    # Validación del comprador.
    r = await _vender(cliente, h, prod, extra={"factura": {"cliente": {"tipo_documento": "CC", "documento": "12.3a", "nombre": "X"}}})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_documento_aceptado_es_inmutable(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    from sqlalchemy import text
    from app.core.database import async_session_maker
    gym, h = await _gimnasio(cliente, fabrica)
    r = await _vender(cliente, h, await _producto(cliente, h))
    fid = r.json()["factura"]["id"]
    await _transmitir(cliente, h, fid)
    async with async_session_maker() as s:
        await s.execute(text("SELECT set_config('app.gimnasio_id', :g, true)"), {"g": str(gym.id)})
        with pytest.raises(Exception):
            await s.execute(text("UPDATE platform.facturas_electronicas SET cufe = 'otro' WHERE id = :id"), {"id": fid})
        await s.rollback()
    async with async_session_maker() as s:
        await s.execute(text("SELECT set_config('app.gimnasio_id', :g, true)"), {"g": str(gym.id)})
        with pytest.raises(Exception):
            await s.execute(text("DELETE FROM platform.facturas_electronicas WHERE id = :id"), {"id": fid})
        await s.rollback()


# ---------------------------------------------------------------------------------------------------------------
# Anulación y notas crédito (decisión 4)
# ---------------------------------------------------------------------------------------------------------------
async def _anular(cliente: AsyncClient, h: dict, venta_id: str):
    return await cliente.post(
        f"/api/v1/caja/ventas/{venta_id}/anular",
        json={"motivo": "Cliente devolvió", "tipo_medio_reembolso": "efectivo"},
        headers={**h, "X-Idempotency-Key": str(uuid4())},
    )


@pytest.mark.asyncio
async def test_anular_venta_facturada_solo_el_jefe_y_nace_la_nota(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    r = await _vender(cliente, h, await _producto(cliente, h))
    venta = r.json()
    await _transmitir(cliente, h, venta["factura"]["id"])

    recepcion = await fabrica.crear_staff(gym, rol="recepcionista")
    await admin_sql(
        "UPDATE platform.permisos_rol SET puede_eliminar = true WHERE gimnasio_id = :g AND rol = 'recepcionista' AND submodulo = 'caja'",
        g=gym.id,
    )
    hr = await _headers(cliente, gym, recepcion)
    r = await _anular(cliente, hr, venta["id"])
    assert r.status_code == 403
    assert r.json()["error"]["codigo"] == "ANULACION_FACTURADA_SOLO_JEFE"

    r = await _anular(cliente, h, venta["id"])
    assert r.status_code == 200, r.text
    nota_id = r.json()["nota_credito_id"]
    assert nota_id
    r = await cliente.post(f"/api/v1/facturacion/notas-credito/{nota_id}/transmitir", headers={**h, "X-Idempotency-Key": str(uuid4())})
    assert r.status_code == 200, r.text
    assert r.json()["estado"] == "aceptada"
    nota = factus_falso.notas()[0]
    assert nota["correction_concept_code"] == "2"
    assert nota["bill_number"].startswith("SETP")
    assert nota["numbering_range_id"] == 9
    detalle = (await cliente.get(f"/api/v1/facturacion/facturas/{venta['factura']['id']}", headers=h)).json()
    assert detalle["nota_credito"]["estado"] == "aceptada"


@pytest.mark.asyncio
async def test_anular_con_factura_sin_aceptar_la_cancela_sin_transmitir(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    venta = (await _vender(cliente, h, await _producto(cliente, h))).json()
    r = await _anular(cliente, h, venta["id"])
    assert r.status_code == 200 and r.json()["nota_credito_id"] is None
    r = await _transmitir(cliente, h, venta["factura"]["id"])
    assert r.json()["estado"] == "cancelada"
    assert factus_falso.recibidos == []


@pytest.mark.asyncio
async def test_anular_no_espera_a_factus_caido(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    venta = (await _vender(cliente, h, await _producto(cliente, h))).json()
    await _transmitir(cliente, h, venta["factura"]["id"])
    factus_falso.modo_nota = "caer_500"
    r = await _anular(cliente, h, venta["id"])
    assert r.status_code == 200
    r = await cliente.post(f"/api/v1/facturacion/notas-credito/{r.json()['nota_credito_id']}/transmitir", headers={**h, "X-Idempotency-Key": str(uuid4())})
    assert r.json()["estado"] == "pendiente"


# ---------------------------------------------------------------------------------------------------------------
# Facturar después, permisos, aislamiento y reintento automático
# ---------------------------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_facturar_un_cobro_del_mismo_dia(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    venta = (await _vender(cliente, h, await _producto(cliente, h), factura=False)).json()
    assert venta["factura"] is None
    clave = str(uuid4())
    cuerpo = {"venta_id": venta["id"], "cliente": CLIENTE}
    r = await cliente.post("/api/v1/facturacion/facturas", json=cuerpo, headers={**h, "X-Idempotency-Key": clave})
    assert r.status_code == 201, r.text
    r2 = await cliente.post("/api/v1/facturacion/facturas", json=cuerpo, headers={**h, "X-Idempotency-Key": clave})
    assert r2.json()["id"] == r.json()["id"]
    r3 = await cliente.post("/api/v1/facturacion/facturas", json=cuerpo, headers={**h, "X-Idempotency-Key": str(uuid4())})
    assert r3.status_code == 409 and r3.json()["error"]["codigo"] == "YA_FACTURADO"

    # Un cobro de ayer ya no se factura.
    otra = (await _vender(cliente, h, await _producto(cliente, h), factura=False)).json()
    await admin_sql("UPDATE platform.ventas SET created_at = now() - interval '2 days' WHERE id = :id", id=otra["id"])
    r = await cliente.post("/api/v1/facturacion/facturas", json={"venta_id": otra["id"], "cliente": CLIENTE}, headers={**h, "X-Idempotency-Key": str(uuid4())})
    assert r.status_code == 422 and r.json()["error"]["codigo"] == "FUERA_DE_PLAZO"

    # Recepción no tiene el permiso `facturacion` (cerrado por defecto).
    recepcion = await fabrica.crear_staff(gym, rol="recepcionista")
    hr = await _headers(cliente, gym, recepcion)
    assert (await cliente.get("/api/v1/facturacion/facturas", headers=hr)).status_code == 403


@pytest.mark.asyncio
async def test_listado_y_detalle_no_cruzan_gimnasios(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    _, h = await _gimnasio(cliente, fabrica)
    venta = (await _vender(cliente, h, await _producto(cliente, h))).json()
    lista = (await cliente.get("/api/v1/facturacion/facturas", headers=h)).json()
    assert lista["total"] == 1 and lista["items"][0]["cliente_documento"] == "1032456789"
    _, h_otro = await _gimnasio(cliente, fabrica)
    assert (await cliente.get(f"/api/v1/facturacion/facturas/{venta['factura']['id']}", headers=h_otro)).status_code == 404
    assert (await _transmitir(cliente, h_otro, venta["factura"]["id"])).status_code == 404
    assert (await cliente.get("/api/v1/facturacion/facturas", headers=h_otro)).json()["total"] == 0


@pytest.mark.asyncio
async def test_el_trabajo_de_reintento_transmite_lo_olvidado(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    gym, h = await _gimnasio(cliente, fabrica)
    venta = (await _vender(cliente, h, await _producto(cliente, h))).json()
    fid = venta["factura"]["id"]
    ref = (await admin_sql("SELECT reference_code FROM platform.facturas_electronicas WHERE id = :id", id=fid))[0]["reference_code"]
    enviadas = lambda: [c for c in factus_falso.facturas() if c["reference_code"] == ref]  # noqa: E731
    # Recién creada no la toca (quien cobró la está transmitiendo). Otros gimnasios de prueba pueden tener pendientes.
    await trabajo.una_ronda()
    assert enviadas() == []
    await admin_sql("UPDATE platform.facturas_electronicas SET created_at = now() - interval '10 minutes' WHERE id = :id", id=fid)
    await trabajo.una_ronda()
    filas = await admin_sql("SELECT estado, intentos FROM platform.facturas_electronicas WHERE id = :id", id=fid)
    assert filas[0]["estado"] == "aceptada" and filas[0]["intentos"] == 1

    # Agotados los intentos, se queda quieta.
    factus_falso.modo_factura = "caer_500"
    otra = (await _vender(cliente, h, await _producto(cliente, h))).json()["factura"]["id"]
    await admin_sql("UPDATE platform.facturas_electronicas SET created_at = now() - interval '10 minutes', intentos = 5 WHERE id = :id", id=otra)
    ref = (await admin_sql("SELECT reference_code FROM platform.facturas_electronicas WHERE id = :id", id=otra))[0]["reference_code"]
    await trabajo.una_ronda()
    assert enviadas() == []


@pytest.mark.asyncio
async def test_reserva_evita_doble_transmision(cliente: AsyncClient, fabrica: Fabrica, factus_falso):
    import asyncio
    from app.modules.facturacion.service import FacturacionService
    gym, h = await _gimnasio(cliente, fabrica)
    fid = (await _vender(cliente, h, await _producto(cliente, h))).json()["factura"]["id"]
    resultados = await asyncio.gather(*[FacturacionService.transmitir_factura(gym.id, fid) for _ in range(3)])
    assert len(factus_falso.facturas()) == 1
    assert "aceptada" in {r.estado for r in resultados}
