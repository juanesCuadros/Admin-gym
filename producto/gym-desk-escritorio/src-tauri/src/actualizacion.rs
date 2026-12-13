//! Actualización automática (fase 6, decisión de Juan del 2-dic).
//!
//! - Las versiones se publican **firmadas** en el VPS (`https://gymdeskcolombia.com/descargas/gymdesk/latest.json`,
//!   ver `scripts/publicar-version.ps1`). La estación solo instala un instalador cuya firma coincide con la llave
//!   pública de `tauri.conf.json`; la llave privada nunca está en el repositorio.
//! - La estación busca al abrir y cada 6 horas, y avisa. **Nunca** instala con un turno de caja abierto ni con
//!   operaciones subiendo: el dinero de la caja no se toca en medio de una actualización.
//! - Antes de instalar intenta subir lo pendiente. Al abrir la versión nueva, la base se respalda antes de migrar
//!   (`db::respaldo`), y la cola sigue intacta.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_updater::UpdaterExt;

use crate::comandos::EstadoApp;
use crate::error::{ErrorApp, Resultado};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EstadoActualizacion {
    pub version_actual: &'static str,
    pub disponible: bool,
    pub version: Option<String>,
    pub notas: Option<String>,
    /// Por qué no se pudo buscar (sin red, sin configurar…). No es un error para el usuario.
    pub aviso: Option<String>,
}

/// La regla: no se actualiza con la caja abierta ni mientras algo está subiendo al servidor.
pub fn puede_actualizar(conn: &Connection) -> Resultado<()> {
    let (turnos, enviando): (i64, i64) = conn.query_row(
        "SELECT (SELECT count(*) FROM caja_turnos WHERE estado = 'abierto'),
                (SELECT count(*) FROM sync_outbox WHERE estado = 'enviando')",
        [],
        |f| Ok((f.get(0)?, f.get(1)?)),
    )?;
    if turnos > 0 {
        return Err(ErrorApp::nuevo(
            "CAJA_ABIERTA",
            "Cierra el turno de caja antes de actualizar GymDesk. La actualización queda lista para cuando cierres.",
        ));
    }
    if enviando > 0 {
        return Err(ErrorApp::nuevo("SINCRONIZANDO", "GymDesk está subiendo operaciones al servidor. Intenta en un momento."));
    }
    Ok(())
}

fn sin_actualizacion(aviso: Option<String>) -> EstadoActualizacion {
    EstadoActualizacion { version_actual: env!("CARGO_PKG_VERSION"), disponible: false, version: None, notas: None, aviso }
}

/// Busca si hay una versión nueva publicada. Nunca falla hacia la pantalla: si no puede, lo dice en `aviso`.
#[tauri::command]
pub async fn actualizacion_buscar(app: AppHandle) -> EstadoActualizacion {
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            crate::registro::error("actualizacion", "ACTUALIZADOR_SIN_CONFIGURAR", &e.to_string());
            return sin_actualizacion(Some("Las actualizaciones automáticas aún no están configuradas en esta versión.".into()));
        }
    };
    match updater.check().await {
        Ok(Some(u)) => EstadoActualizacion {
            version_actual: env!("CARGO_PKG_VERSION"),
            disponible: true,
            version: Some(u.version.clone()),
            notas: u.body.clone(),
            aviso: None,
        },
        Ok(None) => sin_actualizacion(None),
        Err(e) => {
            let texto = e.to_string();
            // Sin red es normal; lo demás (firma, configuración) queda en el registro.
            if !texto.to_lowercase().contains("network") && !texto.to_lowercase().contains("connect") {
                crate::registro::error("actualizacion", "BUSCAR_ACTUALIZACION", &texto);
            }
            sin_actualizacion(Some("No se pudo buscar actualizaciones ahora. Se intentará más tarde.".into()))
        }
    }
}

/// Descarga e instala la versión nueva y reinicia GymDesk. Solo sin turno de caja abierto.
#[tauri::command]
pub async fn actualizacion_instalar(app: AppHandle, estado: State<'_, EstadoApp>) -> Resultado<()> {
    let base = estado.base()?.clone();
    {
        let conn = base.lock().map_err(|_| ErrorApp::nuevo("ERROR_INTERNO", "GymDesk tuvo un error interno."))?;
        puede_actualizar(&conn)?;
    }
    // Antes de instalar, lo pendiente sube si hay red (si no, sigue en la cola: la versión nueva lo envía).
    let (transporte, reloj) = (estado.transporte.clone(), estado.reloj.clone());
    let base_envio = base.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        crate::sync::motor::enviar_pendientes(&base_envio, transporte.as_ref(), reloj.as_ref())
    })
    .await;
    {
        let conn = base.lock().map_err(|_| ErrorApp::nuevo("ERROR_INTERNO", "GymDesk tuvo un error interno."))?;
        puede_actualizar(&conn)?;
    }

    let fallo = |e: String| {
        crate::registro::error("actualizacion", "INSTALAR_ACTUALIZACION", &e);
        ErrorApp::nuevo("ACTUALIZACION_FALLIDA", "No se pudo instalar la actualización. GymDesk sigue funcionando con la versión actual.")
    };
    let actualizacion = app
        .updater()
        .map_err(|e| fallo(e.to_string()))?
        .check()
        .await
        .map_err(|e| fallo(e.to_string()))?
        .ok_or_else(|| ErrorApp::nuevo("SIN_ACTUALIZACION", "Ya tienes la versión más reciente."))?;
    actualizacion.download_and_install(|_, _| {}, || {}).await.map_err(|e| fallo(e.to_string()))?;
    app.restart();
}

#[cfg(test)]
mod pruebas {
    use super::*;
    use crate::db::pruebas::base_temporal;

    #[test]
    fn no_se_actualiza_con_la_caja_abierta_ni_subiendo() {
        let (_dir, conn) = base_temporal();
        assert!(puede_actualizar(&conn).is_ok());

        conn.execute(
            "INSERT INTO caja_turnos (id, staff_id, base_inicial, abierto_en, fecha_negocio) VALUES ('t1', 's1', 0, 'x', '2026-12-02')",
            [],
        )
        .unwrap();
        assert_eq!(puede_actualizar(&conn).unwrap_err().codigo, "CAJA_ABIERTA");
        conn.execute(
            "UPDATE caja_turnos SET estado = 'cerrado', cerrado_en = 'y', efectivo_contado = 0, total_esperado_efectivo = 0 WHERE id = 't1'",
            [],
        )
        .unwrap();
        assert!(puede_actualizar(&conn).is_ok());

        conn.execute(
            "INSERT INTO sync_outbox (id, tipo, idempotency_key, ocurrida_en, payload, estado, creada_en)
             VALUES ('op', 'venta', 'gd-op', 'x', '{}', 'enviando', 'x')",
            [],
        )
        .unwrap();
        assert_eq!(puede_actualizar(&conn).unwrap_err().codigo, "SINCRONIZANDO");
    }
}
