-- GymDesk Escritorio · esquema local · fase 3B, parte 2 (estado de las revisiones en la estación, E-34)
--
-- Lo que esta estación dejó "por revisar" y cómo lo resolvió el Jefe en la web (aplicar, ajustar, anular o
-- visto). Baja con la descarga y se reemplaza por id. operacion_id es el id de la operación en sync_outbox.
CREATE TABLE revisiones (
  id                   TEXT PRIMARY KEY,
  operacion_id         TEXT NOT NULL,
  motivo_codigo        TEXT NOT NULL,
  motivo               TEXT NOT NULL,
  estado_revision      TEXT NOT NULL CHECK (estado_revision IN ('pendiente_revision','revisado')),
  resolucion           TEXT,
  revisado_por_nombre  TEXT,
  revisado_en          TEXT,
  nota_revision        TEXT
);
CREATE INDEX ix_revisiones_operacion ON revisiones(operacion_id);
