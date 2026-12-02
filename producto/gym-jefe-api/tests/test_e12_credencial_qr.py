"""
QR firmado de entrada (E-44, tarea 1 del 29-nov-2026).

- Firma y verificación Ed25519 con el formato compartido con la estación.
- Vectores compartidos (`casos_credencial.json`): Python los genera y `cargo test` de la estación los verifica.
- El cobro emite el QR y la renovación lo reemplaza (serie siguiente). Anular el pago también lo reemplaza.
- Portal: cada socio ve solo su QR. Sin llave en el servidor → 503; sin membresía → 404.
- `/sync/pull` baja el QR vigente y la llave pública, nunca la privada.
- `/sync/push` acepta ingresos con método `qr`; uno con un QR más nuevo que la estación queda por revisar.

Regenerar los vectores:  $env:GYMDESK_REGENERAR_VECTORES = "1"; pytest tests/test_e12_credencial_qr.py
"""
import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient

from app.core import credencial_qr as cq
from app.core.config import settings
from app.core.security import hash_password
from app.modules.portal_deportista.service import _crear_token_portal
from tests import sync_util as u
from tests.conftest import Fabrica
from tests.sync_util import API, descargar_todo, estacion_activa, sql
from tests.test_e10_sync_membresias import renovar
from tests.test_e9_sync_caja import abrir, enviar, op

pytestmark = pytest.mark.asyncio

ARCHIVO = Path(__file__).resolve().parents[2] / "gym-desk-escritorio" / "src-tauri" / "src" / "acceso" / "casos_credencial.json"

# Llave SOLO PARA PRUEBAS (pública a propósito: va en el repo con los vectores). Nunca se usa en un servidor.
SEMILLA_PRUEBA = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
OTRA_SEMILLA = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"


def hoy() -> date:
    return (datetime.now(timezone.utc) - timedelta(hours=5)).date()


@pytest.fixture
def con_llave(monkeypatch):
    monkeypatch.setattr(settings, "CREDENCIAL_QR_LLAVE_PRIVADA", SEMILLA_PRUEBA)
    monkeypatch.setattr(settings, "CREDENCIAL_QR_KID", 7)
    return cq.llave_desde_semilla(SEMILLA_PRUEBA)


def _publicas(semilla=SEMILLA_PRUEBA, kid=7) -> dict:
    return {kid: bytes.fromhex(cq.publica_hex(cq.llave_desde_semilla(semilla)))}


