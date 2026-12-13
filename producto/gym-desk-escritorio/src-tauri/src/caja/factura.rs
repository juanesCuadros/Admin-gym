//! Factura electrónica al cobrar (E-45). Solo cuando el cliente la pide (decisión de Juan): se piden sus datos,
//! se guardan junto al cobro y viajan en el mismo payload (`factura.cliente`). La emite siempre el servidor.
//! Un cobro nunca se rechaza por la factura: si el servidor no puede emitirla, el cobro queda y la factura
//! queda por revisar en la web; aquí se avisa antes, mientras el cliente todavía está en el mostrador.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{ErrorApp, Resultado};

fn error(codigo: &str, mensaje: &str) -> ErrorApp {
    ErrorApp::nuevo(codigo, mensaje)
}

/// Comprador de la factura, con las mismas reglas que el servidor (`ClienteFacturaDto`).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct ClienteFactura {
    /// CC | CE | TI | PAS | PPT | RC | NIT
    pub tipo_documento: String,
    pub documento: String,
    #[serde(default)]
    pub dv: Option<String>,
    pub nombre: String,
    #[serde(default)]
    pub correo: Option<String>,
    #[serde(default)]
    pub telefono: Option<String>,
    #[serde(default)]
    pub direccion: Option<String>,
}

const TIPOS: [&str; 7] = ["CC", "CE", "TI", "PAS", "PPT", "RC", "NIT"];

fn limpio(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn correo_valido(c: &str) -> bool {
    let Some((usuario, dominio)) = c.split_once('@') else { return false };
    !usuario.is_empty() && !c.contains(char::is_whitespace) && dominio.contains('.') && !dominio.starts_with('.') && !dominio.ends_with('.')
        && !dominio.contains('@')
}

/// Normaliza y valida los datos del comprador. Los mensajes se muestran tal cual a quien cobra.
pub fn validar_cliente(c: &ClienteFactura) -> Resultado<ClienteFactura> {
    let tipo = c.tipo_documento.trim().to_uppercase();
    if !TIPOS.contains(&tipo.as_str()) {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "Elige el tipo de documento del comprador."));
    }
    let documento: String = c.documento.trim().replace(['.', ' '], "");
    if documento.len() < 3 || documento.len() > 20 || !documento.chars().all(|x| x.is_ascii_alphanumeric()) {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "El documento solo puede tener letras y números (3 a 20), sin puntos ni guiones."));
    }
    if ["CC", "TI", "NIT", "RC"].contains(&tipo.as_str()) && !documento.chars().all(|x| x.is_ascii_digit()) {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "Ese tipo de documento solo admite números."));
    }
    let dv = limpio(&c.dv);
    if let Some(d) = &dv {
        if tipo != "NIT" {
            return Err(error("FACTURA_CLIENTE_INVALIDO", "El dígito de verificación solo aplica al NIT."));
        }
        if d.len() != 1 || !d.chars().all(|x| x.is_ascii_digit()) {
            return Err(error("FACTURA_CLIENTE_INVALIDO", "El dígito de verificación es un solo número."));
        }
    }
    let nombre = c.nombre.split_whitespace().collect::<Vec<_>>().join(" ");
    if nombre.chars().count() < 2 || nombre.chars().count() > 150 {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "Escribe el nombre o la razón social del comprador."));
    }
    let correo = limpio(&c.correo).map(|x| x.to_lowercase());
    if correo.as_deref().is_some_and(|x| !correo_valido(x)) {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "El correo no es válido: revísalo, la factura se envía allí."));
    }
    let (telefono, direccion) = (limpio(&c.telefono), limpio(&c.direccion));
    if telefono.as_deref().is_some_and(|x| x.chars().count() > 20) || direccion.as_deref().is_some_and(|x| x.chars().count() > 150) {
        return Err(error("FACTURA_CLIENTE_INVALIDO", "El teléfono o la dirección son demasiado largos."));
    }
    Ok(ClienteFactura { tipo_documento: tipo, documento, dv, nombre, correo, telefono, direccion })
}

/// ¿El gimnasio puede facturar? Solo si la web lo habilitó y no le falta nada (`activa` del servidor).
pub fn facturacion_activa(conn: &Connection) -> Resultado<bool> {
    let activa: Option<bool> = conn.query_row("SELECT activa FROM facturacion_config LIMIT 1", [], |f| f.get(0)).optional()?;
    Ok(activa == Some(true))
}

