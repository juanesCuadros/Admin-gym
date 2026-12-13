-- =====================================================================
-- GymOS — Esquema PostgreSQL completo
-- Una instancia, dos esquemas: superadmin (panel MVC) y platform (gimnasios + app)
-- Multi-tenancy: shared schema con gimnasio_id + Row-Level Security
-- Zona horaria: todo timestamptz en UTC; conversión a America/Bogota en presentación
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS "citext";     -- correos case-insensitive
CREATE EXTENSION IF NOT EXISTS "pg_trgm";    -- búsqueda por nombre

CREATE SCHEMA IF NOT EXISTS superadmin;
CREATE SCHEMA IF NOT EXISTS platform;

-- Roles de base de datos (aislamiento por usuario)
-- NOTA: ajustar contraseñas fuera de este script (no versionar secretos).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gymos_superadmin') THEN
    CREATE ROLE gymos_superadmin LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gymos_platform') THEN
    CREATE ROLE gymos_platform LOGIN;
  END IF;
END$$;


-- =====================================================================
-- ESQUEMA superadmin — panel interno de MVC
-- =====================================================================

-- --- Usuarios internos (2-3 personas, se crean directo en BD) ---------
CREATE TABLE superadmin.usuarios_internos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre          text        NOT NULL,
  correo          citext      NOT NULL UNIQUE,
  hash_password   text        NOT NULL,
  rol             text        NOT NULL DEFAULT 'admin'
                              CHECK (rol IN ('admin','soporte')),
  activo          boolean     NOT NULL DEFAULT true,
  mfa_secret      text,
  ultimo_ingreso  timestamptz,
  version         integer     NOT NULL DEFAULT 1,
  deleted_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE superadmin.tokens_recuperacion (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id   uuid        NOT NULL REFERENCES superadmin.usuarios_internos(id) ON DELETE CASCADE,
  token_hash   text        NOT NULL UNIQUE,
  expira_en    timestamptz NOT NULL,
  usado_en     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tok_rec_vigencia CHECK (expira_en > created_at)
);
CREATE INDEX ix_tok_rec_usuario ON superadmin.tokens_recuperacion(usuario_id);

