//! QR de las llaves de pago: se baja una vez por cada `qr_url` y se guarda en la base local, para que
//! se vea al cobrar también sin red.

use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;

use crate::sync::descarga::credenciales;
use crate::sync::transporte::Transporte;

const PREFIJO_API: &str = "/api/v1";

/// Baja el QR de las llaves activas que todavía no lo tienen. Si algo falla, se reintenta en el siguiente
/// ciclo; nunca detiene la sincronización.
pub fn bajar_qr_pendientes(base: &Mutex<Connection>, transporte: &dyn Transporte) {
    let (api_base, pendientes) = {
        let conn = base.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(Some(cred)) = credenciales(&conn) else { return };
        let Ok(mut stmt) = conn.prepare("SELECT id, qr_url FROM llaves_pago WHERE activa = 1 AND qr_url IS NOT NULL AND qr_data_url IS NULL") else {
            return;
        };
        let Ok(filas) = stmt.query_map([], |f| Ok((f.get::<_, String>(0)?, f.get::<_, String>(1)?))) else { return };
        (cred.api_base, filas.filter_map(Result::ok).collect::<Vec<_>>())
    };
    for (id, qr_url) in pendientes {
        // Solo rutas de la propia API: la dirección del QR nunca nos manda a otro servidor.
        let Some(ruta) = qr_url.strip_prefix(PREFIJO_API).filter(|r| r.starts_with('/')) else { continue };
        let Ok((tipo, bytes)) = transporte.bajar_archivo(&api_base, ruta) else { continue };
        let tipo = tipo.to_lowercase();
        if !matches!(tipo.as_str(), "image/png" | "image/jpeg" | "image/webp") || bytes.is_empty() {
            continue;
        }
        let data_url = format!("data:{tipo};base64,{}", STANDARD.encode(&bytes));
        let conn = base.lock().unwrap_or_else(|e| e.into_inner());
        // Solo si la llave sigue con esa misma dirección: si cambió mientras se bajaba, el QR es de otra.
        let _ = conn.execute("UPDATE llaves_pago SET qr_data_url = ?1 WHERE id = ?2 AND qr_url = ?3", rusqlite::params![data_url, id, qr_url]);
    }
}
