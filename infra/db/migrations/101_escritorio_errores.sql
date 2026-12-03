-- =====================================================================
-- 101 · Escritorio · registro de errores de las estaciones (fase 6 · 2-dic-2026)
-- =====================================================================
-- Idempotente. Cada estación sube, agrupados, los errores técnicos que anotó (sin datos personales: la
-- estación los limpia y el servidor los vuelve a limpiar). Un mismo error (origen, código y mensaje) de la
-- misma versión suma sus veces en vez de repetirse. Solo los ve el Jefe en Estaciones y MVC.
-- =====================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS platform.estacion_errores (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  estacion_id  uuid        NOT NULL REFERENCES platform.estaciones(id) ON DELETE CASCADE,
  version_app  text        NOT NULL,
  origen       text        NOT NULL,
  codigo       text        NOT NULL,
  mensaje      text        NOT NULL,
  veces        integer     NOT NULL DEFAULT 1 CHECK (veces > 0),
  primera_vez  timestamptz NOT NULL,
  ultima_vez   timestamptz NOT NULL,
  recibido_en  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estacion_id, version_app, origen, codigo, mensaje)
);
CREATE INDEX IF NOT EXISTS ix_estacion_errores_reciente ON platform.estacion_errores(gimnasio_id, estacion_id, ultima_vez DESC);

ALTER TABLE platform.estacion_errores ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.estacion_errores FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.estacion_errores;
CREATE POLICY tenant_isolation ON platform.estacion_errores
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());
GRANT SELECT, INSERT, UPDATE ON platform.estacion_errores TO gymos_platform;

COMMIT;