CREATE TABLE superadmin.sesiones_internas (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id   uuid        NOT NULL REFERENCES superadmin.usuarios_internos(id) ON DELETE CASCADE,
  cookie_hash  text        NOT NULL UNIQUE,
  ip           inet,
  user_agent   text,
  expira_en    timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_ses_int_usuario ON superadmin.sesiones_internas(usuario_id);
CREATE INDEX ix_ses_int_expira  ON superadmin.sesiones_internas(expira_en);

CREATE TABLE superadmin.intentos_login (
  id         bigserial PRIMARY KEY,
  correo     citext      NOT NULL,
  ip         inet,
  exito      boolean     NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Ventana de bloqueo por intentos fallidos (RF-00.4)
CREATE INDEX ix_intentos_correo_ts ON superadmin.intentos_login(correo, created_at DESC);

-- --- Gimnasios (tenants) ----------------------------------------------
CREATE TABLE superadmin.gimnasios (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id         uuid        NOT NULL UNIQUE DEFAULT gen_random_uuid(), -- tenant id propagado a platform
  nombre              text        NOT NULL,
  subdominio          text        NOT NULL UNIQUE
                                  CHECK (subdominio ~ '^[a-z0-9]([a-z0-9-]{1,48}[a-z0-9])$'),
  nit                 text,
  direccion           text,
  ciudad              text,
  telefono            text,
  correo              citext,
  estado              text        NOT NULL DEFAULT 'prueba'
                                  CHECK (estado IN ('prueba','activo','suspendido','cancelado')),
  fecha_inicio        date        NOT NULL DEFAULT current_date,
  fecha_corte         date,                       -- materializada; se recalcula desde pagos
  logo_url            text,
  banner_url          text,
  descripcion         text        CHECK (descripcion IS NULL OR length(descripcion) <= 300),
  instagram           text,
  facebook            text,
  whatsapp            text,
  motivo_cancelacion  text,
  fecha_cancelacion   timestamptz,
  version             integer     NOT NULL DEFAULT 1,
  deleted_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Coherencia de cancelación: si está cancelado, exige motivo y fecha
  CONSTRAINT gym_cancelacion_coherente CHECK (
    (estado <> 'cancelado')
    OR (motivo_cancelacion IS NOT NULL AND fecha_cancelacion IS NOT NULL)
  )
);
CREATE INDEX ix_gym_estado      ON superadmin.gimnasios(estado) WHERE deleted_at IS NULL;
CREATE INDEX ix_gym_fecha_corte ON superadmin.gimnasios(fecha_corte) WHERE deleted_at IS NULL;
CREATE INDEX ix_gym_nombre_trgm ON superadmin.gimnasios USING gin (nombre gin_trgm_ops);

CREATE TABLE superadmin.gimnasio_galeria (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  url          text        NOT NULL,
  orden        integer     NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_galeria_gym ON superadmin.gimnasio_galeria(gimnasio_id);

CREATE TABLE superadmin.cuentas_jefe (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  nombre             text        NOT NULL,
  correo             citext      NOT NULL UNIQUE,
  telefono           text,
  password_cambiada  boolean     NOT NULL DEFAULT false,
  ultimo_ingreso     timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Un solo Jefe por gimnasio (RF-40)
CREATE UNIQUE INDEX ux_jefe_por_gym ON superadmin.cuentas_jefe(gimnasio_id);

CREATE TABLE superadmin.notas_gimnasio (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  autor_id     uuid        REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  texto        text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_notas_gym ON superadmin.notas_gimnasio(gimnasio_id, created_at DESC);

-- --- Suscripción y cobros ---------------------------------------------
-- Histórico: no se sobrescribe el valor anterior (RF-14)
CREATE TABLE superadmin.suscripciones (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  valor_mensual  numeric(12,2) NOT NULL CHECK (valor_mensual >= 0),
  tipo_inicio    text        NOT NULL CHECK (tipo_inicio IN ('prueba','cliente_activo')),
  vigente_desde  date        NOT NULL,
  vigente_hasta  date,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT susc_vigencia CHECK (vigente_hasta IS NULL OR vigente_hasta >= vigente_desde)
);
CREATE INDEX ix_susc_gym ON superadmin.suscripciones(gimnasio_id, vigente_desde DESC);

CREATE TABLE superadmin.pagos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid          NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE RESTRICT,
  monto             numeric(12,2) NOT NULL CHECK (monto > 0),
  meses             integer       NOT NULL CHECK (meses > 0),
  fecha_pago        date          NOT NULL DEFAULT current_date,
  metodo            text          NOT NULL,   -- texto libre (decisión de producto)
  nota              text,
  anulado           boolean       NOT NULL DEFAULT false,
  motivo_anulacion  text,
  anulado_por       uuid          REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  anulado_en        timestamptz,
  idempotency_key   text          NOT NULL UNIQUE,
  registrado_por    uuid          REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  created_at        timestamptz   NOT NULL DEFAULT now(),
  -- Anulación coherente: si está anulado exige motivo y fecha
  CONSTRAINT pago_anulacion_coherente CHECK (
    (anulado = false AND motivo_anulacion IS NULL AND anulado_en IS NULL)
    OR (anulado = true AND motivo_anulacion IS NOT NULL AND anulado_en IS NOT NULL)
  )
);
CREATE INDEX ix_pagos_gym ON superadmin.pagos(gimnasio_id, fecha_pago DESC);
-- Sólo los pagos no anulados alimentan fecha_corte
CREATE INDEX ix_pagos_vigentes ON superadmin.pagos(gimnasio_id) WHERE anulado = false;

-- --- Credenciales y soporte -------------------------------------------
-- Nunca se persiste la contraseña temporal: sólo la traza de emisión.
CREATE TABLE superadmin.emisiones_credenciales (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id      uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  tipo             text        NOT NULL CHECK (tipo IN ('emitida','reenviada','regenerada')),
  expira_en        timestamptz NOT NULL,     -- emisión + 72h
  veces_reenviada  integer     NOT NULL DEFAULT 0 CHECK (veces_reenviada >= 0),
  enviada_por      uuid        REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_emis_gym ON superadmin.emisiones_credenciales(gimnasio_id, created_at DESC);

CREATE TABLE superadmin.sesiones_soporte (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  actor_id       uuid        NOT NULL REFERENCES superadmin.usuarios_internos(id) ON DELETE RESTRICT,
  motivo         text        NOT NULL CHECK (length(btrim(motivo)) > 0),  -- motivo obligatorio
  token_hash     text        NOT NULL UNIQUE,
  expira_en      timestamptz NOT NULL,     -- creación + 1h
  finalizada_en  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_sop_gym ON superadmin.sesiones_soporte(gimnasio_id, created_at DESC);

-- --- Provisioning idempotente por paso --------------------------------
CREATE TABLE superadmin.provisioning_pasos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  paso         text        NOT NULL,
  estado       text        NOT NULL DEFAULT 'pendiente'
                           CHECK (estado IN ('pendiente','en_proceso','completado','fallido')),
  intentos     integer     NOT NULL DEFAULT 0,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, paso)   -- clave de la idempotencia por paso
);

-- --- Catálogo de importaciones ----------------------------------------
CREATE TABLE superadmin.importaciones_ejercicios (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset        text        NOT NULL,
  total          integer     NOT NULL DEFAULT 0,
  actualizados   integer     NOT NULL DEFAULT 0,
  ignorados      integer     NOT NULL DEFAULT 0,
  omitidos       integer     NOT NULL DEFAULT 0,
  ejecutada_por  uuid        REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- --- Idempotencia de endpoints ----------------------------------------
CREATE TABLE superadmin.claves_idempotencia (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clave       text        NOT NULL UNIQUE,
  endpoint    text        NOT NULL,
  respuesta   jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expira_en   timestamptz NOT NULL
);
CREATE INDEX ix_idem_expira ON superadmin.claves_idempotencia(expira_en);

-- --- Auditoría append-only con hash-chain -----------------------------
CREATE TABLE superadmin.auditoria (
  id            bigserial PRIMARY KEY,
  gimnasio_id   uuid,                       -- nullable: hay acciones no ligadas a un gimnasio
  actor_id      uuid,                       -- sin FK: sobrevive al borrado del usuario
  actor_nombre  text        NOT NULL,       -- desnormalizado a propósito
  impersonando  boolean     NOT NULL DEFAULT false,
  accion        text        NOT NULL,
  entidad       text        NOT NULL,
  entidad_id    text,
  detalle       jsonb,
  hash_previo   text,
  hash_actual   text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_aud_gym    ON superadmin.auditoria(gimnasio_id, created_at DESC);
CREATE INDEX ix_aud_actor  ON superadmin.auditoria(actor_id, created_at DESC);
CREATE INDEX ix_aud_accion ON superadmin.auditoria(accion, created_at DESC);

-- Inmutabilidad: prohibir UPDATE y DELETE por trigger
CREATE OR REPLACE FUNCTION superadmin.fn_auditoria_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auditoria es append-only: % no permitido', TG_OP;
END$$;

CREATE TRIGGER tg_auditoria_no_update
  BEFORE UPDATE OR DELETE ON superadmin.auditoria
  FOR EACH ROW EXECUTE FUNCTION superadmin.fn_auditoria_inmutable();


-- =====================================================================
-- ESQUEMA platform — Sistema Web del Gimnasio + App del Deportista
-- Todas las tablas de negocio llevan gimnasio_id y RLS.
-- =====================================================================

-- --- Tenant: espejo operativo del gimnasio ----------------------------
-- El dueño del identificador es superadmin.gimnasios.gimnasio_id;
-- esta fila la crea el provisioning con EL MISMO valor.
CREATE TABLE platform.tenant (
  id                       uuid PRIMARY KEY,     -- = superadmin.gimnasios.gimnasio_id
  nombre                   text        NOT NULL,
  subdominio               text        NOT NULL UNIQUE,
  zona_horaria             text        NOT NULL DEFAULT 'America/Bogota',
  dias_gracia_mora         integer     NOT NULL DEFAULT 3  CHECK (dias_gracia_mora >= 0),
  dias_umbral_por_vencer   integer     NOT NULL DEFAULT 5  CHECK (dias_umbral_por_vencer >= 0),
  tope_dias_congelamiento  integer     NOT NULL DEFAULT 30 CHECK (tope_dias_congelamiento >= 0),
  -- Información general y contacto editables por el Jefe (GW-RF-45)
  direccion                text,
  ciudad                   text,
  telefono                 text,
  correo                   citext,
  redes                    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  metodos_pago             jsonb       NOT NULL DEFAULT '[]'::jsonb,
  horarios                 jsonb,
  pantalla_config          jsonb       NOT NULL DEFAULT '{"avisos": [], "logo_url": null, "tiempo_saludo_segundos": 8, "mostrar_clases": true, "mostrar_avisos": true}'::jsonb,
  pantalla_device_token_hash text,
  landing_slug             text,
  -- Identidad visual editable por el Jefe (primary_color, secondary_color, accent_color, logo_url, banner_url)
  branding                 jsonb       NOT NULL DEFAULT '{}'::jsonb,
  -- Expiración de sesión por inactividad, en minutos (GW-RF-48: 15 min – 8 h, por defecto 1 h)
  duracion_sesion_minutos  integer     NOT NULL DEFAULT 60
                                       CONSTRAINT tenant_duracion_sesion_rango CHECK (duracion_sesion_minutos BETWEEN 15 AND 480),
  activo                   boolean     NOT NULL DEFAULT true,
  -- Concurrencia optimista (OCC) en las mutaciones de configuración
  version                  integer     NOT NULL DEFAULT 1,
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- --- Personal del gimnasio --------------------------------------------
CREATE TABLE platform.staff (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  nombre          text        NOT NULL,
  correo          citext      NOT NULL,
  hash_password   text        NOT NULL,
  rol             text        NOT NULL CHECK (rol IN ('jefe','recepcionista','entrenador')),
  activo          boolean     NOT NULL DEFAULT true,
  ultimo_ingreso  timestamptz,
  -- Contraseña temporal (GW-RF-00.1 CA3): obliga a cambiarla en el primer ingreso; vence a las 72 h.
  -- Para el Jefe, el estado también se lee del Super-Admin vía platform.credencial_jefe().
  debe_cambiar_password       boolean     NOT NULL DEFAULT false,
  password_temporal_expira_en timestamptz,
  version         integer     NOT NULL DEFAULT 1,
  deleted_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, correo)
);
-- Jefe único por gimnasio (RF-40): a lo sumo un staff activo con rol 'jefe'
CREATE UNIQUE INDEX ux_un_jefe_por_gym
  ON platform.staff(gimnasio_id)
  WHERE rol = 'jefe' AND deleted_at IS NULL;
CREATE INDEX ix_staff_gym ON platform.staff(gimnasio_id) WHERE deleted_at IS NULL;

-- Matriz de permisos configurable por el Jefe (RF-00.5)
CREATE TABLE platform.permisos_rol (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  rol             text        NOT NULL CHECK (rol IN ('jefe','recepcionista','entrenador')),
  submodulo       text        NOT NULL,
  puede_crear     boolean     NOT NULL DEFAULT false,
  puede_leer      boolean     NOT NULL DEFAULT false,
  puede_editar    boolean     NOT NULL DEFAULT false,
  puede_eliminar  boolean     NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, rol, submodulo)
);

-- Cada login abre una familia; cada refresh rota (rotado_en) y crea una fila nueva
-- en la misma familia. Reusar un refresh ya rotado revoca la familia completa (GW-RF-00.1 CA1).
CREATE TABLE platform.sesiones_staff (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  staff_id      uuid        NOT NULL REFERENCES platform.staff(id) ON DELETE CASCADE,
  refresh_hash  text        NOT NULL UNIQUE,
  familia_id    uuid        NOT NULL DEFAULT gen_random_uuid(),
  expira_en     timestamptz NOT NULL,
  rotado_en     timestamptz,
  revocado_en   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_ses_staff   ON platform.sesiones_staff(staff_id);
CREATE INDEX ix_ses_familia ON platform.sesiones_staff(familia_id);

-- FALTABA: recuperación de contraseña del staff (RF-00.2)
CREATE TABLE platform.tokens_recuperacion_staff (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  staff_id     uuid        NOT NULL REFERENCES platform.staff(id) ON DELETE CASCADE,
  token_hash   text        NOT NULL UNIQUE,
  expira_en    timestamptz NOT NULL,
  usado_en     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_tok_staff ON platform.tokens_recuperacion_staff(staff_id);

-- FALTABA: bloqueo por intentos fallidos del staff (RF-00.4)
CREATE TABLE platform.intentos_login_staff (
  id           bigserial PRIMARY KEY,
  gimnasio_id  uuid        REFERENCES platform.tenant(id) ON DELETE CASCADE,
  correo       citext      NOT NULL,
  ip           inet,
  exito        boolean     NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_intentos_staff ON platform.intentos_login_staff(correo, created_at DESC);

-- Bloqueo por intentos fallidos del deportista en el portal
CREATE TABLE platform.intentos_login_deportista (
  id           bigserial PRIMARY KEY,
  gimnasio_id  uuid        REFERENCES platform.tenant(id) ON DELETE CASCADE,
  correo       citext      NOT NULL,
  ip           inet,
  exito        boolean     NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_intentos_deportista ON platform.intentos_login_deportista(correo, created_at DESC);
CREATE INDEX ix_intentos_deportista_gym_correo ON platform.intentos_login_deportista(gimnasio_id, correo, created_at DESC);

-- --- Deportistas -------------------------------------------------------
CREATE TABLE platform.deportistas (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id           uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  documento             text        NOT NULL,
  nombre                text        NOT NULL,
  correo                citext,                     -- repetible: plan familiar/pareja
  telefono              text,
  sexo                  text        CHECK (sexo IS NULL OR sexo IN ('M','F','otro')),
  fecha_nacimiento      date,
  altura_cm             numeric(5,2) CHECK (altura_cm IS NULL OR altura_cm > 0),
  consentimiento_1581   boolean     NOT NULL DEFAULT false,
  consentimiento_fecha  timestamptz,
  acudiente_nombre      text,
  activo                boolean     NOT NULL DEFAULT true,
  version               integer     NOT NULL DEFAULT 1,
  deleted_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  -- Sin consentimiento no se completa la inscripción (RF-19)
  CONSTRAINT dep_consentimiento CHECK (
    consentimiento_1581 = false OR consentimiento_fecha IS NOT NULL
  )
);
-- Documento único POR GIMNASIO, no global
CREATE UNIQUE INDEX ux_dep_documento_gym
  ON platform.deportistas(gimnasio_id, documento) WHERE deleted_at IS NULL;
CREATE INDEX ix_dep_nombre_trgm ON platform.deportistas USING gin (nombre gin_trgm_ops);
CREATE INDEX ix_dep_gym ON platform.deportistas(gimnasio_id) WHERE deleted_at IS NULL;

-- Plantillas biométricas: dato sensible (Ley 1581), cifradas en aplicación
CREATE TABLE platform.huellas (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id     uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  dedo              text        NOT NULL,
  template_cifrado  bytea       NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deportista_id, dedo)
);
CREATE INDEX ix_huellas_dep ON platform.huellas(deportista_id);

-- Mediciones: las registra SOLO el staff (la app es solo lectura)
CREATE TABLE platform.mediciones_corporales (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id   uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  fecha           date        NOT NULL DEFAULT current_date,
  peso            numeric(6,2) CHECK (peso IS NULL OR peso > 0),
  grasa_pct       numeric(5,2) CHECK (grasa_pct IS NULL OR (grasa_pct >= 0 AND grasa_pct <= 100)),
  masa_muscular   numeric(6,2),
  cintura         numeric(6,2),
  cadera          numeric(6,2),
  brazo           numeric(6,2),
  pierna          numeric(6,2),
  pecho           numeric(6,2),
  registrado_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_medic_dep ON platform.mediciones_corporales(deportista_id, fecha DESC);

-- --- Membresías --------------------------------------------------------
CREATE TABLE platform.planes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  nombre         text        NOT NULL,
  precio         numeric(12,2) NOT NULL CHECK (precio >= 0),
  duracion_dias  integer     NOT NULL CHECK (duracion_dias > 0),
  tipo           text        NOT NULL CHECK (tipo IN ('individual','pareja','familiar')),
  cupo_personas  integer     NOT NULL DEFAULT 1 CHECK (cupo_personas >= 1),
  activo         boolean     NOT NULL DEFAULT true,
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, nombre)
);

-- El ESTADO del deportista (activo/por vencer/vencido/congelado/...) NO se
-- almacena: se deriva de fecha_vencimiento, congelamientos y tenant.dias_gracia_mora.
CREATE TABLE platform.membresias (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id      uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  plan_id            uuid        NOT NULL REFERENCES platform.planes(id) ON DELETE RESTRICT,
  fecha_inicio       date        NOT NULL DEFAULT current_date,
  fecha_vencimiento  date        NOT NULL,
  cancelada          boolean     NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memb_fechas CHECK (fecha_vencimiento >= fecha_inicio)
);
CREATE INDEX ix_memb_dep ON platform.membresias(deportista_id, fecha_vencimiento DESC);
-- Reporte "por vencer" accionable (RF-42)
CREATE INDEX ix_memb_vencimiento
  ON platform.membresias(gimnasio_id, fecha_vencimiento) WHERE cancelada = false;

-- Congelar extiende el vencimiento por los días congelados (RF-26)
CREATE TABLE platform.congelamientos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  membresia_id    uuid        NOT NULL REFERENCES platform.membresias(id) ON DELETE CASCADE,
  fecha_inicio    date        NOT NULL,
  fecha_fin       date,                       -- null = congelamiento vigente
  dias            integer     CHECK (dias IS NULL OR dias >= 0),
  registrado_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cong_fechas CHECK (fecha_fin IS NULL OR fecha_fin >= fecha_inicio)
);
-- Un solo congelamiento vigente por membresía
CREATE UNIQUE INDEX ux_cong_vigente
  ON platform.congelamientos(membresia_id) WHERE fecha_fin IS NULL;

-- --- Control de ingreso -------------------------------------------------
-- ts_utc es la fuente de verdad; el "día" se decide siempre en servidor.
CREATE TABLE platform.checkins (
  id               bigserial PRIMARY KEY,
  gimnasio_id      uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id    uuid        REFERENCES platform.deportistas(id) ON DELETE SET NULL, -- NULL = cortesía
  tipo             text        NOT NULL CHECK (tipo IN ('ingreso','cortesia')),
  metodo           text        NOT NULL CHECK (metodo IN ('huella','manual')),
  resultado        text        NOT NULL CHECK (resultado IN ('abrio','alerta_mora','negado')),
  motivo_cortesia  text,
  registrado_por   uuid        REFERENCES platform.staff(id) ON DELETE SET NULL, -- staff que gestionaba la sesión al momento del check-in (manual o huella)
  ts_utc           timestamptz NOT NULL DEFAULT now(),
  -- Cortesía exige motivo y no lleva deportista; ingreso exige deportista
  CONSTRAINT chk_cortesia CHECK (
    (tipo = 'cortesia' AND deportista_id IS NULL AND motivo_cortesia IS NOT NULL)
    OR (tipo = 'ingreso' AND deportista_id IS NOT NULL)
  )
);
CREATE INDEX ix_checkin_gym_ts ON platform.checkins(gimnasio_id, ts_utc DESC);
CREATE INDEX ix_checkin_dep_ts ON platform.checkins(deportista_id, ts_utc DESC);

-- --- Caja ---------------------------------------------------------------
CREATE TABLE platform.turnos_caja (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  staff_id          uuid        NOT NULL REFERENCES platform.staff(id) ON DELETE RESTRICT,
  base_inicial      numeric(12,2) NOT NULL DEFAULT 0 CHECK (base_inicial >= 0),
  abierto_en        timestamptz NOT NULL DEFAULT now(),
  cerrado_en        timestamptz,
  efectivo_contado  numeric(12,2),
  diferencia        numeric(12,2),
  estado            text        NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto','cerrado')),
  cierre_forzado    boolean     NOT NULL DEFAULT false,
  estado_revision   text        CHECK (estado_revision IS NULL
                                       OR estado_revision IN ('pendiente_revision','revisado')),
  revisado_por      uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  revisado_en       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT turno_cierre_coherente CHECK (
    (estado = 'abierto' AND cerrado_en IS NULL)
    OR (estado = 'cerrado' AND cerrado_en IS NOT NULL)
  )
);
-- Un solo turno abierto por usuario de caja
CREATE UNIQUE INDEX ux_turno_abierto_por_staff
  ON platform.turnos_caja(staff_id) WHERE estado = 'abierto';
CREATE INDEX ix_turno_gym ON platform.turnos_caja(gimnasio_id, abierto_en DESC);

CREATE TABLE platform.productos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  nombre        text        NOT NULL,
  precio_compra numeric(12,2) NOT NULL DEFAULT 0 CHECK (precio_compra >= 0),
  precio        numeric(12,2) NOT NULL CHECK (precio >= 0),
  stock         integer     NOT NULL DEFAULT 0 CHECK (stock >= 0),  -- no se vende bajo cero
  activo        boolean     NOT NULL DEFAULT true,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, nombre)
);

CREATE TABLE platform.stock_movimientos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  producto_id     uuid        NOT NULL REFERENCES platform.productos(id) ON DELETE RESTRICT,
  tipo            text        NOT NULL CHECK (tipo IN ('entrada','ajuste','venta','devolucion')),
  cantidad        integer     NOT NULL CHECK (cantidad <> 0),
  motivo          text,
  registrado_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_stockmov_prod ON platform.stock_movimientos(producto_id, created_at DESC);

CREATE TABLE platform.ventas (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  turno_id          uuid        NOT NULL REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  deportista_id     uuid        REFERENCES platform.deportistas(id) ON DELETE SET NULL, -- NULL = walk-in
  total             numeric(12,2) NOT NULL CHECK (total >= 0),
  metodo            text        NOT NULL,
  tipo_medio        text        NOT NULL CHECK (tipo_medio IN ('efectivo','otro')),
  valor_recibido    numeric(12,2) CHECK (valor_recibido IS NULL OR valor_recibido >= 0),
  anulada           boolean     NOT NULL DEFAULT false,
  motivo_anulacion  text,
  anulada_por       uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  anulada_en        timestamptz,
  idempotency_key   text        NOT NULL,
  registrada_por    uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, idempotency_key),
  CONSTRAINT venta_anulacion_coherente CHECK (
    (anulada = false AND motivo_anulacion IS NULL AND anulada_en IS NULL)
    OR (anulada = true AND motivo_anulacion IS NOT NULL AND anulada_en IS NOT NULL)
  )
);
CREATE INDEX ix_ventas_turno ON platform.ventas(turno_id);
CREATE INDEX ix_ventas_gym   ON platform.ventas(gimnasio_id, created_at DESC);

CREATE TABLE platform.venta_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id      uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  venta_id         uuid        NOT NULL REFERENCES platform.ventas(id) ON DELETE CASCADE,
  tipo             text        NOT NULL CHECK (tipo IN ('producto','membresia','pase_dia','pase_clase')),
  producto_id      uuid        REFERENCES platform.productos(id) ON DELETE RESTRICT,
  descripcion      text        NOT NULL,
  cantidad         integer     NOT NULL CHECK (cantidad > 0),
  precio_unitario  numeric(12,2) NOT NULL CHECK (precio_unitario >= 0),
  subtotal         numeric(12,2) NOT NULL CHECK (subtotal >= 0),
  -- Si el ítem es producto, exige producto_id
  CONSTRAINT item_producto CHECK (tipo <> 'producto' OR producto_id IS NOT NULL)
);
CREATE INDEX ix_items_venta ON platform.venta_items(venta_id);

-- El efectivo sale del turno ACTUAL, que puede diferir del turno de la venta
CREATE TABLE platform.devoluciones (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id              uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  venta_original_id        uuid        NOT NULL REFERENCES platform.ventas(id) ON DELETE RESTRICT,
  turno_venta_original_id  uuid        NOT NULL REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  turno_devolucion_id      uuid        NOT NULL REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  monto                    numeric(12,2) NOT NULL CHECK (monto > 0),
  tipo_medio_reembolso     text        NOT NULL CHECK (tipo_medio_reembolso IN ('efectivo','otro')),
  motivo                   text        NOT NULL,
  registrada_por           uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_dev_venta ON platform.devoluciones(venta_original_id);
CREATE INDEX ix_dev_turno ON platform.devoluciones(turno_devolucion_id);

CREATE TABLE platform.pagos_membresia (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  turno_id          uuid        NOT NULL REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  membresia_id      uuid        NOT NULL REFERENCES platform.membresias(id) ON DELETE RESTRICT,
  monto             numeric(12,2) NOT NULL CHECK (monto > 0),
  metodo            text        NOT NULL,
  tipo_medio        text        NOT NULL CHECK (tipo_medio IN ('efectivo','otro')),
  dias_agregados    integer     NOT NULL CHECK (dias_agregados >= 0),
  anulado           boolean     NOT NULL DEFAULT false,
  motivo_anulacion  text,
  anulado_por       uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  anulado_en        timestamptz,
  idempotency_key   text        NOT NULL,
  registrado_por    uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, idempotency_key),
  CONSTRAINT pagomemb_anulacion_coherente CHECK (
    (anulado = false AND motivo_anulacion IS NULL AND anulado_en IS NULL)
    OR (anulado = true AND motivo_anulacion IS NOT NULL AND anulado_en IS NOT NULL)
  )
);
CREATE INDEX ix_pagomemb_turno ON platform.pagos_membresia(turno_id);
CREATE INDEX ix_pagomemb_memb  ON platform.pagos_membresia(membresia_id);

-- Vales/egresos: pueden dejar la caja en negativo (decisión de producto)
CREATE TABLE platform.egresos_caja (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  turno_id        uuid        NOT NULL REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  motivo          text        NOT NULL,
  monto           numeric(12,2) NOT NULL CHECK (monto > 0),
  registrado_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_egresos_turno ON platform.egresos_caja(turno_id);

-- --- Catálogo de ejercicios --------------------------------------------
-- gimnasio_id NULL = ejercicio global (lo administra el Super-Admin con un
-- usuario de BD de sólo catálogo). gimnasio_id seteado = ejercicio propio.
CREATE TABLE platform.ejercicios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        REFERENCES platform.tenant(id) ON DELETE CASCADE,
  propio          boolean     NOT NULL DEFAULT false,
  nombre_es       text        NOT NULL,
  nombre_en       text,
  instrucciones   text,
  grupo_muscular  text,
  equipo          text,
  categoria       text,
  archivo_url     text,                       -- GIF
  activo          boolean     NOT NULL DEFAULT true,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- Coherencia: propio=true exige gimnasio_id; global exige gimnasio_id NULL
  CONSTRAINT ejer_propiedad CHECK (
    (propio = true AND gimnasio_id IS NOT NULL)
    OR (propio = false AND gimnasio_id IS NULL)
  )
);
CREATE INDEX ix_ejer_global ON platform.ejercicios(activo) WHERE gimnasio_id IS NULL;
CREATE INDEX ix_ejer_gym    ON platform.ejercicios(gimnasio_id) WHERE gimnasio_id IS NOT NULL;
CREATE INDEX ix_ejer_nombre_trgm ON platform.ejercicios USING gin (nombre_es gin_trgm_ops);

-- Activación por gimnasio de los ejercicios GLOBALES (RF-28).
-- No aplica a los propios: ésos usan ejercicios.activo.
CREATE TABLE platform.gimnasio_ejercicio (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  ejercicio_id   uuid        NOT NULL REFERENCES platform.ejercicios(id) ON DELETE CASCADE,
  activo_en_gym  boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, ejercicio_id)
);

-- --- Entrenamiento (Sistema Web) ---------------------------------------
CREATE TABLE platform.rutinas_plantilla (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  entrenador_id  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  nombre         text        NOT NULL,
  descripcion    text,
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_plant_gym ON platform.rutinas_plantilla(gimnasio_id);

CREATE TABLE platform.rutina_plantilla_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  plantilla_id   uuid        NOT NULL REFERENCES platform.rutinas_plantilla(id) ON DELETE CASCADE,
  ejercicio_id   uuid        NOT NULL REFERENCES platform.ejercicios(id) ON DELETE RESTRICT,
  orden          integer     NOT NULL DEFAULT 0,
  series         integer     CHECK (series IS NULL OR series > 0),
  reps           text,
  peso_sugerido  text,
  descanso_seg   integer     CHECK (descanso_seg IS NULL OR descanso_seg >= 0)
);
CREATE INDEX ix_plant_items ON platform.rutina_plantilla_items(plantilla_id, orden);

-- SNAPSHOT: los items son una COPIA congelada al momento de asignar.
-- Editar la plantilla NO debe modificar estos registros (RF-30).
CREATE TABLE platform.rutinas_asignadas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  plantilla_id   uuid        REFERENCES platform.rutinas_plantilla(id) ON DELETE SET NULL, -- sólo origen
  entrenador_id  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  nombre         text        NOT NULL,
  asignada_en    timestamptz NOT NULL DEFAULT now(),
  activa         boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_rutasig_dep ON platform.rutinas_asignadas(deportista_id) WHERE activa = true;

CREATE TABLE platform.rutina_asignada_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id         uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  rutina_asignada_id  uuid        NOT NULL REFERENCES platform.rutinas_asignadas(id) ON DELETE CASCADE,
  ejercicio_id        uuid        NOT NULL REFERENCES platform.ejercicios(id) ON DELETE RESTRICT,
  orden               integer     NOT NULL DEFAULT 0,
  series              integer     CHECK (series IS NULL OR series > 0),
  reps                text,
  peso_sugerido       text,
  descanso_seg        integer     CHECK (descanso_seg IS NULL OR descanso_seg >= 0)
);
CREATE INDEX ix_rutasig_items ON platform.rutina_asignada_items(rutina_asignada_id, orden);

