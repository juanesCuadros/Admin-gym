//! Alertas: se guardan lo último que mandó el servidor, se filtran por permiso y se atienden con red.

use serde_json::{json, Value};

use crate::db::pruebas::reloj;
use crate::reloj::Reloj;
use crate::sesion::UsuarioSesion;
use crate::sync::alertas::{actualizar, visibles};
use crate::sync::descarga::aplicar_pagina;
use crate::sync::pruebas_util::*;

fn alerta(clave: &str, tipo: &str, sub: &str, acc: &str) -> Value {
    json!({ "clave": clave, "tipo": tipo, "severidad": "aviso", "titulo": clave, "detalle": "", "entidad": "x", "entidad_id": null,
            "fecha_referencia": null, "dias": 2, "datos": {}, "permiso_requerido": { "submodulo": sub, "accion": acc }, "atendida": false })
}

fn respuesta(items: Vec<Value>) -> Value {
    json!({ "generado_en": "2026-12-04T15:00:00Z", "total": items.len(), "por_tipo": {}, "items": items })
}

fn usuario(rol: &str) -> UsuarioSesion {
    UsuarioSesion { id: ANA.into(), nombre: "Ana".into(), correo: "ana@x.co".into(), rol: rol.into(), tiene_pin: true }
}

fn permiso(sub: &str, leer: bool, editar: bool) -> Value {
    json!({ "id": format!("p-{sub}"), "rol": "recepcionista", "submodulo": sub, "puede_crear": false, "puede_leer": leer, "puede_editar": editar, "puede_eliminar": false })
}

fn todas() -> Vec<Value> {
    vec![
        alerta("m1", "membresia_por_vencer", "membresias", "leer"),
        alerta("s1", "socio_inactivo", "deportistas", "leer"),
        alerta("t1", "turno_por_revisar", "caja", "editar"),
        alerta("e1", "estacion_por_revisar", "jefe", "jefe"),
        alerta("f1", "factura_dian_con_problema", "facturacion", "leer"),
    ]
}

fn claves(v: &crate::sync::alertas::AlertasVisibles) -> Vec<&str> {
    v.items.iter().map(|a| a["clave"].as_str().unwrap()).collect()
}

#[test]
fn cada_persona_ve_solo_las_alertas_que_su_permiso_permite() {
    let (_dir, base) = base_activada();
    let r = reloj();
    let t = TransporteGuion::con(vec![Ok(respuesta(todas()))]);
    {
        let conn = base.lock().unwrap();
        let cambios = json!({ "gimnasio": [fila_gimnasio()], "permisos": [permiso("membresias", true, false), permiso("caja", true, true)] });
        aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
    }
    actualizar(&base, &t, &r);
    let conn = base.lock().unwrap();

    let jefe = visibles(&conn, &usuario("jefe")).unwrap();
    assert_eq!(claves(&jefe), ["m1", "s1", "t1", "e1", "f1"], "el Jefe ve todas");
    assert_eq!(jefe.generado_en.as_deref(), Some("2026-12-04T15:00:00Z"));

    let recep = visibles(&conn, &usuario("recepcionista")).unwrap();
    assert_eq!(claves(&recep), ["m1", "t1"], "solo membresías (leer) y caja (editar); sin fila de permiso se cierra");
    assert_eq!(recep.ocultas, 3);
}

#[test]
fn sin_red_se_siguen_mostrando_las_ultimas_y_si_no_llego_ninguna_la_lista_esta_vacia() {
    let (_dir, base) = base_activada();
    let r = reloj();
    assert_eq!(visibles(&base.lock().unwrap(), &usuario("jefe")).unwrap().generado_en, None);

    actualizar(&base, &TransporteGuion::con(vec![Ok(respuesta(todas()))]), &r);
    actualizar(&base, &TransporteGuion::con(vec![Err(sin_conexion())]), &r);
    let v = visibles(&base.lock().unwrap(), &usuario("jefe")).unwrap();
    assert_eq!(v.items.len(), 5, "un fallo de red no borra lo guardado");
}

