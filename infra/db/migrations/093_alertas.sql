-- =====================================================================
-- 093 · Alertas internas
-- =====================================================================
-- Idempotente. Las alertas se calculan al consultarlas a partir del estado actual (nunca quedan viejas).
-- Aquí solo se guarda quién atendió cada una. La clave incluye el hecho que la origina
-- (p. ej. `socio_inactivo:<deportista>:<último ingreso>`), así que la alerta vuelve sola si el hecho cambia.
-- Las de membresía se marcan en platform.avisos_vencimiento (064), igual que el botón "Avisado".
--
-- Parámetros por gimnasio (decisión de Juan del 02-dic-2026): inactivo = 15 días sin ingreso;
-- vencidas = hasta 30 días después de la gracia. Editables en Parámetros.
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.alertas_atendidas (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  clave         text        NOT NULL CHECK (length(clave) <= 200),
  nota          text        CHECK (nota IS NULL OR length(nota) <= 500),
  atendida_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  estacion_id   uuid        REFERENCES platform.estaciones(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, clave)
);

ALTER TABLE platform.alertas_atendidas ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.alertas_atendidas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.alertas_atendidas;
CREATE POLICY tenant_isolation ON platform.alertas_atendidas
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());
GRANT SELECT, INSERT ON platform.alertas_atendidas TO gymos_platform;

ALTER TABLE platform.tenant
  ADD COLUMN IF NOT EXISTS dias_alerta_inactividad integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS dias_alerta_vencidas    integer NOT NULL DEFAULT 30;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_dias_alerta_rango') THEN
    ALTER TABLE platform.tenant ADD CONSTRAINT tenant_dias_alerta_rango CHECK (
      dias_alerta_inactividad BETWEEN 1 AND 365 AND dias_alerta_vencidas BETWEEN 1 AND 365
    );
  END IF;
END $$;

COMMIT;
