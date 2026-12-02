//! Pruebas del ingreso con QR firmado (E-44) contra una base SQLCipher real, sin red.

use chrono::{DateTime, NaiveDate, Utc};
use data_encoding::BASE32_NOPAD;
use ed25519_dalek::{Signer, SigningKey};
use rusqlite::Connection;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::acceso::registro::*;
use crate::db::pruebas::base_temporal;
use crate::sesion::UsuarioSesion;
use crate::sync::descarga::aplicar_pagina;
use crate::sync::pruebas_util::{fila_gimnasio, pagina, ANA, GYM};

/// Llave de prueba pública (RFC 8032, prueba 1). Nunca se usa fuera de las pruebas.
const SEMILLA: &str = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const KID: u8 = 7;
const SOCIO: &str = "aaaaaaaa-0000-4000-8000-000000000001";

/// Jueves 12 de noviembre de 2026, 10:00 en Bogotá.
fn ahora() -> DateTime<Utc> {
    "2026-11-12T15:00:00Z".parse().unwrap()
}

fn recepcion() -> UsuarioSesion {
    UsuarioSesion { id: ANA.into(), nombre: "Ana Ruiz".into(), correo: "ana@gimnasio.co".into(), rol: "recepcionista".into(), tiene_pin: true }
}

fn llave() -> SigningKey {
    let semilla: [u8; 32] = data_encoding::HEXLOWER.decode(SEMILLA.as_bytes()).unwrap().try_into().unwrap();
    SigningKey::from_bytes(&semilla)
}

fn publica_hex() -> String {
    data_encoding::HEXLOWER.encode(llave().verifying_key().as_bytes())
}

/// Firma un QR igual que el servidor (`app/core/credencial_qr.py`).
fn qr(gimnasio: &str, socio: &str, serie: u32, vence: &str) -> String {
    let dias = (vence.parse::<NaiveDate>().unwrap() - NaiveDate::from_ymd_opt(2000, 1, 1).unwrap()).num_days() as u16;
    let mut contenido = vec![1u8, KID];
    contenido.extend_from_slice(Uuid::parse_str(gimnasio).unwrap().as_bytes());
    contenido.extend_from_slice(Uuid::parse_str(socio).unwrap().as_bytes());
    contenido.extend_from_slice(&serie.to_be_bytes());
    contenido.extend_from_slice(&dias.to_be_bytes());
    let mut firmado = b"GymDesk-QR-v1".to_vec();
    firmado.extend_from_slice(&contenido);
    contenido.extend_from_slice(&llave().sign(&firmado).to_bytes());
    format!("GD1{}", BASE32_NOPAD.encode(&contenido))
}

fn socio(activo: bool) -> Value {
    json!({ "id": SOCIO, "tipo_documento": "CC", "documento": "1061000001", "nombre": "Luis Pérez", "activo": activo, "eliminado": false })
}

fn membresia(vence: &str) -> Value {
    json!({
        "id": "m1", "deportista_id": SOCIO, "plan_id": "pl1", "fecha_inicio": "2026-01-01", "fecha_vencimiento": vence,
        "cancelada": false, "created_at": "2026-01-01T12:00:00+00:00"
    })
}

fn credencial(serie: i64, vence: &str) -> Value {
    json!({ "id": format!("c{serie}"), "deportista_id": SOCIO, "serie": serie, "vence": vence })
}

/// Estación con el gimnasio, permiso de ingreso para recepción, la llave pública y lo que el caso agregue.
fn base(extra: Value) -> (tempfile::TempDir, Connection) {
    let (dir, conn) = base_temporal();
    let mut cambios = json!({
        "gimnasio": [fila_gimnasio()],
        "permisos": [{ "id": "p1", "rol": "recepcionista", "submodulo": "control_ingreso", "puede_crear": true, "puede_leer": true, "puede_editar": false, "puede_eliminar": false }],
        "planes": [{ "id": "pl1", "nombre": "Mensual", "precio": 80000, "duracion_dias": 30, "tipo": "individual", "cupo_personas": 1, "activo": true }],
    });
    for (tabla, filas) in extra.as_object().unwrap() {
        cambios[tabla] = filas.clone();
    }
    let mut p = pagina("c1", false, cambios);
    p["llaves_credencial"] = json!([{ "kid": KID, "publica": publica_hex() }]);
    aplicar_pagina(&conn, ahora(), &p).unwrap();
    (dir, conn)
}

