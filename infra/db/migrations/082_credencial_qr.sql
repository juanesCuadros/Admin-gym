-- =====================================================================
-- 082 · Entrada con QR firmado (tarea 1, 29-nov-2026)
-- =====================================================================
-- Idempotente. Reemplaza E-27 (QR con el documento) por E-44 (QR firmado con Ed25519).
--
--   · platform.credenciales_qr: una fila por cada QR que se le ha dado a un socio. La vigente es la
--     que no tiene `reemplazada_en`. Al renovar (o cuando cambia el vencimiento) se crea la serie
--     siguiente y la anterior queda reemplazada: la estación rechaza un QR con serie vieja.
--     La firma NO se guarda: Ed25519 es determinista, así que se vuelve a calcular al mostrarla.
--   · Baja a la estación por /sync/pull (sync_xid + disparadores, igual que la 070).
--   · platform.checkins.metodo admite 'qr'.
--
-- Como la 070 a la 081, no se integra en 01_schema.sql: depende de platform.sync_marcar() (070).
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.credenciales_qr (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id   uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  -- La membresía de la que salió el vencimiento (la más reciente sin cancelar en ese momento).
  membresia_id    uuid        REFERENCES platform.membresias(id) ON DELETE SET NULL,
  serie           integer     NOT NULL CHECK (serie > 0),
  vence           date        NOT NULL,
  emitida_en      timestamptz NOT NULL DEFAULT now(),
  reemplazada_en  timestamptz,
  sync_xid        bigint      NOT NULL DEFAULT (pg_current_xact_id()::text)::bigint,
  UNIQUE (gimnasio_id, deportista_id, serie)
);

-- Un solo QR vigente por socio.
CREATE UNIQUE INDEX IF NOT EXISTS ux_credencial_qr_vigente
  ON platform.credenciales_qr(gimnasio_id, deportista_id) WHERE reemplazada_en IS NULL;
CREATE INDEX IF NOT EXISTS ix_sync_credenciales_qr
  ON platform.credenciales_qr(gimnasio_id, sync_xid, id);

ALTER TABLE platform.credenciales_qr ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.credenciales_qr FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.credenciales_qr;
CREATE POLICY tenant_isolation ON platform.credenciales_qr
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());
GRANT SELECT, INSERT, UPDATE ON platform.credenciales_qr TO gymos_platform;

DROP TRIGGER IF EXISTS tg_sync_marca ON platform.credenciales_qr;
CREATE TRIGGER tg_sync_marca BEFORE INSERT OR UPDATE ON platform.credenciales_qr
  FOR EACH ROW EXECUTE FUNCTION platform.sync_marcar();
DROP TRIGGER IF EXISTS tg_sync_eliminado ON platform.credenciales_qr;
CREATE TRIGGER tg_sync_eliminado AFTER DELETE ON platform.credenciales_qr
  FOR EACH ROW EXECUTE FUNCTION platform.sync_registrar_eliminado();

-- Reemplaza la de la 071: ahora incluye las credenciales.
CREATE OR REPLACE FUNCTION platform.sync_reiniciar_marcas()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t text; nueva uuid := gen_random_uuid();
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant','staff','permisos_rol','planes','productos','deportistas','membresias',
                           'congelamientos','ventas','credenciales_qr']
  LOOP
    EXECUTE format('UPDATE platform.%I SET sync_xid = sync_xid', t);  -- el disparador pone la marca nueva
  END LOOP;
  DELETE FROM platform.sync_eliminados;
  UPDATE platform.sync_epoca SET epoca = nueva;
  RETURN nueva;
END $$;
REVOKE ALL ON FUNCTION platform.sync_reiniciar_marcas() FROM PUBLIC;

-- Ingreso con el QR firmado.
ALTER TABLE platform.checkins DROP CONSTRAINT IF EXISTS checkins_metodo_check;
ALTER TABLE platform.checkins
  ADD CONSTRAINT checkins_metodo_check CHECK (metodo IN ('huella','manual','qr'));

COMMIT;
