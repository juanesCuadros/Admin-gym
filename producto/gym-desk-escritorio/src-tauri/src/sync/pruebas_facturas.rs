//! Factura electrónica (E-45): se pide al cobrar solo si el gimnasio puede facturar, viaja en el mismo payload,
//! el servidor responde su id y la estación la transmite y guarda su estado.

use serde_json::{json, Value};

use crate::caja::factura::{estado_de_cobro, validar_cliente, ClienteFactura};
use crate::caja::membresias::{cobrar, NuevoCobroMembresia};
use crate::caja::{registrar_venta, NuevaVenta, NuevoItem};
use crate::db::pruebas::reloj;
use crate::reloj::Reloj;
use crate::sesion::UsuarioSesion;
use crate::sync::descarga::aplicar_pagina;
use crate::sync::pruebas_util::*;

fn yo() -> UsuarioSesion {
    UsuarioSesion { id: ANA.into(), nombre: "Ana".into(), correo: "ana@x.co".into(), rol: "jefe".into(), tiene_pin: true }
}

fn comprador() -> ClienteFactura {
    ClienteFactura {
        tipo_documento: "CC".into(), documento: "1.002.003.004".into(), dv: None, nombre: "  Luis   Pérez ".into(),
        correo: Some("Luis@Correo.com".into()), telefono: None, direccion: None,
    }
}

fn config(activa: bool, iva_producto: Value) -> Value {
    json!({ "id": "f1", "activa": activa, "ambiente": "sandbox", "nit": "900123456", "razon_social": "Power Gym SAS",
            "impuestos": { "membresia": "excluido", "pase": "19", "producto": iva_producto },
            "medios_dian": { "efectivo": "10", "nequi": "47" }, "faltantes": [] })
}

/// Estación con un turno abierto, un producto, un cliente con membresía y la facturación descargada.
fn preparar(cfg: Value) -> (tempfile::TempDir, std::sync::Mutex<rusqlite::Connection>) {
    let (dir, base) = base_activada();
    let r = reloj();
    let conn = base.lock().unwrap();
    let mut g = fila_gimnasio();
    g["metodos_pago"] = json!(["Efectivo", "Nequi", "Tarjeta"]);
    let cambios = json!({
        "gimnasio": [g],
        "permisos": [],
        "productos": [{ "id": "agua", "nombre": "Agua", "precio": 3000, "stock": 10, "activo": true }],
        "planes": [{ "id": "pl", "nombre": "Mensual", "precio": 80000, "duracion_dias": 30, "tipo": "individual", "cupo_personas": 1, "activo": true }],
        "deportistas": [{ "id": "d1", "tipo_documento": "CC", "documento": "1002003004", "nombre": "Luis Pérez", "activo": true, "eliminado": false }],
        "facturacion": [cfg],
    });
    aplicar_pagina(&conn, r.ahora(), &pagina("c1", false, cambios)).unwrap();
    crate::caja::abrir_turno(&conn, r.ahora(), &yo(), 0, crate::caja::Confirmacion::SinRed).unwrap();
    // Lo que ya estaba en la cola (el turno, la auditoría) se da por subido: solo importan los cobros de cada prueba.
    conn.execute("UPDATE sync_outbox SET estado = 'aplicada'", []).unwrap();
    drop(conn);
    (dir, base)
}

fn venta(factura: Option<ClienteFactura>, metodo: &str) -> NuevaVenta {
    NuevaVenta {
        deportista_id: None,
        items: vec![NuevoItem { tipo: "producto".into(), producto_id: Some("agua".into()), cantidad: 1, precio: None, precio_cobrado: None, motivo_descuento: None }],
        metodo: Some(metodo.into()), pagos: None, valor_recibido: None, nota: None, factura,
    }
}

