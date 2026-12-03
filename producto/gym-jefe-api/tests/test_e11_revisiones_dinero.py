"""Escritorio · fase 3B (parte 2): bandeja "Por revisar" con dinero. Aplicar, ajustar y anular con devolución (E-31, §5.1)."""
from datetime import timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient

from tests.conftest import Fabrica
from tests.sync_util import API, descargar_todo, estacion_activa, sql
from tests import sync_util as u
from tests.test_e9_sync_caja import abrir, cerrar, enviar, item_producto, producto, venta
from tests.test_e10_sync_membresias import _membresia, _pago, hoy, renovar, vender

pytestmark = pytest.mark.asyncio

REVISIONES = f"{API}/sync/revisiones"


async def _pendiente(cliente: AsyncClient, hj: dict, entidad_id: str) -> dict:
    r = await cliente.get(REVISIONES, params={"estado": "pendiente_revision"}, headers=hj)
    assert r.status_code == 200, r.text
    return next(x for x in r.json()["items"] if x["entidad_id"] == entidad_id)


async def _revisar(cliente: AsyncClient, hj: dict, revision_id: str, cuerpo: dict, clave: str | None = None):
    headers = {**hj, **({"X-Idempotency-Key": clave} if clave else {})}
    return await cliente.post(f"{REVISIONES}/{revision_id}/revisar", json=cuerpo, headers=headers)


async def _venta_con_precio_distinto(cliente, gym, jefe, he, stock=5):
    pid = await producto(gym.id, stock=stock, precio=3500)  # la estación aún tenía 3.000
    t = abrir(jefe["id"], base=10000)
    v = venta(jefe["id"], t, [item_producto(pid, precio=3000, cantidad=2)], valor_recibido=6000)
    res = await enviar(cliente, he, t, v)
    assert res[1]["resultado"] == "pendiente_revision", res
    return pid, t, v


async def test_aplicar_cierra_la_revision_una_sola_vez_y_no_cambia_el_cobro(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    pid, t, v = await _venta_con_precio_distinto(cliente, gym, jefe, he)
    rev = await _pendiente(cliente, hj, v["id"])
    assert rev["resoluciones_posibles"] == ["aplicar", "anular"] and rev["ajustes_posibles"] == []

    # Un cobro no se cierra con "visto" ni con un ajuste que no le corresponde.
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "visto", "nota": "Lo vi"})
    assert r.status_code == 409 and r.json()["error"]["codigo"] == "RESOLUCION_NO_DISPONIBLE"
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "ajustar", "nota": "Ajuste", "ajuste": {"tipo": "fecha_estacion"}})
    assert r.status_code == 409 and r.json()["error"]["codigo"] == "RESOLUCION_NO_DISPONIBLE"

    clave = str(uuid4())
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "aplicar", "nota": "Precio viejo, se acepta"}, clave)
    assert r.status_code == 200, r.text
    assert (r.json()["estado_revision"], r.json()["resolucion"], r.json()["resoluciones_posibles"]) == ("revisado", "aplicar", [])
    # El reintento con la misma clave devuelve lo mismo; sin clave, ya está revisada.
    r2 = await _revisar(cliente, hj, rev["id"], {"resolucion": "aplicar", "nota": "Precio viejo, se acepta"}, clave)
    assert r2.status_code == 200 and r2.json()["revisado_en"] == r.json()["revisado_en"]
    r3 = await _revisar(cliente, hj, rev["id"], {"resolucion": "aplicar", "nota": "Otra vez"})
    assert r3.status_code == 409 and r3.json()["error"]["codigo"] == "REVISION_YA_REVISADA"

    venta_db = (await sql(gym.id, "SELECT total, anulada FROM platform.ventas WHERE id = :v", {"v": v["id"]}))[0]
    assert (float(venta_db["total"]), venta_db["anulada"]) == (6000, False)
    assert "REVISAR_SYNC" in [a["accion"] for a in await u.acciones_auditoria(gym.id)]


