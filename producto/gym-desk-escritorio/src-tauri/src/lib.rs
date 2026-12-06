//! GymDesk Escritorio: estación de recepción que funciona sin internet.

pub mod acceso;
pub mod actualizacion;
pub mod auditoria;
pub mod caja;
pub mod comandos;
pub mod db;
pub mod error;
pub mod huella;
pub mod puerta;
pub mod registro;
pub mod reloj;
pub mod sesion;
pub mod sync;

use std::sync::Arc;

use tauri::Manager;

use comandos::EstadoApp;
use reloj::{Reloj, RelojSistema};
use sync::transporte::TransporteHttp;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Actualizaciones firmadas publicadas en el VPS (fase 6). Solo se instalan sin turno de caja abierto.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let reloj: Arc<dyn Reloj> = Arc::new(RelojSistema);
            // Si la carpeta o la base fallan, la app abre igual y muestra el motivo.
            let base = app
                .path()
                .app_data_dir()
                .map_err(|e| {
                    registro::error("arranque", "ERROR_ARCHIVOS", &format!("carpeta de datos: {e}"));
                    error::ErrorApp::nuevo("ERROR_ARCHIVOS", "No se encontró la carpeta de datos de GymDesk en este equipo.")
                })
                .and_then(|dir| {
                    // El registro va primero: así queda anotado hasta un fallo al abrir la base.
                    registro::iniciar(&dir);
                    db::preparar(&dir, &db::clave::ProtectorDpapi, reloj.ahora())
                });
            let estado = EstadoApp::nuevo(base, reloj, Arc::new(TransporteHttp::nuevo()));
            // Sincroniza desde que abre y mientras esté abierta.
            let _ = estado.iniciar_motor();
            app.manage(estado);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            comandos::estado_estacion,
            comandos::activar_estacion,
            comandos::sincronizar_ahora,
            comandos::cola_pendientes,
            comandos::reintentar_operacion,
            comandos::estado_sesion,
            comandos::registrar_actividad,
            comandos::personal_con_pin,
            comandos::iniciar_sesion_password,
            comandos::iniciar_sesion_pin,
            comandos::desbloquear_sesion,
            comandos::bloquear_sesion,
            comandos::cerrar_sesion,
            comandos::definir_pin,
            comandos::buscar_clientes,
            comandos::registrar_ingreso,
            comandos::registrar_cortesia,
            comandos::ingresos_de_hoy,
            comandos::caja_estado,
            comandos::caja_abrir_turno,
            comandos::caja_cerrar_turno,
            comandos::caja_productos,
            comandos::caja_registrar_venta,
            comandos::registrar_cliente,
            comandos::listar_clientes,
            comandos::abrir_pantalla_bienvenida,
            comandos::ficha_cliente,
            comandos::mediciones_cliente,
            comandos::registrar_medicion,
            comandos::huella_estado,
            comandos::huella_configurar,
            comandos::huella_capturar,
            comandos::huella_registrar,
            comandos::huella_dedos,
            comandos::ingreso_por_huella,
            comandos::puerta_estado,
            comandos::puerta_configurar,
            comandos::puerta_abrir,
            comandos::puede_registrar_clientes,
            comandos::caja_opciones_membresia,
            comandos::caja_cobrar_membresia,
            comandos::caja_registrar_egreso,
            comandos::caja_movimientos,
            comandos::caja_cierre_diario,
            comandos::caja_cuadre_mensual,
            comandos::factura_de_cobro,
            comandos::alertas_listar,
            comandos::alertas_atender,
            comandos::registrar_error_interfaz,
            comandos::diagnostico,
            actualizacion::actualizacion_buscar,
            actualizacion::actualizacion_instalar,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar GymDesk");
}