def _datos(**kw) -> cq.DatosCredencial:
    base = dict(kid=7, gimnasio_id=UUID("11111111-2222-3333-4444-555555555555"),
                deportista_id=UUID("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), serie=3, vence=date(2026, 12, 31))
    return cq.DatosCredencial(**{**base, **kw})


async def _credenciales(gym_id, deportista_id) -> list:
    return await sql(gym_id, "SELECT * FROM platform.credenciales_qr WHERE deportista_id = :d ORDER BY serie", {"d": deportista_id})


async def _token_portal(gym_id, deportista_id) -> dict:
    cuenta = uuid4()
    await sql(gym_id, """INSERT INTO platform.cuentas_app (id, gimnasio_id, deportista_id, correo, hash_password)
                         VALUES (:id, :g, :d, :c, :h)""",
              {"id": cuenta, "g": gym_id, "d": deportista_id, "c": f"socio-{cuenta.hex[:8]}@t15-gymos.com", "h": hash_password("x")})
    token = _crear_token_portal(deportista_id=UUID(str(deportista_id)), cuenta_id=cuenta, gym_id=gym_id)
    return {"Authorization": f"Bearer {token}"}


# ---------------------------------------------------------------------------
# Formato y firma
# ---------------------------------------------------------------------------
def test_firmar_y_verificar_devuelve_los_mismos_datos(con_llave):
    codigo = cq.firmar(_datos(), con_llave)
    assert len(codigo) == 170 and codigo.startswith("GD1")
    # Solo letras mayúsculas y números del 2 al 7: el lector (que escribe como un teclado) no los confunde.
    assert re.fullmatch(r"GD1[A-Z2-7]+", codigo)
    assert cq.verificar(codigo, _publicas()) == _datos()
    # Ed25519 es determinista: mismo contenido, mismo QR. Por eso la base no guarda la firma.
    assert cq.firmar(_datos(), con_llave) == codigo
    # Bloq Mayús en el lector: llega en minúscula y sigue sirviendo.
    assert cq.verificar(codigo.lower(), _publicas()) == _datos()


def test_un_qr_alterado_o_de_otra_llave_no_pasa(con_llave):
    codigo = cq.firmar(_datos(), con_llave)
    # Cambiar un solo carácter del contenido (aquí, la serie) rompe la firma.
    i = 3 + 55
    alterado = codigo[:i] + ("A" if codigo[i] != "A" else "B") + codigo[i + 1:]
    with pytest.raises(cq.CredencialInvalida, match="firma"):
        cq.verificar(alterado, _publicas())
    with pytest.raises(cq.CredencialInvalida, match="firma"):
        cq.verificar(cq.firmar(_datos(), cq.llave_desde_semilla(OTRA_SEMILLA)), _publicas())
    with pytest.raises(cq.CredencialInvalida, match="no conoce"):
        cq.verificar(codigo, _publicas(kid=8))
    for basura in ("1234567890", "GD1", codigo[:-10], "GD2" + codigo[3:], "GD1" + "0" * 167):
        with pytest.raises(cq.CredencialInvalida):
            cq.verificar(basura, _publicas())


def _vectores() -> dict:
    llave = cq.llave_desde_semilla(SEMILLA_PRUEBA)
    otra = cq.llave_desde_semilla(OTRA_SEMILLA)
    casos = []

    def valido(nombre, datos):
        casos.append({"nombre": nombre, "codigo": cq.firmar(datos, llave), "valido": True,
                      "datos": {"kid": datos.kid, "gimnasio_id": str(datos.gimnasio_id), "deportista_id": str(datos.deportista_id),
                                "serie": datos.serie, "vence": datos.vence.isoformat()}})

    def invalido(nombre, codigo, error):
        casos.append({"nombre": nombre, "codigo": codigo, "valido": False, "error": error})

    valido("normal", _datos())
    valido("serie_1_y_fin_de_mes", _datos(serie=1, vence=date(2027, 2, 28)))
    valido("29_de_febrero", _datos(vence=date(2028, 2, 29)))
    valido("serie_grande", _datos(serie=4_000_000_000, vence=date(2030, 1, 1)))
    valido("primer_dia_posible", _datos(vence=date(2000, 1, 1)))
    normal = cq.firmar(_datos(), llave)
    casos.append({"nombre": "minusculas", "codigo": normal.lower(), "valido": True, "datos": casos[0]["datos"]})
    invalido("firma_de_otra_llave", cq.firmar(_datos(), otra), "FIRMA")
    invalido("contenido_alterado", normal[:58] + ("A" if normal[58] != "A" else "B") + normal[59:], "FIRMA")
    invalido("kid_desconocido", cq.firmar(_datos(kid=9), llave), "LLAVE")
    invalido("documento", "1061234567", "FORMATO")
    invalido("prefijo_otro", "GD2" + normal[3:], "FORMATO")
    invalido("incompleto", normal[:-12], "FORMATO")
    invalido("caracter_fuera_de_base32", normal[:40] + "1" + normal[41:], "FORMATO")
    return {"aviso": "Llave SOLO para pruebas. Generado por tests/test_e12_credencial_qr.py",
            "kid": 7, "llave_publica": cq.publica_hex(llave), "casos": casos}


def _texto(v: dict) -> str:
    casos = ",\n".join("    " + json.dumps(c, ensure_ascii=False, sort_keys=True) for c in v["casos"])
    cabecera = {k: v[k] for k in ("aviso", "kid", "llave_publica")}
    cuerpo = json.dumps(cabecera, ensure_ascii=False, sort_keys=True)[:-1]
    return cuerpo + ',\n  "casos": [\n' + casos + "\n  ]\n}\n"


def test_los_vectores_cubren_lo_que_la_estacion_debe_rechazar():
    v = _vectores()
    for c in v["casos"]:
        if c["valido"]:
            assert cq.verificar(c["codigo"], {7: bytes.fromhex(v["llave_publica"])}).serie == c["datos"]["serie"]
        else:
            with pytest.raises(cq.CredencialInvalida):
                cq.verificar(c["codigo"], {7: bytes.fromhex(v["llave_publica"])})
    assert {c["error"] for c in v["casos"] if not c["valido"]} == {"FIRMA", "LLAVE", "FORMATO"}


def test_el_archivo_que_usa_la_estacion_esta_al_dia():
    texto = _texto(_vectores())
    if os.environ.get("GYMDESK_REGENERAR_VECTORES") == "1":
        ARCHIVO.write_text(texto, encoding="utf-8", newline="\n")
    assert ARCHIVO.exists(), f"Falta {ARCHIVO}. Regenera con GYMDESK_REGENERAR_VECTORES=1."
    assert json.loads(ARCHIVO.read_text(encoding="utf-8")) == json.loads(texto), (
        "El formato del QR cambió y la estación sigue con los vectores viejos. Regenera con GYMDESK_REGENERAR_VECTORES=1."
    )


# ---------------------------------------------------------------------------
# Emisión y reemplazo
# ---------------------------------------------------------------------------
async def _abrir_turno_web(cliente, headers) -> None:
    r = await cliente.post(f"{API}/caja/turnos/abrir", json={"base_inicial": 0}, headers=headers)
    assert r.status_code == 201, r.text


async def _pagar_web(cliente, headers, membresia_id) -> dict:
    r = await cliente.post(
        f"{API}/caja/pagos-membresia",
        json={"membresia_id": str(membresia_id), "monto": 80000, "metodo": "efectivo", "tipo_medio": "efectivo",
              "dias_agregados": 30, "valor_recibido": 80000},
        headers={**headers, "X-Idempotency-Key": f"qr-{uuid4().hex}"},
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_pagar_emite_el_qr_y_renovar_lo_reemplaza(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj = await u.gimnasio_con_jefe(cliente, fabrica)
    dep = await u.deportista(gym.id)
    mem = await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=5)
    await _abrir_turno_web(cliente, hj)

    pago = await _pagar_web(cliente, hj, mem)
    filas = await _credenciales(gym.id, dep)
    assert [(f["serie"], f["vence"].isoformat(), f["reemplazada_en"]) for f in filas] == [(1, pago["nueva_fecha_vencimiento"], None)]
    assert str(filas[0]["membresia_id"]) == mem

    pago2 = await _pagar_web(cliente, hj, mem)
    filas = await _credenciales(gym.id, dep)
    assert [f["serie"] for f in filas] == [1, 2]
    assert filas[0]["reemplazada_en"] is not None and filas[1]["reemplazada_en"] is None
    assert filas[1]["vence"].isoformat() == pago2["nueva_fecha_vencimiento"]


async def test_anular_el_pago_reemplaza_el_qr_con_el_vencimiento_recalculado(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj = await u.gimnasio_con_jefe(cliente, fabrica)
    dep = await u.deportista(gym.id)
    mem = await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=5)
    await _abrir_turno_web(cliente, hj)
    pago = await _pagar_web(cliente, hj, mem)

    r = await cliente.post(f"{API}/caja/pagos-membresia/{pago['id']}/anular", json={"motivo": "Error de digitación"}, headers=hj)
    assert r.status_code == 200, r.text
    vence_ahora = (await sql(gym.id, "SELECT fecha_vencimiento FROM platform.membresias WHERE id = :m", {"m": mem}))[0]["fecha_vencimiento"]
    filas = await _credenciales(gym.id, dep)
    assert [f["serie"] for f in filas] == [1, 2]
    # El vencimiento se recalcula desde el historial (GW-RF-16); el QR nuevo lleva ese mismo.
    assert filas[1]["vence"] == vence_ahora != filas[0]["vence"]


async def test_la_renovacion_desde_la_estacion_tambien_reemplaza_el_qr(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id)
    mem = await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=10)
    venc = hoy() + timedelta(days=10)
    t = abrir(jefe["id"], base=0)
    res = await enviar(cliente, he, t, renovar(jefe["id"], t, mem, dep, venc, venc + timedelta(days=30)))
    assert [x["resultado"] for x in res] == ["aplicada", "aplicada"], res
    filas = await _credenciales(gym.id, dep)
    assert [(f["serie"], f["vence"]) for f in filas] == [(1, venc + timedelta(days=30))]


# ---------------------------------------------------------------------------
# Portal del socio
# ---------------------------------------------------------------------------
async def test_el_portal_muestra_un_qr_que_la_estacion_puede_verificar(cliente: AsyncClient, fabrica: Fabrica, con_llave):
    gym, jefe, hj = await u.gimnasio_con_jefe(cliente, fabrica)
    dep = await u.deportista(gym.id)
    # Socio de la carga inicial: tiene membresía pero nunca pagó en caja. El QR se emite al abrir el portal.
    await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=12)
    headers = await _token_portal(gym.id, dep)

    r = await cliente.get(f"{API}/portal/credencial", headers=headers)
    assert r.status_code == 200, r.text
    cuerpo = r.json()
    datos = cq.verificar(cuerpo["codigo"], _publicas())
    assert (datos.gimnasio_id, str(datos.deportista_id), datos.serie, datos.vence) == (gym.id, dep, 1, hoy() + timedelta(days=12))
    assert cuerpo["svg"].lstrip().startswith("<?xml") or "<svg" in cuerpo["svg"]
    assert (cuerpo["serie"], cuerpo["vence"]) == (1, (hoy() + timedelta(days=12)).isoformat())

    # Abrirlo otra vez no cambia nada.
    r2 = await cliente.get(f"{API}/portal/credencial", headers=headers)
    assert r2.json()["codigo"] == cuerpo["codigo"]
    assert len(await _credenciales(gym.id, dep)) == 1


async def test_cada_socio_ve_solo_su_qr(cliente: AsyncClient, fabrica: Fabrica, con_llave):
    gym, _, _ = await u.gimnasio_con_jefe(cliente, fabrica)
    otro_gym, _, _ = await u.gimnasio_con_jefe(cliente, fabrica)
    plan = await u.plan(gym.id)
    ana, beto = await u.deportista(gym.id, "Ana"), await u.deportista(gym.id, "Beto")
    for d in (ana, beto):
        await u.membresia(gym.id, d, plan, vence_en_dias=20)
    r = await cliente.get(f"{API}/portal/credencial", headers=await _token_portal(gym.id, ana))
    assert str(cq.verificar(r.json()["codigo"], _publicas()).deportista_id) == ana
    # La tabla tiene RLS: desde otro gimnasio no se ve ninguna fila.
    assert await sql(otro_gym.id, "SELECT id FROM platform.credenciales_qr") == []


async def test_sin_membresia_o_sin_llave_el_portal_lo_explica(cliente: AsyncClient, fabrica: Fabrica, con_llave, monkeypatch):
    gym, _, _ = await u.gimnasio_con_jefe(cliente, fabrica)
    dep = await u.deportista(gym.id)
    headers = await _token_portal(gym.id, dep)
    r = await cliente.get(f"{API}/portal/credencial", headers=headers)
    assert (r.status_code, u.cod(r)) == (404, "SIN_MEMBRESIA")

    monkeypatch.setattr(settings, "CREDENCIAL_QR_LLAVE_PRIVADA", "")
    r = await cliente.get(f"{API}/portal/credencial", headers=headers)
    assert (r.status_code, u.cod(r)) == (503, "QR_NO_CONFIGURADO")
    assert (await cliente.get(f"{API}/portal/credencial")).status_code in (401, 403)


# ---------------------------------------------------------------------------
# Estación: descarga y entrada
# ---------------------------------------------------------------------------
async def test_la_estacion_descarga_el_qr_vigente_y_la_llave_publica(cliente: AsyncClient, fabrica: Fabrica, con_llave):
    gym, jefe, hj, estacion, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id)
    mem = await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=3)
    await _abrir_turno_web(cliente, hj)
    await _pagar_web(cliente, hj, mem)
    await _pagar_web(cliente, hj, mem)

    cambios, _, _ = await descargar_todo(cliente, he)
    assert [(c["deportista_id"], c["serie"]) for c in cambios["credenciales"]] == [(dep, 2)]
    r = await cliente.get(f"{API}/sync/pull", headers=he)
    llaves = r.json()["llaves_credencial"]
    assert llaves == [{"kid": 7, "publica": cq.publica_hex(con_llave)}]
    assert SEMILLA_PRUEBA not in r.text


