-- GymDesk Escritorio · esquema local · factura electrónica (E-45)
--
-- La estación nunca habla con Factus ni guarda sus credenciales: pide la factura junto con el cobro, el servidor
-- la emite y la estación guarda el estado para mostrarlo en el recibo.
--
-- facturacion_config: lo que baja con la descarga (sin credenciales): si el gimnasio puede facturar, el IVA por
--   tipo de ítem y el código DIAN de cada medio de pago.
-- facturas: las del servidor (últimos 2 días), por id; el cobro al que pertenecen es venta_id o pago_membresia_id.
-- facturas_solicitadas: lo que ESTA estación pidió al cobrar: los datos del comprador y la factura que le asignó el
--   servidor. No va junto a la venta porque las ventas y los cobros de membresía no se modifican.
CREATE TABLE facturacion_config (
  id            TEXT PRIMARY KEY,
  activa        INTEGER NOT NULL,
  ambiente      TEXT,
  nit           TEXT,
  razon_social  TEXT,
  impuestos     TEXT NOT NULL,   -- {"membresia": "19"|"5"|"excluido"|null, "pase": …, "producto": …}
  medios_dian   TEXT NOT NULL,   -- {"efectivo": "10", …} (medio en minúsculas → código DIAN)
  faltantes     TEXT NOT NULL    -- lista de lo que le falta configurar al gimnasio
);

CREATE TABLE facturas (
  id                  TEXT PRIMARY KEY,
  venta_id            TEXT,
  pago_membresia_id   TEXT,
  estado              TEXT NOT NULL,  -- pendiente | en_transmision | aceptada | rechazada | cancelada
  numero              TEXT,
  cufe                TEXT,
  qr_url              TEXT,
  public_url          TEXT,
  motivo              TEXT,
  created_at          TEXT
);
CREATE INDEX ix_facturas_venta ON facturas(venta_id);
CREATE INDEX ix_facturas_pago_membresia ON facturas(pago_membresia_id);

CREATE TABLE facturas_solicitadas (
  cobro_id       TEXT PRIMARY KEY,                         -- id de la venta o del cobro de membresía
  tipo           TEXT NOT NULL CHECK (tipo IN ('venta','pago_membresia')),
  cliente        TEXT NOT NULL,                            -- datos del comprador (JSON)
  solicitada_en  TEXT NOT NULL,
  factura_id     TEXT,                                     -- la que asignó el servidor al subir el cobro
  transmitida    INTEGER NOT NULL DEFAULT 0
);

-- Las estaciones que ya descargaron todo piden otra vez desde el principio para recibir lo nuevo.
UPDATE sync_estado SET cursor = NULL WHERE id = 1;
