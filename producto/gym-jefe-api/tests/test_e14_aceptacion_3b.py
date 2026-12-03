"""
Escritorio · criterio de terminado de la fase 3B (parte 2), del lado del servidor (plan de dic-2026, §5.1, sin
anulaciones en la estación por decisión de Juan del 2-dic):

Un día de caja sin red de una estación (turno, ventas en efectivo, otro medio y mixto, renovaciones y venta de
plan, egresos y cierre) llega al reconectar en lotes desordenados por la red, con una respuesta perdida y todo
reenviado. El turno del servidor queda igual al de la estación peso por peso y por medio de pago, sin duplicados.
Tres conflictos provocados (precio distinto, fecha de renovación distinta y un cierre forzado del Jefe a mitad
del día) terminan por revisar sin perder un peso; el Jefe los resuelve en la bandeja (aplicar, ajustar y anular
con devolución) y la estación descarga cómo quedaron.
"""
from collections import defaultdict
from datetime import timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient

from tests.conftest import Fabrica
from tests.sync_util import API, descargar_todo, estacion_activa, sql
from tests import sync_util as u
from tests.test_e9_sync_caja import _resumen, abrir, cerrar, egreso, enviar, item_pase, item_producto, producto, venta
from tests.test_e10_sync_membresias import hoy, renovar, vender

pytestmark = pytest.mark.asyncio

NEQUI = "Nequi"


def _por_medio(ops: list) -> dict:
    """Lo que la estación calcula de sus propios cobros: efectivo y otro, sumando las partes de un pago mixto."""
    total = defaultdict(int)
    for o in ops:
        p = o["payload"]
        monto = p.get("total", p.get("precio_cobrado"))
        if o["tipo"] not in ("venta", "membresia_renovar", "membresia_vender"):
            continue
        clase = "ventas" if o["tipo"] == "venta" else "membresias"
        if p["tipo_medio"] == "mixto":
            for m in p["pagos"]:
                total[(clase, m["tipo_medio"])] += m["monto"]
        else:
            total[(clase, p["tipo_medio"])] += monto
    return total