def _ingreso_qr(staff_id, deportista_id, serie, vence: date, **extra) -> dict:
    o = op("ingreso", staff_id, {"deportista_id": deportista_id, "metodo": "qr", "resultado": "abrio", "estado": "activo",
                                 "credencial_serie": serie, "credencial_vence": vence.isoformat(), **extra})
    return o


async def test_un_ingreso_con_qr_se_registra_con_metodo_qr(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, _, _, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id)
    await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=20)
    res = await enviar(cliente, he, _ingreso_qr(jefe["id"], dep, 1, hoy() + timedelta(days=20)))
    assert res[0]["resultado"] == "aplicada", res
    fila = (await sql(gym.id, "SELECT metodo, resultado FROM platform.checkins WHERE deportista_id = :d", {"d": dep}))[0]
    assert (fila["metodo"], fila["resultado"]) == ("qr", "abrio")


async def test_entrar_con_un_qr_mas_nuevo_que_la_estacion_queda_por_revisar(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, _, _, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id, "Diana Gómez")
    await u.membresia(gym.id, dep, await u.plan(gym.id), vence_en_dias=30)
    res = await enviar(cliente, he, _ingreso_qr(jefe["id"], dep, 4, hoy() + timedelta(days=30), credencial_mas_nueva=True, estado="vencido"))
    assert res[0]["resultado"] == "pendiente_revision", res
    assert res[0]["revision"]["motivo_codigo"] == "CREDENCIAL_MAS_NUEVA"
    assert "Diana Gómez" in res[0]["revision"]["motivo"]


async def test_un_ingreso_con_qr_sin_los_datos_del_qr_es_invalido(cliente: AsyncClient, fabrica: Fabrica):
    gym, jefe, _, _, he = await estacion_activa(cliente, fabrica)
    dep = await u.deportista(gym.id)
    sin_serie = op("ingreso", jefe["id"], {"deportista_id": dep, "metodo": "qr", "resultado": "abrio", "estado": "activo"})
    manual_con_qr = op("ingreso", jefe["id"], {"deportista_id": dep, "metodo": "manual", "resultado": "abrio", "estado": "activo",
                                               "credencial_serie": 1})
    res = await enviar(cliente, he, sin_serie, manual_con_qr)
    assert [x["resultado"] for x in res] == ["invalida", "invalida"], res
    assert await sql(gym.id, "SELECT id FROM platform.checkins WHERE deportista_id = :d", {"d": dep}) == []
