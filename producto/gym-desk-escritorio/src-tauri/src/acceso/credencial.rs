//! QR firmado de entrada (E-44): lectura y verificación sin internet.
//!
//! Mismo formato que `app/core/credencial_qr.py` del servidor:
//!
//! ```text
//! "GD1" + base32_sin_relleno( contenido[40] || firma[64] )      → 170 caracteres
//! contenido: versión(1) · kid(1) · gimnasio(16) · socio(16) · serie(u32) · vence(u16 días desde 2000-01-01)
//! firma = Ed25519( "GymDesk-QR-v1" || contenido )
//! ```
//!
//! La estación guarda solo las llaves públicas (llegan con la descarga). Con ellas comprueba que el QR lo
//! emitió GymDesk y que nadie lo cambió. La firma no dice si el socio puede entrar: eso lo decide después la
//! regla de acceso de siempre, con lo que la estación sabe.

use std::collections::HashMap;

use chrono::{Duration, NaiveDate};
use data_encoding::BASE32_NOPAD;
use ed25519_dalek::{Signature, VerifyingKey};
use rusqlite::Connection;
use uuid::Uuid;

use crate::error::Resultado;

pub const PREFIJO: &str = "GD1";
const DOMINIO: &[u8] = b"GymDesk-QR-v1";
const VERSION: u8 = 1;
const LARGO_CONTENIDO: usize = 40;
const LARGO_FIRMA: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatosCredencial {
    pub kid: u8,
    pub gimnasio_id: String,
    pub deportista_id: String,
    pub serie: u32,
    pub vence: NaiveDate,
}

/// Por qué un texto leído no sirve como QR de entrada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCredencial {
    /// No es un QR de GymDesk, o llegó incompleto o mal leído.
    Formato,
    /// Lo firmó una llave que esta estación no conoce (aún no la descargó, o es de otro sistema).
    Llave,
    /// La firma no coincide: el QR fue alterado o es falso.
    Firma,
}

/// ¿Lo que llegó del lector parece un QR de GymDesk? (Si no, es un documento o un nombre.)
pub fn parece_qr(texto: &str) -> bool {
    texto.trim().to_ascii_uppercase().starts_with(PREFIJO)
}

fn epoca() -> NaiveDate {
    NaiveDate::from_ymd_opt(2000, 1, 1).expect("fecha fija válida")
}

/// Separa el QR en sus datos, el contenido firmado y la firma, sin verificar nada todavía.
pub fn decodificar(codigo: &str) -> Result<(DatosCredencial, [u8; LARGO_CONTENIDO], [u8; LARGO_FIRMA]), ErrorCredencial> {
    // El lector puede llegar con el Bloq Mayús activo: base32 no distingue, así que se pasa a mayúscula.
    let texto = codigo.trim().to_ascii_uppercase();
    let cuerpo = texto.strip_prefix(PREFIJO).ok_or(ErrorCredencial::Formato)?;
    let crudo = BASE32_NOPAD.decode(cuerpo.as_bytes()).map_err(|_| ErrorCredencial::Formato)?;
    if crudo.len() != LARGO_CONTENIDO + LARGO_FIRMA {
        return Err(ErrorCredencial::Formato);
    }
    let mut contenido = [0u8; LARGO_CONTENIDO];
    let mut firma = [0u8; LARGO_FIRMA];
    contenido.copy_from_slice(&crudo[..LARGO_CONTENIDO]);
    firma.copy_from_slice(&crudo[LARGO_CONTENIDO..]);

    if contenido[0] != VERSION {
        return Err(ErrorCredencial::Formato);
    }
    let uuid = |desde: usize| {
        let mut b = [0u8; 16];
        b.copy_from_slice(&contenido[desde..desde + 16]);
        Uuid::from_bytes(b).hyphenated().to_string()
    };
    let serie = u32::from_be_bytes([contenido[34], contenido[35], contenido[36], contenido[37]]);
    let dias = u16::from_be_bytes([contenido[38], contenido[39]]);
    let datos = DatosCredencial {
        kid: contenido[1],
        gimnasio_id: uuid(2),
        deportista_id: uuid(18),
        serie,
        vence: epoca() + Duration::days(i64::from(dias)),
    };
    Ok((datos, contenido, firma))
}

