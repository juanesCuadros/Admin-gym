//! Cuadre mensual (fase 3B, E-35). Exige conexión: lee del servidor el mismo reporte de ingresos menos gastos
//! que ve la web (`GET /sync/reportes/resultado`). Debajo, y también sin red, se muestra lo de **esta** estación
//! en ese mes, calculado con sus turnos locales, marcado como "solo esta estación".

use std::collections::BTreeMap;
use std::sync::Mutex;

use chrono::{Datelike, NaiveDate};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use crate::caja::{totales, PorMetodo, Totales, SIN_SUBIR};
use crate::error::{ErrorApp, Resultado};
use crate::reloj::{fecha_negocio, Reloj};
use crate::sesion::GestorSesion;
use crate::sync::descarga::credenciales;
use crate::sync::exigir_operable;
use crate::sync::transporte::{ErrorTransporte, Metodo, Peticion, Transporte};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ResumenEstacionMes {
    pub turnos: i64,
    pub totales: Totales,
    /// Cobros y egresos del mes que aún no han subido al servidor.
    pub sin_subir: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CuadreMensual {
    /// AAAA-MM
    pub mes: String,
    pub desde: String,
    pub hasta: String,
    /// El reporte del servidor (ingresos, gastos, resultado, gastos_por_categoria), o `None` sin red.
    pub servidor: Option<Value>,
    /// Por qué no se pudo leer el del servidor (sin red, sin permiso…).
    pub aviso: Option<String>,
    pub estacion: ResumenEstacionMes,
}

fn mes_invalido() -> ErrorApp {
    ErrorApp::nuevo("MES_INVALIDO", "El mes debe tener la forma AAAA-MM.")
}

/// Primer y último día del mes; si es el mes en curso (o uno futuro), hasta hoy.
pub fn rango_mes(mes: &str, hoy: NaiveDate) -> Resultado<(NaiveDate, NaiveDate)> {
    let (a, m) = mes.split_once('-').ok_or_else(mes_invalido)?;
    let (anio, num): (i32, u32) = (a.parse().map_err(|_| mes_invalido())?, m.parse().map_err(|_| mes_invalido())?);
    let desde = NaiveDate::from_ymd_opt(anio, num, 1).ok_or_else(mes_invalido)?;
    let siguiente = if num == 12 { NaiveDate::from_ymd_opt(anio + 1, 1, 1) } else { NaiveDate::from_ymd_opt(anio, num + 1, 1) };
    let ultimo = siguiente.ok_or_else(mes_invalido)?.pred_opt().ok_or_else(mes_invalido)?;
    if desde > hoy {
        return Err(ErrorApp::nuevo("MES_FUTURO", "Ese mes todavía no empieza."));
    }
    Ok((desde, ultimo.min(hoy)))
}

/// Suma de los turnos de esta estación abiertos entre `desde` y `hasta` (días de Bogotá). Funciona sin red.
pub fn resumen_estacion(conn: &Connection, desde: NaiveDate, hasta: NaiveDate) -> Resultado<ResumenEstacionMes> {
    let ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM caja_turnos WHERE fecha_negocio BETWEEN ?1 AND ?2 ORDER BY abierto_en")?;
        let filas = stmt.query_map([desde.to_string(), hasta.to_string()], |f| f.get(0))?;
        filas.collect::<Result<_, _>>()?
    };
    let mut t = Totales::default();
    let mut por_metodo: BTreeMap<(String, String), i64> = BTreeMap::new();
    for id in &ids {
        let r = totales(conn, id)?;
        t.base_inicial += r.base_inicial;
        t.ventas_efectivo += r.ventas_efectivo;
        t.ventas_otro += r.ventas_otro;
        t.membresias_efectivo += r.membresias_efectivo;
        t.membresias_otro += r.membresias_otro;
        t.egresos_efectivo += r.egresos_efectivo;
        t.total_esperado_efectivo += r.total_esperado_efectivo;
        t.num_ventas += r.num_ventas;
        t.num_membresias += r.num_membresias;
        t.num_egresos += r.num_egresos;
        for p in r.por_metodo {
            *por_metodo.entry((p.metodo, p.tipo_medio)).or_default() += p.monto;
        }
    }
    t.por_metodo = por_metodo.into_iter().map(|((metodo, tipo_medio), monto)| PorMetodo { metodo, tipo_medio, monto }).collect();
    t.por_metodo.sort_by(|a, b| b.monto.cmp(&a.monto).then(a.metodo.cmp(&b.metodo)));
    let sin_subir: i64 = conn.query_row(
        &format!(
            "SELECT count(*) FROM sync_outbox o
             WHERE o.estado IN {SIN_SUBIR} AND o.id IN (
               SELECT v.id FROM caja_ventas v JOIN caja_turnos t ON t.id = v.turno_id WHERE t.fecha_negocio BETWEEN ?1 AND ?2
               UNION ALL SELECT p.id FROM caja_pagos_membresia p JOIN caja_turnos t ON t.id = p.turno_id WHERE t.fecha_negocio BETWEEN ?1 AND ?2
               UNION ALL SELECT e.id FROM caja_egresos e JOIN caja_turnos t ON t.id = e.turno_id WHERE t.fecha_negocio BETWEEN ?1 AND ?2)"
        ),
        [desde.to_string(), hasta.to_string()],
        |f| f.get(0),
    )?;
    Ok(ResumenEstacionMes { turnos: ids.len() as i64, totales: t, sin_subir })
}

