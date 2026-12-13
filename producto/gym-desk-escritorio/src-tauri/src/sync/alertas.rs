//! Alertas internas del gimnasio (por vencer, vencidas, inactivos, productos agotados, DIAN…).
//!
//! El servidor las calcula y las manda **sin filtrar por permisos** (`GET /sync/alertas`); cada una trae el
//! permiso que hace falta para verla. La estación guarda la última respuesta, para mostrarla al abrir aunque
//! no haya red, y filtra con la matriz de permisos descargada según quién tiene la sesión.

use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{ErrorApp, Resultado};
use crate::reloj::{a_texto, Reloj};
use crate::sesion::{GestorSesion, UsuarioSesion};
use crate::sync::descarga::credenciales;
use crate::sync::exigir_operable;
use crate::sync::transporte::{ErrorTransporte, Metodo, Peticion, Transporte};

/// Pide las alertas al servidor y guarda la respuesta. Si falla (sin red, error), se queda la anterior y se
/// reintenta en el siguiente ciclo; nunca detiene la sincronización.
pub fn actualizar(base: &Mutex<Connection>, transporte: &dyn Transporte, reloj: &dyn Reloj) {
    let cred = {
        let conn = base.lock().unwrap_or_else(|e| e.into_inner());
        match credenciales(&conn) {
            Ok(Some(c)) => c,
            _ => return,
        }
    };
    let pedido = Peticion { metodo: Metodo::Get, ruta: "/sync/alertas", token: Some(&cred.token), consulta: vec![], cuerpo: None };
    let Ok(r) = transporte.enviar(&cred.api_base, pedido) else { return };
    let (Some(generado), true) = (r["generado_en"].as_str(), r["items"].is_array()) else { return };
    let conn = base.lock().unwrap_or_else(|e| e.into_inner());
    let _ = conn.execute(
        "INSERT INTO alertas_cache (id, generado_en, recibida_en, cuerpo) VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET generado_en = excluded.generado_en, recibida_en = excluded.recibida_en, cuerpo = excluded.cuerpo",
        params![generado, a_texto(reloj.ahora()), r.to_string()],
    );
}

