//! Respaldo de la base local (fase 6).
//!
//! - **Cuándo:** antes de aplicar migraciones nuevas (es decir, después de cada actualización de GymDesk) y una
//!   vez al día al abrir la app.
//! - **Cómo:** `sqlcipher_export` hacia `respaldos\gymdesk-<motivo>-AAAAMMDD-HHMMSS.db`, cifrado con la misma
//!   clave de la estación. Después se abre y se verifica (`integrity_check` y la cola completa).
//! - **Cuántos:** los 7 diarios y los 3 de actualización más recientes.
//! - **Límite:** la clave está protegida con DPAPI, así que el respaldo solo abre en este equipo y con esta cuenta
//!   de Windows. El respaldo real de los datos es el servidor; este protege contra una base dañada o una
//!   actualización fallida (decisión de Juan del 2-dic). Restaurar lo hace soporte con la app cerrada: se
//!   reemplaza `gymdesk.db` por el respaldo y, al abrir, la cola se reenvía; lo que el servidor ya tenía vuelve
//!   como `duplicada` (idempotencia), así que nada se cobra dos veces.

use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use rusqlite::Connection;
use serde::Serialize;

use crate::db::clave::ClaveBase;
use crate::error::{ErrorApp, Resultado};

pub const CARPETA: &str = "respaldos";
const DIARIOS: usize = 7;
const DE_ACTUALIZACION: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Motivo {
    Diario,
    Actualizacion,
    Manual,
}