async def test_anular_con_devolucion_reversa_en_el_turno_abierto_de_la_web(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    pid, t, v = await _venta_con_precio_distinto(cliente, gym, jefe, he, stock=5)
    rev = await _pendiente(cliente, hj, v["id"])

    # Con la caja abierta en la estación, la web no tiene turno donde registrar la devolución.
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "anular", "nota": "Se devuelve al cliente"})
    assert r.status_code == 409 and r.json()["error"]["codigo"] == "CAJA_EN_ESTACION", r.text
    assert (await _pendiente(cliente, hj, v["id"]))["estado_revision"] == "pendiente_revision"

    # La estación cierra; el Jefe abre su turno en la web y anula.
    assert (await enviar(cliente, he, cerrar(jefe["id"], t, contado=16000, esperado=16000)))[0]["resultado"] == "aplicada"
    r = await cliente.post(f"{API}/caja/turnos/abrir", json={"base_inicial": 20000}, headers=hj)
    assert r.status_code == 201, r.text
    turno_web = r.json()["id"]
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "anular", "nota": "Se devuelve al cliente"}, str(uuid4()))
    assert r.status_code == 200, r.text
    assert r.json()["resolucion"] == "anular" and r.json()["ajuste"]["venta_id"] == v["id"]

    venta_db = (await sql(gym.id, "SELECT anulada, motivo_anulacion FROM platform.ventas WHERE id = :v", {"v": v["id"]}))[0]
    assert venta_db["anulada"] is True and "Se devuelve al cliente" in venta_db["motivo_anulacion"]
    dev = await sql(gym.id, "SELECT turno_devolucion_id::text t, monto, tipo_medio_reembolso m FROM platform.devoluciones WHERE venta_original_id = :v",
                    {"v": v["id"]})
    assert [(d["t"], float(d["monto"]), d["m"]) for d in dev] == [(turno_web, 6000, "efectivo")]
    # El stock vuelve (estaba en 3 tras vender 2).
    assert (await sql(gym.id, "SELECT stock FROM platform.productos WHERE id = :p", {"p": pid}))[0]["stock"] == 5
    # El turno cerrado de la estación no cambió (P-11).
    turno_est = (await sql(gym.id, "SELECT estado, efectivo_contado FROM platform.turnos_caja WHERE id = :t", {"t": t["id"]}))[0]
    assert turno_est["estado"] == "cerrado" and float(turno_est["efectivo_contado"]) == 16000


async def test_ajustar_deja_la_fecha_que_calculo_la_estacion(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id)
    plan = await u.plan(gym.id)
    mem = await u.membresia(gym.id, dep, plan, vence_en_dias=-2)
    venc = hoy() - timedelta(days=2)
    await sql(gym.id, """INSERT INTO platform.checkins (gimnasio_id, deportista_id, tipo, metodo, resultado, ts_utc)
                         VALUES (:g, :d, 'ingreso', 'manual', 'alerta_mora', now() - interval '1 day')""", {"g": gym.id, "d": dep})
    t = abrir(jefe["id"])
    fecha_estacion = hoy() + timedelta(days=30)
    r = renovar(jefe["id"], t, str(mem), dep, venc, fecha_estacion)
    res = await enviar(cliente, he, t, r)
    assert res[1]["revision"]["motivo_codigo"] == "FECHA_RENOVACION_DISTINTA"
    assert (await _membresia(gym.id, mem))["fecha_vencimiento"] == venc + timedelta(days=30)

    rev = await _pendiente(cliente, hj, r["id"])
    assert rev["resoluciones_posibles"] == ["aplicar", "ajustar", "anular"] and rev["ajustes_posibles"] == ["fecha_estacion"]
    resp = await _revisar(cliente, hj, rev["id"], {"resolucion": "ajustar", "nota": "Se le prometió desde hoy",
                                                   "ajuste": {"tipo": "fecha_estacion"}})
    assert resp.status_code == 200, resp.text
    assert resp.json()["ajuste"]["despues"]["fecha_vencimiento"] == fecha_estacion.isoformat()
    assert (await _membresia(gym.id, mem))["fecha_vencimiento"] == fecha_estacion


