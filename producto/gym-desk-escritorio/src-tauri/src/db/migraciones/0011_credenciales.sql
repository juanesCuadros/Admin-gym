-- GymDesk Escritorio · esquema local · QR firmado de entrada (E-44).
--
-- credenciales_qr: el QR vigente de cada socio, como lo conoce esta estación (solo serie y vencimiento;
--   la firma no se guarda). Sirve para rechazar un QR viejo aunque su firma sea válida.
-- llaves_credencial: llaves públicas con las que se verifica la firma sin internet. Nunca la privada.
CREATE TABLE credenciales_qr (
  deportista_id  TEXT PRIMARY KEY,
  id             TEXT NOT NULL,
  serie          INTEGER NOT NULL CHECK (serie > 0),
  vence          TEXT NOT NULL            -- AAAA-MM-DD
);

CREATE TABLE llaves_credencial (
  kid      INTEGER PRIMARY KEY CHECK (kid BETWEEN 1 AND 255),
  publica  TEXT NOT NULL                  -- 32 bytes en hexadecimal
);

-- El método 'qr' no cabía en la restricción de ingresos. SQLite no cambia un CHECK: se rehace la tabla
-- con los mismos datos, índices y la protección contra borrado.
CREATE TABLE ingresos_nueva (
  id                 TEXT PRIMARY KEY,
  tipo               TEXT NOT NULL CHECK (tipo IN ('ingreso','cortesia')),
  deportista_id      TEXT,
  deportista_nombre  TEXT,                  -- como se llamaba al entrar
  metodo             TEXT NOT NULL CHECK (metodo IN ('manual','huella','qr')),
  resultado          TEXT NOT NULL CHECK (resultado IN ('abrio','alerta_mora','negado')),
  estado             TEXT,                  -- estado calculado del cliente en ese momento
  con_pase_dia       INTEGER NOT NULL DEFAULT 0 CHECK (con_pase_dia IN (0,1)),
  mensaje            TEXT NOT NULL,
  motivo_cortesia    TEXT,
  staff_id           TEXT NOT NULL,
  ocurrido_en        TEXT NOT NULL,         -- instante UTC
  fecha_negocio      TEXT NOT NULL,         -- día de Bogotá
  CHECK ((tipo = 'cortesia' AND deportista_id IS NULL AND motivo_cortesia IS NOT NULL)
      OR (tipo = 'ingreso' AND deportista_id IS NOT NULL))
);
INSERT INTO ingresos_nueva (id, tipo, deportista_id, deportista_nombre, metodo, resultado, estado, con_pase_dia, mensaje,
                            motivo_cortesia, staff_id, ocurrido_en, fecha_negocio)
  SELECT id, tipo, deportista_id, deportista_nombre, metodo, resultado, estado, con_pase_dia, mensaje,
         motivo_cortesia, staff_id, ocurrido_en, fecha_negocio
  FROM ingresos;
-- DROP TABLE no dispara el trigger de borrado (el DELETE implícito de SQLite no ejecuta triggers).
DROP TABLE ingresos;
ALTER TABLE ingresos_nueva RENAME TO ingresos;
CREATE INDEX ix_ingresos_dia ON ingresos(fecha_negocio, ocurrido_en DESC);
CREATE INDEX ix_ingresos_deportista ON ingresos(deportista_id, ocurrido_en DESC);
CREATE TRIGGER ingresos_sin_delete
BEFORE DELETE ON ingresos
BEGIN
  SELECT RAISE(ABORT, 'Los ingresos registrados no se borran');
END;

-- Las credenciales y las llaves llegan con la descarga: la próxima vuelve a traer todo. Lo repetido se
-- reemplaza por id; no se pierde nada local.
UPDATE sync_estado SET cursor = NULL WHERE id = 1;
