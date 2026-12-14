-- =====================================================================
-- 110 · Sesión larga del socio en la app (30 días, se renueva sola)
-- =====================================================================
-- Idempotente. Decisión de Juan (2-dic-2026): la app no pide la contraseña mientras el socio la use al menos una
-- vez cada 30 días. El access token del portal sigue durando 12 h; con el refresh se pide uno nuevo y el refresh
-- rota (el usado queda marcado). Si alguien reusa un refresh ya rotado, se revoca toda la familia (robo).
-- Igual que platform.sesiones_staff.
--
--   docker exec -i <contenedor-db> psql -U postgres -d <base> < infra/db/migrations/110_sesiones_portal.sql
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.sesiones_deportista (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  cuenta_app_id  uuid        NOT NULL REFERENCES platform.cuentas_app(id) ON DELETE CASCADE,
  refresh_hash   text        NOT NULL UNIQUE,
  familia_id     uuid        NOT NULL DEFAULT gen_random_uuid(),
  expira_en      timestamptz NOT NULL,
  rotado_en      timestamptz,
  revocado_en    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ses_dep_cuenta  ON platform.sesiones_deportista(cuenta_app_id);
CREATE INDEX IF NOT EXISTS ix_ses_dep_familia ON platform.sesiones_deportista(familia_id);

ALTER TABLE platform.sesiones_deportista ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.sesiones_deportista FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.sesiones_deportista;
CREATE POLICY tenant_isolation ON platform.sesiones_deportista
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.sesiones_deportista TO gymos_platform;

-- La ruta de refresh no tiene sesión: resuelve el gimnasio por el hash del refresh (solo devuelve el id).
CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_refresh_deportista(p_hash text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT s.gimnasio_id FROM platform.sesiones_deportista s WHERE s.refresh_hash = p_hash;
$$;

REVOKE ALL ON FUNCTION platform.gimnasio_id_por_refresh_deportista(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_refresh_deportista(text) TO gymos_platform;

COMMIT;