-- --- Clases -------------------------------------------------------------
CREATE TABLE platform.clases (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  nombre             text        NOT NULL,
  tipo               text,
  entrenador_id      uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  profesor_externo   text,
  cupo               integer     NOT NULL CHECK (cupo > 0),
  fecha_hora         timestamptz NOT NULL,
  recurrente         boolean     NOT NULL DEFAULT false,
  regla_recurrencia  text,
  omitir_festivos    boolean     NOT NULL DEFAULT false,
  estado             text        NOT NULL DEFAULT 'programada'
                                 CHECK (estado IN ('programada','cancelada','realizada')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- Debe tener profesor del sistema O etiqueta externa
  CONSTRAINT clase_profesor CHECK (entrenador_id IS NOT NULL OR profesor_externo IS NOT NULL),
  CONSTRAINT clase_recurrencia CHECK (recurrente = false OR regla_recurrencia IS NOT NULL)
);
CREATE INDEX ix_clases_gym_fecha ON platform.clases(gimnasio_id, fecha_hora);

CREATE TABLE platform.reservas_clase (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  clase_id       uuid        NOT NULL REFERENCES platform.clases(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  estado         text        NOT NULL DEFAULT 'reservada'
                             CHECK (estado IN ('reservada','cancelada','asistio','no_show')),
  pase_pagado    boolean     NOT NULL DEFAULT false,  -- vencido/congelado paga la clase
  venta_item_id  uuid        REFERENCES platform.venta_items(id) ON DELETE SET NULL,  -- pase pagado en Caja (RF-33)
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- Una reserva vigente por deportista y clase
CREATE UNIQUE INDEX ux_reserva_vigente
  ON platform.reservas_clase(clase_id, deportista_id) WHERE estado <> 'cancelada';
CREATE INDEX ix_reservas_clase ON platform.reservas_clase(clase_id);
CREATE INDEX ix_reservas_clase_venta ON platform.reservas_clase(venta_item_id);

-- El check-in de clase EXIGE haber ingresado al gimnasio (checkin_id).
CREATE TABLE platform.asistencia_clase (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  clase_id       uuid        NOT NULL REFERENCES platform.clases(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  checkin_id     bigint      NOT NULL REFERENCES platform.checkins(id) ON DELETE RESTRICT,
  check_in       timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clase_id, deportista_id)
);

CREATE TABLE platform.calificaciones_clase (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  clase_id       uuid        NOT NULL REFERENCES platform.clases(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  puntaje        integer     NOT NULL CHECK (puntaje BETWEEN 1 AND 5),
  comentario     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clase_id, deportista_id)
);

-- --- Auditoría del gimnasio --------------------------------------------
CREATE TABLE platform.auditoria_gym (
  id            bigserial PRIMARY KEY,
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  actor_id      uuid,
  actor_nombre  text        NOT NULL,
  impersonando  boolean     NOT NULL DEFAULT false,  -- soporte del Super-Admin
  accion        text        NOT NULL,
  entidad       text        NOT NULL,
  entidad_id    text,
  detalle       jsonb,
  hash_previo   text,
  hash_actual   text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_audgym_gym    ON platform.auditoria_gym(gimnasio_id, created_at DESC);
CREATE INDEX ix_audgym_accion ON platform.auditoria_gym(accion, created_at DESC);

CREATE OR REPLACE FUNCTION platform.fn_auditoria_inmutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auditoria_gym es append-only: % no permitido', TG_OP;
END$$;

CREATE TRIGGER tg_audgym_no_update
  BEFORE UPDATE OR DELETE ON platform.auditoria_gym
  FOR EACH ROW EXECUTE FUNCTION platform.fn_auditoria_inmutable();


-- =====================================================================
-- APP DEL DEPORTISTA (mismo esquema platform)
-- =====================================================================

-- La app es OPCIONAL: el deportista opera sin activarla.
-- El correo es único a nivel de cuentas de app, aunque en deportistas se repita.
CREATE TABLE platform.cuentas_app (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id     uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id   uuid        NOT NULL UNIQUE REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  correo          citext      NOT NULL UNIQUE,
  hash_password   text        NOT NULL,
  activa          boolean     NOT NULL DEFAULT true,
  ultimo_ingreso  timestamptz,
  notif_clases    boolean     NOT NULL DEFAULT true,
  notif_rutinas   boolean     NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Invitación para activar la app (enlace/código)
CREATE TABLE platform.invitaciones_app (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  codigo_hash    text        NOT NULL UNIQUE,
  estado         text        NOT NULL DEFAULT 'pendiente'
                             CHECK (estado IN ('pendiente','usada','expirada')),
  expira_en      timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_invapp_dep ON platform.invitaciones_app(deportista_id);

CREATE TABLE platform.notificaciones_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  cuenta_app_id  uuid        NOT NULL REFERENCES platform.cuentas_app(id) ON DELETE CASCADE,
  fcm_token      text        NOT NULL UNIQUE,
  plataforma     text        NOT NULL CHECK (plataforma IN ('android','ios')),
  activo         boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_fcm_cuenta ON platform.notificaciones_tokens(cuenta_app_id);

CREATE TABLE platform.cuestionario_experiencia (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id      uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  tiene_experiencia  boolean     NOT NULL,
  objetivos          text,
  condicion_fisica   text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.rutinas_personalizadas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  nombre         text        NOT NULL,
  favorita       boolean     NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_rutper_dep ON platform.rutinas_personalizadas(deportista_id);

CREATE TABLE platform.rutina_personalizada_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  rutina_id     uuid        NOT NULL REFERENCES platform.rutinas_personalizadas(id) ON DELETE CASCADE,
  ejercicio_id  uuid        NOT NULL REFERENCES platform.ejercicios(id) ON DELETE RESTRICT,
  orden         integer     NOT NULL DEFAULT 0,
  series        integer     CHECK (series IS NULL OR series > 0),
  reps          text,
  descanso_seg  integer     CHECK (descanso_seg IS NULL OR descanso_seg >= 0)
);
CREATE INDEX ix_rutper_items ON platform.rutina_personalizada_items(rutina_id, orden);

-- Sesión de entrenamiento: proviene de una rutina asignada O de una personalizada.
-- Dos FK nullables con CHECK de exclusividad (integridad garantizada por el motor).
CREATE TABLE platform.sesiones_entrenamiento (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id              uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id            uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  rutina_asignada_id       uuid        REFERENCES platform.rutinas_asignadas(id) ON DELETE SET NULL,
  rutina_personalizada_id  uuid        REFERENCES platform.rutinas_personalizadas(id) ON DELETE SET NULL,
  inicio                   timestamptz NOT NULL DEFAULT now(),
  fin                      timestamptz,
  duracion_min             integer     CHECK (duracion_min IS NULL OR duracion_min >= 0),
  calificacion             integer     CHECK (calificacion IS NULL OR calificacion BETWEEN 1 AND 5),
  nota                     text,
  sincronizada             boolean     NOT NULL DEFAULT true,   -- false = pendiente de sync offline
  created_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sesion_origen_exclusivo CHECK (
    (rutina_asignada_id IS NOT NULL AND rutina_personalizada_id IS NULL)
    OR (rutina_asignada_id IS NULL AND rutina_personalizada_id IS NOT NULL)
    OR (rutina_asignada_id IS NULL AND rutina_personalizada_id IS NULL)  -- sesión libre
  ),
  CONSTRAINT sesion_fechas CHECK (fin IS NULL OR fin >= inicio)
);
CREATE INDEX ix_sesent_dep ON platform.sesiones_entrenamiento(deportista_id, inicio DESC);
-- Purga de registros offline no sincronizados (TTL 7 días)
CREATE INDEX ix_sesent_sync ON platform.sesiones_entrenamiento(created_at) WHERE sincronizada = false;

CREATE TABLE platform.sesion_series (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id   uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  sesion_id     uuid        NOT NULL REFERENCES platform.sesiones_entrenamiento(id) ON DELETE CASCADE,
  ejercicio_id  uuid        NOT NULL REFERENCES platform.ejercicios(id) ON DELETE RESTRICT,
  serie_num     integer     NOT NULL CHECK (serie_num > 0),
  reps          integer     CHECK (reps IS NULL OR reps >= 0),
  peso          numeric(6,2) CHECK (peso IS NULL OR peso >= 0)
);
CREATE INDEX ix_series_sesion ON platform.sesion_series(sesion_id);

-- Calificación anónima al entrenador: una por periodo (RF-39).
-- El promedio lo ven el Jefe y el propio entrenador; nunca el detalle nominal.
CREATE TABLE platform.calificaciones_entrenador (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  entrenador_id  uuid        NOT NULL REFERENCES platform.staff(id) ON DELETE CASCADE,
  periodo        text        NOT NULL,          -- p.ej. '2026-09'
  puntaje        integer     NOT NULL CHECK (puntaje BETWEEN 1 AND 5),
  comentario     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deportista_id, entrenador_id, periodo)   -- una por periodo
);
CREATE INDEX ix_calent_entrenador ON platform.calificaciones_entrenador(entrenador_id, periodo);

-- Racha: se alimenta de check-in al gimnasio, sesión en la app o clase asistida
CREATE TABLE platform.rachas (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id      uuid        NOT NULL UNIQUE REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  dias_consecutivos  integer     NOT NULL DEFAULT 0 CHECK (dias_consecutivos >= 0),
  ultima_actividad   date,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Catálogo global de logros (iguales para todos los gimnasios)
CREATE TABLE platform.logros (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo       text        NOT NULL UNIQUE,
  nombre       text        NOT NULL,
  descripcion  text,
  umbral       integer     NOT NULL DEFAULT 1
);

CREATE TABLE platform.logros_obtenidos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  logro_id       uuid        NOT NULL REFERENCES platform.logros(id) ON DELETE CASCADE,
  obtenido_en    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deportista_id, logro_id)
);

CREATE TABLE platform.ranking_periodos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  deportista_id  uuid        NOT NULL REFERENCES platform.deportistas(id) ON DELETE CASCADE,
  periodo        text        NOT NULL,
  puntos         integer     NOT NULL DEFAULT 0,
  visible        boolean     NOT NULL DEFAULT true,   -- el deportista decide (RF-32)
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, deportista_id, periodo)
);
CREATE INDEX ix_ranking ON platform.ranking_periodos(gimnasio_id, periodo, puntos DESC);


-- =====================================================================
-- ROW-LEVEL SECURITY (aislamiento entre gimnasios)
-- La aplicación fija por sesión:  SET LOCAL app.gimnasio_id = '<uuid>';
-- =====================================================================

CREATE OR REPLACE FUNCTION platform.current_gimnasio_id()
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.gimnasio_id', true), '')::uuid;
$$;

-- Aplica RLS a todas las tablas de platform que tengan columna gimnasio_id
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'platform'
      AND c.relkind = 'r'
      AND a.attname = 'gimnasio_id'
      AND NOT a.attisdropped
  LOOP
    EXECUTE format('ALTER TABLE platform.%I ENABLE ROW LEVEL SECURITY;', t.relname);
    EXECUTE format('ALTER TABLE platform.%I FORCE ROW LEVEL SECURITY;', t.relname);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON platform.%I
      USING (gimnasio_id = platform.current_gimnasio_id())   -- sin tenant fijado no se ve nada (040)
      WITH CHECK (gimnasio_id = platform.current_gimnasio_id());
    $f$, t.relname);
  END LOOP;
END$$;

-- 'tenant' se aísla por su PK (no tiene columna gimnasio_id)
ALTER TABLE platform.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON platform.tenant
  USING (id = platform.current_gimnasio_id())
  WITH CHECK (id = platform.current_gimnasio_id());
-- El Super-Admin crea gimnasios y cambia su estado (activo) aquí.
CREATE POLICY superadmin_tenant ON platform.tenant
  FOR ALL TO gymos_superadmin USING (true) WITH CHECK (true);

-- 'ejercicios': el catálogo global (gimnasio_id NULL) es visible para todos;
-- lo administra el Super-Admin con su política superadmin_catalogo.
DROP POLICY IF EXISTS tenant_isolation ON platform.ejercicios;
CREATE POLICY ejercicios_global_y_propios ON platform.ejercicios
  USING (
    gimnasio_id IS NULL                                   -- catálogo global
    OR gimnasio_id = platform.current_gimnasio_id()       -- propios del gimnasio
  )
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());


