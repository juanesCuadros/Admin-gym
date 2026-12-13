//! Transmisión de las facturas pedidas desde esta estación (E-45).
//!
//! Al subir un cobro con `factura`, el servidor crea la factura y responde su id. Con red (que acaba de haber,
//! porque el cobro acaba de subir), la estación pide transmitirla ya: `POST /sync/facturas/{id}/transmitir`.
//! Si no lo hace, el trabajo de reintento del servidor la transmite en unos minutos. El cobro nunca depende de esto.

use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde_json::Value;

use crate::sync::descarga::credenciales;
use crate::sync::transporte::{ErrorTransporte, Metodo, Peticion, Transporte};

/// Pide transmitir las facturas que ya tienen id y todavía no se transmitieron desde aquí. Guarda lo que responde
/// el servidor (número, CUFE, QR o el motivo). Nunca falla: lo que no se pudo se reintenta en el siguiente ciclo.
pub fn transmitir_pendientes(base: &Mutex<Connection>, transporte: &dyn Transporte) {
    let (cred, pendientes) = {
        let conn = base.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(Some(cred)) = credenciales(&conn) else { return };
        let Ok(mut stmt) = conn.prepare("SELECT cobro_id, factura_id FROM facturas_solicitadas WHERE factura_id IS NOT NULL AND transmitida = 0 ORDER BY solicitada_en LIMIT 20")
        else {
            return;
        };
        let Ok(filas) = stmt.query_map([], |f| Ok((f.get::<_, String>(0)?, f.get::<_, String>(1)?))) else { return };
        (cred, filas.filter_map(Result::ok).collect::<Vec<_>>())
    };
    for (cobro_id, factura_id) in pendientes {
        let ruta = format!("/sync/facturas/{factura_id}/transmitir");
        let clave = format!("transmitir-{}", uuid::Uuid::new_v4());
        let pedido = Peticion { metodo: Metodo::Post, ruta: &ruta, token: Some(&cred.token), consulta: vec![], cuerpo: None };
        let resultado = transporte.enviar_con_clave(&cred.api_base, pedido, &clave);
        let conn = base.lock().unwrap_or_else(|e| e.into_inner());
        match resultado {
            Ok(r) => {
                guardar_resumen(&conn, &r);
                // `en_transmision`: otro proceso (el servidor) la está transmitiendo; el estado llega con la descarga.
                let _ = conn.execute("UPDATE facturas_solicitadas SET transmitida = 1 WHERE cobro_id = ?1", params![cobro_id]);
            }
            // Una respuesta definitiva del servidor (no existe, no es de este gimnasio…) no se repite sin fin.
            Err(ErrorTransporte::Servidor { status, .. }) if (400..500).contains(&status) => {
                let _ = conn.execute("UPDATE facturas_solicitadas SET transmitida = 1 WHERE cobro_id = ?1", params![cobro_id]);
            }
            Err(_) => {}
        }
    }
}

/// Guarda el `FacturaResumen` que respondió el servidor.
fn guardar_resumen(conn: &Connection, r: &Value) {
    let (Some(id), Some(estado)) = (r["id"].as_str(), r["estado"].as_str()) else { return };
    let texto = |c: &str| r[c].as_str().map(str::to_string);
    let _ = conn.execute(
        "INSERT INTO facturas (id, venta_id, pago_membresia_id, estado, numero, cufe, qr_url, public_url, motivo, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET estado = excluded.estado, numero = excluded.numero, cufe = excluded.cufe,
           qr_url = excluded.qr_url, public_url = excluded.public_url, motivo = excluded.motivo",
        params![
            id, texto("venta_id"), texto("pago_membresia_id"), estado, texto("numero"), texto("cufe"), texto("qr_url"),
            texto("public_url"), texto("motivo").or_else(|| texto("observaciones_dian")), texto("created_at"),
        ],
    );
}
