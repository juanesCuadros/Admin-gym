-- =====================================================================
-- 092 · Llaves de pago del gimnasio (Nequi, Daviplata, Bre-B, llave)
-- =====================================================================
-- Idempotente. Decisión de Juan del 02-dic-2026: los socios le pagan al gimnasio a una llave que el
-- gimnasio configura (no es un enlace de pago ni el cobro de GymDesk al gimnasio). Se muestra al cobrar
-- (caja web y estación), en el recibo y en el portal/app del socio. Nunca en la landing pública.
-- El pago se registra con el medio que confirma el personal, como cualquier otro.
--
-- `metodo` es el medio de pago (texto de tenant.metodos_pago) con el que la llave aparece al cobrar.
-- El QR es opcional: una imagen que sube el Jefe. Se sirve por id (uuid), sin datos personales.
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.llaves_pago (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  tipo           text        NOT NULL CHECK (tipo IN ('nequi','daviplata','breb','llave')),
  valor          text        NOT NULL CHECK (length(btrim(valor)) BETWEEN 3 AND 80),
  titular        text        CHECK (titular IS NULL OR length(titular) <= 120),
  metodo         text        NOT NULL CHECK (length(btrim(metodo)) BETWEEN 2 AND 50),
  orden          integer     NOT NULL DEFAULT 0,
  activa         boolean     NOT NULL DEFAULT true,
  qr             bytea,
  qr_media_type  text        CHECK (qr_media_type IS NULL OR qr_media_type IN ('image/png','image/jpeg','image/webp')),
  qr_version     text,
  creada_por     uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT llave_qr_coherente CHECK ((qr IS NULL) = (qr_media_type IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_llaves_pago_valor ON platform.llaves_pago(gimnasio_id, tipo, lower(valor));
CREATE INDEX IF NOT EXISTS ix_llaves_pago_gym ON platform.llaves_pago(gimnasio_id, orden);

ALTER TABLE platform.llaves_pago ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.llaves_pago FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.llaves_pago;
CREATE POLICY tenant_isolation ON platform.llaves_pago
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.llaves_pago TO gymos_platform;

-- Descarga de las estaciones (070): marca y constancia de borrado.
ALTER TABLE platform.llaves_pago ADD COLUMN IF NOT EXISTS sync_xid bigint;
UPDATE platform.llaves_pago SET sync_xid = (pg_current_xact_id()::text)::bigint WHERE sync_xid IS NULL;
ALTER TABLE platform.llaves_pago ALTER COLUMN sync_xid SET DEFAULT (pg_current_xact_id()::text)::bigint;
ALTER TABLE platform.llaves_pago ALTER COLUMN sync_xid SET NOT NULL;
DROP TRIGGER IF EXISTS tg_sync_marca ON platform.llaves_pago;
CREATE TRIGGER tg_sync_marca BEFORE INSERT OR UPDATE ON platform.llaves_pago
  FOR EACH ROW EXECUTE FUNCTION platform.sync_marcar();
DROP TRIGGER IF EXISTS tg_sync_eliminado ON platform.llaves_pago;
CREATE TRIGGER tg_sync_eliminado AFTER DELETE ON platform.llaves_pago
  FOR EACH ROW EXECUTE FUNCTION platform.sync_registrar_eliminado();
CREATE INDEX IF NOT EXISTS ix_sync_llaves_pago ON platform.llaves_pago(gimnasio_id, sync_xid, id);

-- El QR se pide sin sesión (recibo impreso, estación, app): esta función resuelve SOLO el gimnasio de
-- la llave, para fijar el contexto y leer la imagen con RLS.
CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_llave_pago(p_llave_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT l.gimnasio_id FROM platform.llaves_pago l WHERE l.id = p_llave_id AND l.activa;
$$;
REVOKE ALL ON FUNCTION platform.gimnasio_id_por_llave_pago(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_llave_pago(uuid) TO gymos_platform;

COMMIT;
