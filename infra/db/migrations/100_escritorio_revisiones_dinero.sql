-- =====================================================================
-- 100 · Escritorio · bandeja "Por revisar" con dinero (fase 3B, parte 2 · 2-dic-2026)
-- =====================================================================
-- Idempotente. Toca solo tablas de la línea escritorio:
--   · platform.sync_revisiones: qué se hizo al ajustar o anular (ajuste) y la clave de idempotencia
--     de la resolución, única por gimnasio (un doble clic no resuelve dos veces).
--   · platform.sync_revisiones baja a la estación que la originó (sync_xid + disparador de la 070),
--     para que vea si el Jefe la aplicó, la ajustó o la anuló (E-34).
--   · platform.sync_reiniciar_marcas(): ahora recorre todas las tablas con el disparador tg_sync_marca,
--     así ninguna migración posterior (de esta línea o de otra) tiene que volver a listarlas.
-- =====================================================================
BEGIN;

ALTER TABLE platform.sync_revisiones
  ADD COLUMN IF NOT EXISTS ajuste           jsonb,
  ADD COLUMN IF NOT EXISTS idempotency_key  text;

CREATE UNIQUE INDEX IF NOT EXISTS ux_sync_revisiones_idem
  ON platform.sync_revisiones(gimnasio_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE platform.sync_revisiones ADD COLUMN IF NOT EXISTS sync_xid bigint;
UPDATE platform.sync_revisiones SET sync_xid = (pg_current_xact_id()::text)::bigint WHERE sync_xid IS NULL;
ALTER TABLE platform.sync_revisiones ALTER COLUMN sync_xid SET DEFAULT (pg_current_xact_id()::text)::bigint;
ALTER TABLE platform.sync_revisiones ALTER COLUMN sync_xid SET NOT NULL;
DROP TRIGGER IF EXISTS tg_sync_marca ON platform.sync_revisiones;
CREATE TRIGGER tg_sync_marca BEFORE INSERT OR UPDATE ON platform.sync_revisiones
  FOR EACH ROW EXECUTE FUNCTION platform.sync_marcar();
CREATE INDEX IF NOT EXISTS ix_sync_sync_revisiones_estacion
  ON platform.sync_revisiones(gimnasio_id, estacion_id, sync_xid, id);

-- Reemplaza la de la 071: todas las tablas que llevan la marca, sin lista fija.
CREATE OR REPLACE FUNCTION platform.sync_reiniciar_marcas()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t text; nueva uuid := gen_random_uuid();
BEGIN
  FOR t IN
    SELECT c.relname
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'platform' AND tg.tgname = 'tg_sync_marca' AND NOT tg.tgisinternal
  LOOP
    EXECUTE format('UPDATE platform.%I SET sync_xid = sync_xid', t);  -- el disparador pone la marca nueva
  END LOOP;
  DELETE FROM platform.sync_eliminados;
  UPDATE platform.sync_epoca SET epoca = nueva;
  RETURN nueva;
END $$;
REVOKE ALL ON FUNCTION platform.sync_reiniciar_marcas() FROM PUBLIC;

COMMIT;