/// Comprueba formato y firma. `llaves` es {kid: llave pública de 32 bytes}.
pub fn verificar(codigo: &str, llaves: &HashMap<u8, [u8; 32]>) -> Result<DatosCredencial, ErrorCredencial> {
    let (datos, contenido, firma) = decodificar(codigo)?;
    let cruda = llaves.get(&datos.kid).ok_or(ErrorCredencial::Llave)?;
    let llave = VerifyingKey::from_bytes(cruda).map_err(|_| ErrorCredencial::Llave)?;
    let mut firmado = Vec::with_capacity(DOMINIO.len() + LARGO_CONTENIDO);
    firmado.extend_from_slice(DOMINIO);
    firmado.extend_from_slice(&contenido);
    llave.verify_strict(&firmado, &Signature::from_bytes(&firma)).map_err(|_| ErrorCredencial::Firma)?;
    Ok(datos)
}

/// Las llaves públicas que descargó esta estación. Una fila dañada se ignora (sus QR no pasarán).
pub fn llaves_locales(conn: &Connection) -> Resultado<HashMap<u8, [u8; 32]>> {
    let mut stmt = conn.prepare("SELECT kid, publica FROM llaves_credencial")?;
    let filas = stmt.query_map([], |f| Ok((f.get::<_, i64>(0)?, f.get::<_, String>(1)?)))?;
    let mut llaves = HashMap::new();
    for fila in filas {
        let (kid, publica) = fila?;
        let (Ok(kid), Some(bytes)) = (u8::try_from(kid), hex_a_bytes(&publica)) else { continue };
        if let Ok(arreglo) = <[u8; 32]>::try_from(bytes.as_slice()) {
            llaves.insert(kid, arreglo);
        }
    }
    Ok(llaves)
}

/// Hexadecimal a bytes; `None` si no lo es.
pub fn hex_a_bytes(texto: &str) -> Option<Vec<u8>> {
    data_encoding::HEXLOWER_PERMISSIVE.decode(texto.trim().as_bytes()).ok()
}

#[cfg(test)]
mod pruebas {
    use super::*;
    use serde_json::Value;

    /// Los mismos casos que usa el servidor (`tests/test_e12_credencial_qr.py` los genera): si el formato
    /// cambia en un lado y no en el otro, esta prueba falla.
    fn vectores() -> Value {
        serde_json::from_str(include_str!("casos_credencial.json")).unwrap()
    }

    fn llaves_de(v: &Value) -> HashMap<u8, [u8; 32]> {
        let publica = hex_a_bytes(v["llave_publica"].as_str().unwrap()).unwrap();
        HashMap::from([(v["kid"].as_u64().unwrap() as u8, <[u8; 32]>::try_from(publica.as_slice()).unwrap())])
    }

    #[test]
    fn la_estacion_acepta_y_rechaza_lo_mismo_que_el_servidor() {
        let v = vectores();
        let llaves = llaves_de(&v);
        let casos = v["casos"].as_array().unwrap();
        assert!(casos.len() >= 10);
        for caso in casos {
            let nombre = caso["nombre"].as_str().unwrap();
            let codigo = caso["codigo"].as_str().unwrap();
            let resultado = verificar(codigo, &llaves);
            if caso["valido"].as_bool().unwrap() {
                let d = resultado.unwrap_or_else(|e| panic!("{nombre}: debía pasar y dio {e:?}"));
                let esperado = &caso["datos"];
                assert_eq!(u64::from(d.kid), esperado["kid"].as_u64().unwrap(), "{nombre}");
                assert_eq!(d.gimnasio_id, esperado["gimnasio_id"].as_str().unwrap(), "{nombre}");
                assert_eq!(d.deportista_id, esperado["deportista_id"].as_str().unwrap(), "{nombre}");
                assert_eq!(u64::from(d.serie), esperado["serie"].as_u64().unwrap(), "{nombre}");
                assert_eq!(d.vence.to_string(), esperado["vence"].as_str().unwrap(), "{nombre}");
            } else {
                let esperado = match caso["error"].as_str().unwrap() {
                    "FIRMA" => ErrorCredencial::Firma,
                    "LLAVE" => ErrorCredencial::Llave,
                    _ => ErrorCredencial::Formato,
                };
                assert_eq!(resultado, Err(esperado), "{nombre}");
            }
        }
    }

    #[test]
    fn sin_llaves_descargadas_ningun_qr_pasa() {
        let v = vectores();
        let codigo = v["casos"][0]["codigo"].as_str().unwrap();
        assert_eq!(verificar(codigo, &HashMap::new()), Err(ErrorCredencial::Llave));
    }

    #[test]
    fn reconoce_un_qr_aunque_llegue_en_minusculas_o_con_espacios() {
        assert!(parece_qr("GD1ABC"));
        assert!(parece_qr("  gd1abc\r\n"));
        assert!(!parece_qr("1061000001"));
        assert!(!parece_qr("José Pérez"));
    }
}