async def test_ajustar_pasa_los_dias_a_la_membresia_vigente(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    plan = await u.plan(gym.id)
    dep = await u.deportista(gym.id, nombre="Luis")
    previa = await u.membresia(gym.id, dep, plan, vence_en_dias=20)
    t = abrir(jefe["id"], base=0)
    v = vender(jefe["id"], t, dep, plan)
    res = await enviar(cliente, he, t, v)
    assert res[1]["revision"]["motivo_codigo"] == "MEMBRESIA_YA_EXISTIA", res
    nueva = v["payload"]["membresia_id"]

    rev = await _pendiente(cliente, hj, v["id"])
    assert rev["ajustes_posibles"] == ["mover_a_membresia"]
    destinos = (await cliente.get(f"{REVISIONES}/{rev['id']}/destinos", headers=hj)).json()
    assert [d["id"] for d in destinos] == [str(previa)]

    # Destino que no es del cliente: se rechaza.
    otro = await u.membresia(gym.id, await u.deportista(gym.id, nombre="Ana"), plan, vence_en_dias=5)
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "ajustar", "nota": "Mover días",
                                               "ajuste": {"tipo": "mover_a_membresia", "membresia_destino_id": str(otro)}})
    assert r.status_code == 422 and r.json()["error"]["codigo"] == "MEMBRESIA_DESTINO_INVALIDA"

    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "ajustar", "nota": "Era una renovación",
                                               "ajuste": {"tipo": "mover_a_membresia", "membresia_destino_id": str(previa)}})
    assert r.status_code == 200, r.text
    pago = await _pago(gym.id, v["id"])
    assert (str(pago["membresia_id"]), pago["es_venta"], pago["dias_agregados"], float(pago["monto"])) == (str(previa), False, 30, 80000)
    assert (await _membresia(gym.id, previa))["fecha_vencimiento"] == hoy() + timedelta(days=50)
    assert (await _membresia(gym.id, nueva))["cancelada"] is True


async def test_un_turno_solo_se_aplica_y_la_estacion_descarga_el_estado(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    r = await cliente.post(f"{API}/caja/turnos/abrir", json={"base_inicial": 0}, headers=hj)
    assert r.status_code == 201, r.text
    t = abrir(jefe["id"], sin_confirmar=True)
    res = await enviar(cliente, he, t)
    assert res[0]["revision"]["motivo_codigo"] == "TURNO_SIMULTANEO"
    rev = await _pendiente(cliente, hj, t["id"])
    assert rev["resoluciones_posibles"] == ["aplicar"]
    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "anular", "nota": "No aplica"})
    assert r.status_code == 409 and r.json()["error"]["codigo"] == "RESOLUCION_NO_DISPONIBLE"

    cambios, _, _ = await descargar_todo(cliente, he)
    bajada = [x for x in cambios["revisiones"] if x["id"] == rev["id"]]
    assert len(bajada) == 1 and bajada[0]["operacion_id"] == t["id"] and bajada[0]["estado_revision"] == "pendiente_revision"

    r = await _revisar(cliente, hj, rev["id"], {"resolucion": "aplicar", "nota": "Cada uno cerró con su arqueo"})
    assert r.status_code == 200, r.text
    cambios, _, _ = await descargar_todo(cliente, he)
    bajada = [x for x in cambios["revisiones"] if x["id"] == rev["id"]][0]
    assert (bajada["estado_revision"], bajada["resolucion"], bajada["nota_revision"]) == ("revisado", "aplicar", "Cada uno cerró con su arqueo")
    assert bajada["revisado_por_nombre"] == "Staff jefe"
    assert set(bajada) == {"id", "operacion_id", "motivo_codigo", "motivo", "estado_revision", "resolucion",
                           "revisado_por_nombre", "revisado_en", "nota_revision"}

    # Otra estación del mismo gimnasio no recibe las revisiones de esta.
    he2 = await u.activar(cliente, gym, await u.crear_estacion(cliente, hj))
    cambios2, _, _ = await descargar_todo(cliente, he2)
    assert cambios2["revisiones"] == []