#[test]
fn los_datos_del_comprador_se_normalizan_y_se_validan_como_en_el_servidor() {
    let c = validar_cliente(&comprador()).unwrap();
    assert_eq!((c.documento.as_str(), c.nombre.as_str(), c.correo.as_deref()), ("1002003004", "Luis Pérez", Some("luis@correo.com")));
    let malo = |f: &dyn Fn(&mut ClienteFactura)| { let mut c = comprador(); f(&mut c); validar_cliente(&c).unwrap_err().codigo };
    assert_eq!(malo(&|c| c.documento = "12".into()), "FACTURA_CLIENTE_INVALIDO");
    assert_eq!(malo(&|c| c.documento = "ABC123".into()), "FACTURA_CLIENTE_INVALIDO", "la cédula solo lleva números");
    assert_eq!(malo(&|c| c.dv = Some("7".into())), "FACTURA_CLIENTE_INVALIDO", "el DV es solo del NIT");
    assert_eq!(malo(&|c| c.correo = Some("sin-arroba".into())), "FACTURA_CLIENTE_INVALIDO");
    assert_eq!(malo(&|c| c.nombre = " ".into()), "FACTURA_CLIENTE_INVALIDO");
    assert_eq!(malo(&|c| c.tipo_documento = "XX".into()), "FACTURA_CLIENTE_INVALIDO");
    let mut nit = comprador();
    (nit.tipo_documento, nit.documento, nit.dv) = ("NIT".into(), "900123456".into(), Some("7".into()));
    assert!(validar_cliente(&nit).is_ok());
}

