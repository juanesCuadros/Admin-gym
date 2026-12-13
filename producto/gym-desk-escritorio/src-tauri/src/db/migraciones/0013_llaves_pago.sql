-- GymDesk Escritorio · esquema local · llaves de pago del gimnasio (Nequi, Daviplata, Bre-B, llave)
--
-- La lista la define la web y baja con la descarga (`llaves_pago`). `metodo` es el medio de pago con el que se
-- muestra al cobrar. El QR se guarda aquí (data_url) para verlo también sin red; se baja aparte, una vez por
-- cada `qr_url` distinta.
CREATE TABLE llaves_pago (
  id           TEXT PRIMARY KEY,
  tipo         TEXT NOT NULL,
  valor        TEXT NOT NULL,
  titular      TEXT,
  metodo       TEXT,
  orden        INTEGER NOT NULL DEFAULT 0,
  activa       INTEGER NOT NULL DEFAULT 1,
  qr_url       TEXT,
  qr_data_url  TEXT                -- data:image/png;base64,... (NULL hasta que se baje)
);
-- Las estaciones que ya descargaron todo piden otra vez desde el principio para recibir lo nuevo.
UPDATE sync_estado SET cursor = NULL WHERE id = 1;
