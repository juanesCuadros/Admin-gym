"""
Línea móvil · arreglo 1 de la revisión: la app entra solo con el correo, sin `/tenant/resolver-correo`.

Antes, `POST /tenant/resolver-correo` (pública) respondía 200 con el gimnasio de un correo inscrito y 404 con uno
que no: cualquiera podía saber a qué gimnasio va una persona. Ahora el portal acepta las rutas de acceso sin
`subdominio`, resuelve el gimnasio en el servidor y responde lo mismo exista o no el correo.
"""
from sqlalchemy import text

from tests.conftest import Fabrica
from tests.portal_util import API, auth, cod, correo_nuevo, crear_socio, entrar, poner_pin


async def test_las_rutas_tenant_ya_no_existen(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r = await cliente.post(f"{API}/tenant/resolver-correo", json={"correo": socio.correo})
    assert r.status_code == 404
    r = await cliente.get(f"{API}/tenant/config/theme", headers={"X-Tenant-Id": str(gym.id)})
    assert r.status_code == 404


async def test_iniciar_responde_igual_exista_o_no_el_correo(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    activado = await crear_socio(gym)
    sin_activar = await crear_socio(gym, con_cuenta=False)
    correos = [activado.correo, sin_activar.correo, correo_nuevo("no-existe")]

    # Sin forzar_pin: siempre pide la contraseña.
    cuerpos = []
    for c in correos:
        r = await cliente.post(f"{API}/portal/auth/iniciar", json={"correo": c})
        assert r.status_code == 200, r.text
        j = r.json()
        assert c in j.pop("correo")
        cuerpos.append(j)
    assert cuerpos[0] == cuerpos[1] == cuerpos[2]
    assert cuerpos[0]["paso_siguiente"] == "password"

    # Con forzar_pin: siempre "te enviamos un código", sin decir a quién ni de qué gimnasio.
    cuerpos = []
    for c in correos:
        r = await cliente.post(f"{API}/portal/auth/iniciar", json={"correo": c, "forzar_pin": True})
        assert r.status_code == 200, r.text
        j = r.json()
        j.pop("correo")
        cuerpos.append(j)
    assert cuerpos[0] == cuerpos[1] == cuerpos[2]
    assert cuerpos[0]["paso_siguiente"] == "pin"
    assert gym.nombre not in cuerpos[0]["mensaje"] and gym.subdominio not in cuerpos[0]["mensaje"]

    # El código sí se emitió para los dos socios inscritos.
    async with fabrica.admin_engine.begin() as conn:
        n = (await conn.execute(
            text("SELECT count(*) FROM platform.invitaciones_app WHERE gimnasio_id = :g AND estado = 'pendiente'"),
            {"g": gym.id},
        )).scalar()
    assert n == 2


async def test_limite_de_codigos_no_delata_al_correo_inscrito(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    for _ in range(7):
        r = await cliente.post(f"{API}/portal/auth/iniciar", json={"correo": socio.correo, "forzar_pin": True})
        assert r.status_code == 200, r.text  # nunca 429: un 429 solo le pasaría a un correo que existe


async def test_validar_pin_sin_subdominio_y_errores_iguales(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym, con_cuenta=False)
    pin = await poner_pin(socio)

    malo_existe = await cliente.post(f"{API}/portal/auth/validar-pin", json={"correo": socio.correo, "pin": "000000"})
    malo_no_existe = await cliente.post(
        f"{API}/portal/auth/validar-pin", json={"correo": correo_nuevo("no-existe"), "pin": "000000"}
    )
    assert malo_existe.status_code == malo_no_existe.status_code == 401
    assert malo_existe.json() == malo_no_existe.json()  # sin "te quedan 2 intentos" que delate la cuenta

    ok = await cliente.post(f"{API}/portal/auth/validar-pin", json={"correo": socio.correo, "pin": pin})
    assert ok.status_code == 200, ok.text
    r = await cliente.post(
        f"{API}/portal/auth/establecer-password",
        json={"setup_token": ok.json()["setup_token"], "password": "Nueva-Clave-9!", "password_confirmacion": "Nueva-Clave-9!"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["deportista"]["gimnasio_id"] == str(gym.id)


async def test_el_pin_muere_al_tercer_fallo_con_el_mismo_error(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym, con_cuenta=False)
    pin = await poner_pin(socio)
    cuerpos = []
    for _ in range(3):
        r = await cliente.post(f"{API}/portal/auth/validar-pin", json={"correo": socio.correo, "pin": "111111"})
        cuerpos.append((r.status_code, r.json()))
    assert all(c == cuerpos[0] for c in cuerpos)
    r = await cliente.post(f"{API}/portal/auth/validar-pin", json={"correo": socio.correo, "pin": pin})
    assert r.status_code == 401  # el código correcto ya no sirve


async def test_login_sin_subdominio_y_error_igual_para_correo_inexistente(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)

    datos = await entrar(cliente, socio)
    assert datos["access_token"] and datos["deportista"]["gimnasio_id"] == str(gym.id)

    malo = await cliente.post(f"{API}/portal/auth/login", json={"correo": socio.correo, "password": "Otra-Clave-1!"})
    inexistente = await cliente.post(
        f"{API}/portal/auth/login", json={"correo": correo_nuevo("no-existe"), "password": "Otra-Clave-1!"}
    )
    assert malo.status_code == inexistente.status_code == 401
    assert malo.json() == inexistente.json()


async def test_bloqueo_por_correo_es_igual_exista_o_no(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    inexistente = correo_nuevo("no-existe")
    for correo in (socio.correo, inexistente):
        codigos = []
        for _ in range(6):
            r = await cliente.post(f"{API}/portal/auth/login", json={"correo": correo, "password": "Mala-Clave-1!"})
            codigos.append(r.status_code)
        assert codigos == [401] * 5 + [429], (correo, codigos)


async def test_gimnasio_suspendido_solo_se_revela_con_la_contrasena_correcta(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio(estado="suspendido")
    socio = await crear_socio(gym)
    malo = await cliente.post(f"{API}/portal/auth/login", json={"correo": socio.correo, "password": "Mala-Clave-1!"})
    assert malo.status_code == 401
    bueno = await cliente.post(f"{API}/portal/auth/login", json={"correo": socio.correo, "password": socio.password})
    assert bueno.status_code == 403, bueno.text
    # Y no se le manda código a un socio de un gimnasio bloqueado, aunque la respuesta sea la misma.
    r = await cliente.post(f"{API}/portal/auth/iniciar", json={"correo": socio.correo, "forzar_pin": True})
    assert r.status_code == 200 and r.json()["paso_siguiente"] == "pin"
    async with fabrica.admin_engine.begin() as conn:
        n = (await conn.execute(
            text("SELECT count(*) FROM platform.invitaciones_app WHERE gimnasio_id = :g"), {"g": gym.id}
        )).scalar()
    assert n == 0


async def test_el_portal_web_con_subdominio_sigue_igual(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    r = await cliente.post(
        f"{API}/portal/auth/iniciar", json={"correo": socio.correo, "subdominio": gym.subdominio}
    )
    assert r.status_code == 200 and r.json()["paso_siguiente"] == "password"
    r = await cliente.post(
        f"{API}/portal/auth/login",
        json={"correo": socio.correo, "password": socio.password, "subdominio": gym.subdominio},
    )
    assert r.status_code == 200, r.text
    r = await cliente.post(
        f"{API}/portal/auth/login",
        json={"correo": socio.correo, "password": socio.password, "subdominio": "no-existe-xyz"},
    )
    assert r.status_code == 404 and cod(r) == "GIMNASIO_NO_ENCONTRADO"


async def test_tema_del_gimnasio_solo_con_sesion(cliente, fabrica: Fabrica):
    gym = await fabrica.crear_gimnasio()
    socio = await crear_socio(gym)
    assert (await cliente.get(f"{API}/portal/tema")).status_code in (401, 403)
    token = (await entrar(cliente, socio))["access_token"]
    r = await cliente.get(f"{API}/portal/tema", headers=auth(token))
    assert r.status_code == 200, r.text
    assert r.json()["gimnasio_nombre"] == gym.nombre
    assert r.json()["primary_color"] == "#123456"
