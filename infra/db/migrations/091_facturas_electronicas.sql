-- =====================================================================
-- 091 · Facturas electrónicas y notas crédito (Factus)
-- =====================================================================
-- Idempotente. Una factura por cobro (venta o pago de membresía), solo cuando el cliente la pide.
-- La fila nace `pendiente` en la misma transacción del cobro y se transmite después, fuera de la
-- transacción (un Factus lento nunca bloquea la caja). Una factura o nota aceptada por la DIAN es el
-- registro legal: no se modifica ni se borra (disparador + REVOKE), lección de CaféPOS V25/V47.
--
-- Estados: pendiente · en_transmision (reserva de quien transmite) · aceptada · rechazada ·
--          cancelada (el cobro se anuló antes de que la DIAN la aceptara: no se transmite).
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS platform.facturas_electronicas (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id           uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  venta_id              uuid        UNIQUE REFERENCES platform.ventas(id) ON DELETE RESTRICT,
  pago_membresia_id     uuid        UNIQUE REFERENCES platform.pagos_membresia(id) ON DELETE RESTRICT,
  reference_code        text        NOT NULL,
  cliente               jsonb       NOT NULL,
  items                 jsonb       NOT NULL,
  pagos                 jsonb       NOT NULL,
  total                 numeric(12,2) NOT NULL CHECK (total > 0),
  estado                text        NOT NULL DEFAULT 'pendiente'
                        CHECK (estado IN ('pendiente','en_transmision','aceptada','rechazada','cancelada')),
  numero                text,
  cufe                  text,
  qr_url                text,
  public_url            text,
  totales_dian          jsonb,
  observaciones_dian    text,
  motivo                text,
  intentos              integer     NOT NULL DEFAULT 0,
  ultimo_intento_en     timestamptz,
  en_transmision_desde  timestamptz,
  aceptada_en           timestamptz,
  -- La venta se anuló mientras se transmitía: al aceptarse nace su nota crédito.
  anular_al_aceptar     boolean     NOT NULL DEFAULT false,
  motivo_anulacion      text,
  origen                text        NOT NULL DEFAULT 'web' CHECK (origen IN ('web','estacion')),
  estacion_id           uuid        REFERENCES platform.estaciones(id) ON DELETE SET NULL,
  idempotency_key       text,
  solicitada_por        uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT factura_un_cobro CHECK ((venta_id IS NULL) <> (pago_membresia_id IS NULL)),
  UNIQUE (gimnasio_id, reference_code)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_facturas_idem
  ON platform.facturas_electronicas(gimnasio_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_facturas_gym_fecha ON platform.facturas_electronicas(gimnasio_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_facturas_pendientes
  ON platform.facturas_electronicas(gimnasio_id, created_at) WHERE estado IN ('pendiente','en_transmision');

CREATE TABLE IF NOT EXISTS platform.notas_credito_electronicas (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id           uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  factura_id            uuid        NOT NULL UNIQUE REFERENCES platform.facturas_electronicas(id) ON DELETE RESTRICT,
  reference_code        text        NOT NULL,
  concepto              text        NOT NULL DEFAULT '2' CHECK (concepto IN ('2')),  -- 2 = anulación total
  motivo_anulacion      text        NOT NULL,
  total                 numeric(12,2) NOT NULL CHECK (total > 0),
  estado                text        NOT NULL DEFAULT 'pendiente'
                        CHECK (estado IN ('pendiente','en_transmision','aceptada','rechazada')),
  numero                text,
  cufe                  text,
  qr_url                text,
  public_url            text,
  observaciones_dian    text,
  motivo                text,
  intentos              integer     NOT NULL DEFAULT 0,
  ultimo_intento_en     timestamptz,
  en_transmision_desde  timestamptz,
  aceptada_en           timestamptz,
  solicitada_por        uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, reference_code)
);
CREATE INDEX IF NOT EXISTS ix_notas_pendientes
  ON platform.notas_credito_electronicas(gimnasio_id, created_at) WHERE estado IN ('pendiente','en_transmision');

-- Un documento aceptado por la DIAN es el registro legal de lo emitido: no se toca más.
CREATE OR REPLACE FUNCTION platform.bloquear_documento_dian_aceptado()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.estado = 'aceptada' THEN
    RAISE EXCEPTION 'No se puede modificar un documento que ya fue aceptado por la DIAN'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS tg_factura_aceptada_inmutable ON platform.facturas_electronicas;
CREATE TRIGGER tg_factura_aceptada_inmutable BEFORE UPDATE ON platform.facturas_electronicas
  FOR EACH ROW EXECUTE FUNCTION platform.bloquear_documento_dian_aceptado();
DROP TRIGGER IF EXISTS tg_nota_aceptada_inmutable ON platform.notas_credito_electronicas;
CREATE TRIGGER tg_nota_aceptada_inmutable BEFORE UPDATE ON platform.notas_credito_electronicas
  FOR EACH ROW EXECUTE FUNCTION platform.bloquear_documento_dian_aceptado();

ALTER TABLE platform.facturas_electronicas ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.facturas_electronicas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.facturas_electronicas;
CREATE POLICY tenant_isolation ON platform.facturas_electronicas
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

ALTER TABLE platform.notas_credito_electronicas ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.notas_credito_electronicas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.notas_credito_electronicas;
CREATE POLICY tenant_isolation ON platform.notas_credito_electronicas
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

-- Sin DELETE: ni una rechazada se borra, queda como registro del intento.
GRANT SELECT, INSERT, UPDATE ON platform.facturas_electronicas, platform.notas_credito_electronicas TO gymos_platform;
REVOKE DELETE ON platform.facturas_electronicas, platform.notas_credito_electronicas FROM gymos_platform;

-- Marca de sincronización de las facturas (la estación imprime el CUFE cuando llega).
ALTER TABLE platform.facturas_electronicas ADD COLUMN IF NOT EXISTS sync_xid bigint;
UPDATE platform.facturas_electronicas SET sync_xid = (pg_current_xact_id()::text)::bigint WHERE sync_xid IS NULL;
ALTER TABLE platform.facturas_electronicas ALTER COLUMN sync_xid SET DEFAULT (pg_current_xact_id()::text)::bigint;
ALTER TABLE platform.facturas_electronicas ALTER COLUMN sync_xid SET NOT NULL;
DROP TRIGGER IF EXISTS tg_sync_marca ON platform.facturas_electronicas;
CREATE TRIGGER tg_sync_marca BEFORE INSERT OR UPDATE ON platform.facturas_electronicas
  FOR EACH ROW EXECUTE FUNCTION platform.sync_marcar();
CREATE INDEX IF NOT EXISTS ix_sync_facturas_electronicas ON platform.facturas_electronicas(gimnasio_id, sync_xid, id);

-- El trabajo de reintento corre sin gimnasio fijado y, con RLS forzado (040), no vería nada.
-- Esta función devuelve SOLO los ids de los gimnasios con documentos por transmitir; el trabajo fija
-- app.gimnasio_id con cada uno y sigue con consultas normales, filtradas por RLS.
CREATE OR REPLACE FUNCTION platform.gimnasios_con_documentos_dian_pendientes(p_max_intentos integer)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT gimnasio_id FROM platform.facturas_electronicas
   WHERE estado IN ('pendiente','en_transmision') AND intentos < p_max_intentos
  UNION
  SELECT gimnasio_id FROM platform.notas_credito_electronicas
   WHERE estado IN ('pendiente','en_transmision') AND intentos < p_max_intentos;
$$;
REVOKE ALL ON FUNCTION platform.gimnasios_con_documentos_dian_pendientes(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.gimnasios_con_documentos_dian_pendientes(integer) TO gymos_platform;

COMMIT;
