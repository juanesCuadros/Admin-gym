-- =====================================================================
-- 111 · Foto propia del socio, aparte de la de recepción
-- =====================================================================
-- Idempotente. Decisión de Juan (2-dic-2026): la foto que toma recepción (E-41, platform.deportista_fotos) sirve
-- para identificar a la persona y solo la cambia el personal. El socio tiene su propia foto de perfil para la app,
-- en esta tabla. La app la sube ya comprimida en el servidor (WebP, máximo 320 px y 64 KB).
--
-- No hay datos que mover: las fotos que subía la app (rama app-movil) nunca llegaron a producción.
--
--   docker exec -i <contenedor-db> psql -U postgres -d <base> < infra/db/migrations/111_foto_socio.sql
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.socio_fotos (
  deportista_id  uuid        PRIMARY KEY REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  contenido      bytea       NOT NULL,
  media_type     text        NOT NULL CHECK (media_type IN ('image/jpeg','image/png','image/webp')),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_socio_fotos_gym ON platform.socio_fotos(gimnasio_id);

ALTER TABLE platform.socio_fotos ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.socio_fotos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.socio_fotos;
CREATE POLICY tenant_isolation ON platform.socio_fotos
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.socio_fotos TO gymos_platform;

COMMIT;
