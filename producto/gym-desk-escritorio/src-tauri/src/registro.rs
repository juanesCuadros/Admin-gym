//! Registro de errores de la estación (fase 6).
//!
//! - Archivo local `registros/gymdesk.log` en la carpeta de datos, con rotación: 5 archivos de 1 MB.
//! - Lo mismo se acumula en `registros/por_subir.jsonl` y sube al servidor (`POST /sync/errores`) cuando hay
//!   red, para que soporte vea los errores de cada estación sin ir al gimnasio.
//! - **Nunca** entra un dato personal (Ley 1581): antes de escribir se reemplazan correos, números largos
//!   (documentos, teléfonos) y cadenas largas que pueden ser tokens. Los mensajes al usuario no pasan por aquí.
//!
//! Funciona aunque la base local no abra: no depende de ella.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const ARCHIVO: &str = "gymdesk.log";
const POR_SUBIR: &str = "por_subir.jsonl";
const TAMANO_MAXIMO: u64 = 1024 * 1024;
const ARCHIVOS_ROTADOS: u32 = 4;
/// Tope de lo que espera subir: si la estación pasa mucho tiempo sin red, lo más viejo se pierde (no es dinero).
const TOPE_POR_SUBIR: u64 = 256 * 1024;
const LARGO_MAXIMO: usize = 500;

static CARPETA: OnceLock<PathBuf> = OnceLock::new();
static ESCRITURA: Mutex<()> = Mutex::new(());

/// Carpeta del registro dentro de la carpeta de datos. Se llama una vez al arrancar.
pub fn iniciar(dir_datos: &Path) {
    let carpeta = dir_datos.join("registros");
    let _ = fs::create_dir_all(&carpeta);
    let _ = CARPETA.set(carpeta);
    let anterior = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let lugar = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let mensaje = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "pánico sin mensaje".into());
        error("nucleo", "PANICO", &format!("{mensaje} ({lugar})"));
        anterior(info);
    }));
}

pub fn carpeta() -> Option<&'static PathBuf> {
    CARPETA.get()
}

fn es_correo(t: &str) -> bool {
    t.contains('@') && t.contains('.')
}

/// Quita lo que puede ser un dato personal o un secreto. Deja el texto técnico.
pub fn limpiar(texto: &str) -> String {
    let mut salida = String::with_capacity(texto.len());
    let mut palabra = String::new();
    let volcar = |palabra: &mut String, salida: &mut String| {
        if palabra.is_empty() {
            return;
        }
        let digitos = palabra.chars().filter(|c| c.is_ascii_digit()).count();
        let alfanum = palabra.chars().filter(|c| c.is_ascii_alphanumeric()).count();
        if es_correo(palabra) {
            salida.push_str("[correo]");
        } else if digitos >= 6 && digitos * 10 >= palabra.chars().count() * 6 {
            salida.push_str("[número]");
        } else if alfanum >= 24 {
            salida.push_str("[clave]");
        } else {
            salida.push_str(palabra);
        }
        palabra.clear();
    };
    for c in texto.chars() {
        if c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '=') {
            volcar(&mut palabra, &mut salida);
            salida.push(if c.is_whitespace() { ' ' } else { c });
        } else {
            palabra.push(c);
        }
    }
    volcar(&mut palabra, &mut salida);
    let mut s: String = salida.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > LARGO_MAXIMO {
        s = s.chars().take(LARGO_MAXIMO).collect::<String>() + "…";
    }
    s
}

fn rotar(ruta: &Path) {
    if fs::metadata(ruta).map(|m| m.len() < TAMANO_MAXIMO).unwrap_or(true) {
        return;
    }
    for n in (1..ARCHIVOS_ROTADOS).rev() {
        let _ = fs::rename(ruta.with_extension(format!("log.{n}")), ruta.with_extension(format!("log.{}", n + 1)));
    }
    let _ = fs::rename(ruta, ruta.with_extension("log.1"));
}

/// Anota un error técnico. `origen`: nucleo, base, red, interfaz, huella, puerta…
pub fn error(origen: &str, codigo: &str, detalle: &str) {
    let detalle = limpiar(detalle);
    let ahora = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let linea = format!("{ahora} ERROR [{origen}] {codigo}: {detalle}\n");
    // También a la consola de desarrollo.
    eprint!("{linea}");
    let Some(carpeta) = CARPETA.get() else { return };
    let _guardia = ESCRITURA.lock().unwrap_or_else(|e| e.into_inner());
    let ruta = carpeta.join(ARCHIVO);
    rotar(&ruta);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&ruta) {
        let _ = f.write_all(linea.as_bytes());
    }
    let pendientes = carpeta.join(POR_SUBIR);
    if fs::metadata(&pendientes).map(|m| m.len() > TOPE_POR_SUBIR).unwrap_or(false) {
        let _ = fs::remove_file(&pendientes);
    }
    let fila = json!({ "origen": limpiar(origen), "codigo": limpiar(codigo), "mensaje": detalle, "ocurrido_en": ahora });
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&pendientes) {
        let _ = f.write_all(format!("{fila}\n").as_bytes());
    }
}

