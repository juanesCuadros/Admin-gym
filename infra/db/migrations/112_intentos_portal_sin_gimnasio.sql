-- =====================================================================
-- 112 · Acceso al portal solo con el correo (app móvil): intentos sin gimnasio
-- =====================================================================
-- Idempotente. La app del socio entra solo con el correo: el servidor resuelve el gimnasio y no lo revela.
-- Para que un correo que no existe se comporte igual que uno que sí (sin enumeración), los intentos
-- fallidos se cuentan también cuando no hay gimnasio. platform.intentos_login_deportista tiene RLS por
-- gimnasio_id, así que una fila con gimnasio_id NULL no se puede insertar ni contar desde gymos_platform:
-- estas dos funciones SECURITY DEFINER hacen solo eso (insertar un intento y contar los de un correo).
--
--   docker exec -i <contenedor-db> psql -U postgres -d <base> < infra/db/migrations/112_intentos_portal_sin_gimnasio.sql
-- =====================================================================

BEGIN;

CREATE OR REPLACE FUNCTION platform.registrar_intento_login_deportista(
  p_gimnasio_id uuid, p_correo text, p_ip inet, p_exito boolean
)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  INSERT INTO platform.intentos_login_deportista (gimnasio_id, correo, ip, exito)
  VALUES (p_gimnasio_id, lower(p_correo), p_ip, p_exito);
$$;

-- Fallidos de un correo (en cualquier gimnasio o sin gimnasio) desde p_desde y después de su último éxito.
CREATE OR REPLACE FUNCTION platform.intentos_fallidos_correo_deportista(p_correo text, p_desde timestamptz)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*) FROM platform.intentos_login_deportista i
  WHERE i.correo = p_correo::citext AND i.exito = false AND i.created_at >= p_desde
    AND i.created_at > COALESCE(
      (SELECT max(e.created_at) FROM platform.intentos_login_deportista e
       WHERE e.correo = p_correo::citext AND e.exito = true),
      '-infinity'::timestamptz);
$$;

REVOKE ALL ON FUNCTION platform.registrar_intento_login_deportista(uuid, text, inet, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.intentos_fallidos_correo_deportista(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.registrar_intento_login_deportista(uuid, text, inet, boolean) TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.intentos_fallidos_correo_deportista(text, timestamptz) TO gymos_platform;

COMMIT;