impl Motivo {
    fn texto(self) -> &'static str {
        match self {
            Motivo::Diario => "diario",
            Motivo::Actualizacion => "actualizacion",
            Motivo::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Respaldo {
    pub archivo: String,
    pub motivo: String,
    /// Instante ISO-8601 en UTC, tomado del nombre del archivo.
    pub creado_en: String,
    pub bytes: u64,
}

fn abrir_con_clave(ruta: &Path, clave: &ClaveBase) -> Resultado<Connection> {
    let conn = Connection::open(ruta)?;
    conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", clave.hex().as_str()))?;
    Ok(conn)
}

/// Copia cifrada y verificada de la base. Devuelve la ruta del respaldo.
pub fn respaldar(conn: &Connection, dir_datos: &Path, clave: &ClaveBase, motivo: Motivo, ahora: DateTime<Utc>) -> Resultado<PathBuf> {
    let carpeta = dir_datos.join(CARPETA);
    fs::create_dir_all(&carpeta)?;
    let nombre = format!("gymdesk-{}-{}.db", motivo.texto(), ahora.format("%Y%m%d-%H%M%S"));
    let destino = carpeta.join(&nombre);
    let temporal = carpeta.join(format!("{nombre}.parcial"));
    let _ = fs::remove_file(&temporal);

    // La ruta la arma la app (carpeta de datos + nombre con fecha); la clave es hexadecimal generada por la app.
    let ruta_sql = temporal.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("ATTACH DATABASE '{ruta_sql}' AS respaldo KEY \"x'{}'\";", clave.hex().as_str()))?;
    let exportado = conn.query_row("SELECT sqlcipher_export('respaldo')", [], |_| Ok(()));
    conn.execute_batch("DETACH DATABASE respaldo;")?;
    exportado?;

    // Verificación: abre con la clave, está íntegro y trae la cola completa.
    let copia = abrir_con_clave(&temporal, clave)?;
    let integridad: String = copia.query_row("PRAGMA integrity_check", [], |f| f.get(0))?;
    let (cola_origen, cola_copia): (i64, i64) = (
        conn.query_row("SELECT count(*) FROM sync_outbox", [], |f| f.get(0))?,
        copia.query_row("SELECT count(*) FROM sync_outbox", [], |f| f.get(0))?,
    );
    drop(copia);
    if integridad != "ok" || cola_origen != cola_copia {
        let _ = fs::remove_file(&temporal);
        crate::registro::error("respaldo", "RESPALDO_NO_VERIFICADO", &format!("integridad {integridad}, cola {cola_origen}/{cola_copia}"));
        return Err(ErrorApp::nuevo("RESPALDO_NO_VERIFICADO", "El respaldo de la base local no quedó bien. Se intentará de nuevo."));
    }
    fs::rename(&temporal, &destino)?;
    podar(&carpeta)?;
    Ok(destino)
}

/// Los respaldos de esta estación, el más reciente primero.
pub fn listar(dir_datos: &Path) -> Resultado<Vec<Respaldo>> {
    let carpeta = dir_datos.join(CARPETA);
    let Ok(entradas) = fs::read_dir(&carpeta) else { return Ok(vec![]) };
    let mut lista = Vec::new();
    for entrada in entradas.flatten() {
        let nombre = entrada.file_name().to_string_lossy().to_string();
        let Some(resto) = nombre.strip_prefix("gymdesk-").and_then(|r| r.strip_suffix(".db")) else { continue };
        let Some((motivo, fecha)) = resto.split_once('-') else { continue };
        let Ok(instante) = chrono::NaiveDateTime::parse_from_str(fecha, "%Y%m%d-%H%M%S") else { continue };
        lista.push(Respaldo {
            archivo: nombre.clone(),
            motivo: motivo.to_string(),
            creado_en: crate::reloj::a_texto(instante.and_utc()),
            bytes: entrada.metadata().map(|m| m.len()).unwrap_or(0),
        });
    }
    lista.sort_by(|a, b| b.creado_en.cmp(&a.creado_en));
    Ok(lista)
}

fn podar(carpeta: &Path) -> Resultado<()> {
    let lista = listar(carpeta.parent().unwrap_or(carpeta))?;
    for (motivo, conservar) in [("diario", DIARIOS), ("actualizacion", DE_ACTUALIZACION)] {
        for viejo in lista.iter().filter(|r| r.motivo == motivo).skip(conservar) {
            let _ = fs::remove_file(carpeta.join(&viejo.archivo));
        }
    }
    Ok(())
}

/// Al abrir la app: si el último respaldo diario tiene más de 24 horas, se hace uno. Si falla, se anota y la
/// app sigue: un respaldo nunca impide atender.
pub fn diario_si_toca(conn: &Connection, dir_datos: &Path, clave: &ClaveBase, ahora: DateTime<Utc>) {
    let reciente = listar(dir_datos)
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.motivo == "diario")
        .filter_map(|r| DateTime::parse_from_rfc3339(&r.creado_en).ok())
        .any(|t| ahora - t.with_timezone(&Utc) < Duration::hours(24));
    if !reciente {
        if let Err(e) = respaldar(conn, dir_datos, clave, Motivo::Diario, ahora) {
            crate::registro::error("respaldo", &e.codigo, &e.mensaje);
        }
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;
    use crate::db::clave::pruebas::ProtectorDePrueba;
    use crate::db::{clave, preparar, NOMBRE_BASE};
    use crate::reloj::pruebas::RelojFijo;
    use crate::reloj::Reloj;

    fn clave_de(dir: &Path) -> ClaveBase {
        clave::obtener_o_crear(dir, &ProtectorDePrueba, true).unwrap()
    }

    #[test]
    fn el_respaldo_queda_cifrado_verificado_y_con_la_cola_completa() {
        let dir = tempfile::tempdir().unwrap();
        let ahora = RelojFijo::en("2026-12-02T15:00:00Z").ahora();
        let conn = preparar(dir.path(), &ProtectorDePrueba, ahora).unwrap();
        conn.execute(
            "INSERT INTO sync_outbox (id, tipo, idempotency_key, ocurrida_en, payload, creada_en)
             VALUES ('op-1', 'venta', 'gd-op-1', 'x', '{\"total\":15000}', 'x')",
            [],
        )
        .unwrap();
        let clave = clave_de(dir.path());
        let ruta = respaldar(&conn, dir.path(), &clave, Motivo::Manual, ahora).unwrap();

        // Sin la clave no abre; con la clave trae lo mismo, incluida la cola sin subir.
        let sin_clave = Connection::open(&ruta).unwrap();
        assert!(sin_clave.query_row("SELECT count(*) FROM sqlite_master", [], |f| f.get::<_, i64>(0)).is_err());
        let copia = abrir_con_clave(&ruta, &clave).unwrap();
        let (cola, total): (i64, String) =
            copia.query_row("SELECT count(*), max(payload) FROM sync_outbox", [], |f| Ok((f.get(0)?, f.get(1)?))).unwrap();
        let original: i64 = conn.query_row("SELECT count(*) FROM sync_outbox", [], |f| f.get(0)).unwrap();
        assert_eq!((cola, total.as_str()), (original, "{\"total\":15000}"));

        // Restaurar: la copia reemplaza la base y la app la abre normal.
        drop(copia);
        drop(conn);
        fs::copy(&ruta, dir.path().join(NOMBRE_BASE)).unwrap();
        let restaurada = preparar(dir.path(), &ProtectorDePrueba, ahora).unwrap();
        let n: i64 = restaurada.query_row("SELECT count(*) FROM sync_outbox WHERE id = 'op-1'", [], |f| f.get(0)).unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn al_actualizar_gymdesk_se_respalda_la_base_antes_de_migrar() {
        let dir = tempfile::tempdir().unwrap();
        let ahora = RelojFijo::en("2026-12-02T15:00:00Z").ahora();
        let conn = preparar(dir.path(), &ProtectorDePrueba, ahora).unwrap();
        // Simula la versión anterior: le falta la última migración.
        conn.execute("DELETE FROM _migraciones WHERE numero = (SELECT max(numero) FROM _migraciones)", []).unwrap();
        conn.execute_batch("DROP TABLE IF EXISTS facturas_solicitadas; DROP TABLE IF EXISTS facturas; DROP TABLE IF EXISTS facturacion_config;").unwrap();
        drop(conn);
        assert!(listar(dir.path()).unwrap().iter().all(|r| r.motivo != "actualizacion"), "una base nueva no se respalda al crearla");

        let despues = ahora + Duration::minutes(5);
        let conn = preparar(dir.path(), &ProtectorDePrueba, despues).unwrap();
        let de_actualizacion: Vec<_> = listar(dir.path()).unwrap().into_iter().filter(|r| r.motivo == "actualizacion").collect();
        assert_eq!(de_actualizacion.len(), 1);
        let n: i64 = conn.query_row("SELECT count(*) FROM _migraciones", [], |f| f.get(0)).unwrap();
        assert_eq!(n as usize, crate::db::migraciones::total(), "y luego migra normal");
    }

    #[test]
    fn se_conservan_siete_diarios_y_uno_por_dia() {
        let dir = tempfile::tempdir().unwrap();
        let inicio = RelojFijo::en("2026-12-01T12:00:00Z").ahora();
        let conn = preparar(dir.path(), &ProtectorDePrueba, inicio).unwrap();
        let clave = clave_de(dir.path());
        for dia in 0..10 {
            let t = inicio + Duration::days(dia);
            diario_si_toca(&conn, dir.path(), &clave, t);
            // El mismo día no se repite.
            diario_si_toca(&conn, dir.path(), &clave, t + Duration::hours(3));
        }
        let lista = listar(dir.path()).unwrap();
        assert_eq!(lista.len(), DIARIOS);
        assert_eq!(lista[0].creado_en, "2026-12-10T12:00:00.000Z");
    }
}
