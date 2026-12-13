-- =====================================================================
-- 090 · Facturación electrónica DIAN (Factus): configuración por gimnasio
-- =====================================================================
-- Idempotente. Decisiones de Juan del 02-dic-2026 (docs/PLAN-LINEA-WEB-2026-12.md §0):
--   · Cada gimnasio factura con su propio NIT, resolución y cuenta Factus.
--   · Las credenciales, el ambiente, el NIT, los rangos y la habilitación los carga MVC desde el
--     Super-Admin (rol gymos_superadmin). Se guardan cifradas (AES-256-GCM, llave FACTUS_ENCRYPTION_KEY
--     y el gimnasio como dato asociado). Nunca salen por la API.
--   · El IVA por tipo de ítem (19, 5 o excluido) y el código DIAN de cada medio de pago los pone el Jefe
--     en la web. No hay valor por defecto: sin configurar, ese tipo no se factura.
--   · Submódulo de permisos `facturacion`, cerrado por defecto para recepción y entrenador.
--
--   docker exec -i <contenedor-db> psql -U postgres -d <base> < infra/db/migrations/090_facturacion_config.sql
-- =====================================================================

BEGIN;

-- {"membresia": "19"|"5"|"excluido"|null, "pase": …, "producto": …}. Un CHECK no admite subconsultas.
CREATE OR REPLACE FUNCTION platform.facturacion_impuestos_validos(p jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(p) e
       WHERE e.key NOT IN ('membresia','pase','producto')
          OR e.value::text NOT IN ('"19"','"5"','"excluido"','null')
     );
$$;

CREATE TABLE IF NOT EXISTS platform.facturacion_config (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id             uuid        NOT NULL UNIQUE REFERENCES platform.tenant(id) ON DELETE CASCADE,
  -- Lo escribe el Super-Admin
  habilitada              boolean     NOT NULL DEFAULT false,
  ambiente                text        NOT NULL DEFAULT 'pruebas' CHECK (ambiente IN ('pruebas','produccion')),
  nit                     text,
  dv                      text,
  razon_social            text,
  cred_client_id          bytea,
  cred_client_secret      bytea,
  cred_username           bytea,
  cred_password           bytea,
  rango_factura_id        bigint,
  rango_nota_credito_id   bigint,
  rango_prefijo           text,
  rango_desde             bigint,
  rango_hasta             bigint,
  rango_actual            bigint,
  resolucion_numero       text,
  resolucion_vence        date,
  conexion_verificada_en  timestamptz,
  conexion_error          text,
  -- Lo escribe el Jefe
  impuestos               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  medios_dian             jsonb       NOT NULL DEFAULT '{}'::jsonb,
  version                 integer     NOT NULL DEFAULT 1,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT facturacion_impuestos_validos CHECK (platform.facturacion_impuestos_validos(impuestos)),
  CONSTRAINT facturacion_medios_validos CHECK (jsonb_typeof(medios_dian) = 'object')
);

ALTER TABLE platform.facturacion_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.facturacion_config FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.facturacion_config;
CREATE POLICY tenant_isolation ON platform.facturacion_config
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

-- El Super-Admin no fija app.gimnasio_id: política propia por rol, igual que en platform.staff.
DROP POLICY IF EXISTS superadmin_facturacion ON platform.facturacion_config;
CREATE POLICY superadmin_facturacion ON platform.facturacion_config
  FOR ALL TO gymos_superadmin USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON platform.facturacion_config TO gymos_platform;
GRANT SELECT, INSERT, UPDATE ON platform.facturacion_config TO gymos_superadmin;

-- Marca de sincronización para la descarga de las estaciones (mismo mecanismo de la 070).
ALTER TABLE platform.facturacion_config ADD COLUMN IF NOT EXISTS sync_xid bigint;
UPDATE platform.facturacion_config SET sync_xid = (pg_current_xact_id()::text)::bigint WHERE sync_xid IS NULL;
ALTER TABLE platform.facturacion_config ALTER COLUMN sync_xid SET DEFAULT (pg_current_xact_id()::text)::bigint;
ALTER TABLE platform.facturacion_config ALTER COLUMN sync_xid SET NOT NULL;
DROP TRIGGER IF EXISTS tg_sync_marca ON platform.facturacion_config;
CREATE TRIGGER tg_sync_marca BEFORE INSERT OR UPDATE ON platform.facturacion_config
  FOR EACH ROW EXECUTE FUNCTION platform.sync_marcar();
CREATE INDEX IF NOT EXISTS ix_sync_facturacion_config ON platform.facturacion_config(gimnasio_id, sync_xid, id);

-- Cambiar los medios de pago del gimnasio cambia lo que falta para facturar: la fila de facturación
-- vuelve a bajar a las estaciones.
CREATE OR REPLACE FUNCTION platform.facturacion_tocar_por_medios()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.metodos_pago IS DISTINCT FROM OLD.metodos_pago THEN
    UPDATE platform.facturacion_config SET updated_at = updated_at WHERE gimnasio_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tg_facturacion_medios ON platform.tenant;
CREATE TRIGGER tg_facturacion_medios AFTER UPDATE OF metodos_pago ON platform.tenant
  FOR EACH ROW EXECUTE FUNCTION platform.facturacion_tocar_por_medios();

-- Permiso `facturacion`, cerrado por defecto (decisión 5).
INSERT INTO platform.permisos_rol (gimnasio_id, rol, submodulo, puede_crear, puede_leer, puede_editar, puede_eliminar)
SELECT DISTINCT p.gimnasio_id, p.rol, 'facturacion', false, false, false, false
FROM platform.permisos_rol p
JOIN platform.tenant t ON t.id = p.gimnasio_id
WHERE p.rol IN ('recepcionista','entrenador')
ON CONFLICT (gimnasio_id, rol, submodulo) DO NOTHING;

COMMIT;
