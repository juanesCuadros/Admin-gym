"""
Línea móvil · Mi rutina (solo lectura) y alertas del socio (decisiones 7 y 8 de Juan).

Las alertas salen del estado del deportista de los requisitos GW (módulo 00) con los parámetros de cada gimnasio;
también se corrige que el portal usaba `valor or 3` y `valor or 5` (con 0 días de gracia daba 3).
"""
from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import text

from tests.conftest import Fabrica
from tests.portal_util import API, auth, crear_socio, entrar


def _hoy():
    return datetime.now(ZoneInfo("America/Bogota")).date()


async def _membresia(fabrica: Fabrica, gym_id, dep_id, *, vence, cancelada=False, congelada_hasta=None):
    plan_id, m_id = uuid4(), uuid4()
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(
            text("""
                INSERT INTO platform.planes (id, gimnasio_id, nombre, precio, duracion_dias, tipo)
                VALUES (:id, :g, :n, 90000, 30, 'individual')
            """),
            {"id": plan_id, "g": gym_id, "n": f"Plan {plan_id.hex[:6]}"},
        )
        await conn.execute(
            text("""
                INSERT INTO platform.membresias (id, gimnasio_id, deportista_id, plan_id, fecha_inicio, fecha_vencimiento, cancelada)
                VALUES (:id, :g, :d, :p, :ini, :venc, :c)
            """),
            {"id": m_id, "g": gym_id, "d": dep_id, "p": plan_id, "ini": vence - timedelta(days=30), "venc": vence, "c": cancelada},
        )
        if congelada_hasta:
            await conn.execute(
                text("INSERT INTO platform.congelamientos (gimnasio_id, membresia_id, fecha_inicio, fecha_fin) VALUES (:g, :m, :i, :f)"),
                {"g": gym_id, "m": m_id, "i": _hoy() - timedelta(days=1), "f": congelada_hasta},
            )
    return m_id


async def _parametros(fabrica: Fabrica, gym_id, *, gracia: int, umbral: int):
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(
            text("UPDATE platform.tenant SET dias_gracia_mora = :g, dias_umbral_por_vencer = :u WHERE id = :id"),
            {"g": gracia, "u": umbral, "id": gym_id},
        )


async def _alertas(cliente, socio):
    token = (await entrar(cliente, socio))["access_token"]
    r = await cliente.get(f"{API}/portal/alertas", headers=auth(token))
    assert r.status_code == 200, r.text
    return r.json()