#[test]
fn una_respuesta_rara_del_servidor_no_borra_lo_guardado() {
    let (_dir, base) = base_activada();
    let r = reloj();
    actualizar(&base, &TransporteGuion::con(vec![Ok(respuesta(todas()))]), &r);
    actualizar(&base, &TransporteGuion::con(vec![Ok(json!({ "algo": "raro" }))]), &r);
    assert_eq!(visibles(&base.lock().unwrap(), &usuario("jefe")).unwrap().items.len(), 5);
}

/// Estación activada con Ana (recepcionista) con la sesión abierta y las alertas ya descargadas.
fn con_sesion(editar_membresias: bool) -> (tempfile::TempDir, std::sync::Mutex<rusqlite::Connection>, std::sync::Mutex<crate::sesion::GestorSesion>, impl Reloj) {
    let (dir, base) = base_activada();
    let r = reloj();
    let mut gestor = crate::sesion::GestorSesion::default();
    {
        let conn = base.lock().unwrap();
        let cambios = json!({ "gimnasio": [fila_gimnasio()], "permisos": [permiso("membresias", true, editar_membresias)] });
        aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
        conn.execute(
            "INSERT INTO staff_local (id, nombre, correo, rol, activo, hash_password, actualizado_en)
             VALUES (?1, 'Ana', 'ana@gimnasio.co', 'recepcionista', 1, ?2, '2026-11-12T15:00:00.000Z')",
            rusqlite::params![ANA, crate::sesion::credenciales::generar_hash("Recepcion2026*").unwrap()],
        )
        .unwrap();
        gestor.iniciar_con_password(&conn, r.ahora(), "ana@gimnasio.co", "Recepcion2026*").unwrap();
    }
    actualizar(&base, &TransporteGuion::con(vec![Ok(respuesta(todas()))]), &r);
    (dir, base, std::sync::Mutex::new(gestor), r)
}

#[test]
fn atender_una_alerta_la_manda_al_servidor_con_quien_la_atiende_y_la_quita_de_la_lista() {
    let (_dir, base, sesion, r) = con_sesion(true);
    let t = TransporteGuion::con(vec![Ok(json!({}))]);
    crate::sync::alertas::atender(&base, &sesion, &t, &r, "m1", Some("  ya lo llamé ")).unwrap();

    let pedido = t.pedidos.lock().unwrap()[0].clone();
    assert_eq!(pedido.0, "/sync/alertas/atender");
    assert_eq!(pedido.3.unwrap(), json!({ "clave": "m1", "staff_id": ANA, "nota": "ya lo llamé" }));
    let conn = base.lock().unwrap();
    assert_eq!(claves(&visibles(&conn, &usuario("jefe")).unwrap()), ["s1", "t1", "e1", "f1"]);
}

#[test]
fn sin_permiso_de_editar_o_sin_red_no_se_marca_nada() {
    let (_dir, base, sesion, r) = con_sesion(false);
    let t = TransporteGuion::default();
    let e = crate::sync::alertas::atender(&base, &sesion, &t, &r, "m1", None).unwrap_err();
    assert_eq!(e.codigo, "PERMISO_DENEGADO");
    let e = crate::sync::alertas::atender(&base, &sesion, &t, &r, "e1", None).unwrap_err();
    assert_eq!(e.codigo, "ALERTA_NO_ENCONTRADA", "una alerta que esa persona no ve es como si no existiera");
    assert!(t.pedidos.lock().unwrap().is_empty());

    let (_dir, base, sesion, r) = con_sesion(true);
    let e = crate::sync::alertas::atender(&base, &sesion, &TransporteGuion::default(), &r, "m1", None).unwrap_err();
    assert_eq!(e.codigo, "SIN_CONEXION");
    assert_eq!(visibles(&base.lock().unwrap(), &usuario("jefe")).unwrap().items.len(), 5, "sin red, sigue en la lista");
}