/// ¿Puede esta persona hacer `accion` sobre `submodulo`? El Jefe, todo; `jefe:jefe` es solo del Jefe; sin fila de
/// permiso, no (se cierra).
pub fn tiene_permiso(conn: &Connection, usuario: &UsuarioSesion, submodulo: &str, accion: &str) -> Resultado<bool> {
    if usuario.rol == "jefe" {
        return Ok(true);
    }
    if submodulo == "jefe" {
        return Ok(false);
    }
    let columna = match accion {
        "leer" => "puede_leer",
        "crear" => "puede_crear",
        "editar" => "puede_editar",
        "eliminar" => "puede_eliminar",
        _ => return Ok(false),
    };
    let puede: Option<bool> = conn
        .query_row(&format!("SELECT {columna} FROM permisos_rol WHERE rol = ?1 AND submodulo = ?2"), [&usuario.rol, submodulo], |f| f.get(0))
        .optional()?;
    Ok(puede == Some(true))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AlertasVisibles {
    /// Cuándo las calculó el servidor; `None` si esta estación aún no recibió ninguna.
    pub generado_en: Option<String>,
    pub items: Vec<Value>,
    /// Cuántas de las que llegaron esta persona no puede ver (solo para saber si se filtró algo).
    pub ocultas: usize,
}

/// Las alertas guardadas que `usuario` puede ver: cada una exige su `permiso_requerido` (`membresias:leer`,
/// `caja:editar`, `jefe:jefe`…). Si el permiso es de una acción desconocida, se oculta (se cierra).
pub fn visibles(conn: &Connection, usuario: &UsuarioSesion) -> Resultado<AlertasVisibles> {
    let guardada: Option<(String, String)> =
        conn.query_row("SELECT generado_en, cuerpo FROM alertas_cache WHERE id = 1", [], |f| Ok((f.get(0)?, f.get(1)?))).optional()?;
    let Some((generado_en, cuerpo)) = guardada else {
        return Ok(AlertasVisibles { generado_en: None, items: vec![], ocultas: 0 });
    };
    let cuerpo: Value = serde_json::from_str(&cuerpo).unwrap_or_else(|_| json!({}));
    let mut items = Vec::new();
    let mut ocultas = 0;
    for a in cuerpo["items"].as_array().into_iter().flatten() {
        if a["atendida"].as_bool().unwrap_or(false) {
            continue;
        }
        let sub = a["permiso_requerido"]["submodulo"].as_str().unwrap_or("jefe");
        let acc = a["permiso_requerido"]["accion"].as_str().unwrap_or("jefe");
        if tiene_permiso(conn, usuario, sub, acc)? {
            items.push(a.clone());
        } else {
            ocultas += 1;
        }
    }
    Ok(AlertasVisibles { generado_en: Some(generado_en), items, ocultas })
}

fn interno() -> ErrorApp {
    ErrorApp::nuevo("ERROR_INTERNO", "GymDesk tuvo un error interno. Cierra y vuelve a abrir la aplicación.")
}

/// Marca una alerta como atendida en el servidor (exige conexión) y la quita de lo guardado. El servidor vuelve
/// a validar el permiso de quien la atiende.
pub fn atender(
    base: &Mutex<Connection>,
    sesion: &Mutex<GestorSesion>,
    transporte: &dyn Transporte,
    reloj: &dyn Reloj,
    clave: &str,
    nota: Option<&str>,
) -> Resultado<()> {
    let ahora = reloj.ahora();
    let (usuario, cred) = {
        let mut gestor = sesion.lock().map_err(|_| interno())?;
        let conn = base.lock().map_err(|_| interno())?;
        let usuario = gestor.exigir_activa(&conn, ahora)?;
        exigir_operable(&conn, ahora)?;
        let cred = credenciales(&conn)?.ok_or_else(|| ErrorApp::nuevo("ESTACION_SIN_ACTIVAR", "Esta estación aún no está activada."))?;
        let alerta = visibles(&conn, &usuario)?.items.into_iter().find(|a| a["clave"] == clave);
        let Some(alerta) = alerta else {
            return Err(ErrorApp::nuevo("ALERTA_NO_ENCONTRADA", "Esa alerta ya no está. Se actualizó la lista."));
        };
        let (sub, acc) = (alerta["permiso_requerido"]["submodulo"].as_str().unwrap_or("jefe"), "editar");
        if !tiene_permiso(&conn, &usuario, sub, acc)? {
            return Err(ErrorApp::nuevo("PERMISO_DENEGADO", "No tienes permiso para marcar esta alerta como atendida."));
        }
        (usuario, cred)
    };
    let nota = nota.map(str::trim).filter(|n| !n.is_empty());
    let cuerpo = json!({ "clave": clave, "staff_id": usuario.id, "nota": nota });
    let pedido = Peticion { metodo: Metodo::Post, ruta: "/sync/alertas/atender", token: Some(&cred.token), consulta: vec![], cuerpo: Some(&cuerpo) };
    match transporte.enviar(&cred.api_base, pedido) {
        Ok(_) => {}
        Err(ErrorTransporte::SinConexion(_)) => {
            return Err(ErrorApp::nuevo("SIN_CONEXION", "Marcar una alerta como atendida necesita internet. Intenta cuando haya conexión."));
        }
        Err(e) => return Err(e.a_error_app()),
    }
    // Se quita de lo guardado ya mismo; el servidor no la volverá a mandar mientras no cambie el hecho.
    let conn = base.lock().map_err(|_| interno())?;
    quitar_de_lo_guardado(&conn, clave)?;
    Ok(())
}

fn quitar_de_lo_guardado(conn: &Connection, clave: &str) -> Resultado<()> {
    let cuerpo: Option<String> = conn.query_row("SELECT cuerpo FROM alertas_cache WHERE id = 1", [], |f| f.get(0)).optional()?;
    let Some(cuerpo) = cuerpo else { return Ok(()) };
    let mut v: Value = serde_json::from_str(&cuerpo).unwrap_or_else(|_| json!({}));
    if let Some(items) = v["items"].as_array_mut() {
        items.retain(|a| a["clave"] != clave);
        v["total"] = json!(items.len());
    }
    conn.execute("UPDATE alertas_cache SET cuerpo = ?1 WHERE id = 1", [v.to_string()])?;
    Ok(())
}
