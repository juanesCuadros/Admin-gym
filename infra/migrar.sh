#!/bin/sh
# infra/migrar.sh — aplica las migraciones de infra/db/migrations/ que todavía no estén aplicadas.
#
# Vive fuera de infra/db/ a propósito: Postgres ejecuta todo .sh de esa carpeta al crear una base nueva.
# Lleva el registro en public.schema_migrations (versión = nombre completo del archivo, porque hay números
# repetidos: 041_portal_deportista y 041_precio_pases, por ejemplo). Cada archivo se
# aplica una sola vez, en orden, y se registra apenas termina bien. Si uno falla, se detiene ahí: los
# siguientes no se tocan y el error sale con código distinto de cero.
#
# Uso:
#   migrar.sh                    aplica las pendientes
#   migrar.sh --baseline NNN     marca como aplicadas, SIN correrlas, todas las de prefijo numérico <= NNN.
#                                Se usa una sola vez en una base que ya las tiene (producción: 081;
#                                base nueva creada con 01_schema.sql: 003, porque el esquema ya las trae).
#   migrar.sh --estado           lista aplicadas y pendientes, sin cambiar nada
#
# Conexión (una de las dos):
#   DB_CONTENEDOR=gymos-prod-db-1   usa psql dentro de ese contenedor, con su POSTGRES_USER y POSTGRES_DB
#   (sin DB_CONTENEDOR)             usa el psql local con PGHOST, PGPORT, PGUSER, PGPASSWORD y PGDATABASE
#
# Reglas para migraciones nuevas: idempotentes (IF NOT EXISTS, ON CONFLICT…), con BEGIN/COMMIT propio, y
# compatibles con la versión anterior del código (el despliegue migra ANTES de cambiar los contenedores, y
# si la versión nueva falla se vuelve a la imagen anterior, no al esquema anterior).
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
MIGRACIONES="$DIR/db/migrations"

psql_db() {
  if [ -n "${DB_CONTENEDOR:-}" ]; then
    docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$DB_CONTENEDOR" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -X -q -At'
  else
    PGOPTIONS='-c client_min_messages=warning' psql -v ON_ERROR_STOP=1 -X -q -At
  fi
}

suma() { sha256sum "$1" | cut -d' ' -f1; }

echo "CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version     text PRIMARY KEY,
  archivo     text NOT NULL,
  checksum    text NOT NULL,
  aplicada_en timestamptz NOT NULL DEFAULT now(),
  baseline    boolean NOT NULL DEFAULT false
);" | psql_db

# Registros de la versión anterior del script (versión = 3 dígitos): pasan a nombre de archivo.
echo "UPDATE public.schema_migrations SET version = archivo WHERE version <> archivo;" | psql_db

aplicadas() { echo "SELECT version || ' ' || checksum FROM public.schema_migrations;" | psql_db; }

MODO=aplicar
HASTA=""
case "${1:-}" in
  --baseline) MODO=baseline; HASTA=${2:?"falta la versión: migrar.sh --baseline NNN"} ;;
  --estado)   MODO=estado ;;
  "")         ;;
  *)          echo "Uso: migrar.sh [--baseline NNN | --estado]" >&2; exit 2 ;;
esac

REGISTRO=$(aplicadas)
PENDIENTES=0
APLICADAS_AHORA=0

for f in $(ls -1 "$MIGRACIONES"/*.sql | sort); do
  archivo=$(basename "$f")
  version=$archivo
  numero=$(echo "$archivo" | cut -c1-3)
  checksum=$(suma "$f")
  previo=$(echo "$REGISTRO" | awk -v v="$version" '$1 == v { print $2 }')

  if [ -n "$previo" ]; then
    if [ "$previo" != "$checksum" ]; then
      echo "ERROR: $archivo ya estaba aplicada y su contenido cambió. Una migración aplicada no se edita: crea una nueva." >&2
      exit 1
    fi
    [ "$MODO" = estado ] && echo "  aplicada   $archivo"
    continue
  fi

  case "$MODO" in
    estado)
      echo "  PENDIENTE  $archivo"; PENDIENTES=$((PENDIENTES + 1)) ;;
    baseline)
      if [ "$numero" -le "$HASTA" ] 2>/dev/null; then
        echo "INSERT INTO public.schema_migrations (version, archivo, checksum, baseline)
              VALUES ('$version', '$archivo', '$checksum', true);" | psql_db
        echo "  baseline   $archivo"
      fi ;;
    aplicar)
      echo "  aplicando  $archivo"
      psql_db < "$f"
      echo "INSERT INTO public.schema_migrations (version, archivo, checksum)
            VALUES ('$version', '$archivo', '$checksum');" | psql_db
      APLICADAS_AHORA=$((APLICADAS_AHORA + 1)) ;;
  esac
done

case "$MODO" in
  estado)   echo "Pendientes: $PENDIENTES" ;;
  aplicar)  echo "Migraciones aplicadas en esta corrida: $APLICADAS_AHORA" ;;
esac