fn payload_del_ingreso(conn: &Connection) -> Value {
    let texto: String = conn.query_row("SELECT payload FROM sync_outbox WHERE tipo = 'ingreso'", [], |f| f.get(0)).unwrap();
    serde_json::from_str(&texto).unwrap()
}

fn ingresos(conn: &Connection) -> i64 {
    conn.query_row("SELECT count(*) FROM ingresos", [], |f| f.get(0)).unwrap()
}

fn codigo_de_error(r: crate::error::Resultado<ResultadoIngreso>) -> String {
    r.err().expect("debía rechazarse").codigo
}

#[test]
fn un_qr_al_dia_entra_y_el_ingreso_viaja_con_metodo_qr_y_los_datos_del_qr() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(2, "2026-12-10")],
    }));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 2, "2026-12-10")).unwrap();
    assert!(r.abre);
    assert_eq!(r.resultado, "abrio");
    assert_eq!(r.cliente.unwrap().nombre, "Luis Pérez");
    let metodo: String = conn.query_row("SELECT metodo FROM ingresos", [], |f| f.get(0)).unwrap();
    assert_eq!(metodo, "qr");
    let p = payload_del_ingreso(&conn);
    assert_eq!(p["metodo"], "qr");
    assert_eq!(p["credencial_serie"], 2);
    assert_eq!(p["credencial_vence"], "2026-12-10");
    assert_eq!(p["credencial_mas_nueva"], false);
}

#[test]
fn el_lector_en_minusculas_o_con_enter_tambien_sirve() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(1, "2026-12-10")],
    }));
    let leido = format!("  {}\r\n", qr(GYM, SOCIO, 1, "2026-12-10").to_lowercase());
    assert!(registrar_ingreso_qr(&conn, ahora(), &recepcion(), &leido).unwrap().abre);
}

#[test]
fn un_qr_mas_nuevo_que_la_estacion_entra_con_el_vencimiento_firmado_y_queda_por_revisar() {
    // La estación cree que venció ayer (no se enteró del pago en línea); el QR nuevo dice que va al día.
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-11-01")], "credenciales": [credencial(1, "2026-11-01")],
    }));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 2, "2026-12-11")).unwrap();
    assert!(r.abre, "{}", r.mensaje);
    assert!(r.mensaje.contains("por revisar"));
    assert_eq!(r.cliente.unwrap().fecha_vencimiento.as_deref(), Some("2026-12-11"));
    let p = payload_del_ingreso(&conn);
    assert_eq!(p["credencial_mas_nueva"], true);
    assert_eq!(p["credencial_serie"], 2);
}

#[test]
fn sin_credencial_descargada_el_qr_se_toma_como_mas_nuevo() {
    let (_d, conn) = base(json!({ "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")] }));
    registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 1, "2026-12-10")).unwrap();
    assert_eq!(payload_del_ingreso(&conn)["credencial_mas_nueva"], true);
}

#[test]
fn si_la_estacion_sabe_que_el_socio_fue_desactivado_no_entra_aunque_el_qr_sea_mas_nuevo() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(false)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(1, "2026-12-10")],
    }));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 2, "2027-01-10")).unwrap();
    assert!(!r.abre);
    assert_eq!(r.resultado, "negado");
}

#[test]
fn un_qr_vencido_se_niega_como_cualquier_membresia_vencida() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-10-01")], "credenciales": [credencial(3, "2026-10-01")],
    }));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 3, "2026-10-01")).unwrap();
    assert!(!r.abre);
    assert_eq!(r.resultado, "negado");
}

#[test]
fn un_qr_ya_reemplazado_no_entra_aunque_su_firma_sea_valida() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(3, "2026-12-10")],
    }));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 2, "2026-12-10"));
    assert_eq!(codigo_de_error(r), "QR_REEMPLAZADO");
    assert_eq!(ingresos(&conn), 0);
}