fn interno() -> ErrorApp {
    ErrorApp::nuevo("ERROR_INTERNO", "GymDesk tuvo un error interno. Cierra y vuelve a abrir la aplicación.")
}

/// El cuadre del mes: el del servidor si hay red, y siempre el de esta estación.
pub fn cuadre_mensual(
    base: &Mutex<Connection>,
    sesion: &Mutex<GestorSesion>,
    transporte: &dyn Transporte,
    reloj: &dyn Reloj,
    mes: Option<&str>,
) -> Resultado<CuadreMensual> {
    let ahora = reloj.ahora();
    let hoy = fecha_negocio(ahora);
    let mes = mes.map(str::to_string).unwrap_or_else(|| format!("{:04}-{:02}", hoy.year(), hoy.month()));
    let (desde, hasta) = rango_mes(&mes, hoy)?;
    let (usuario_id, cred, estacion) = {
        let mut gestor = sesion.lock().map_err(|_| interno())?;
        let conn = base.lock().map_err(|_| interno())?;
        let usuario = gestor.exigir_activa(&conn, ahora)?;
        exigir_operable(&conn, ahora)?;
        (usuario.id, credenciales(&conn)?, resumen_estacion(&conn, desde, hasta)?)
    };
    let (servidor, aviso) = match cred {
        None => (None, Some("Esta estación aún no está activada.".to_string())),
        Some(cred) => {
            let consulta = vec![("desde", desde.to_string()), ("hasta", hasta.to_string()), ("staff_id", usuario_id)];
            let pedido = Peticion { metodo: Metodo::Get, ruta: "/sync/reportes/resultado", token: Some(&cred.token), consulta, cuerpo: None };
            match transporte.enviar(&cred.api_base, pedido) {
                Ok(r) => (Some(r), None),
                Err(ErrorTransporte::SinConexion(_)) => {
                    (None, Some("Sin conexión: el cuadre del gimnasio necesita internet. Abajo está lo de esta estación.".to_string()))
                }
                Err(e) => (None, Some(e.a_error_app().mensaje)),
            }
        }
    };
    Ok(CuadreMensual { mes, desde: desde.to_string(), hasta: hasta.to_string(), servidor, aviso, estacion })
}

#[cfg(test)]
mod pruebas {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    #[test]
    fn el_rango_del_mes_llega_hasta_hoy_y_acepta_diciembre() {
        assert_eq!(rango_mes("2026-11", d("2026-12-02")).unwrap(), (d("2026-11-01"), d("2026-11-30")));
        assert_eq!(rango_mes("2026-12", d("2026-12-02")).unwrap(), (d("2026-12-01"), d("2026-12-02")));
        assert_eq!(rango_mes("2025-12", d("2026-12-02")).unwrap(), (d("2025-12-01"), d("2025-12-31")));
        assert_eq!(rango_mes("2026-02", d("2026-12-02")).unwrap().1, d("2026-02-28"));
        assert_eq!(rango_mes("2027-01", d("2026-12-02")).unwrap_err().codigo, "MES_FUTURO");
        assert_eq!(rango_mes("2026-13", d("2026-12-02")).unwrap_err().codigo, "MES_INVALIDO");
        assert_eq!(rango_mes("abc", d("2026-12-02")).unwrap_err().codigo, "MES_INVALIDO");
    }
}