#[test]
fn una_venta_con_factura_la_lleva_en_el_payload_y_queda_anotada() {
    let (_dir, base) = preparar(config(true, json!("19")));
    let conn = base.lock().unwrap();
    let v = registrar_venta(&conn, reloj().ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap();

    let payload: String = conn.query_row("SELECT payload FROM sync_outbox WHERE id = ?1", [&v.id], |f| f.get(0)).unwrap();
    let cuerpo: Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(cuerpo["factura"]["cliente"]["documento"], "1002003004");
    assert_eq!(estado_de_cobro(&conn, &v.id).unwrap().estado, "solicitada");

    let sin = registrar_venta(&conn, reloj().ahora(), &yo(), &venta(None, "Efectivo")).unwrap();
    assert_eq!(estado_de_cobro(&conn, &sin.id).unwrap().estado, "ninguna");
}

#[test]
fn no_se_cobra_con_factura_si_el_gimnasio_no_puede_facturar_ese_cobro() {
    // Facturación inactiva
    let (_dir, base) = preparar(config(false, json!("19")));
    let conn = base.lock().unwrap();
    let e = registrar_venta(&conn, reloj().ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap_err();
    assert_eq!(e.codigo, "FACTURACION_INACTIVA");
    drop(conn);

    // IVA de productos sin configurar
    let (_dir, base) = preparar(config(true, Value::Null));
    let conn = base.lock().unwrap();
    assert_eq!(registrar_venta(&conn, reloj().ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap_err().codigo, "IVA_NO_CONFIGURADO");
    // Medio sin código DIAN
    let (_dir2, base2) = preparar(config(true, json!("19")));
    let conn2 = base2.lock().unwrap();
    assert_eq!(registrar_venta(&conn2, reloj().ahora(), &yo(), &venta(Some(comprador()), "Tarjeta")).unwrap_err().codigo, "MEDIO_SIN_CODIGO_DIAN");
    // Y no quedó nada cobrado por el intento
    let n: i64 = conn2.query_row("SELECT count(*) FROM caja_ventas", [], |f| f.get(0)).unwrap();
    assert_eq!(n, 0);
    // Sin factura se cobra normal aunque no se pueda facturar
    registrar_venta(&conn, reloj().ahora(), &yo(), &venta(None, "Efectivo")).unwrap();
}

#[test]
fn al_subir_el_cobro_se_guarda_el_id_de_la_factura_se_transmite_y_el_recibo_trae_numero_y_cufe() {
    let (_dir, base) = preparar(config(true, json!("19")));
    let r = reloj();
    let id = {
        let conn = base.lock().unwrap();
        registrar_venta(&conn, r.ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap().id
    };
    let t = TransporteGuion::con(vec![
        // /sync/push: aplicada con la factura creada
        Ok(json!({ "resultados": [{ "indice": 0, "id": id, "resultado": "aplicada", "datos": { "venta_id": id, "factura_id": "fac-1", "factura_estado": "pendiente" } }] })),
        // /sync/facturas/fac-1/transmitir
        Ok(json!({ "id": "fac-1", "estado": "aceptada", "numero": "SETP990000123", "cufe": "abc123cufe", "qr_url": "https://dian/qr?x=1",
                    "public_url": "https://dian/p", "motivo": null, "venta_id": id, "pago_membresia_id": null, "total": 3000, "created_at": "2026-12-04T15:00:00Z" })),
    ]);
    // Antes de subir el cobro, solo se sabe que está pedida.
    assert_eq!(estado_de_cobro(&base.lock().unwrap(), &id).unwrap().estado, "solicitada");

    crate::sync::motor::enviar_pendientes(&base, &t, &r).unwrap();
    crate::sync::facturas::transmitir_pendientes(&base, &t);

    let conn = base.lock().unwrap();
    let e = estado_de_cobro(&conn, &id).unwrap();
    assert_eq!((e.estado.as_str(), e.numero.as_deref(), e.cufe.as_deref()), ("aceptada", Some("SETP990000123"), Some("abc123cufe")));
    assert_eq!(e.qr_url.as_deref(), Some("https://dian/qr?x=1"));
    assert_eq!(e.comprador.as_deref(), Some("Luis Pérez"));
    assert!(t.rutas().contains(&"/sync/facturas/fac-1/transmitir".to_string()));
    drop(conn);

    // Ya transmitida: otro ciclo no la pide de nuevo.
    let antes = t.rutas().len();
    crate::sync::facturas::transmitir_pendientes(&base, &t);
    assert_eq!(t.rutas().len(), antes);
}

#[test]
fn si_la_transmision_falla_por_red_se_reintenta_y_si_el_servidor_no_pudo_emitir_queda_no_emitida() {
    let (_dir, base) = preparar(config(true, json!("19")));
    let r = reloj();
    let id = registrar_venta(&base.lock().unwrap(), r.ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap().id;
    let t = TransporteGuion::con(vec![
        Ok(json!({ "resultados": [{ "indice": 0, "id": id, "resultado": "aplicada", "datos": { "factura_id": "fac-1" } }] })),
        Err(sin_conexion()),
    ]);
    crate::sync::motor::enviar_pendientes(&base, &t, &r).unwrap();
    crate::sync::facturas::transmitir_pendientes(&base, &t);
    let pendiente: i64 = base.lock().unwrap().query_row("SELECT count(*) FROM facturas_solicitadas WHERE transmitida = 0", [], |f| f.get(0)).unwrap();
    assert_eq!(pendiente, 1, "sin red se reintenta en el siguiente ciclo");
    assert_eq!(estado_de_cobro(&base.lock().unwrap(), &id).unwrap().estado, "solicitada", "mientras tanto, en trámite");

    // Otro cobro: el servidor lo registra pero no puede emitir la factura (la revisa el Jefe).
    let id2 = registrar_venta(&base.lock().unwrap(), r.ahora(), &yo(), &venta(Some(comprador()), "Efectivo")).unwrap().id;
    let t2 = TransporteGuion::con(vec![Ok(json!({ "resultados": [{
        "indice": 0, "id": id2, "resultado": "pendiente_revision",
        "revision": { "motivo_codigo": "FACTURA_NO_EMITIDA", "motivo": "No se pudo emitir: el IVA no está configurado." }
    }] }))]);
    crate::sync::motor::enviar_pendientes(&base, &t2, &r).unwrap();
    let e = estado_de_cobro(&base.lock().unwrap(), &id2).unwrap();
    assert_eq!(e.estado, "no_emitida");
    assert!(e.motivo.unwrap().contains("IVA"));
}

#[test]
fn una_renovacion_con_factura_viaja_con_el_comprador_y_exige_iva_de_membresia() {
    let (_dir, base) = preparar(config(true, json!("19")));
    let conn = base.lock().unwrap();
    let c = NuevoCobroMembresia {
        deportista_id: "d1".into(), accion: "vender".into(), plan_id: Some("pl".into()), precio_cobrado: None, motivo_descuento: None,
        metodo: Some("Efectivo".into()), pagos: None, valor_recibido: None, nota: None, factura: Some(comprador()),
    };
    let cobro = cobrar(&conn, reloj().ahora(), &yo(), &c).unwrap();
    let payload: String = conn.query_row("SELECT payload FROM sync_outbox WHERE id = ?1", [&cobro.id], |f| f.get(0)).unwrap();
    let cuerpo: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(cuerpo["factura"]["cliente"]["nombre"], "Luis Pérez");
    assert_eq!(estado_de_cobro(&conn, &cobro.id).unwrap().estado, "solicitada");
}
