//! Llaves de pago: bajan con la descarga, el QR se guarda para verlo sin red y el mostrador las entrega.

use serde_json::json;

use crate::db::pruebas::reloj;
use crate::reloj::Reloj;
use crate::sync::descarga::aplicar_pagina;
use crate::sync::llaves::bajar_qr_pendientes;
use crate::sync::pruebas_util::*;

fn llave(id: &str, tipo: &str, valor: &str, orden: i64, qr: Option<&str>) -> serde_json::Value {
    json!({ "id": id, "tipo": tipo, "valor": valor, "titular": "Power Gym SAS", "metodo": "Nequi", "orden": orden, "activa": true, "qr_url": qr })
}

fn qr_guardado(conn: &rusqlite::Connection, id: &str) -> Option<String> {
    conn.query_row("SELECT qr_data_url FROM llaves_pago WHERE id = ?1", [id], |f| f.get(0)).unwrap()
}

#[test]
fn la_descarga_guarda_las_llaves_y_el_qr_se_baja_una_sola_vez() {
    let (_dir, base) = base_activada();
    let r = reloj();
    let qr = "/api/v1/pagos/llaves/k1/qr?v=1";
    {
        let conn = base.lock().unwrap();
        let cambios = json!({ "gimnasio": [fila_gimnasio()], "llaves_pago": [llave("k1", "nequi", "3001234567", 1, Some(qr)), llave("k2", "breb", "@powergym", 2, None)] });
        aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
    }
    let t = TransporteGuion::default();
    t.archivos.lock().unwrap().push(("/pagos/llaves/k1/qr?v=1".into(), ("image/png".into(), vec![137, 80, 78, 71])));

    bajar_qr_pendientes(&base, &t);
    let conn = base.lock().unwrap();
    assert_eq!(qr_guardado(&conn, "k1").unwrap(), "data:image/png;base64,iVBORw==");
    assert_eq!(qr_guardado(&conn, "k2"), None);
    drop(conn);

    bajar_qr_pendientes(&base, &t);
    assert_eq!(t.archivos_pedidos.lock().unwrap().len(), 1, "el QR ya guardado no se vuelve a bajar");
}

#[test]
fn si_cambia_la_direccion_del_qr_se_descarta_la_imagen_vieja_y_si_no_cambia_se_conserva() {
    let (_dir, base) = base_activada();
    let r = reloj();
    let conn = base.lock().unwrap();
    let cambios = |qr: &str, valor: &str| json!({ "gimnasio": [fila_gimnasio()], "llaves_pago": [llave("k1", "nequi", valor, 1, Some(qr))] });
    aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios("/api/v1/pagos/llaves/k1/qr?v=1", "300"))).unwrap();
    conn.execute("UPDATE llaves_pago SET qr_data_url = 'data:image/png;base64,AAAA'", []).unwrap();

    aplicar_pagina(&conn, r.ahora(), &pagina("c2", false, cambios("/api/v1/pagos/llaves/k1/qr?v=1", "301"))).unwrap();
    assert!(qr_guardado(&conn, "k1").is_some(), "mismo QR: se conserva la imagen");

    aplicar_pagina(&conn, r.ahora(), &pagina("c3", false, cambios("/api/v1/pagos/llaves/k1/qr?v=2", "301"))).unwrap();
    assert_eq!(qr_guardado(&conn, "k1"), None, "QR distinto: hay que bajarlo otra vez");
}

#[test]
fn un_qr_que_no_es_de_la_api_o_no_es_imagen_no_se_guarda() {
    let (_dir, base) = base_activada();
    let r = reloj();
    {
        let conn = base.lock().unwrap();
        let cambios = json!({ "gimnasio": [fila_gimnasio()], "llaves_pago": [
            llave("a", "nequi", "1", 1, Some("https://otro.com/qr.png")),
            llave("b", "nequi", "2", 2, Some("/api/v1/pagos/llaves/b/qr")),
        ] });
        aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
    }
    let t = TransporteGuion::default();
    t.archivos.lock().unwrap().push(("/pagos/llaves/b/qr".into(), ("text/html".into(), b"<html>".to_vec())));
    bajar_qr_pendientes(&base, &t);
    assert_eq!(t.archivos_pedidos.lock().unwrap().as_slice(), ["/pagos/llaves/b/qr"], "la de otro servidor ni se pide");
    let conn = base.lock().unwrap();
    assert_eq!((qr_guardado(&conn, "a"), qr_guardado(&conn, "b")), (None, None));
}

#[test]
fn una_llave_borrada_o_desactivada_en_la_web_sale_de_la_estacion() {
    let (_dir, base) = base_activada();
    let r = reloj();
    let conn = base.lock().unwrap();
    let cambios = json!({ "gimnasio": [fila_gimnasio()], "llaves_pago": [llave("k1", "nequi", "1", 1, None), llave("k2", "daviplata", "2", 2, None)] });
    aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
    let mut p = pagina("c2", false, json!({}));
    p["eliminados"] = json!([{ "tabla": "llaves_pago", "id": "k1" }]);
    aplicar_pagina(&conn, r.ahora(), &p).unwrap();
    let ids: Vec<String> = conn.prepare("SELECT id FROM llaves_pago").unwrap().query_map([], |f| f.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(ids, ["k2"]);
}
