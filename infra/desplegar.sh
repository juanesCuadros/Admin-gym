#!/bin/sh
# infra/desplegar.sh — despliega en el VPS las imágenes de un commit ya compiladas por GitHub Actions.
#
# Lo llama el workflow CD (.github/workflows/cd.yml) por SSH, como el usuario deploy, DESPUÉS de dejar el
# repo del VPS en ese mismo commit. También se puede correr a mano para volver a una versión anterior:
#   ~/gymos/infra/desplegar.sh <sha-del-commit>
#
# Pasos, en este orden:
#   1. Descarga las imágenes del commit desde GHCR (el VPS no compila nada).
#   2. Respaldo rápido de la base antes de tocarla (se guardan los 5 últimos).
#   3. Aplica las migraciones pendientes (infra/migrar.sh).
#   4. Cambia los contenedores a las imágenes nuevas.
#   5. Espera a que todos queden sanos. Si alguno no, vuelve a las imágenes del despliegue anterior y
#      sale con error. El esquema NO se revierte: por eso las migraciones deben ser compatibles con la
#      versión anterior del código (ver infra/migrar.sh).
#   6. Si cambió infra/nginx/gymos.conf, lo valida y recarga el nginx de entrada (el de borde).
set -eu

TAG=${1:?"Uso: desplegar.sh <tag> (el sha del commit)"}
INFRA=$(cd "$(dirname "$0")" && pwd)
cd "$INFRA"

COMPOSE="docker compose -f docker-compose.yml --env-file .env"
ESTADO_DIR="$HOME/.gymos-despliegue"
PREDESPLIEGUE="$HOME/gymos-respaldos/predespliegue"
# El nginx de borde cambió de nombre al migrar resttodash: se usa el que esté corriendo.
if [ -z "${NGINX_ENTRADA:-}" ]; then
  for candidato in edge-nginx resttodash-nginx; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$candidato" 2>/dev/null || echo false)" = "true" ]; then
      NGINX_ENTRADA=$candidato
      break
    fi
  done
  NGINX_ENTRADA=${NGINX_ENTRADA:-resttodash-nginx}
fi
SERVICIOS="api web super-admin-api super-admin-vista sitio-publico"
mkdir -p "$ESTADO_DIR" "$PREDESPLIEGUE"

ANTERIOR=$(cat "$ESTADO_DIR/tag" 2>/dev/null || echo "")
log() { echo "[$(TZ=America/Bogota date '+%F %T')] $*"; }

log "Desplegando $TAG (anterior: ${ANTERIOR:-ninguno})"

# 0. El registro de migraciones debe existir: sin él, migrar.sh correría TODO desde la 001 sobre producción.
DB=$($COMPOSE ps -q db)
if ! docker exec "$DB" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT to_regclass('"'"'public.schema_migrations'"'"')"' | grep -q schema_migrations; then
  log "ERROR: falta public.schema_migrations. Primera vez: correr 'DB_CONTENEDOR=$DB infra/migrar.sh --baseline 081' (ver docs/DEPLOYMENT_VPS.md §CI/CD)."
  exit 1
fi

# 1. Imágenes
export GYMOS_TAG="$TAG"
$COMPOSE pull $SERVICIOS

# 2. Respaldo previo (formato custom, se restaura con pg_restore; ver docs/DEPLOYMENT_VPS.md §4.3)
RESPALDO="$PREDESPLIEGUE/gymos_${TAG}_$(TZ=America/Bogota date +%Y-%m-%d_%H%M).dump"
docker exec "$DB" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$RESPALDO"
[ -s "$RESPALDO" ] || { log "ERROR: el respaldo previo quedó vacío; no se toca nada."; rm -f "$RESPALDO"; exit 1; }
ls -1t "$PREDESPLIEGUE"/*.dump | tail -n +6 | xargs -r rm -f
log "Respaldo previo: $RESPALDO ($(du -h "$RESPALDO" | cut -f1))"

# 3. Migraciones
DB_CONTENEDOR="$DB" sh "$INFRA/migrar.sh"

# 4. Contenedores
$COMPOSE up -d --no-build $SERVICIOS

# 5. Salud
sano() {
  c=$($COMPOSE ps -q "$1")
  [ -n "$c" ] || return 1
  estado=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c")
  [ "$estado" = "healthy" ] || [ "$estado" = "running" ]
}
esperar_salud() {
  intentos=0
  while [ $intentos -lt 36 ]; do   # hasta 3 minutos
    todos=1
    for s in $SERVICIOS; do sano "$s" || todos=0; done
    [ $todos = 1 ] && return 0
    intentos=$((intentos + 1)); sleep 5
  done
  return 1
}

if ! esperar_salud; then
  log "ERROR: la versión $TAG no quedó sana."
  for s in $SERVICIOS; do sano "$s" || { log "  $s no está sano. Últimos logs:"; $COMPOSE logs --tail 30 "$s" || true; }; done
  if [ -n "$ANTERIOR" ]; then
    log "Volviendo a $ANTERIOR…"
    GYMOS_TAG="$ANTERIOR" $COMPOSE up -d --no-build $SERVICIOS
    if esperar_salud; then log "Reversa OK: sigue corriendo $ANTERIOR."; else log "ERROR: la reversa tampoco quedó sana. Revisar a mano."; fi
  else
    log "No hay despliegue anterior registrado al cual volver. Revisar a mano."
  fi
  exit 1
fi

# 6. nginx de entrada (solo si cambió gymos.conf). Está montado como carpeta, así que basta con recargar.
SUMA_NGINX=$(sha256sum nginx/gymos.conf | cut -d' ' -f1)
if [ "$SUMA_NGINX" != "$(cat "$ESTADO_DIR/nginx" 2>/dev/null || echo)" ]; then
  if docker exec "$NGINX_ENTRADA" nginx -t; then
    docker exec "$NGINX_ENTRADA" nginx -s reload
    echo "$SUMA_NGINX" > "$ESTADO_DIR/nginx"
    log "nginx de entrada recargado con el gymos.conf nuevo."
  else
    log "ERROR: gymos.conf no pasa 'nginx -t'. El nginx sigue con la configuración anterior; las apps ya quedaron en $TAG."
    exit 1
  fi
fi

echo "$TAG" > "$ESTADO_DIR/tag"
log "Despliegue OK: $TAG"