/// Lo que dice el servidor que haría falta para facturar este cobro, antes de cobrar. `tipos` son los tipos de
/// ítem (`membresia`, `pase`, `producto`) y `medios` los medios de pago usados.
pub fn exigir_facturable(conn: &Connection, tipos: &[&str], medios: &[&str]) -> Resultado<()> {
    let fila: Option<(bool, String, String)> =
        conn.query_row("SELECT activa, impuestos, medios_dian FROM facturacion_config LIMIT 1", [], |f| Ok((f.get(0)?, f.get(1)?, f.get(2)?))).optional()?;
    let Some((true, impuestos, medios_dian)) = fila else {
        return Err(error("FACTURACION_INACTIVA", "Este gimnasio aún no puede facturar. El Jefe debe terminar la configuración en la web."));
    };
    let impuestos: Value = serde_json::from_str(&impuestos).unwrap_or_else(|_| json!({}));
    let medios_dian: Value = serde_json::from_str(&medios_dian).unwrap_or_else(|_| json!({}));
    for t in tipos {
        if impuestos[t].is_null() {
            let que = match *t {
                "membresia" => "las membresías",
                "pase" => "los pases",
                _ => "los productos",
            };
            return Err(error("IVA_NO_CONFIGURADO", &format!("El IVA de {que} no está configurado. El Jefe debe fijarlo en la web antes de facturar.")));
        }
    }
    for m in medios {
        if medios_dian[m.trim().to_lowercase()].is_null() {
            return Err(error("MEDIO_SIN_CODIGO_DIAN", &format!("El medio de pago '{m}' no tiene código DIAN. El Jefe debe asignarlo en la web antes de facturar.")));
        }
    }
    Ok(())
}

/// Medios de pago de un cobro: el único (`metodo`) o los de cada parte de un pago mixto.
pub fn medios_usados<'a>(metodo: &'a str, pagos: &'a [super::PorMetodo]) -> Vec<&'a str> {
    if pagos.is_empty() {
        vec![metodo]
    } else {
        pagos.iter().map(|p| p.metodo.as_str()).collect()
    }
}

/// Anota que este cobro pidió factura (misma transacción que el cobro).
pub fn registrar_solicitud(conn: &Connection, cobro_id: &str, tipo: &str, cliente: &ClienteFactura, ts: &str) -> Resultado<()> {
    conn.execute(
        "INSERT INTO facturas_solicitadas (cobro_id, tipo, cliente, solicitada_en) VALUES (?1, ?2, ?3, ?4)",
        params![cobro_id, tipo, serde_json::to_string(cliente).unwrap_or_default(), ts],
    )?;
    Ok(())
}

/// Estado de la factura de un cobro, para el recibo.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EstadoFactura {
    /// `ninguna` (no se pidió) | `solicitada` (en trámite, aún sin respuesta del servidor) | `no_emitida` (el servidor
    /// no pudo y la revisa el Jefe) | `pendiente` | `en_transmision` | `aceptada` | `rechazada` | `cancelada`
    pub estado: String,
    pub numero: Option<String>,
    pub cufe: Option<String>,
    /// Texto de la DIAN para el QR (se dibuja en pantalla).
    pub qr_url: Option<String>,
    pub public_url: Option<String>,
    pub motivo: Option<String>,
    pub comprador: Option<String>,
}

pub fn estado_de_cobro(conn: &Connection, cobro_id: &str) -> Resultado<EstadoFactura> {
    let solicitada: Option<String> =
        conn.query_row("SELECT cliente FROM facturas_solicitadas WHERE cobro_id = ?1", [cobro_id], |f| f.get(0)).optional()?;
    let Some(cliente) = solicitada else {
        return Ok(EstadoFactura { estado: "ninguna".into(), numero: None, cufe: None, qr_url: None, public_url: None, motivo: None, comprador: None });
    };
    let comprador = serde_json::from_str::<Value>(&cliente).ok().and_then(|c| c["nombre"].as_str().map(str::to_string));
    let del_servidor: Option<(String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT estado, numero, cufe, qr_url, public_url, motivo FROM facturas
             WHERE venta_id = ?1 OR pago_membresia_id = ?1 ORDER BY created_at DESC LIMIT 1",
            [cobro_id],
            |f| Ok((f.get(0)?, f.get(1)?, f.get(2)?, f.get(3)?, f.get(4)?, f.get(5)?)),
        )
        .optional()?;
    if let Some((estado, numero, cufe, qr_url, public_url, motivo)) = del_servidor {
        return Ok(EstadoFactura { estado, numero, cufe, qr_url, public_url, motivo, comprador });
    }
    // Sin factura del servidor: o aún no subió, o el servidor no la pudo emitir (la revisa el Jefe).
    let revision: Option<Option<String>> = conn
        .query_row(
            "SELECT ultimo_error_mensaje FROM sync_outbox WHERE id = ?1 AND ultimo_error_codigo = 'FACTURA_NO_EMITIDA'",
            [cobro_id],
            |f| f.get(0),
        )
        .optional()?;
    let (estado, motivo) = match revision {
        Some(m) => ("no_emitida", m),
        None => ("solicitada", None),
    };
    Ok(EstadoFactura { estado: estado.into(), numero: None, cufe: None, qr_url: None, public_url: None, motivo, comprador })
}

/// Tipo de ítem de un cobro → clave de impuesto del servidor.
pub fn clave_impuesto(tipo_item: &str) -> &'static str {
    match tipo_item {
        "producto" => "producto",
        "pase_dia" | "pase_clase" => "pase",
        _ => "membresia",
    }
}