#[test]
fn un_qr_alterado_de_otro_gimnasio_o_sin_llave_se_rechaza_sin_dejar_ingreso() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(1, "2026-12-10")],
    }));
    // Cambiar un solo carácter rompe la firma (o el formato).
    let bueno = qr(GYM, SOCIO, 1, "2026-12-10");
    let mut alterado = bueno.clone().into_bytes();
    alterado[60] = if alterado[60] == b'A' { b'B' } else { b'A' };
    let alterado = String::from_utf8(alterado).unwrap();
    assert_eq!(codigo_de_error(registrar_ingreso_qr(&conn, ahora(), &recepcion(), &alterado)), "QR_NO_VALIDO");

    let otro_gym = qr("99999999-9999-4999-8999-999999999999", SOCIO, 1, "2026-12-10");
    assert_eq!(codigo_de_error(registrar_ingreso_qr(&conn, ahora(), &recepcion(), &otro_gym)), "QR_OTRO_GIMNASIO");

    assert_eq!(codigo_de_error(registrar_ingreso_qr(&conn, ahora(), &recepcion(), "GD1ABC")), "QR_ILEGIBLE");

    conn.execute("DELETE FROM llaves_credencial", []).unwrap();
    assert_eq!(codigo_de_error(registrar_ingreso_qr(&conn, ahora(), &recepcion(), &bueno)), "QR_LLAVE_DESCONOCIDA");
    assert_eq!(ingresos(&conn), 0);
}

#[test]
fn un_qr_de_un_socio_que_la_estacion_aun_no_tiene_se_explica() {
    let (_d, conn) = base(json!({}));
    let r = registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 1, "2026-12-10"));
    assert_eq!(codigo_de_error(r), "QR_SOCIO_DESCONOCIDO");
}

#[test]
fn la_descarga_no_retrocede_la_serie_y_reemplaza_las_llaves() {
    let (_d, conn) = base(json!({ "deportistas": [socio(true)], "credenciales": [credencial(3, "2026-12-10")] }));
    // Una página repetida con la serie anterior no pisa la vigente.
    let mut p = pagina("c2", false, json!({ "credenciales": [credencial(2, "2026-11-10")] }));
    p["llaves_credencial"] = json!([{ "kid": 9, "publica": publica_hex() }]);
    aplicar_pagina(&conn, ahora(), &p).unwrap();
    let (serie, vence): (i64, String) =
        conn.query_row("SELECT serie, vence FROM credenciales_qr WHERE deportista_id = ?1", [SOCIO], |f| Ok((f.get(0)?, f.get(1)?))).unwrap();
    assert_eq!((serie, vence.as_str()), (3, "2026-12-10"));
    let kids: Vec<i64> = conn.prepare("SELECT kid FROM llaves_credencial").unwrap().query_map([], |f| f.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(kids, vec![9]);

    // Un servidor sin E-44 no manda llaves: las que hay se conservan.
    aplicar_pagina(&conn, ahora(), &pagina("c3", false, json!({}))).unwrap();
    assert_eq!(conn.query_row("SELECT count(*) FROM llaves_credencial", [], |f| f.get::<_, i64>(0)).unwrap(), 1);

    // Una llave que no mide 32 bytes es una respuesta inválida: no se aplica nada de la página.
    let mut mala = pagina("c4", false, json!({}));
    mala["llaves_credencial"] = json!([{ "kid": 1, "publica": "abcd" }]);
    assert_eq!(aplicar_pagina(&conn, ahora(), &mala).err().unwrap().codigo, "RESPUESTA_INVALIDA");
}

#[test]
fn rehacer_la_tabla_de_ingresos_conserva_la_proteccion_contra_borrado() {
    let (_d, conn) = base(json!({
        "deportistas": [socio(true)], "membresias": [membresia("2026-12-10")], "credenciales": [credencial(1, "2026-12-10")],
    }));
    registrar_ingreso_qr(&conn, ahora(), &recepcion(), &qr(GYM, SOCIO, 1, "2026-12-10")).unwrap();
    assert!(conn.execute("DELETE FROM ingresos", []).is_err());
    assert_eq!(ingresos(&conn), 1);
}