async def test_un_dia_sin_red_con_conflictos_queda_igual_y_se_resuelve_en_la_bandeja(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    s = jefe["id"]
    agua = await producto(gym.id, stock=50, precio=3000)
    cara = await producto(gym.id, stock=50, precio=4500)  # la estación aún la tenía a 4.000: PRECIO_DISTINTO
    plan = await u.plan(gym.id)
    clientes = [await u.deportista(gym.id, nombre=f"Cliente {i}") for i in range(4)]
    m_al_dia = await u.membresia(gym.id, clientes[0], plan, vence_en_dias=5)
    m_en_gracia = await u.membresia(gym.id, clientes[1], plan, vence_en_dias=-2)
    # El cliente 1 entró en la gracia por la web: la estación no lo sabía y calculará otra fecha.
    await sql(gym.id, """INSERT INTO platform.checkins (gimnasio_id, deportista_id, tipo, metodo, resultado, ts_utc)
                         VALUES (:g, :d, 'ingreso', 'manual', 'alerta_mora', now() - interval '1 day')""", {"g": gym.id, "d": clientes[1]})

    # ---- Mañana sin red: turno 1 ----
    t1 = abrir(s, base=50000, sin_confirmar=True)
    v1 = venta(s, t1, [item_producto(agua, cantidad=3)], valor_recibido=10000)
    v2 = venta(s, t1, [item_pase("pase_dia", 15000)], tipo_medio="mixto", metodo="mixto", deportista_id=clientes[2],
               pagos=[{"metodo": "Efectivo", "tipo_medio": "efectivo", "monto": 5000}, {"metodo": NEQUI, "tipo_medio": "otro", "monto": 10000}])
    v3 = venta(s, t1, [item_producto(cara, precio=4000, cantidad=2)], tipo_medio="otro", metodo=NEQUI)  # precio viejo
    r1 = renovar(s, t1, str(m_al_dia), clientes[0], hoy() + timedelta(days=5), hoy() + timedelta(days=35), valor_recibido=80000)
    r2 = renovar(s, t1, str(m_en_gracia), clientes[1], hoy() - timedelta(days=2), hoy() + timedelta(days=30),
                 tipo_medio="otro", metodo=NEQUI)  # fecha distinta
    e1 = egreso(s, t1, 8000, "Compra de hielo")
    manana = [t1, v1, v2, v3, r1, r2, e1]

    # La mañana sí tuvo red: subió al turno 1.
    res = await enviar(cliente, he, *manana)
    assert [x["resultado"] for x in res] == ["aplicada", "aplicada", "aplicada", "pendiente_revision", "aplicada", "pendiente_revision", "aplicada"], res

    # Se cae la red. El Jefe cierra a la fuerza el turno 1 desde la web; la estación, sin saberlo, lo sigue usando.
    r = await cliente.post(f"{API}/caja/turnos/{t1['id']}/cierre-forzado", json={"motivo": "La estación no responde"}, headers=hj)
    assert r.status_code == 200, r.text
    tarde_t1 = [venta(s, t1, [item_pase("pase_clase", 12000)], valor_recibido=12000), vender(s, t1, clientes[3], plan)]
    cierre_t1 = cerrar(s, t1, contado=0, esperado=0)
    # Tarde: la estación cierra y abre su turno 2.
    t2 = abrir(s, base=20000, sin_confirmar=True)
    v_t2 = venta(s, t2, [item_producto(agua, cantidad=1)], valor_recibido=3000)
    e_t2 = egreso(s, t2, 2000, "Bolsas de basura")
    sin_red = tarde_t1 + [cierre_t1, t2, v_t2, e_t2]
    dia = manana + sin_red

    # ---- Reconexión: la red parte lo de la tarde en lotes; una respuesta se pierde y todo se reenvía ----
    res = await enviar(cliente, he, *sin_red[:2])
    assert [x["resultado"] for x in res] == ["retenida", "retenida"], res   # E-42: esperan el turno 2
    await enviar(cliente, he, *sin_red)
    await enviar(cliente, he, *sin_red)
    res = await enviar(cliente, he, *dia)
    assert {x["resultado"] for x in res} == {"duplicada"}, res

    # ---- Conteos iguales ----
    turnos = {t1["id"]: manana[1:], t2["id"]: tarde_t1 + [v_t2, e_t2]}  # lo de la tarde en t1 fue al turno 2 (E-42)
    for turno_id, ops in turnos.items():
        servidor = await _resumen(cliente, hj, turno_id)
        esperado = _por_medio(ops)
        assert float(servidor["ventas_efectivo"]) == esperado[("ventas", "efectivo")], turno_id
        assert float(servidor["ventas_otro"]) == esperado[("ventas", "otro")], turno_id
        assert float(servidor["pagos_membresia_efectivo"]) == esperado[("membresias", "efectivo")], turno_id
        assert float(servidor["pagos_membresia_otro"]) == esperado[("membresias", "otro")], turno_id
        egresos = sum(o["payload"]["monto"] for o in ops if o["tipo"] == "egreso")
        assert float(servidor["egresos_efectivo"]) == egresos, turno_id
    ventas_enviadas = [o["id"] for o in dia if o["tipo"] == "venta"]
    pagos_enviados = [o["id"] for o in dia if o["tipo"].startswith("membresia_")]
    conteo = (await sql(gym.id, """SELECT (SELECT count(*) FROM platform.ventas) v, (SELECT count(*) FROM platform.pagos_membresia) p,
                                          (SELECT count(*) FROM platform.egresos_caja) e,
                                          (SELECT count(*) FROM platform.sync_operaciones) o"""))[0]
    assert (conteo["v"], conteo["p"], conteo["e"]) == (len(ventas_enviadas), len(pagos_enviados), 2)
    assert conteo["o"] == len(dia), "cada operación quedó registrada una sola vez"
    stock = (await sql(gym.id, "SELECT stock FROM platform.productos WHERE id = :p", {"p": agua}))[0]["stock"]
    assert stock == 50 - 3 - 1

    # ---- Bandeja: los conflictos con dinero se resuelven en la web ----
    pendientes = (await cliente.get(f"{API}/sync/revisiones", params={"limit": 100}, headers=hj)).json()["items"]
    por_entidad = {x["entidad_id"]: x for x in pendientes}
    precio = por_entidad[v3["id"]]
    fecha = por_entidad[r2["id"]]
    tarde = por_entidad[tarde_t1[0]["id"]]
    assert precio["motivo_codigo"] == "PRECIO_DISTINTO"
    assert "FECHA_RENOVACION_DISTINTA" in {fecha["motivo_codigo"]} | {o["motivo_codigo"] for o in fecha["detalle"].get("otros_motivos", [])}
    assert tarde["motivo_codigo"] == "TURNO_CERRADO_EN_SERVIDOR"

    async def resolver(rev, cuerpo):
        r = await cliente.post(f"{API}/sync/revisiones/{rev['id']}/revisar", json=cuerpo,
                               headers={**hj, "X-Idempotency-Key": str(uuid4())})
        assert r.status_code == 200, r.text
        return r.json()

    await resolver(precio, {"resolucion": "aplicar", "nota": "Precio viejo, se acepta"})
    await resolver(fecha, {"resolucion": "ajustar", "nota": "Se respeta lo que dijo recepción", "ajuste": {"tipo": "fecha_estacion"}})
    m = (await sql(gym.id, "SELECT fecha_vencimiento FROM platform.membresias WHERE id = :m", {"m": m_en_gracia}))[0]
    assert m["fecha_vencimiento"] == hoy() + timedelta(days=30)
    # Anular con devolución necesita un turno de la web: la estación cierra el suyo y el Jefe abre en la web.
    assert (await enviar(cliente, he, cerrar(s, t2, contado=0, esperado=0)))[0]["resultado"] in ("aplicada", "pendiente_revision")
    assert (await cliente.post(f"{API}/caja/turnos/abrir", json={"base_inicial": 50000}, headers=hj)).status_code == 201
    await resolver(tarde, {"resolucion": "anular", "nota": "Se devolvió al cliente"})
    devuelto = await sql(gym.id, "SELECT sum(monto) s FROM platform.devoluciones WHERE venta_original_id = :v", {"v": tarde_t1[0]["id"]})
    assert float(devuelto[0]["s"]) == 12000

    # ---- La estación descarga cómo quedó cada revisión ----
    cambios, _, _ = await descargar_todo(cliente, he)
    bajadas = {x["operacion_id"]: x for x in cambios["revisiones"]}
    assert (bajadas[v3["id"]]["resolucion"], bajadas[r2["id"]]["resolucion"], bajadas[tarde_t1[0]["id"]]["resolucion"]) == (
        "aplicar", "ajustar", "anular")