async def test_por_vencer_usa_el_umbral_del_gimnasio(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    await _parametros(fabrica, gym.id, gracia=3, umbral=3)
    socio = await crear_socio(gym)
    await _membresia(fabrica, gym.id, socio.id, vence=_hoy() + timedelta(days=3))
    j = await _alertas(cliente, socio)
    assert j["estado"] == "por_vencer"
    [a] = j["alertas"]
    assert a["codigo"] == "MEMBRESIA_POR_VENCER" and a["dias"] == 3 and a["titulo"] == "Tu plan vence en 3 días"

    otro = await crear_socio(gym)
    await _membresia(fabrica, gym.id, otro.id, vence=_hoy() + timedelta(days=4))
    j = await _alertas(cliente, otro)
    assert j["estado"] == "activo" and j["alertas"] == []


async def test_con_cero_dias_de_gracia_vencio_ayer_es_vencido(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    await _parametros(fabrica, gym.id, gracia=0, umbral=0)
    socio = await crear_socio(gym)
    await _membresia(fabrica, gym.id, socio.id, vence=_hoy() - timedelta(days=1))
    j = await _alertas(cliente, socio)
    assert j["estado"] == "vencido"  # CA3 del estado del deportista
    assert j["alertas"][0]["codigo"] == "MEMBRESIA_VENCIDA"

    # Con umbral 0, vencer hoy es "por vencer", no "activo".
    otro = await crear_socio(gym)
    await _membresia(fabrica, gym.id, otro.id, vence=_hoy())
    j = await _alertas(cliente, otro)
    assert j["estado"] == "por_vencer" and j["alertas"][0]["titulo"] == "Tu plan vence hoy"


async def test_en_gracia_dice_hasta_cuando_puede_entrar(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    await _parametros(fabrica, gym.id, gracia=3, umbral=5)
    socio = await crear_socio(gym)
    vence = _hoy() - timedelta(days=1)
    await _membresia(fabrica, gym.id, socio.id, vence=vence)
    j = await _alertas(cliente, socio)
    assert j["estado"] == "en_gracia"
    a = j["alertas"][0]
    assert a["codigo"] == "MEMBRESIA_EN_GRACIA" and a["fecha_referencia"] == str(vence + timedelta(days=3))


async def test_congelada_sin_membresia_y_cancelada(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    congelado = await crear_socio(gym)
    fin = _hoy() + timedelta(days=10)
    await _membresia(fabrica, gym.id, congelado.id, vence=_hoy() + timedelta(days=20), congelada_hasta=fin)
    j = await _alertas(cliente, congelado)
    assert j["estado"] == "congelado" and j["alertas"][0]["fecha_referencia"] == str(fin)

    nuevo = await crear_socio(gym)
    j = await _alertas(cliente, nuevo)
    assert j["estado"] == "sin_membresia" and j["alertas"][0]["codigo"] == "SIN_MEMBRESIA"


async def _rutina(fabrica: Fabrica, gym_id, dep_id, *, activa=True, nombre="Fuerza A"):
    ej_id, ra_id = uuid4(), uuid4()
    async with fabrica.admin_engine.begin() as conn:
        await conn.execute(
            text("""
                INSERT INTO platform.ejercicios (id, gimnasio_id, propio, nombre_es, grupo_muscular, archivo_url)
                VALUES (:id, :g, true, 'Sentadilla', 'piernas', 'https://ejemplo/sentadilla.gif')
            """),
            {"id": ej_id, "g": gym_id},
        )
        await conn.execute(
            text("INSERT INTO platform.rutinas_asignadas (id, gimnasio_id, deportista_id, nombre, activa) VALUES (:id, :g, :d, :n, :a)"),
            {"id": ra_id, "g": gym_id, "d": dep_id, "n": nombre, "a": activa},
        )
        await conn.execute(
            text("""
                INSERT INTO platform.rutina_asignada_items
                  (gimnasio_id, rutina_asignada_id, ejercicio_id, orden, series, reps, peso_sugerido, descanso_seg)
                VALUES (:g, :r, :e, 1, 4, '8-10', '40 kg', 90)
            """),
            {"g": gym_id, "r": ra_id, "e": ej_id},
        )
    return ra_id


async def test_mi_rutina_solo_la_activa_y_propia(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    otro = await crear_socio(gym)
    activa = await _rutina(fabrica, gym.id, socio.id)
    await _rutina(fabrica, gym.id, socio.id, activa=False, nombre="Vieja")
    await _rutina(fabrica, gym.id, otro.id, nombre="De otro")

    token = (await entrar(cliente, socio))["access_token"]
    r = await cliente.get(f"{API}/portal/rutina", headers=auth(token))
    assert r.status_code == 200, r.text
    [rut] = r.json()["rutinas"]
    assert rut["id"] == str(activa) and rut["nombre"] == "Fuerza A"
    [it] = rut["items"]
    assert (it["series"], it["reps"], it["peso_sugerido"], it["descanso_seg"]) == (4, "8-10", "40 kg", 90)
    assert it["ejercicio"]["nombre"] == "Sentadilla" and it["ejercicio"]["archivo_url"].endswith(".gif")


async def test_sin_rutina_es_lista_vacia_y_otro_gimnasio_no_se_ve(cliente, fabrica: Fabrica):
    gym_a = await fabrica.crear_gimnasio()
    gym_b = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym_a)
    ajeno = await crear_socio(gym_b)
    await _rutina(fabrica, gym_b.id, ajeno.id)
    token = (await entrar(cliente, socio))["access_token"]
    r = await cliente.get(f"{API}/portal/rutina", headers=auth(token))
    assert r.status_code == 200 and r.json() == {"rutinas": []}
    assert (await cliente.get(f"{API}/portal/rutina")).status_code in (401, 403)