/// Un error agrupado para subir: el mismo código y mensaje cuentan una vez, con cuántas veces pasó.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorAgrupado {
    pub origen: String,
    pub codigo: String,
    pub mensaje: String,
    pub veces: u32,
    pub primera_vez: String,
    pub ultima_vez: String,
}

/// Lee lo pendiente de subir, agrupado. Devuelve también el tamaño leído, para truncar solo eso al confirmar.
pub fn pendientes() -> (Vec<ErrorAgrupado>, u64) {
    let Some(carpeta) = CARPETA.get() else { return (vec![], 0) };
    let _guardia = ESCRITURA.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(texto) = fs::read_to_string(carpeta.join(POR_SUBIR)) else { return (vec![], 0) };
    (agrupar(&texto), texto.len() as u64)
}

pub fn agrupar(texto: &str) -> Vec<ErrorAgrupado> {
    let mut grupos: Vec<ErrorAgrupado> = Vec::new();
    for linea in texto.lines() {
        let Ok(v) = serde_json::from_str::<Value>(linea) else { continue };
        let campo = |c: &str| v[c].as_str().unwrap_or_default().to_string();
        let (origen, codigo, mensaje, cuando) = (campo("origen"), campo("codigo"), campo("mensaje"), campo("ocurrido_en"));
        if let Some(g) = grupos.iter_mut().find(|g| g.codigo == codigo && g.mensaje == mensaje && g.origen == origen) {
            g.veces += 1;
            g.ultima_vez = cuando;
        } else {
            grupos.push(ErrorAgrupado { origen, codigo, mensaje, veces: 1, primera_vez: cuando.clone(), ultima_vez: cuando });
        }
    }
    grupos.truncate(50);
    grupos
}

/// El servidor recibió lo leído: se quita del archivo de pendientes (lo que llegó después se conserva).
pub fn confirmar_subidos(leido: u64) {
    let Some(carpeta) = CARPETA.get() else { return };
    let _guardia = ESCRITURA.lock().unwrap_or_else(|e| e.into_inner());
    let ruta = carpeta.join(POR_SUBIR);
    let Ok(texto) = fs::read_to_string(&ruta) else { return };
    let resto = texto.get(leido as usize..).unwrap_or("");
    let _ = if resto.is_empty() { fs::remove_file(&ruta) } else { fs::write(&ruta, resto) };
}

/// Últimas líneas del registro, para "Copiar diagnóstico".
pub fn ultimas_lineas(n: usize) -> Vec<String> {
    let Some(carpeta) = CARPETA.get() else { return vec![] };
    let texto = fs::read_to_string(carpeta.join(ARCHIVO)).unwrap_or_default();
    let lineas: Vec<String> = texto.lines().map(str::to_string).collect();
    lineas[lineas.len().saturating_sub(n)..].to_vec()
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn el_registro_no_guarda_datos_personales_ni_claves() {
        let texto = "No se pudo guardar al cliente 1002003004 (ana.ruiz@correo.co) tel 3001234567 token eyJhbGciOiJIUzI1NiJ9abcdefghijk";
        let limpio = limpiar(texto);
        assert!(!limpio.contains("1002003004") && !limpio.contains("ana.ruiz") && !limpio.contains("3001234567"));
        assert!(!limpio.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(limpio.contains("[número]") && limpio.contains("[correo]") && limpio.contains("[clave]"));
        assert!(limpio.starts_with("No se pudo guardar al cliente"));
        // Lo técnico se conserva: códigos, versiones y números cortos.
        assert_eq!(limpiar("ERROR_BASE_LOCAL: disk I/O error 0x0A v0.2.1"), "ERROR_BASE_LOCAL: disk I/O error 0x0A v0.2.1");
        assert!(limpiar(&"x".repeat(900)).chars().count() <= LARGO_MAXIMO + 1);
    }

    #[test]
    fn lo_repetido_se_agrupa_con_sus_veces() {
        let texto = [
            r#"{"origen":"red","codigo":"A","mensaje":"m","ocurrido_en":"t1"}"#,
            r#"{"origen":"red","codigo":"A","mensaje":"m","ocurrido_en":"t2"}"#,
            "línea dañada",
            r#"{"origen":"base","codigo":"B","mensaje":"n","ocurrido_en":"t3"}"#,
        ]
        .join("\n");
        let g = agrupar(&texto);
        assert_eq!(g.len(), 2);
        assert_eq!((g[0].veces, g[0].primera_vez.as_str(), g[0].ultima_vez.as_str()), (2, "t1", "t2"));
        assert_eq!(g[1].codigo, "B");
    }
}