-- =====================================================================
-- PUENTE CONTROLADO platform → superadmin (SECURITY DEFINER)
-- gymos_platform NO tiene permisos sobre el esquema superadmin. Estas funciones
-- exponen únicamente lo que el Sistema Web necesita: el estado calculado de la
-- suscripción (sin montos ni deuda) y el estado de la credencial temporal del Jefe.
-- =====================================================================

-- Estado calculado de la suscripción (requisitos Super-Admin §2.2, GW-RF-51).
-- d = hoy − fecha_corte:  al_dia d < −5 · por_vencer −5 ≤ d ≤ 0 · en_gracia 1 ≤ d ≤ 3
--                          bloqueado d ≥ 4, o prueba con d ≥ 1, o suspendido/cancelado.
CREATE OR REPLACE FUNCTION platform.estado_suscripcion(p_gimnasio_id uuid)
RETURNS TABLE (
  estado_guardado   text,
  fecha_corte       date,
  dias_restantes    integer,
  estado_calculado  text,
  motivo_bloqueo    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH g AS (
    SELECT gi.estado, gi.fecha_corte,
           (now() AT TIME ZONE COALESCE(t.zona_horaria, 'America/Bogota'))::date AS hoy
    FROM superadmin.gimnasios gi
    LEFT JOIN platform.tenant t ON t.id = gi.gimnasio_id
    WHERE gi.gimnasio_id = p_gimnasio_id AND gi.deleted_at IS NULL
  ),
  d AS (
    SELECT estado, fecha_corte, hoy,
           CASE WHEN fecha_corte IS NULL THEN NULL ELSE (hoy - fecha_corte) END AS d
    FROM g
  )
  SELECT
    estado,
    fecha_corte,
    CASE WHEN d IS NULL THEN NULL ELSE -d END AS dias_restantes,
    CASE
      WHEN estado IN ('suspendido', 'cancelado') THEN 'bloqueado'
      WHEN d IS NULL THEN 'al_dia'
      WHEN estado = 'prueba' AND d >= 1 THEN 'bloqueado'
      WHEN d >= 4 THEN 'bloqueado'
      WHEN d >= 1 THEN 'en_gracia'
      WHEN d >= -5 THEN 'por_vencer'
      ELSE 'al_dia'
    END AS estado_calculado,
    CASE
      WHEN estado = 'cancelado' THEN 'cancelado'
      WHEN estado = 'suspendido' THEN 'suspendido'
      WHEN d IS NULL THEN NULL
      WHEN estado = 'prueba' AND d >= 1 THEN 'prueba_vencida'
      WHEN d >= 4 THEN 'falta_pago'
      ELSE NULL
    END AS motivo_bloqueo
  FROM d;
$$;

-- Credencial temporal del Jefe: la emite el Super-Admin (72 h) y su estado vive allá.
CREATE OR REPLACE FUNCTION platform.credencial_jefe(p_gimnasio_id uuid)
RETURNS TABLE (password_cambiada boolean, expira_en timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT cj.password_cambiada,
         (SELECT e.expira_en
            FROM superadmin.emisiones_credenciales e
           WHERE e.gimnasio_id = gi.id
           ORDER BY e.created_at DESC
           LIMIT 1) AS expira_en
  FROM superadmin.gimnasios gi
  JOIN superadmin.cuentas_jefe cj ON cj.gimnasio_id = gi.id
  WHERE gi.gimnasio_id = p_gimnasio_id AND gi.deleted_at IS NULL;
$$;

-- El Jefe cambió su contraseña temporal: se registra en el Super-Admin.
CREATE OR REPLACE FUNCTION platform.marcar_password_jefe_cambiada(p_gimnasio_id uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE superadmin.cuentas_jefe cj
     SET password_cambiada = true, updated_at = now()
    FROM superadmin.gimnasios gi
   WHERE cj.gimnasio_id = gi.id AND gi.gimnasio_id = p_gimnasio_id;
$$;

REVOKE ALL ON FUNCTION platform.estado_suscripcion(uuid)             FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.credencial_jefe(uuid)                FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.marcar_password_jefe_cambiada(uuid)  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.estado_suscripcion(uuid)            TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.credencial_jefe(uuid)               TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.marcar_password_jefe_cambiada(uuid) TO gymos_platform;


-- =====================================================================
-- BASE COMPARTIDA (migración 003): parámetros, planes del SaaS, solicitudes
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Parámetros del gimnasio (GW-RF-48)
-- ---------------------------------------------------------------------
ALTER TABLE platform.tenant
  ADD COLUMN IF NOT EXISTS minimo_dias_congelamiento     integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS permitir_descuentos           boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tope_descuento_pct            integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ventana_reserva_dias          integer NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS limite_cancelar_reserva_horas integer NOT NULL DEFAULT 2;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_parametros_rango') THEN
    ALTER TABLE platform.tenant ADD CONSTRAINT tenant_parametros_rango CHECK (
      minimo_dias_congelamiento >= 1
      AND tope_dias_congelamiento >= minimo_dias_congelamiento
      AND tope_descuento_pct BETWEEN 0 AND 100
      AND ventana_reserva_dias >= 0
      AND limite_cancelar_reserva_horas >= 0
    );
  END IF;
END$$;

-- ---------------------------------------------------------------------
-- 2. Planes de suscripción del SaaS (SA-RF-33)
-- ---------------------------------------------------------------------
-- tipo 'prueba': gratis, dura dias_prueba días. tipo 'pago': dura duracion_meses meses.
-- Límites NULL = sin límite. publico = visible para registro autónomo y cambio de plan.
CREATE TABLE IF NOT EXISTS superadmin.planes_suscripcion (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                text        NOT NULL UNIQUE CHECK (codigo ~ '^[a-z0-9_]{2,40}$'),
  nombre                text        NOT NULL,
  descripcion           text,
  tipo                  text        NOT NULL CHECK (tipo IN ('prueba','pago')),
  precio                numeric(12,0) NOT NULL DEFAULT 0 CHECK (precio >= 0),
  duracion_meses        integer     CHECK (duracion_meses IS NULL OR duracion_meses >= 1),
  dias_prueba           integer     CHECK (dias_prueba IS NULL OR dias_prueba >= 1),
  max_clientes_activos  integer     CHECK (max_clientes_activos IS NULL OR max_clientes_activos >= 1),
  max_staff             integer     CHECK (max_staff IS NULL OR max_staff >= 1),
  activo                boolean     NOT NULL DEFAULT true,
  publico               boolean     NOT NULL DEFAULT true,
  orden                 integer     NOT NULL DEFAULT 0,
  version               integer     NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_tipo_coherente CHECK (
    (tipo = 'prueba' AND dias_prueba IS NOT NULL AND duracion_meses IS NULL AND precio = 0)
    OR (tipo = 'pago' AND duracion_meses IS NOT NULL AND dias_prueba IS NULL)
  )
);

-- Plan con el que se registró cada periodo de suscripción (histórico, SA-RF-14).
ALTER TABLE superadmin.suscripciones
  ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES superadmin.planes_suscripcion(id) ON DELETE RESTRICT;

-- Planes iniciales. Los precios de mensual y anual los fija MVC en el SA;
-- quedan inactivos hasta entonces (decisión abierta D-2).
INSERT INTO superadmin.planes_suscripcion (codigo, nombre, tipo, precio, dias_prueba, duracion_meses, activo, orden)
VALUES
  ('prueba',  'Prueba gratis', 'prueba', 0, 5,    NULL, true,  0),
  ('mensual', 'Mensual',       'pago',   0, NULL, 1,    false, 1),
  ('anual',   'Anual',         'pago',   0, NULL, 12,   false, 2)
ON CONFLICT (codigo) DO NOTHING;

-- ---------------------------------------------------------------------
-- 3. Solicitudes de cambio de plan desde el gimnasio
-- ---------------------------------------------------------------------
-- El Jefe elige un plan en "Mi suscripción"; MVC la aprueba en el SA al registrar el pago manual.
CREATE TABLE IF NOT EXISTS superadmin.solicitudes_plan (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  plan_id            uuid        NOT NULL REFERENCES superadmin.planes_suscripcion(id) ON DELETE RESTRICT,
  estado             text        NOT NULL DEFAULT 'pendiente'
                                 CHECK (estado IN ('pendiente','aprobada','rechazada','cancelada')),
  solicitado_por     text        NOT NULL,   -- nombre del staff (desnormalizado)
  nota               text        CHECK (nota IS NULL OR length(nota) <= 500),
  pago_id            uuid        REFERENCES superadmin.pagos(id) ON DELETE SET NULL,
  motivo_rechazo     text,
  resuelta_por       uuid        REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  resuelta_en        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solicitud_resuelta_coherente CHECK (
    (estado = 'pendiente' AND resuelta_en IS NULL)
    OR (estado <> 'pendiente' AND resuelta_en IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_solicitud_pendiente_por_gym
  ON superadmin.solicitudes_plan(gimnasio_id) WHERE estado = 'pendiente';

GRANT SELECT, INSERT, UPDATE, DELETE ON superadmin.planes_suscripcion TO gymos_superadmin;
GRANT SELECT, INSERT, UPDATE, DELETE ON superadmin.solicitudes_plan   TO gymos_superadmin;

-- ---------------------------------------------------------------------
-- 4. Funciones puente para el Sistema Web (gymos_platform no ve superadmin)
-- ---------------------------------------------------------------------

-- Planes que un gimnasio puede elegir (pago, activos y públicos).
CREATE OR REPLACE FUNCTION platform.planes_disponibles()
RETURNS TABLE (
  id uuid, codigo text, nombre text, descripcion text, precio numeric,
  duracion_meses integer, max_clientes_activos integer, max_staff integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT p.id, p.codigo, p.nombre, p.descripcion, p.precio,
         p.duracion_meses, p.max_clientes_activos, p.max_staff
  FROM superadmin.planes_suscripcion p
  WHERE p.tipo = 'pago' AND p.activo AND p.publico
  ORDER BY p.orden, p.precio;
$$;

-- Plan vigente del gimnasio y sus límites (NULL si el gimnasio no tiene plan asignado).
CREATE OR REPLACE FUNCTION platform.plan_actual(p_gimnasio_id uuid)
RETURNS TABLE (
  plan_id uuid, codigo text, nombre text, tipo text,
  max_clientes_activos integer, max_staff integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT p.id, p.codigo, p.nombre, p.tipo, p.max_clientes_activos, p.max_staff
  FROM superadmin.gimnasios gi
  JOIN LATERAL (
    SELECT s.plan_id FROM superadmin.suscripciones s
    WHERE s.gimnasio_id = gi.id
    ORDER BY s.vigente_desde DESC, s.created_at DESC
    LIMIT 1
  ) s ON true
  JOIN superadmin.planes_suscripcion p ON p.id = s.plan_id
  WHERE gi.gimnasio_id = p_gimnasio_id AND gi.deleted_at IS NULL;
$$;

-- Solicitud pendiente del gimnasio, si la hay.
CREATE OR REPLACE FUNCTION platform.solicitud_plan_pendiente(p_gimnasio_id uuid)
RETURNS TABLE (id uuid, plan_id uuid, plan_nombre text, solicitado_por text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT sp.id, sp.plan_id, p.nombre, sp.solicitado_por, sp.created_at
  FROM superadmin.solicitudes_plan sp
  JOIN superadmin.gimnasios gi ON gi.id = sp.gimnasio_id
  JOIN superadmin.planes_suscripcion p ON p.id = sp.plan_id
  WHERE gi.gimnasio_id = p_gimnasio_id AND sp.estado = 'pendiente';
$$;

-- Crea la solicitud. Errores con SQLSTATE propio para que la API los traduzca:
--   P0001 'PLAN_NO_DISPONIBLE' · 23505 (índice ux_solicitud_pendiente_por_gym) = ya hay una pendiente.
CREATE OR REPLACE FUNCTION platform.solicitar_plan(
  p_gimnasio_id uuid, p_plan_id uuid, p_solicitado_por text, p_nota text
)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_gym uuid;
  v_id  uuid;
BEGIN
  SELECT gi.id INTO v_gym FROM superadmin.gimnasios gi
   WHERE gi.gimnasio_id = p_gimnasio_id AND gi.deleted_at IS NULL AND gi.estado <> 'cancelado';
  IF v_gym IS NULL THEN
    RAISE EXCEPTION 'GIMNASIO_NO_DISPONIBLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM superadmin.planes_suscripcion p
                  WHERE p.id = p_plan_id AND p.tipo = 'pago' AND p.activo AND p.publico) THEN
    RAISE EXCEPTION 'PLAN_NO_DISPONIBLE';
  END IF;
  INSERT INTO superadmin.solicitudes_plan (gimnasio_id, plan_id, solicitado_por, nota)
  VALUES (v_gym, p_plan_id, p_solicitado_por, p_nota)
  RETURNING id INTO v_id;
  RETURN v_id;
END$$;

-- El Jefe cancela su propia solicitud pendiente.
CREATE OR REPLACE FUNCTION platform.cancelar_solicitud_plan(p_gimnasio_id uuid)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH upd AS (
    UPDATE superadmin.solicitudes_plan sp
       SET estado = 'cancelada', resuelta_en = now()
      FROM superadmin.gimnasios gi
     WHERE sp.gimnasio_id = gi.id AND gi.gimnasio_id = p_gimnasio_id AND sp.estado = 'pendiente'
    RETURNING sp.id
  )
  SELECT EXISTS (SELECT 1 FROM upd);
$$;

REVOKE ALL ON FUNCTION platform.planes_disponibles()                    FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.plan_actual(uuid)                       FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.solicitud_plan_pendiente(uuid)          FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.solicitar_plan(uuid, uuid, text, text)  FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.cancelar_solicitud_plan(uuid)           FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.planes_disponibles()                   TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.plan_actual(uuid)                      TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.solicitud_plan_pendiente(uuid)         TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.solicitar_plan(uuid, uuid, text, text) TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.cancelar_solicitud_plan(uuid)          TO gymos_platform;


-- =====================================================================
-- CARRIL 1 (migración 010): turno único, copia del plan, paquetes, descuentos
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Turno único por gimnasio (GW-RF-08, Contrato 1.1)
-- ---------------------------------------------------------------------
DROP INDEX IF EXISTS platform.ux_turno_abierto_por_staff;

CREATE UNIQUE INDEX IF NOT EXISTS ux_turno_abierto_por_gym
  ON platform.turnos_caja(gimnasio_id) WHERE estado = 'abierto';

ALTER TABLE platform.turnos_caja
  ADD COLUMN IF NOT EXISTS cerrado_por uuid REFERENCES platform.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS nota_cierre text;

-- ---------------------------------------------------------------------
-- 2. Copia del plan en la venta (GW-RF-24 CA2)
-- ---------------------------------------------------------------------
ALTER TABLE platform.membresias
  ADD COLUMN IF NOT EXISTS plan_precio_vendido numeric(12,2),
  ADD COLUMN IF NOT EXISTS plan_duracion_dias_vendida integer;

-- ---------------------------------------------------------------------
-- 3. Planes grupales y paquetes (GW-RF-52, Contrato 1.3)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.paquetes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  plan_id      uuid NOT NULL REFERENCES platform.planes(id) ON DELETE RESTRICT,
  titular_id   uuid NOT NULL REFERENCES platform.deportistas(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_paquetes_gym ON platform.paquetes(gimnasio_id);

ALTER TABLE platform.membresias
  ADD COLUMN IF NOT EXISTS paquete_id uuid REFERENCES platform.paquetes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS precio_asignado numeric(12,2);

CREATE INDEX IF NOT EXISTS ix_memb_paquete ON platform.membresias(paquete_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.paquetes TO gymos_platform;

-- ---------------------------------------------------------------------
-- 4. Pagos de membresía con soporte para paquetes y descuentos (GW-RF-15, 16, 52, 53)
-- ---------------------------------------------------------------------
ALTER TABLE platform.pagos_membresia
  ALTER COLUMN membresia_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS paquete_id uuid REFERENCES platform.paquetes(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS precio_lista numeric(12,2),
  ADD COLUMN IF NOT EXISTS precio_cobrado numeric(12,2),
  ADD COLUMN IF NOT EXISTS descuento_pct numeric(5,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS motivo_descuento text;

CREATE INDEX IF NOT EXISTS ix_pagomemb_paquete ON platform.pagos_membresia(paquete_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagomemb_destino') THEN
    ALTER TABLE platform.pagos_membresia ADD CONSTRAINT pagomemb_destino CHECK (
      (membresia_id IS NOT NULL AND paquete_id IS NULL)
      OR (membresia_id IS NULL AND paquete_id IS NOT NULL)
    );
  END IF;
END$$;

-- ---------------------------------------------------------------------
-- 5. Devoluciones: soporte para anulación de pagos de membresía (GW-RF-16 CA3)
-- ---------------------------------------------------------------------
ALTER TABLE platform.devoluciones
  ALTER COLUMN venta_original_id DROP NOT NULL,
  ALTER COLUMN turno_venta_original_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS pago_membresia_id uuid REFERENCES platform.pagos_membresia(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS turno_pago_original_id uuid REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS ix_dev_pagomemb ON platform.devoluciones(pago_membresia_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dev_origen_coherente') THEN
    ALTER TABLE platform.devoluciones ADD CONSTRAINT dev_origen_coherente CHECK (
      (venta_original_id IS NOT NULL AND turno_venta_original_id IS NOT NULL AND pago_membresia_id IS NULL)
      OR (pago_membresia_id IS NOT NULL AND turno_pago_original_id IS NOT NULL AND venta_original_id IS NULL)
    );
  END IF;
END$$;

-- ---------------------------------------------------------------------
-- 6. Descuentos y precio editable en venta de productos/ítems (GW-RF-53)
-- ---------------------------------------------------------------------
ALTER TABLE platform.venta_items
  ADD COLUMN IF NOT EXISTS precio_lista numeric(12,2),
  ADD COLUMN IF NOT EXISTS precio_cobrado numeric(12,2),
  ADD COLUMN IF NOT EXISTS descuento_pct numeric(5,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS motivo_descuento text;


-- RLS de platform.paquetes (migración 011)

ALTER TABLE platform.paquetes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.paquetes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.paquetes;
CREATE POLICY tenant_isolation ON platform.paquetes
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());


-- =====================================================================
-- CARRIL 3 (030_sa_corte_y_estado.sql)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Regla del ancla en la fecha de corte (requisitos SA §3, SA-RF-17)
-- ---------------------------------------------------------------------
-- true = el pago se registró con el gimnasio en prueba, suspendido o bloqueado (d >= 4):
-- su fecha_pago es la nueva ancla. Se decide al registrar el pago y no cambia después, para que
-- anular otros pagos no mueva el ancla (CA3) y anular el propio pago deje el corte en el ancla (CA6).
ALTER TABLE superadmin.pagos
  ADD COLUMN IF NOT EXISTS fija_ancla boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------
-- 2. Estado calculado en el panel del SA (SA-RF-01, 02, 32; contrato 3.3)
-- ---------------------------------------------------------------------
-- El panel lee el estado calculado de la MISMA función que usa el Sistema Web, para no duplicar
-- la regla de §2.2 en Python. La 001 solo dio EXECUTE a gymos_platform.
GRANT EXECUTE ON FUNCTION platform.estado_suscripcion(uuid) TO gymos_superadmin;


-- =====================================================================
-- CARRIL 3 (031_sa_registro_autonomo.sql)
-- =====================================================================

-- Cada solicitud de registro desde gymdeskcolombia.com. El gimnasio se crea solo cuando el Jefe
-- confirma el correo con el enlace (token de un solo uso, 24 h). El token se guarda como hash.
CREATE TABLE IF NOT EXISTS superadmin.registros_autonomos (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre_gimnasio       text        NOT NULL CHECK (length(btrim(nombre_gimnasio)) >= 2),
  ciudad                text        NOT NULL,
  jefe_nombre           text        NOT NULL,
  jefe_correo           citext      NOT NULL,
  telefono              text        NOT NULL,
  telefono_normalizado  text        NOT NULL CHECK (telefono_normalizado ~ '^[0-9]{7,15}$'),
  subdominio_sugerido   text        NOT NULL,
  token_hash            text        NOT NULL UNIQUE,
  expira_en             timestamptz NOT NULL,
  usado_en              timestamptz,
  gimnasio_id           uuid        REFERENCES superadmin.gimnasios(id) ON DELETE SET NULL,
  acepta_terminos_en    timestamptz NOT NULL,
  ip                    text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registro_vigencia CHECK (expira_en > created_at),
  CONSTRAINT registro_uso_coherente CHECK (usado_en IS NOT NULL OR gimnasio_id IS NULL)
);
CREATE INDEX IF NOT EXISTS ix_registro_correo   ON superadmin.registros_autonomos(jefe_correo);
CREATE INDEX IF NOT EXISTS ix_registro_telefono ON superadmin.registros_autonomos(telefono_normalizado);

-- Una prueba por correo y una por teléfono (SA-RF-34 "Abuso"): solo un registro confirmado por cada uno.
-- Sigue contando aunque el gimnasio se elimine después (gimnasio_id pasa a NULL, usado_en se conserva).
CREATE UNIQUE INDEX IF NOT EXISTS ux_registro_prueba_por_correo
  ON superadmin.registros_autonomos(jefe_correo) WHERE usado_en IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_registro_prueba_por_telefono
  ON superadmin.registros_autonomos(telefono_normalizado) WHERE usado_en IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON superadmin.registros_autonomos TO gymos_superadmin;


-- =====================================================================
-- CARRIL 3 (032_sa_cancelacion_y_eliminacion.sql)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Enlaces de exportación (SA-RF-30): ZIP en el servidor propio, enlace de 30 días.
--    El token se guarda como hash SHA-256; el enlace en claro solo sale en la respuesta de cancelar.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS superadmin.exportaciones_gimnasio (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id    uuid        NOT NULL REFERENCES superadmin.gimnasios(id) ON DELETE CASCADE,
  token_hash     text        NOT NULL UNIQUE,
  ruta_archivo   text        NOT NULL,
  tamano_bytes   bigint      NOT NULL DEFAULT 0 CHECK (tamano_bytes >= 0),
  expira_en      timestamptz NOT NULL,
  eliminado_en   timestamptz,               -- eliminación definitiva: el enlace responde 410
  descargas      integer     NOT NULL DEFAULT 0 CHECK (descargas >= 0),
  creada_por     uuid        REFERENCES superadmin.usuarios_internos(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT export_vigencia CHECK (expira_en > created_at)
);
CREATE INDEX IF NOT EXISTS ix_export_gym ON superadmin.exportaciones_gimnasio(gimnasio_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON superadmin.exportaciones_gimnasio TO gymos_superadmin;

-- ---------------------------------------------------------------------
-- 2. El subdominio queda libre tras la eliminación definitiva (SA-RF-05 CA5, SA-RF-31 CA3).
--    El registro del gimnasio se conserva (soft delete) porque MVC guarda sus pagos y auditoría;
--    la unicidad pasa a aplicar solo entre gimnasios no eliminados.
-- ---------------------------------------------------------------------
ALTER TABLE superadmin.gimnasios DROP CONSTRAINT IF EXISTS gimnasios_subdominio_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_gym_subdominio_vivo
  ON superadmin.gimnasios(subdominio) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------
-- 3. Exportación de datos del tenant (SA-RF-30 CA1)
--    Devuelve {"columnas": [...], "filas": [{...}]} de un conjunto: deportistas, membresias,
--    pagos (pagos_membresia) o asistencia (checkins). Solo para gimnasios CANCELADOS.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION superadmin.exportar_datos_tenant(p_gimnasio_id uuid, p_conjunto text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tabla text;
  v_orden text;
  v_columnas jsonb;
  v_filas jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM superadmin.gimnasios g
                  WHERE g.gimnasio_id = p_gimnasio_id AND g.estado = 'cancelado' AND g.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'GIMNASIO_NO_EXPORTABLE' USING ERRCODE = 'P0001';
  END IF;

  CASE p_conjunto
    WHEN 'deportistas' THEN v_tabla := 'deportistas';     v_orden := 'created_at, id';
    WHEN 'membresias'  THEN v_tabla := 'membresias';      v_orden := 'fecha_inicio, id';
    WHEN 'pagos'       THEN v_tabla := 'pagos_membresia'; v_orden := 'created_at, id';
    WHEN 'asistencia'  THEN v_tabla := 'checkins';        v_orden := 'ts_utc, id';
    ELSE RAISE EXCEPTION 'CONJUNTO_DESCONOCIDO: %', p_conjunto USING ERRCODE = 'P0001';
  END CASE;

  SELECT COALESCE(jsonb_agg(a.attname ORDER BY a.attnum), '[]'::jsonb) INTO v_columnas
    FROM pg_attribute a
   WHERE a.attrelid = format('platform.%I', v_tabla)::regclass AND a.attnum > 0 AND NOT a.attisdropped;

  EXECUTE format(
    'SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY %s), ''[]''::jsonb) FROM platform.%I t WHERE t.gimnasio_id = $1',
    v_orden, v_tabla
  ) INTO v_filas USING p_gimnasio_id;

  RETURN jsonb_build_object('columnas', v_columnas, 'filas', v_filas);
END$$;

-- ---------------------------------------------------------------------
-- 4. Eliminación definitiva de los datos del tenant (SA-RF-31 CA1, CA3)
--    Solo si el gimnasio está cancelado hace 30 días o más (fechas de Bogotá).
--    Borra TODAS las filas de platform con ese gimnasio_id y la fila de platform.tenant.
--    Varias FK internas del tenant son RESTRICT (p. ej. membresias → planes, ventas → turnos_caja),
--    así que un DELETE en cascada desde tenant falla según el orden. Como se borra el tenant
--    completo, se desactivan los disparadores de integridad solo dentro de esta transacción
--    (session_replication_role = replica, local) y se borra tabla por tabla. Recorre el catálogo,
--    así incluye también las tablas que agreguen otras migraciones. Devuelve las filas borradas.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION superadmin.eliminar_datos_tenant(p_gimnasio_id uuid)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  t record;
  v_n bigint;
  v_total bigint := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM superadmin.gimnasios g
     WHERE g.gimnasio_id = p_gimnasio_id AND g.estado = 'cancelado' AND g.deleted_at IS NULL
       AND g.fecha_cancelacion IS NOT NULL
       AND ((now() AT TIME ZONE 'America/Bogota')::date
            - (g.fecha_cancelacion AT TIME ZONE 'America/Bogota')::date) >= 30
  ) THEN
    RAISE EXCEPTION 'AUN_NO_ELIMINABLE' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('session_replication_role', 'replica', true);
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'platform' AND c.relkind = 'r'
       AND a.attname = 'gimnasio_id' AND NOT a.attisdropped
  LOOP
    EXECUTE format('DELETE FROM platform.%I WHERE gimnasio_id = $1', t.relname) USING p_gimnasio_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
  END LOOP;
  DELETE FROM platform.tenant WHERE id = p_gimnasio_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_total := v_total + v_n;
  PERFORM set_config('session_replication_role', 'origin', true);

  RETURN v_total;
END$$;

REVOKE ALL ON FUNCTION superadmin.exportar_datos_tenant(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION superadmin.eliminar_datos_tenant(uuid)       FROM PUBLIC;
GRANT EXECUTE ON FUNCTION superadmin.exportar_datos_tenant(uuid, text) TO gymos_superadmin;
GRANT EXECUTE ON FUNCTION superadmin.eliminar_datos_tenant(uuid)       TO gymos_superadmin;


-- =====================================================================
-- CARRIL 3 (033_sa_subdominio.sql)
-- =====================================================================

ALTER TABLE superadmin.gimnasios DROP CONSTRAINT IF EXISTS gimnasios_subdominio_check;
ALTER TABLE superadmin.gimnasios DROP CONSTRAINT IF EXISTS gimnasios_subdominio_formato;
ALTER TABLE superadmin.gimnasios ADD CONSTRAINT gimnasios_subdominio_formato CHECK (
  subdominio ~ '^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])$'
  AND subdominio NOT IN ('admin', 'www', 'api', 'app', 'mail')
);


-- =====================================================================
-- 020 · Carril 2: Clientes, Ingreso y Salidas, Configuración y Personal
-- =====================================================================
-- Idempotente. Aplica cambios requeridos para los contratos 2.2, 2.3 y 2.4:
-- 1. Salidas en platform.checkins (GW-RF-54)
-- 2. Tipo de documento, acudiente y consentimiento en platform.deportistas (GW-RF-17, 19)
-- 3. Origen en platform.membresias para migración/carga inicial (GW-RF-55)
-- =====================================================================


-- 1. Salidas en platform.checkins
ALTER TABLE platform.checkins
  ADD COLUMN IF NOT EXISTS salida_ts timestamptz,
  ADD COLUMN IF NOT EXISTS salida_registrado_por uuid REFERENCES platform.staff(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_checkin_adentro
  ON platform.checkins(gimnasio_id, ts_utc)
  WHERE salida_ts IS NULL AND resultado IN ('abrio', 'alerta_mora') AND tipo = 'ingreso';

-- 2. Tipo de documento, acudiente y consentimiento en platform.deportistas
ALTER TABLE platform.deportistas
  ADD COLUMN IF NOT EXISTS tipo_documento text NOT NULL DEFAULT 'CC',
  ADD COLUMN IF NOT EXISTS acudiente jsonb,
  ADD COLUMN IF NOT EXISTS consentimiento_version text NOT NULL DEFAULT '1.0',
  ADD COLUMN IF NOT EXISTS consentimiento_registrado_por uuid REFERENCES platform.staff(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tipo_documento') THEN
    ALTER TABLE platform.deportistas ADD CONSTRAINT chk_tipo_documento
      CHECK (tipo_documento IN ('CC', 'TI', 'CE', 'PAS', 'PPT', 'RC'));
  END IF;
END$$;

DROP INDEX IF EXISTS platform.ux_dep_documento_gym;
CREATE UNIQUE INDEX IF NOT EXISTS ux_dep_documento_gym
  ON platform.deportistas(gimnasio_id, tipo_documento, documento) WHERE deleted_at IS NULL;

-- 3. Origen en platform.membresias para carga inicial / migración
ALTER TABLE platform.membresias
  ADD COLUMN IF NOT EXISTS origen text NOT NULL DEFAULT 'venta';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_membresia_origen') THEN
    ALTER TABLE platform.membresias ADD CONSTRAINT chk_membresia_origen
      CHECK (origen IN ('venta', 'migracion'));
  END IF;
END$$;


-- =====================================================================
-- 021 · Venta de membresía en un solo paso (GW-RF-25, decisión del 15-oct)
-- =====================================================================
-- Idempotente.
-- 1. `es_venta` marca el pago que acompaña la venta de un plan (asignar, plan grupal o cambio de plan).
--    Ese pago no suma días: la vigencia ya la da la membresía (inicio + duración del plan vendido).
-- 2. Los pagos de renovación guardados con `dias_agregados = 0` sí sumaron la duración del plan; se les
--    pone ese valor para que el recálculo tras una anulación dé el mismo vencimiento que ya tienen.
-- =====================================================================


ALTER TABLE platform.pagos_membresia
  ADD COLUMN IF NOT EXISTS es_venta boolean NOT NULL DEFAULT false;

UPDATE platform.pagos_membresia pm
   SET dias_agregados = COALESCE(m.plan_duracion_dias_vendida, p.duracion_dias)
  FROM platform.membresias m
  JOIN platform.planes p ON p.id = m.plan_id
 WHERE pm.membresia_id = m.id
   AND pm.dias_agregados = 0
   AND pm.es_venta = false;

UPDATE platform.pagos_membresia pm
   SET dias_agregados = p.duracion_dias
  FROM platform.paquetes pq
  JOIN platform.planes p ON p.id = pq.plan_id
 WHERE pm.paquete_id = pq.id
   AND pm.dias_agregados = 0
   AND pm.es_venta = false;


-- =====================================================================
-- 041 · Precio del pase de día y del pase de clase como parámetro del gimnasio
-- =====================================================================
-- Idempotente. Aplicar como superusuario (postgres):
--   docker exec -i gymos-dev-db-1 psql -U postgres -d <base> < infra/db/migrations/041_precio_pases.sql
--
-- COP enteros. NULL = el gimnasio no lo ha configurado: el punto de venta sigue pidiendo el precio a mano.
-- Configurado, es el precio de lista de la venta (igual que platform.productos.precio); cobrar menos pasa
-- por la regla de descuentos (GW-RF-53).
-- =====================================================================


ALTER TABLE platform.tenant
  ADD COLUMN IF NOT EXISTS precio_pase_dia   numeric(12,0),
  ADD COLUMN IF NOT EXISTS precio_pase_clase numeric(12,0);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_precio_pases_rango') THEN
    ALTER TABLE platform.tenant ADD CONSTRAINT tenant_precio_pases_rango CHECK (
      (precio_pase_dia IS NULL OR precio_pase_dia >= 0)
      AND (precio_pase_clase IS NULL OR precio_pase_clase >= 0)
    );
  END IF;
END$$;


-- =====================================================================
-- 042 · Super-Admin: cerrar todas las sesiones de un usuario interno
-- =====================================================================
-- Idempotente. Aplicar como superusuario (postgres):
--   docker exec -i gymos-dev-db-1 psql -U postgres -d <base> < infra/db/migrations/042_sa_sesiones_desde.sql
--
-- El SA usa tokens JWT sin estado: para "cerrar todas las sesiones" (SA-RF-00.2 CA3) se guarda desde
-- cuándo valen. Un token emitido antes de `sesiones_desde` se rechaza con 401.
-- =====================================================================


ALTER TABLE superadmin.usuarios_internos
  ADD COLUMN IF NOT EXISTS sesiones_desde timestamptz;


-- MIGRACIÓN 060_cobro_medios.sql
-- =====================================================================
-- 060 · Pago mixto: un cobro repartido entre varios medios de pago
-- =====================================================================
-- Idempotente. Una venta o un pago de membresía con tipo_medio = 'mixto' guarda en
-- platform.cobro_medios cuánto entró por cada medio. El arqueo cuenta solo la parte en
-- efectivo y la anulación devuelve a cada medio lo que se pagó con él.
-- Los cobros de un solo medio no cambian.
--
--   docker exec -i <contenedor-db> psql -U postgres -d <base> < infra/db/migrations/060_cobro_medios.sql
-- =====================================================================

ALTER TABLE platform.ventas DROP CONSTRAINT IF EXISTS ventas_tipo_medio_check;
ALTER TABLE platform.ventas
  ADD CONSTRAINT ventas_tipo_medio_check CHECK (tipo_medio IN ('efectivo','otro','mixto'));

ALTER TABLE platform.pagos_membresia DROP CONSTRAINT IF EXISTS pagos_membresia_tipo_medio_check;
ALTER TABLE platform.pagos_membresia
  ADD CONSTRAINT pagos_membresia_tipo_medio_check CHECK (tipo_medio IN ('efectivo','otro','mixto'));

CREATE TABLE IF NOT EXISTS platform.cobro_medios (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid          NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  venta_id           uuid          REFERENCES platform.ventas(id) ON DELETE CASCADE,
  pago_membresia_id  uuid          REFERENCES platform.pagos_membresia(id) ON DELETE CASCADE,
  metodo             text          NOT NULL,
  tipo_medio         text          NOT NULL CHECK (tipo_medio IN ('efectivo','otro')),
  monto              numeric(12,2) NOT NULL CHECK (monto > 0),
  created_at         timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT cobro_medios_un_destino CHECK ((venta_id IS NULL) <> (pago_membresia_id IS NULL))
);

CREATE INDEX IF NOT EXISTS ix_cobro_medios_venta ON platform.cobro_medios(venta_id);
CREATE INDEX IF NOT EXISTS ix_cobro_medios_pago ON platform.cobro_medios(pago_membresia_id);

ALTER TABLE platform.cobro_medios ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.cobro_medios FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.cobro_medios;
CREATE POLICY tenant_isolation ON platform.cobro_medios
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.cobro_medios TO gymos_platform;


-- MIGRACIÓN 061_revision_turnos.sql
-- =====================================================================
-- 061 · Nota del Jefe al revisar un turno con descuadre (GW-RF-10 CA2)
-- =====================================================================
-- Idempotente. El estado y quién revisó ya existían en platform.turnos_caja; faltaba la nota.
-- El arqueo del turno sigue inmutable: revisar no cambia ningún valor.
-- =====================================================================

ALTER TABLE platform.turnos_caja
  ADD COLUMN IF NOT EXISTS nota_revision text;


-- MIGRACIÓN 062_catalogo_clases.sql
-- =====================================================================
-- 062 · Catálogo de las clases que ofrece el gimnasio (Zumba, Spinning...)
-- =====================================================================
-- Idempotente. El catálogo solo sugiere datos al programar: cada sesión sigue guardando
-- su nombre y su cupo en platform.clases, así que editar el catálogo no cambia lo agendado.
-- =====================================================================

CREATE TABLE IF NOT EXISTS platform.catalogo_clases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id       uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  nombre            text        NOT NULL,
  descripcion       text,
  cupo_sugerido     integer     NOT NULL CHECK (cupo_sugerido > 0),
  duracion_minutos  integer     NOT NULL DEFAULT 60 CHECK (duracion_minutos > 0),
  activo            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_catalogo_clases_nombre
  ON platform.catalogo_clases(gimnasio_id, lower(nombre));

ALTER TABLE platform.catalogo_clases ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.catalogo_clases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.catalogo_clases;
CREATE POLICY tenant_isolation ON platform.catalogo_clases
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.catalogo_clases TO gymos_platform;


-- MIGRACIÓN 063_landing_gimnasio.sql
-- =====================================================================
-- 063 · Encargado de la sede e imágenes de la landing del gimnasio
-- =====================================================================
-- Idempotente. Las imágenes van en la base: sobreviven a recrear contenedores y entran en
-- los respaldos sin montar volúmenes nuevos. Los textos de la landing viven en tenant.branding.
-- =====================================================================

ALTER TABLE platform.tenant
  ADD COLUMN IF NOT EXISTS encargado_nombre text;

CREATE TABLE IF NOT EXISTS platform.gym_imagenes (
  gimnasio_id  uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  tipo         text        NOT NULL CHECK (tipo IN ('logo','banner')),
  contenido    bytea       NOT NULL,
  media_type   text        NOT NULL CHECK (media_type IN ('image/png','image/jpeg','image/webp')),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (gimnasio_id, tipo)
);

ALTER TABLE platform.gym_imagenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.gym_imagenes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.gym_imagenes;
CREATE POLICY tenant_isolation ON platform.gym_imagenes
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.gym_imagenes TO gymos_platform;


-- MIGRACIÓN 064_gastos_y_avisos.sql
-- =====================================================================
-- 064 · Gastos, pago a entrenadores y avisos de vencimiento
-- =====================================================================
-- Idempotente. Decisiones de Juan del 27-oct-2026:
--   · Gastos con categoría, beneficiario (staff o externo) y método (efectivo de la caja del turno
--     o transferencia). Por defecto solo el Jefe; se puede habilitar con el permiso `gastos`.
--   · Pago a entrenadores configurable: fijo, por clase dictada o comisión. Solo lo registra el Jefe.
--   · Avisos de vencimiento: queda marcado a quién se le avisó y cuándo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS platform.gastos (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id            uuid          NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  categoria              text          NOT NULL,
  descripcion            text,
  beneficiario_tipo      text          NOT NULL CHECK (beneficiario_tipo IN ('staff','externo')),
  beneficiario_staff_id  uuid          REFERENCES platform.staff(id) ON DELETE SET NULL,
  beneficiario_nombre    text          NOT NULL,
  metodo                 text          NOT NULL CHECK (metodo IN ('efectivo','transferencia')),
  monto                  numeric(12,2) NOT NULL CHECK (monto > 0),
  fecha                  date          NOT NULL,
  turno_id               uuid          REFERENCES platform.turnos_caja(id) ON DELETE RESTRICT,
  egreso_id              uuid          REFERENCES platform.egresos_caja(id) ON DELETE RESTRICT,
  idempotency_key        text          NOT NULL,
  registrado_por         uuid          REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at             timestamptz   NOT NULL DEFAULT now(),
  UNIQUE (gimnasio_id, idempotency_key),
  -- El efectivo sale de la caja del turno: siempre deja su egreso.
  CONSTRAINT gasto_efectivo_con_egreso CHECK (metodo <> 'efectivo' OR (turno_id IS NOT NULL AND egreso_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_gastos_gym_fecha ON platform.gastos(gimnasio_id, fecha DESC);

CREATE TABLE IF NOT EXISTS platform.entrenador_pago_config (
  staff_id       uuid PRIMARY KEY REFERENCES platform.staff(id) ON DELETE CASCADE,
  gimnasio_id    uuid          NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  esquema        text          NOT NULL CHECK (esquema IN ('fijo','por_clase','comision')),
  valor          numeric(12,2) NOT NULL CHECK (valor >= 0),
  base_comision  text          CHECK (base_comision IN ('membresias_vendidas','clientes_asignados')),
  updated_at     timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT entrenador_comision_con_base CHECK (
    (esquema = 'comision' AND base_comision IS NOT NULL AND valor <= 100)
    OR (esquema <> 'comision' AND base_comision IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS platform.pagos_entrenador (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id      uuid          NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  staff_id         uuid          NOT NULL REFERENCES platform.staff(id) ON DELETE RESTRICT,
  periodo_desde    date          NOT NULL,
  periodo_hasta    date          NOT NULL,
  monto_calculado  numeric(12,2) NOT NULL,
  monto_pagado     numeric(12,2) NOT NULL CHECK (monto_pagado > 0),
  gasto_id         uuid          NOT NULL REFERENCES platform.gastos(id) ON DELETE RESTRICT,
  registrado_por   uuid          REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT pago_entrenador_periodo CHECK (periodo_hasta >= periodo_desde)
);
CREATE INDEX IF NOT EXISTS ix_pagos_entrenador ON platform.pagos_entrenador(gimnasio_id, staff_id, periodo_desde);

CREATE TABLE IF NOT EXISTS platform.avisos_vencimiento (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id        uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  membresia_id       uuid        NOT NULL REFERENCES platform.membresias(id) ON DELETE CASCADE,
  fecha_vencimiento  date        NOT NULL,
  avisado_por        uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_avisos_membresia ON platform.avisos_vencimiento(membresia_id, created_at DESC);

ALTER TABLE platform.gastos ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.gastos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.gastos;
CREATE POLICY tenant_isolation ON platform.gastos
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

ALTER TABLE platform.entrenador_pago_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.entrenador_pago_config FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.entrenador_pago_config;
CREATE POLICY tenant_isolation ON platform.entrenador_pago_config
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

ALTER TABLE platform.pagos_entrenador ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.pagos_entrenador FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.pagos_entrenador;
CREATE POLICY tenant_isolation ON platform.pagos_entrenador
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

ALTER TABLE platform.avisos_vencimiento ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.avisos_vencimiento FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.avisos_vencimiento;
CREATE POLICY tenant_isolation ON platform.avisos_vencimiento
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.gastos, platform.entrenador_pago_config,
  platform.pagos_entrenador, platform.avisos_vencimiento TO gymos_platform;

-- La matriz de permisos de los gimnasios existentes gana la fila `gastos`, cerrada por defecto.
INSERT INTO platform.permisos_rol (gimnasio_id, rol, submodulo, puede_crear, puede_leer, puede_editar, puede_eliminar)
SELECT DISTINCT p.gimnasio_id, p.rol, 'gastos', false, false, false, false
FROM platform.permisos_rol p
JOIN platform.tenant t ON t.id = p.gimnasio_id
WHERE p.rol IN ('recepcionista','entrenador')
ON CONFLICT (gimnasio_id, rol, submodulo) DO NOTHING;


-- MIGRACIÓN 065_turnos_trabajo.sql
-- =====================================================================
-- 065 · Turno de trabajo: entrada y salida del personal, separado de la caja
-- =====================================================================
-- Idempotente. Decisión de Juan del 4-nov-2026: una sola caja por gimnasio, y varias personas
-- pueden tener su turno de trabajo abierto a la vez. Solo registra y calcula las horas: no toca dinero.
-- =====================================================================

CREATE TABLE IF NOT EXISTS platform.turnos_trabajo (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gimnasio_id  uuid        NOT NULL REFERENCES platform.tenant(id) ON DELETE CASCADE,
  staff_id     uuid        NOT NULL REFERENCES platform.staff(id) ON DELETE CASCADE,
  entrada_en   timestamptz NOT NULL DEFAULT now(),
  salida_en    timestamptz,
  -- Solo se llena si el Jefe cerró un turno que la persona olvidó cerrar.
  cerrado_por  uuid        REFERENCES platform.staff(id) ON DELETE SET NULL,
  motivo_cierre text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT turno_trabajo_fechas CHECK (salida_en IS NULL OR salida_en >= entrada_en)
);

-- Cada persona tiene como máximo un turno abierto; entre personas no hay límite.
CREATE UNIQUE INDEX IF NOT EXISTS ux_turno_trabajo_abierto
  ON platform.turnos_trabajo(staff_id) WHERE salida_en IS NULL;
CREATE INDEX IF NOT EXISTS ix_turno_trabajo_gym ON platform.turnos_trabajo(gimnasio_id, entrada_en DESC);

ALTER TABLE platform.turnos_trabajo ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.turnos_trabajo FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON platform.turnos_trabajo;
CREATE POLICY tenant_isolation ON platform.turnos_trabajo
  USING (gimnasio_id = platform.current_gimnasio_id())
  WITH CHECK (gimnasio_id = platform.current_gimnasio_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.turnos_trabajo TO gymos_platform;


-- =====================================================================
-- PERMISOS POR USUARIO DE BD (aislamiento entre esquemas)
-- =====================================================================

-- Super-Admin: dueño de su esquema, sin acceso a datos de tenants...
GRANT USAGE ON SCHEMA superadmin TO gymos_superadmin;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA superadmin TO gymos_superadmin;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA superadmin TO gymos_superadmin;

-- ...excepto la administración del CATÁLOGO de ejercicios, que vive en platform.
GRANT USAGE ON SCHEMA platform TO gymos_superadmin;
GRANT SELECT, INSERT, UPDATE ON platform.ejercicios TO gymos_superadmin;
-- y la creación del tenant durante el provisioning
GRANT SELECT, INSERT, UPDATE ON platform.tenant TO gymos_superadmin;

-- Plataforma: acceso completo a su esquema, nada del Super-Admin
GRANT USAGE ON SCHEMA platform TO gymos_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform TO gymos_platform;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA platform TO gymos_platform;
-- Nota: gymos_platform NO recibe permisos sobre el esquema superadmin.

-- Defaults para tablas futuras
ALTER DEFAULT PRIVILEGES IN SCHEMA superadmin
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO gymos_superadmin;
ALTER DEFAULT PRIVILEGES IN SCHEMA platform
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO gymos_platform;


-- =====================================================================
-- RESOLUCIÓN DE GIMNASIO PARA RUTAS SIN SESIÓN (040)
-- =====================================================================
-- Sin app.gimnasio_id fijado, RLS no deja ver nada. Login, refresh, recuperación de contraseña,
-- branding público y Pantalla TV solo conocen un dato del usuario (subdominio, hash de un token o IP):
-- estas funciones devuelven SOLO el id del gimnasio (o un conteo), nunca filas de otros gimnasios.
-- El GW fija el contexto con ese id (app/core/contexto_gimnasio.py).

CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_subdominio(p_subdominio text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT t.id FROM platform.tenant t WHERE t.subdominio = lower(p_subdominio);
$$;

CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_refresh(p_refresh_hash text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT s.gimnasio_id FROM platform.sesiones_staff s WHERE s.refresh_hash = p_refresh_hash;
$$;

CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_token_recuperacion(p_token_hash text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT t.gimnasio_id FROM platform.tokens_recuperacion_staff t WHERE t.token_hash = p_token_hash;
$$;

-- Bloqueo por IP del login: cuenta los fallos de esa IP en todos los gimnasios.
CREATE OR REPLACE FUNCTION platform.intentos_fallidos_ip(p_ip inet, p_desde timestamptz)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*) FROM platform.intentos_login_staff i
  WHERE i.ip = p_ip AND i.exito = false AND i.created_at >= p_desde;
$$;

-- Intentos fallidos por IP en el portal del deportista (igual que la migración 042)
CREATE OR REPLACE FUNCTION platform.intentos_fallidos_ip_deportista(p_ip inet, p_desde timestamptz)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*) FROM platform.intentos_login_deportista i
  WHERE i.ip = p_ip AND i.exito = false AND i.created_at >= p_desde;
$$;

-- Resolución de gimnasio por correo de deportista (Portal del Deportista)
CREATE OR REPLACE FUNCTION platform.gimnasio_id_por_correo_deportista(p_correo text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(
    (SELECT ca.gimnasio_id FROM platform.cuentas_app ca
     JOIN platform.tenant t ON t.id = ca.gimnasio_id
     WHERE lower(ca.correo::text) = lower(p_correo) AND ca.activa = true AND t.activo = true
     ORDER BY ca.updated_at DESC LIMIT 1),
    (SELECT d.gimnasio_id FROM platform.deportistas d
     JOIN platform.tenant t ON t.id = d.gimnasio_id
     WHERE lower(d.correo::text) = lower(p_correo) AND d.deleted_at IS NULL AND d.activo = true AND t.activo = true
     ORDER BY d.created_at DESC LIMIT 1)
  );
$$;

REVOKE ALL ON FUNCTION platform.gimnasio_id_por_subdominio(text)         FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.gimnasio_id_por_refresh(text)            FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.gimnasio_id_por_token_recuperacion(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.intentos_fallidos_ip(inet, timestamptz)  FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.intentos_fallidos_ip_deportista(inet, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.gimnasio_id_por_correo_deportista(text)  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_subdominio(text)         TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_refresh(text)            TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_token_recuperacion(text) TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.intentos_fallidos_ip(inet, timestamptz)  TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.intentos_fallidos_ip_deportista(inet, timestamptz) TO gymos_platform;
GRANT EXECUTE ON FUNCTION platform.gimnasio_id_por_correo_deportista(text)  TO gymos_platform;


-- =====================================================================
-- NOTAS DE IMPLEMENTACIÓN (contrato para el equipo)
-- =====================================================================
-- 1. ESTADOS DERIVADOS: el estado del deportista (activo / por vencer /
--    vencido=mora / congelado / inactivo / cancelado) NO se almacena.
--    Se calcula con membresias.fecha_vencimiento, congelamientos vigentes
--    y tenant.dias_gracia_mora.
-- 2. fecha_corte de un gimnasio se recalcula SIEMPRE desde el historial de
--    pagos no anulados. Nunca se restaura un "valor anterior".
-- 3. SNAPSHOT de rutinas: rutina_asignada_items es una copia inmutable.
--    Editar la plantilla no debe propagarse a lo ya asignado.
-- 4. TRANSACCIONALIDAD: venta + venta_items + stock_movimientos van en una
--    sola transacción (todo o nada). Igual pago_membresia + extensión.
-- 5. IDEMPOTENCIA: ventas y pagos_membresia exigen idempotency_key del cliente.
--    Check-in ignora relecturas del mismo deportista dentro de 3 segundos.
-- 6. ZONA HORARIA: todo en UTC (timestamptz). La conversión a America/Bogota
--    ocurre en presentación y en el corte de reportes/caja (medianoche local).
-- 7. BIOMETRÍA (Ley 1581): huellas.template_cifrado se cifra en la aplicación.
--    Al ejercer supresión se borra de inmediato; los backups que la contengan
--    expiran en máximo 30 días.
-- 8. La app es OPCIONAL: un deportista sin cuentas_app opera con normalidad.
-- =====================================================================
