//! Migraciones del esquema local. Cada una se aplica una sola vez, en orden y
//! dentro de una transacción. Para cambiar el esquema se agrega un archivo nuevo;
//! los ya publicados no se editan.

use rusqlite::{params, Connection};

use crate::error::Resultado;

const MIGRACIONES: &[(u32, &str, &str)] = &[
    (1, "base", include_str!("migraciones/0001_base.sql")),
    (2, "sync", include_str!("migraciones/0002_sync.sql")),
    (3, "ingreso", include_str!("migraciones/0003_ingreso.sql")),
    (4, "caja", include_str!("migraciones/0004_caja.sql")),
    (5, "membresias", include_str!("migraciones/0005_membresias.sql")),
    (6, "fotos", include_str!("migraciones/0006_fotos.sql")),
    (7, "huellas", include_str!("migraciones/0007_huellas.sql")),
    (8, "salud", include_str!("migraciones/0008_salud.sql")),
    (9, "puerta", include_str!("migraciones/0009_puerta.sql")),
    (10, "nota_cobros", include_str!("migraciones/0010_nota_cobros.sql")),
    (11, "credenciales", include_str!("migraciones/0011_credenciales.sql")),
    (12, "revisiones", include_str!("migraciones/0012_revisiones.sql")),
    (13, "llaves_pago", include_str!("migraciones/0013_llaves_pago.sql")),
    (14, "alertas_cache", include_str!("migraciones/0014_alertas_cache.sql")),
    (15, "facturas", include_str!("migraciones/0015_facturas.sql")),
];

/// Cuántas migraciones trae esta versión.
pub fn total() -> usize {
    MIGRACIONES.len()
}

/// Migraciones de esta versión que la base todavía no tiene, y si la base ya traía alguna (no es nueva).
pub fn pendientes(conn: &Connection) -> Resultado<(usize, bool)> {
    let existe: bool =
        conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migraciones')", [], |f| f.get(0))?;
    if !existe {
        return Ok((MIGRACIONES.len(), false));
    }
    let hechas: i64 = conn.query_row("SELECT count(*) FROM _migraciones", [], |f| f.get(0))?;
    Ok((MIGRACIONES.len().saturating_sub(hechas as usize), hechas > 0))
}

pub fn aplicar(conn: &mut Connection, ahora: &str) -> Resultado<u32> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS _migraciones (
           numero INTEGER PRIMARY KEY,
           nombre TEXT NOT NULL,
           aplicada_en TEXT NOT NULL
         );",
    )?;

    let mut aplicadas = 0;
    for (numero, nombre, sql) in MIGRACIONES {
        let ya: bool =
            conn.query_row("SELECT EXISTS(SELECT 1 FROM _migraciones WHERE numero = ?1)", [numero], |f| f.get(0))?;
        if ya {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO _migraciones (numero, nombre, aplicada_en) VALUES (?1, ?2, ?3)",
            params![numero, nombre, ahora],
        )?;
        tx.commit()?;
        aplicadas += 1;
    }
    Ok(aplicadas)
}

#[cfg(test)]
mod pruebas {
    use super::*;

    /// La 0011 rehace la tabla de ingresos: en una estación que ya tenía ingresos, se conservan todos,
    /// el método `qr` empieza a valer y siguen sin poder borrarse.
    #[test]
    fn la_0011_conserva_los_ingresos_de_una_estacion_que_ya_tenia() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE _migraciones (numero INTEGER PRIMARY KEY, nombre TEXT NOT NULL, aplicada_en TEXT NOT NULL);")
            .unwrap();
        for (numero, nombre, sql) in MIGRACIONES.iter().filter(|m| m.0 <= 10) {
            conn.execute_batch(sql).unwrap();
            conn.execute("INSERT INTO _migraciones VALUES (?1, ?2, 'x')", params![numero, nombre]).unwrap();
        }
        conn.execute(
            "INSERT INTO ingresos (id, tipo, deportista_id, deportista_nombre, metodo, resultado, estado, mensaje, staff_id, ocurrido_en, fecha_negocio)
             VALUES ('i1', 'ingreso', 'd1', 'Luis', 'huella', 'abrio', 'activo', 'ok', 's1', '2026-11-12T15:00:00.000Z', '2026-11-12')",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "INSERT INTO ingresos (id, tipo, deportista_id, metodo, resultado, mensaje, staff_id, ocurrido_en, fecha_negocio)
                 VALUES ('i2', 'ingreso', 'd1', 'qr', 'abrio', 'ok', 's1', 'x', 'x')",
                [],
            )
            .is_err());

        // Hoy 0011 no es la ultima: despues vienen revisiones, llaves, alertas y facturas.
        assert!(aplicar(&mut conn, "y").unwrap() >= 1);
        let aplico_0011: bool = conn
            .query_row("SELECT EXISTS(SELECT 1 FROM _migraciones WHERE numero = 11)", [], |f| f.get(0))
            .unwrap();
        assert!(aplico_0011);
        let (metodo, nombre): (String, String) =
            conn.query_row("SELECT metodo, deportista_nombre FROM ingresos WHERE id = 'i1'", [], |f| Ok((f.get(0)?, f.get(1)?))).unwrap();
        assert_eq!((metodo.as_str(), nombre.as_str()), ("huella", "Luis"));
        conn.execute(
            "INSERT INTO ingresos (id, tipo, deportista_id, metodo, resultado, mensaje, staff_id, ocurrido_en, fecha_negocio)
             VALUES ('i2', 'ingreso', 'd1', 'qr', 'abrio', 'ok', 's1', 'x', 'x')",
            [],
        )
        .unwrap();
        assert!(conn.execute("DELETE FROM ingresos WHERE id = 'i1'", []).is_err());
        let indices: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ingresos' AND name LIKE 'ix_%'", [], |f| f.get(0))
            .unwrap();
        assert_eq!(indices, 2);
    }
}
