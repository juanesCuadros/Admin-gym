# Plan · Línea web · Diciembre 2026

**Rama:** `feat/web-facturacion-alertas` (sale de `main` 8a09240) · **Worktree:** `c4-web` · **Migraciones:** 090–099
**Encargo (Juan, 02-dic-2026):** 1) facturación electrónica DIAN con Factus, 2) llave Nequi (Bre-B) por gimnasio,
3) alertas internas. **Estado: aprobado con cambios el 02-dic-2026 (ver §0). En implementación.**

Este plan cambia dos decisiones escritas: `00_decisiones-consolidacion.md` P-19 y `VISION-Y-FASES.md` §4.4 dicen
que la facturación electrónica "no entra en v1, se evalúa si un gimnasio la pide". Juan la pidió hoy. Al implementar
actualizo esos dos documentos, `CONTRATOS-API.md` y `MATRIZ_TRAZABILIDAD.md`.

---

## 0. Decisiones de Juan del 02-dic-2026 (mandan sobre todo lo de abajo)

1. Factura de venta 01 por Factus, **solo cuando el cliente la pide**, con su documento y datos (como en CaféPOS).
   No hay POS electrónico, ni modo "siempre", ni consumidor final.
2. IVA **por tipo de ítem** (membresía, pase, producto): 19 %, 5 % o excluido. No hay valor por defecto: mientras el
   gimnasio no lo configure, ese tipo no se factura y se muestra un aviso claro. Los valores los fija el contador.
3. **Las credenciales de Factus las carga Juan desde el Super-Admin** (`super-admin-api` y `super-admin-vista`):
   cifradas, solo de escritura, con "Probar conexión". El Jefe solo ve el estado. *Interpretación aplicada:* el
   IVA por tipo y el código DIAN de cada medio de pago los configura el Jefe en la web, porque son datos del negocio
   que dicta su contador.
4. Anular un cobro facturado: **solo el Jefe, desde la web**. La nota crédito es automática y la anulación nunca se
   bloquea por Factus.
5. Facturar un cobro ya hecho, el mismo día, con el permiso `facturacion`, que viene cerrado para recepción.
6. Sin red (escritorio): la factura se emite al sincronizar y el recibo dice "en trámite" (falta que lo confirme el
   contador).
7. El código DIAN de cada medio de pago es obligatorio antes de activar.
8. **Llaves de pago del gimnasio** como lista: tipo (Nequi, Daviplata, Bre-B o llave), valor y QR opcional; Nequi es
   la primera opción. Se muestran solo en caja, recibo, portal y app; nunca en la landing.
9. Alertas: el catálogo de §3.4, inactivo a 15 días, vencidas hasta 30, "marcar atendida" y los días "por vencer"
   de cada gimnasio. **Aparecen cada vez que se abre la app** (web y escritorio).
10. El bug de inactivos va primero, en un commit aparte (hecho: `81a5cc8`).
11. La bandeja "Por revisar" la construye el agente de escritorio; aquí solo se enlaza desde la alerta.

## 1. Lo que existe y lo que falta

### 1.1 Facturación electrónica

| Pieza | En GymDesk hoy | En CaféPOS (se reutiliza la experiencia, no el código: es Java) |
|---|---|---|
| Datos del emisor (NIT, resolución, rango) | No existen. `platform.tenant` no tiene NIT | `facturacion_dian_resolucion` por tenant: prefijo, rango, vigencia, ambiente, `numbering_range_id` de factura y de nota crédito |
| Credenciales Factus | No existen | `client_id`, `client_secret`, `username`, `password` cifrados con AES-256-GCM (`FactusCredencialesCryptoService`). Los carga el super-admin, y en el POS se ven en solo lectura |
| Cifrado | AES-256-GCM ya está en `app/core/security.py` (huellas, llave `BIOMETRIC_ENCRYPTION_KEY`) y `cryptography` en requirements | Igual |
| Cliente HTTP | `httpx` ya está (correo) | `RestClient` con timeout de 15 s |
| Datos del comprador | `deportistas` tiene `tipo_documento` (CC, TI, CE, PAS, PPT, RC), `documento`, `nombre` y `correo`. Falta el NIT para facturar a una empresa | Cliente con CC o NIT |
| Ítems | `venta_items` (producto, pase_dia, pase_clase) y `pagos_membresia` (plan con precio de lista y cobrado). **No hay impuestos en ningún lado** | Tasa de IVA o INC por producto |
| Medios de pago | `tenant.metodos_pago` es una lista de texto libre. Cada cobro guarda `metodo` (texto) y `tipo_medio` (efectivo/otro/mixto). El reparto del pago mixto va en `cobro_medios` (060) | `metodo_pago.codigo_factus` con un catálogo cerrado (V23 y `CodigoFactus`) |
| Emisión | No existe | Después del commit de la venta, en otro hilo. Reintento cada 5 min con un máximo de 5 intentos (V44 y `ReintentoTransmisionDianJob`) |
| Nota crédito | No existe. La anulación de una venta o de un pago es siempre total (`devoluciones`, motivo y medio del reembolso) | `credit-notes/validate`, concepto 2 (anulación) o 1 (devolución parcial), con su propio rango (V34 y V35) |
| Inmutabilidad | La auditoría es de solo inserción, con encadenamiento de hashes | Un disparador bloquea el UPDATE de una factura o nota aceptada (V25 y V47), y se quitó el permiso DELETE |
| Puntos de cobro | Web: `POST /caja/ventas`, `POST /caja/pagos-membresia`, `POST /membresias/asignar`, `/membresias/{id}/cambiar-plan` y `/membresias/paquetes` (`PagoVentaDto`). Escritorio: `/sync/push` tipos `venta`, `membresia_renovar` y `membresia_vender` | — |

**Lecciones de CaféPOS que entran al diseño desde el día 1** (todas pasaron en producción):

1. Factus exige `numbering_range_id` aunque su documentación diga que es opcional (422, 02-sep).
2. `allowance_charges: []` hace que rechacen la factura entera. Si el campo va vacío, no se envía.
3. El código genérico "42" significa **consignación**: se le decía a la DIAN que pagaron por consignación. Ningún medio
   se transmite sin un código mapeado (aquí se cierra por defecto, *fail-closed*).
4. Sin el rango de numeración de notas crédito, **anular una venta facturada no le avisa a la DIAN**. Aquí no se
   activa la facturación sin los dos rangos.
5. Las observaciones de la DIAN (`data.errors`) se guardaban en ningún lado. Aquí se guardan y se muestran.
6. Un permiso de base de datos olvidado dejó 45 notas crédito sin poder guardar su CUFE (V47). Habrá una prueba de
   punta a punta que guarde el resultado en la base real.
7. Un descuento que no se transmite produce un 422 porque la suma de los pagos no cuadra.
8. El NIT y la razón social distintos al RUT dejan la factura aceptada pero con observaciones.

### 1.2 Llave Nequi (Bre-B)

| Pieza | Hoy |
|---|---|
| Medios de pago | `PUT /my-gym/metodos-pago` guarda una lista de texto en `tenant.metodos_pago` (pantalla `ConfigMetodosPagoPage`). "nequi" ya puede estar como texto |
| Dónde se elige el medio | `PuntoDeVentaPage.tsx`, `CobroMembresiaModal.tsx` y, en escritorio, `metodos_pago` llega en la fila `gimnasio` de `/sync/pull` |
| Recibo | `utils/imprimirRecibo.ts` (solo ventas) |
| Llave o titular | **No existen** |

### 1.3 Alertas

| Pieza | Hoy |
|---|---|
| Por vencer y en gracia | `GET /membresias/avisos-vencimiento` (`dias_umbral_por_vencer`, `dias_gracia_mora`) y `POST /membresias/{id}/aviso`, que deja la marca en `avisos_vencimiento` (064). Pantalla `AvisosVencimientoPage` |
| Vencidas (pasado el plazo de gracia) | No hay lista |
| Inactivos | `GET /reportes/deportistas-inactivos?dias_sin_asistencia=15` (solo como reporte, permiso `reportes:leer`). **Bug encontrado:** `reportes/service.py:620` filtra `("activo","por_vencer","mora")`, pero el dominio devuelve `en_gracia` (`membresias/domain.py:133`). Por eso los socios en gracia nunca salen como inactivos |
| Stock | `productos.stock >= 0`. No existe un stock mínimo |
| Por revisar | Turnos con descuadre (061) y operaciones de estación (`sync_revisiones`, `GET /sync/revisiones`) |
| Campana o conteo en la web | No existe. El escritorio no recibe ninguna alerta |

---

## 2. Diseño de datos

Las tablas nuevas tienen `gimnasio_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` y la política `tenant_isolation` igual a
la de `01_schema.sql`, más `GRANT` a `gymos_platform`. El dinero se guarda en `numeric(12,2)` con valores enteros en
COP, como el resto del esquema.

### 2.1 `platform.facturacion_config` (una fila por gimnasio) · migración 090

| Columna | Tipo | Nota |
|---|---|---|
| `gimnasio_id` | uuid PK, FK tenant | RLS |
| `activa` | boolean, false | Solo pasa a `true` si la configuración está completa (ver la validación más abajo) |
| `ambiente` | text `pruebas`/`produccion` | `pruebas` usa `api-sandbox.factus.com.co` |
| `nit`, `dv`, `razon_social` | text | Informativos: Factus toma al emisor de la cuenta. Sirven para comparar con lo que devuelve Factus y para el recibo |
| `cred_client_id`, `cred_client_secret`, `cred_username`, `cred_password` | **bytea cifrado** | AES-256-GCM con una llave **propia**, `FACTUS_ENCRYPTION_KEY` (32 bytes en hex), distinta de la biométrica. Nonce de 12 bytes por valor y AAD = `gimnasio_id`, así que un valor copiado a otro gimnasio no se descifra. **Nunca salen por la API ni van a la auditoría** |
| `rango_factura_id`, `rango_nota_credito_id` | bigint | `id` de `GET /v2/numbering-ranges` |
| `rango_factura_prefijo`, `rango_desde`, `rango_hasta`, `rango_actual`, `resolucion_numero`, `resolucion_vence` | text, bigint, date | Copia del rango al probar la conexión. Alimenta las alertas de "rango por agotarse" y "resolución por vencer" |
| `modo_emision` | text `a_pedido`/`siempre` | Pregunta 1 |
| `consumidor_final_permitido` | boolean | Pregunta 4 |
| `impuestos` | jsonb | `{membresia:{codigo,tarifa}, pase:{…}, producto:{…}}` o `{…, excluido:true}`. Pregunta 3 |
| `medios_dian` | jsonb | `{"efectivo":"10","nequi":"47",…}`. La clave es el texto de `tenant.metodos_pago` en minúsculas y el valor se valida contra el catálogo cerrado de la DIAN que publica Factus (1, 10, 20, 42, 47, 48, 49, 71, 72, ZZZ) |
| `conexion_verificada_en`, `conexion_error` | timestamptz, text | Lo que dio el último "Probar conexión" |
| `version`, `updated_at`, `sync_xid` | | Concurrencia optimista (OCC) y marca de sincronización (disparador `tg_sync_marca` de la 070) |

**Validación para activar:** credenciales completas, conexión verificada, los dos rangos elegidos, los impuestos
definidos para los tres tipos de ítem y **cada** medio de `tenant.metodos_pago` con su código DIAN. Si falta algo,
responde `422 FACTURACION_INCOMPLETA` con la lista de faltantes. Si después se agrega un medio de pago sin código, la
facturación sigue activa, pero un cobro con ese medio y factura responde `422 MEDIO_SIN_CODIGO_DIAN` (se cierra,
nunca se manda "1" ni "42").

### 2.2 `platform.facturas_electronicas` · migración 091

| Columna | Nota |
|---|---|
| `id`, `gimnasio_id` | |
| `venta_id` / `pago_membresia_id` | Exactamente uno de los dos (CHECK). `UNIQUE` en cada uno: una factura por cobro |
| `reference_code` | `GD-<id>` y `UNIQUE (gimnasio_id, reference_code)`. Factus rechaza un `reference_code` repetido, y eso es la idempotencia del lado de Factus |
| `cliente` | jsonb con la **copia** del comprador: `{tipo_doc_dian, identificacion, dv?, organizacion: 1/2, nombres/razon_social, correo?, telefono?, es_consumidor_final}` |
| `items`, `pagos`, `totales_calculados` | jsonb: lo que se armó para enviar (sin credenciales) |
| `estado` | `pendiente` · `en_transmision` · `aceptada` · `rechazada` · `cancelada` (la venta se anuló antes de transmitirla) |
| `numero`, `cufe`, `qr_url`, `public_url`, `totales_dian`, `aceptada_en` | Respuesta de Factus |
| `observaciones_dian` | text. `data.errors` cuando la DIAN acepta con observaciones |
| `motivo_rechazo` | text. Status y cuerpo recortado a 1.000 caracteres |
| `intentos`, `ultimo_intento_en`, `en_transmision_desde` | El último campo es una reserva (*lease*) contra la doble transmisión |
| `origen` | `web` / `estacion` · `estacion_id?` |
| `solicitada_por`, `idempotency_key`, `created_at` | `UNIQUE (gimnasio_id, idempotency_key)` cuando no es nulo (facturar después) |

Disparador `bloquear_update_documento_aceptado`: si `OLD.estado = 'aceptada'`, se rechaza todo UPDATE.
`REVOKE DELETE` a `gymos_platform`.

### 2.3 `platform.notas_credito_electronicas` · migración 091

`id, gimnasio_id, factura_id (UNIQUE: la anulación es siempre total), concepto ('2' = anulación), motivo, monto,
reference_code, estado (pendiente/en_transmision/aceptada/rechazada), numero, cufe, qr_url, observaciones_dian,
motivo_rechazo, intentos, ultimo_intento_en, en_transmision_desde, devolucion_id?, created_at`. Lleva el mismo
disparador y el mismo REVOKE.

### 2.4 Función para el trabajo de reintento · migración 091

Con RLS forzado (040), un proceso sin gimnasio fijado no ve nada. Se crea
`platform.gimnasios_con_documentos_dian_pendientes(p_max_intentos int) RETURNS SETOF uuid`, `SECURITY DEFINER`, que
devuelve **solo ids** (mismo patrón que `gimnasio_id_por_subdominio`). El trabajo fija `app.gimnasio_id` gimnasio
por gimnasio y luego consulta como siempre.

### 2.5 Llave de pago · migración 092

Columna `platform.tenant.llave_pago jsonb NULL` con
`{metodo: "nequi", tipo: "celular"|"cedula"|"correo"|"alfanumerica"|"comercio", valor, titular, qr_url?}`.
Va en `tenant` porque ya viaja por `/sync/pull` (fila `gimnasio`) y tiene OCC. No se cifra: es un dato que el
gimnasio muestra a sus clientes. Validación por tipo: celular de 10 dígitos que empieza por 3; cédula numérica;
correo; alfanumérica `@` + 3 a 20 caracteres. `metodo` tiene que existir en `tenant.metodos_pago`. El formato
exacto de cada tipo de llave Bre-B lo confirmo con Juan antes de cerrar la validación (no está en ningún documento
del repo).

### 2.6 Alertas · migración 093

Las alertas **se calculan al consultarlas** a partir del estado actual. No se guarda ninguna alerta, así que nunca
quedan desactualizadas. Solo se guarda quién atendió cada una:

`platform.alertas_atendidas (id, gimnasio_id, clave text, nota text?, atendida_por, created_at, UNIQUE (gimnasio_id, clave))`

La `clave` incluye el hecho que la origina, así que la alerta vuelve sola si el hecho cambia. Por ejemplo,
`membresia_por_vencer:<membresia_id>:<fecha_vencimiento>`. En las de membresía, "atendida" es lo mismo que
"avisado" y se sigue guardando en `avisos_vencimiento`; no se duplica.

Parámetros nuevos en `tenant`, editables en Parámetros con OCC: `dias_alerta_inactividad` y
`dias_alerta_vencidas`. Sus valores por defecto son la pregunta 10.

### 2.7 Permisos · migración 090

Submódulo nuevo `facturacion` en `permisos_rol`, cerrado por defecto para recepcionista y entrenador (como `gastos`
en la 064). La matriz de la web lo muestra igual que los demás. Pregunta 11.

---

## 3. Endpoints (`/api/v1`)

Errores con la forma `{codigo, mensaje, detalles?}`. Un recurso de otro gimnasio responde 404. Toda escritura se
audita en la misma transacción, sin credenciales.

### 3.1 Facturación

| Método y ruta | Permiso | Qué hace |
|---|---|---|
| `GET /facturacion/config` | `facturacion:leer` | Configuración **sin secretos**: `credenciales_cargadas: bool`, usuario enmascarado (`ju***@x.com`), estado del rango y faltantes para activar |
| `PUT /facturacion/config` | rol `jefe` | Ambiente, NIT, modo, impuestos, `medios_dian`, rangos elegidos y `activa`. Exige `version`. `409 CONFLICTO_CONCURRENCIA`, `422 FACTURACION_INCOMPLETA` |
| `PUT /facturacion/credenciales` | rol `jefe` | Solo escritura. Cifra y guarda. Auditoría `ACTUALIZAR_CREDENCIALES_FACTUS` sin valores. Borra `conexion_verificada_en` |
| `POST /facturacion/probar-conexion` | rol `jefe` | `oauth/token` y `GET /v2/numbering-ranges`. Devuelve los rangos para elegir (factura y nota crédito) y la vigencia de cada uno. `502 FACTUS_NO_DISPONIBLE` o `422 FACTUS_CREDENCIALES_INVALIDAS` |
| `GET /facturacion/facturas` | `facturacion:leer` | `?estado&desde&hasta&q&limit&offset` (días de Bogotá). Tabla de 20 filas |
| `GET /facturacion/facturas/{id}` | `facturacion:leer` | Detalle con su nota crédito |
| `POST /facturacion/facturas` | `facturacion:crear` · **`X-Idempotency-Key`** | Facturar después: `{venta_id \| pago_membresia_id, cliente}`. `409 YA_FACTURADO`, `422 COBRO_ANULADO` y `422 FUERA_DE_PLAZO` (pregunta 5) |
| `POST /facturacion/facturas/{id}/transmitir` | `caja:crear` o `facturacion:crear` · **`X-Idempotency-Key`** | Intenta la transmisión **ahora** y espera hasta 15 s. Si ya está aceptada, devuelve lo mismo (idempotente). Si otro proceso tiene la reserva, devuelve `en_transmision`. Es el botón "Reintentar" y la llamada que hace el POS después de cobrar |
| `PATCH /facturacion/facturas/{id}/cliente` | `facturacion:editar` | Corrige al comprador de una factura **no aceptada** (por ejemplo, un correo inválido). Se audita con el antes y el después |
| `POST /facturacion/facturas/{id}/enviar-correo` | `facturacion:crear` | `POST /v2/bills/{numero}/send-email`. Solo si está aceptada |
| `POST /facturacion/notas-credito/{id}/transmitir` | `facturacion:crear` · **`X-Idempotency-Key`** | Reintento de una nota crédito |

**Cambios en los cobros existentes** (campo opcional y compatible hacia atrás):

- `RegistrarVentaRequest`, `RegistrarPagoMembresiaRequest` y `PagoVentaDto` (asignar, cambiar plan, paquetes) ganan
  `factura?: {emitir: bool, cliente?: ClienteFacturaDto}`. Sin `cliente`, se usa el deportista del cobro.
  Sin deportista, se usa el consumidor final si está permitido; si no, `422 CLIENTE_FACTURA_REQUERIDO`.
- Con `modo_emision = 'siempre'`, se emite aunque no venga `emitir`.
- La fila de la factura se crea **en la misma transacción** que el cobro. Si la petición se repite con la misma
  `X-Idempotency-Key`, devuelve la misma factura y no crea otra.
- Las respuestas (`VentaResponseDto`, `PagoMembresiaResponseDto`, `MembresiaResponse.pago`) ganan
  `factura?: {id, estado, numero?, cufe?, qr_url?, public_url?, motivo_rechazo?}`.
- **No se llama a Factus dentro del cobro.** Así un Factus lento nunca bloquea la caja ni deja la conexión abierta.
  El POS web llama a `/transmitir` justo después de recibir el 201 y muestra el resultado en el recibo. Lo que nadie
  transmitió (pestaña cerrada, escritorio) lo toma el trabajo de reintento.
- **Anulación** (`/caja/ventas/{id}/anular`, `/caja/pagos-membresia/{id}/anular` y la anulación que llega del
  escritorio):
  - Si la factura está `aceptada`, se crea la nota crédito `pendiente` en la misma transacción y se transmite
    después del commit.
  - Si está `pendiente` o `rechazada`, pasa a `cancelada`, toma la fila con `FOR UPDATE` y ya no se transmite.
  - Si está `en_transmision`, la anulación espera a que se libere la reserva; si la reserva vence, el reintento la
    decide.
  - **La anulación nunca se bloquea porque Factus falle.** La nota queda pendiente con alerta.

### 3.2 Trabajo de reintento

Es una tarea `asyncio` que arranca en `lifespan` de `main.py`. Cada 5 minutos, y tras 2 minutos de espera inicial,
toma los documentos `pendiente` con `intentos < 5` y más de 2 minutos de antigüedad, gimnasio por gimnasio, usando la
función de 2.4. La reserva se toma con
`UPDATE … SET estado='en_transmision', en_transmision_desde=now() WHERE id=:id AND (estado='pendiente' OR en_transmision_desde < now()-'2 min') RETURNING`.
Eso evita la doble transmisión aunque corran varios workers de uvicorn. Cuando se agotan los intentos, el documento
se queda quieto con su motivo y genera una alerta.

**Respuesta perdida:** si Factus aceptó pero el timeout se tragó la respuesta, el reintento recibe "reference_code
duplicado". En ese caso se consulta el documento por `reference_code` en Factus y se guarda lo que devuelva. **El
endpoint exacto de esa consulta lo verifico en el sandbox antes de escribirlo.** CaféPOS no lo resolvió.

### 3.3 Llave Nequi

| Método y ruta | Permiso | Qué hace |
|---|---|---|
| `GET /my-gym/llave-pago` | `caja:leer` | `{configurada, metodo, tipo, valor, titular, qr_url?}` |
| `PUT /my-gym/llave-pago` | `configuracion:editar` | Con `version` (OCC). Para borrarla se envía `null`. Auditoría `ACTUALIZAR_LLAVE_PAGO` |
| `GET /my-gym/info` | igual que hoy | Gana `llave_pago` (de solo lectura) para que POS y caja no hagan otra llamada |
| `GET /pagos/llaves-portal` | token del **deportista** (`get_current_deportista`) | Llaves del gimnasio del deportista que inició sesión. Viven en **mi** módulo (`modules/llaves_pago`), no en `portal_deportista` |

Al cobrar, cuando el medio elegido es igual a `llave_pago.metodo` (sin distinguir mayúsculas), POS, caja y escritorio
muestran la llave, el titular y el total. El personal confirma que el dinero entró y registra el cobro con ese medio,
como hoy. No hay enlace de pago ni confirmación automática.

### 3.4 Alertas

| Método y ruta | Permiso | Qué hace |
|---|---|---|
| `GET /alertas` | staff con sesión | `?tipo&incluir_atendidas&limit&offset`. Solo devuelve los tipos que el permiso de quien consulta deja ver (tabla de abajo) |
| `GET /alertas/resumen` | staff con sesión | `{total, por_tipo: {tipo: n}, generado_en}` para la campana |
| `POST /alertas/{clave}/atender` | el mismo permiso del tipo, con `editar` | `{nota?}`. En las de membresía escribe en `avisos_vencimiento`. Auditoría |

| `tipo` | Regla (fechas en America/Bogota) | Permiso para verla | Severidad |
|---|---|---|---|
| `membresia_por_vencer` | Igual a `listar_avisos_vencimiento`: vence entre hoy y hoy + `dias_umbral_por_vencer`, sin renovación posterior, no congelada | `membresias:leer` | aviso |
| `membresia_en_gracia` | Vencida dentro de `dias_gracia_mora` | `membresias:leer` | aviso |
| `membresia_vencida` | Vencida hace más que la gracia y hasta `dias_alerta_vencidas`, sin renovar | `membresias:leer` | info |
| `socio_inactivo` | Con derecho a entrar (activo, por vencer o **en_gracia**) y sin ingreso `abrio`/`alerta_mora` en `dias_alerta_inactividad` | `deportistas:leer` | info |
| `producto_agotado` | Producto activo con `stock = 0` | `inventario:leer` | aviso |
| `factura_dian_con_problema` | `rechazada`, intentos agotados o `pendiente` hace más de 1 h | `facturacion:leer` | crítica |
| `nota_credito_dian_con_problema` | Igual, para las notas crédito | `facturacion:leer` | crítica |
| `resolucion_dian` | La resolución vence en 30 días o menos, o el rango está al 90 % o más | `facturacion:leer` | crítica |
| `turno_por_revisar` | Turno cerrado con descuadre sin revisar (061) | `caja:editar` | aviso |
| `estacion_por_revisar` | `sync_revisiones` abiertas | rol `jefe` (igual que `/sync/revisiones`) | aviso |

Cada alerta: `{clave, tipo, severidad, titulo, detalle, entidad, entidad_id, fecha_referencia, dias?, datos{}, permiso_requerido: {submodulo, accion}, atendida, atendida_en?, atendida_por?}`.
El texto del título y del detalle lo arma el servidor, para que la web y el escritorio digan lo mismo.

**Sin sondeo con temporizador.** La web pide el resumen al entrar, al navegar entre módulos y después de cada cobro
o atención. El escritorio la pide en su ciclo de sincronización, que ya existe.

---

## 4. Pantallas web (`producto/gym-jefe-web`)

Se aplica la Parte A de `PROMPT-TANDA-0-1.md`: estados de carga, vacío y error, COP, fechas de Bogotá,
`ConfirmDialog` con motivo y sin doble envío. Las llamadas solo van en `src/api/*.service.ts` y los tipos en
`src/types/`.

| Pantalla | Archivo | Contenido |
|---|---|---|
| Configuración → Facturación electrónica | `pages/configuracion/ConfigFacturacionPage.tsx` (nueva) | Lista de habilitación (RUT, resolución, cuenta Factus, rangos) · ambiente · credenciales de solo escritura con "Probar conexión" · elegir rango de factura y de nota crédito · impuestos por tipo de ítem · tabla de medios de pago → código DIAN · modo de emisión · consumidor final · interruptor "Activar" deshabilitado con la lista de faltantes. Solo el Jefe la edita |
| Caja → Facturas | `pages/caja/FacturasPage.tsx` (nueva) | Tabla filtrable por estado y fecha · detalle con CUFE, QR, enlace al PDF de Factus y observaciones · Reintentar · Corregir cliente · Reenviar correo · Facturar después · notas crédito |
| POS | `pages/caja/PuntoDeVentaPage.tsx` | Casilla "Factura electrónica" (marcada y fija si el modo es `siempre`) · comprador prellenado con el deportista · "Facturar a otra persona o empresa" (tipo de documento con NIT, número, nombre, correo) · recuadro con la llave Nequi cuando el medio elegido es el suyo · después del 201 llama a `/transmitir` y muestra "Factura FE-123 aceptada" o el motivo |
| Cobro de membresía | `pages/membresias/CobroMembresiaModal.tsx` y los formularios que usan `PagoVentaDto` | Lo mismo que el POS |
| Recibo | `utils/imprimirRecibo.ts` | Bloque "Factura electrónica No. · CUFE · QR" cuando está aceptada, o "Factura electrónica en trámite" · línea "Paga por Nequi: llave · titular" cuando aplica. Recibo de pago de membresía, que hoy no existe en la web |
| Métodos de pago | `pages/configuracion/ConfigMetodosPagoPage.tsx` | Sección "Llave Nequi (Bre-B)": medio asociado, tipo, valor, titular y vista previa de cómo la ve el cliente |
| Alertas | `components/layout/Header.tsx` (campana con conteo) · `pages/alertas/AlertasPage.tsx` (nueva, una pestaña por tipo) · tarjeta en `DashboardPage` | "Marcar atendida" con nota opcional. Cada alerta enlaza a su pantalla (membresía, cliente, factura, turno) |
| Parámetros | `pages/configuracion/ConfigParametrosPage.tsx` | `dias_alerta_inactividad` y `dias_alerta_vencidas` |
| Portal del socio (web) | `pages/portal/…` | Tarjeta "Paga tu membresía por Nequi" con `GET /pagos/llaves-portal`. **La toco solo si el agente móvil confirma que la web del portal no es suya** (ver §6) |

`AvisosVencimientoPage` se mantiene tal cual (es el flujo de "avisar") y la página de alertas enlaza a ella.

---

## 5. Contrato para escritorio y móvil (FINAL, 02-dic-2026)

Este contrato reemplaza lo que decía esta sección antes de la aprobación. Manda sobre §2 y §3 donde no coincidan.
Rutas bajo `/api/v1`. Errores con la forma `{"error": {"codigo", "mensaje", "detalles"?}}`, como el resto de la API.
Dinero en COP enteros.

### 5.1 Escritorio (`c4-escritorio`), autenticación de estación (`device_token`)

#### Descarga `GET /sync/pull`

Se agregan **al final** de `_TABLAS`, en este orden (el cursor guarda la posición: si el escritorio también agrega
tablas, se unen detrás de estas, nunca en medio):

| `cambios.<nombre>` | Columnas | Notas |
|---|---|---|
| `facturacion` | `id, activa, ambiente, nit, razon_social, impuestos, medios_dian, faltantes` | Una fila por gimnasio. **Nunca trae credenciales.** `activa` = el Super-Admin la habilitó **y** no falta nada (`faltantes = []`). `impuestos` = `{"membresia": "19"\|"5"\|"excluido"\|null, "pase": …, "producto": …}`: con `null` en un tipo, no se puede facturar ese tipo de ítem. `medios_dian` = `{"<medio en minúsculas>": "<código DIAN>"}` |
| `llaves_pago` | `id, tipo, valor, titular, metodo, orden, activa, qr_url` | `tipo` ∈ `nequi`, `daviplata`, `breb`, `llave`. `metodo` es el medio de pago (texto de `metodos_pago`) con el que se muestra al cobrar. `qr_url` es relativa a la API (`/api/v1/pagos/llaves/{id}/qr?v=…`), pública y de solo lectura, o `null`. Los borrados llegan en `eliminados` con `tabla = "llaves_pago"` |
| `facturas` | `id, venta_id, pago_membresia_id, estado, numero, cufe, qr_url, public_url, motivo, created_at` | Solo las de los últimos 2 días. `estado` ∈ `pendiente`, `en_transmision`, `aceptada`, `rechazada`, `cancelada` |

#### Envío `POST /sync/push`

Los payloads `venta`, `membresia_renovar` y `membresia_vender` aceptan un campo opcional:

```json
"factura": {
  "cliente": {
    "tipo_documento": "CC|CE|TI|PAS|PPT|NIT",
    "documento": "1234567890",
    "dv": "7",
    "nombre": "Ana Pérez",
    "correo": "ana@x.com",
    "telefono": "3001234567",
    "direccion": "Calle 1"
  }
}
```

- `factura` **solo va cuando el cliente la pide** (decisión 1). No hay consumidor final.
- `cliente` es obligatorio: la estación lo prellena con el deportista y deja corregirlo.
- `dv` solo aplica con NIT. `correo`, `telefono` y `direccion` son opcionales.

| Caso | Resultado de la operación |
|---|---|
| Facturación activa, impuesto del tipo configurado y medio con código | `aplicada`. `datos` gana `factura_id` y `factura_estado: "pendiente"` |
| Facturación inactiva, IVA del tipo sin configurar, medio sin código o cliente incompleto | **El cobro se registra igual** (un conflicto nunca rechaza dinero cobrado), sin factura. Queda `pendiente_revision` con `motivo_codigo = "FACTURA_NO_EMITIDA"`, `detalle.motivo_factura` ∈ `FACTURACION_INACTIVA`, `IVA_NO_CONFIGURADO`, `MEDIO_SIN_CODIGO_DIAN`, `CLIENTE_FACTURA_INVALIDO` y un mensaje |
| Reenvío de la misma operación | `duplicada` con el mismo `factura_id` |

Después de un `aplicada` con `factura_id`, la estación (que tiene red, porque acaba de subir) llama a
`POST /sync/facturas/{id}/transmitir`. Si no lo hace, el trabajo de reintento del servidor la transmite en máximo
unos 7 minutos.

#### Endpoints de estación

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /sync/facturas/{id}` | — | `FacturaResumen` (ver abajo). 404 `FACTURA_NO_ENCONTRADA` si es de otro gimnasio |
| `POST /sync/facturas/{id}/transmitir` | — (header `X-Idempotency-Key`) | `FacturaResumen` con el resultado. Espera a Factus hasta unos 15 s. Si otro proceso la está transmitiendo, responde `estado: "en_transmision"` |
| `GET /sync/alertas` | — | `AlertasResponse` (igual a la web), **sin filtrar por permisos**: cada alerta trae `permiso_requerido` y la estación filtra con la matriz `permisos` que ya descarga, según quién tiene la sesión |
| `POST /sync/alertas/atender` | `{clave, staff_id, nota?}` | `204`. El servidor valida el permiso de ese staff (`permiso_requerido` con acción `editar`). `403 STAFF_SIN_PERMISO` |

`FacturaResumen = {id, estado, numero, cufe, qr_url, public_url, motivo, observaciones_dian, venta_id, pago_membresia_id, created_at}`.

El recibo de la estación:
- `aceptada`: imprime "Factura electrónica No. `numero`", el CUFE y el QR (`qr_url` es la URL de la DIAN; la
  estación genera la imagen del QR a partir de ese texto).
- `pendiente` o `en_transmision`: "Factura electrónica en trámite".
- `rechazada`: "Factura electrónica no emitida: la revisa el administrador".

#### Alertas en escritorio (decisión 9)

`GET /sync/alertas` se llama **cada vez que se abre la app** y en cada ciclo de sincronización. Si hay alertas que
la persona con sesión puede ver, se muestran al abrir. Sin red, se muestran las últimas que llegaron con su
`generado_en`.

`AlertasResponse = {generado_en, total, por_tipo: {<tipo>: n}, items: [Alerta]}` y
`Alerta = {clave, tipo, severidad: "info"|"aviso"|"critica", titulo, detalle, entidad, entidad_id, fecha_referencia, dias, datos, permiso_requerido: {submodulo, accion}, atendida: false}`.
Solo se envían las no atendidas.

| `tipo` | `permiso_requerido` |
|---|---|
| `membresia_por_vencer` (según los días "por vencer" de cada gimnasio), `membresia_en_gracia`, `membresia_vencida` (hasta 30 días después de la gracia) | `membresias:leer` |
| `socio_inactivo` (15 días sin ingreso) | `deportistas:leer` |
| `producto_agotado` | `inventario:leer` |
| `factura_dian_con_problema`, `nota_credito_dian_con_problema`, `resolucion_dian` | `facturacion:leer` |
| `turno_por_revisar` | `caja:editar` |
| `estacion_por_revisar` | `jefe:jefe` (solo el rol Jefe) |

**Anular un cobro facturado lo hace solo el Jefe, desde la web** (decisión 4). La estación no anula cobros
facturados.

### 5.2 Móvil (`c4-movil`, dueño de `modules/portal_deportista`)

| Método y ruta | Autenticación | Respuesta |
|---|---|---|
| `GET /pagos/llaves-portal` | Token del **deportista** (el mismo del portal) | `{gimnasio_nombre, llaves: [{id, tipo, valor, titular, qr_url}]}`. Solo las llaves activas, en su orden. Lista vacía si no hay ninguna. Un deportista nunca ve las llaves de otro gimnasio, porque el gimnasio sale del token |
| `GET /pagos/llaves/{id}/qr` | Pública, sin datos personales | La imagen del QR (`image/png\|jpeg\|webp`). 404 si no hay QR |

Las llaves **no** salen en la landing pública (decisión 8). Las alertas son internas: no van al portal.

## 6. Archivos que toco

**Backend** `producto/gym-jefe-api/app/`:

- Nuevos: `modules/facturacion/{router,schemas,service,factus_cliente,mapeo,trabajo_reintento,cifrado}.py`,
  `modules/llaves_pago/{router,schemas,service}.py` y `modules/alertas/{router,schemas,service}.py`.
- Cambios: `caja/{schemas,service}.py`, `membresias/{schemas,service}.py` (`PagoVentaDto`, anulaciones),
  `sync/{pull,push,caja,membresias,router}.py`, `my_gym/{schemas,service}.py`, `core/config.py`
  (`FACTUS_ENCRYPTION_KEY` obligatoria solo si existe una configuración activa; `FACTUS_TIMEOUT_S=15`),
  `api/v1/router.py` y `main.py` (arranque y parada del trabajo).
- Arreglo aparte (pregunta 12): `reportes/service.py:620`, de `mora` a `en_gracia`.

**Migraciones:** `infra/db/migrations/090` a `093` (§7). No toco `01_schema.sql`.

**Web:** las pantallas de §4, `api/{facturacion,alertas,myGym,caja}.service.ts`,
`types/{facturacion,alertas}.types.ts`, `App.tsx` (rutas), `Sidebar.tsx` y la matriz de permisos (fila
`facturacion`).

**No toco:** `modules/portal_deportista`, `gym-desk-escritorio`, `plataforma/` ni `main`.

**Documentos:** `CONTRATOS-API.md` (sección nueva "Línea web dic-2026" y E.3/E.4), `MATRIZ_TRAZABILIDAD.md`,
`00_decisiones-consolidacion.md` (P-19) y `VISION-Y-FASES.md` §4.4. Los cambios de decisiones los anoto como
"decidido por Juan el 02-dic"; no los invento.

---

## 7. Migraciones (idempotentes, rango 090–099)

| Archivo | Contenido |
|---|---|
| `090_facturacion_config.sql` | `facturacion_config` con RLS, `sync_xid` y disparador de sincronización · fila `facturacion` en `permisos_rol` cerrada para recepcionista y entrenador |
| `091_facturas_electronicas.sql` | `facturas_electronicas` y `notas_credito_electronicas` con RLS, índices parciales de pendientes, disparadores de inmutabilidad, `REVOKE DELETE`, `sync_xid` en facturas y la función `gimnasios_con_documentos_dian_pendientes` (`SECURITY DEFINER`, solo ids, `GRANT EXECUTE` a `gymos_platform`) |
| `092_llave_pago.sql` | `tenant.llave_pago jsonb` con un CHECK de forma mínima (objeto con `metodo`, `tipo` y `valor`) |
| `093_alertas.sql` | `alertas_atendidas` con RLS · `tenant.dias_alerta_inactividad` y `tenant.dias_alerta_vencidas` con CHECK ≥ 1 y los valores que diga Juan |
| `094_impuestos_por_item.sql` | **Solo si** la respuesta a la pregunta 3 pide la tarifa por producto o plan: `productos.impuesto` y `planes.impuesto` (jsonb NULL = usa la del tipo) |

Cada una se prueba dos veces seguidas sobre `gymos_c4` (por la idempotencia) y una vez sobre una copia con datos.

---

## 8. Pruebas (pytest contra PostgreSQL real, base `gymos_c4`)

Factus se reemplaza en las pruebas con un transporte `httpx.MockTransport` que responde como el sandbox (201
aceptada, 201 con observaciones, 422, 500, timeout y duplicado). En el código del producto no hay datos inventados.
Además hay una prueba opcional marcada `factus_sandbox` contra el sandbox real, que se salta si no están las
variables `FACTUS_SANDBOX_*`.

| Archivo | Casos |
|---|---|
| `test_w1_facturacion_config.py` | Solo el Jefe edita · las credenciales nunca salen en GET ni en la auditoría · en la base el valor cifrado ≠ el texto · un valor copiado a otro gimnasio no descifra (AAD) · OCC 409 · `FACTURACION_INCOMPLETA` lista cada faltante · un medio sin código bloquea la activación · desde A, la configuración de B da 404 o 0 filas |
| `test_w2_factura_emision.py` | Venta y pago con `factura` crean la fila en la misma transacción · repetir con la misma clave no duplica · `transmitir` → `aceptada` con número, CUFE, QR y observaciones **guardados en la base** · 422 → `rechazada` con motivo · 500 o timeout → `pendiente` e intentos +1 · el cuerpo enviado lleva `numbering_range_id`, nunca `allowance_charges: []`, `payment_details` por cada medio del pago mixto, totales que cuadran con IVA incluido y `cash_rounding_amount` dentro de ±500 · descuento transmitido · sin deportista y sin consumidor final → 422 · una factura aceptada no admite UPDATE (disparador) ni DELETE |
| `test_w3_nota_credito.py` | Anular una venta facturada y aceptada crea la nota y la transmite · anular con la factura pendiente → `cancelada` y sin transmitir · la anulación pasa aunque Factus esté caído · mismo flujo para el pago de membresía |
| `test_w4_reintento.py` | El trabajo recorre los gimnasios con la función `SECURITY DEFINER` · respeta el máximo de 5 intentos · dos reintentos simultáneos → una sola llamada a Factus (reserva) · un duplicado por respuesta perdida recupera el documento · el trabajo sin gimnasio fijado no ve filas |
| `test_w5_facturar_despues.py` | Idempotencia · `YA_FACTURADO` · `COBRO_ANULADO` · plazo · permisos |
| `test_w6_sync_facturacion.py` | Un `venta` del push con factura la crea · `duplicada` devuelve el mismo `factura_id` · facturación inactiva → cobro registrado y `pendiente_revision` `FACTURA_NO_EMITIDA` · la descarga trae `facturacion` sin credenciales y `facturas` recientes · `GET /sync/facturas/{id}` de otro gimnasio da 404 |
| `test_w7_llave_pago.py` | Validación por tipo · el medio tiene que existir · OCC · auditoría · `caja:leer` ve la llave · `/pagos/llave-portal` con token de deportista · cruce de gimnasios · viaja en la fila `gimnasio` de la descarga |
| `test_w8_alertas.py` | Cada tipo con fechas al borde (check-in a las 19:30 de Bogotá, que es 00:30 UTC) · renovada o congelada no alerta · en gracia sí cuenta como inactivo · filtro por permisos (la recepcionista no ve DIAN) · resumen = conteo del listado · "atendida" se oculta y vuelve si cambia el vencimiento · `/sync/alertas` con token de estación trae `permiso_requerido` · cruce de gimnasios |
| `test_w9_reporte_inactivos.py` | Regresión del bug `mora` → `en_gracia` (si se aprueba la pregunta 12) |

Al final corro el `pytest` completo de `gym-jefe-api`, `npm run build` y pruebo en el navegador cada pantalla de §4
con el flujo principal y un error, contra el stack local (puerto 8010) y el sandbox de Factus.

---

## 9. Riesgos

| Riesgo | Qué pasa | Mitigación |
|---|---|---|
| **Habilitación DIAN** | El gimnasio tiene que ser facturador electrónico: RUT con la responsabilidad correspondiente, habilitación con Factus como proveedor tecnológico, set de pruebas y resolución de numeración con prefijo y vigencia. Sin eso no hay nada que transmitir | Lista de habilitación en la pantalla · ambiente `pruebas` primero · MVC acompaña el alta · no se activa sin "Probar conexión" correcto y los dos rangos |
| **Notas crédito** | Sin rango de notas crédito, una venta anulada deja la factura viva ante la DIAN (CaféPOS) | Rango de nota crédito obligatorio para activar · alerta crítica para notas pendientes o rechazadas · la anulación nunca se bloquea |
| **Contingencia** | Si Factus o la DIAN se caen, o el escritorio está sin red, la factura no sale en el momento | Queda `pendiente` con reintento automático y el recibo dice "en trámite". **No hay contingencia en papel (tipo 03/04) en esta entrega**: es una decisión legal y contable (pregunta 7) |
| **Doble factura** | Un timeout después de que Factus aceptó, o dos procesos a la vez | `reference_code` único · reserva por fila · consulta por `reference_code` al recibir un duplicado (endpoint por verificar en el sandbox) |
| **Rechazos por montos** | Factus recalcula los totales a partir de base + impuesto. Si los precios incluyen IVA, la base sale con decimales | La base se calcula a 2 decimales y la diferencia va en `cash_rounding_amount` (±500). Se prueba con precios reales de planes |
| **Código de medio equivocado** | Se informa a la DIAN un medio que no fue (CaféPOS: "42") | El mapeo es obligatorio y se cierra si falta. Nunca hay código genérico |
| **Datos del comprador** | Un correo inválido o un documento mal escrito → rechazo repetido | Validación antes de cobrar · máximo 5 intentos · "Corregir cliente" |
| **Llave de cifrado** | Si se pierde `FACTUS_ENCRYPTION_KEY`, no se pueden descifrar las credenciales | Va en el respaldo del VPS junto con `BIOMETRIC_ENCRYPTION_KEY`. Si se pierde, el Jefe vuelve a cargar las credenciales (no se pierde ninguna factura) |
| **Obligación del documento POS** | Si el gimnasio está obligado a emitir el documento equivalente POS electrónico en **todas** sus ventas, "factura solo si la piden" no basta | Pregunta 1, para el contador del primer gimnasio |
| **Datos personales** | Se envían documento y correo del socio a un tercero (Factus) | Pasa solo cuando se pide la factura, y Factus es el proveedor del propio gimnasio. Pregunta incluida en la 2 |
| **Cambio de alcance** | Los documentos decían "fuera de v1" | Se actualizan P-19 y §4.4 con la fecha de la decisión |

---

## 10. Preguntas para Juan (cada una con mi recomendación)

1. **¿Qué documento emite el gimnasio y cuándo?** *Recomiendo:* factura electrónica de venta (tipo 01) por Factus,
   con modo por gimnasio "cuando el cliente la pide" (por defecto) o "en toda venta". Que el contador del primer
   gimnasio confirme si además está obligado al documento equivalente POS electrónico; eso quedaría fuera de esta
   entrega.
2. **¿Quién contrata Factus y quién carga las credenciales?** *Recomiendo:* cada gimnasio tiene su propia cuenta
   Factus con su NIT (GymDesk solo integra) y el Jefe la carga en la web (solo escritura, con "Probar conexión"),
   acompañado por MVC en el alta. En CaféPOS lo cargaba el super-admin, pero aquí eso dependería del carril SA.
3. **Impuestos.** ¿Los precios de planes, pases y productos ya incluyen IVA? ¿Qué tarifa lleva cada uno?
   *Recomiendo:* precios finales con impuesto incluido, una tarifa por tipo de ítem configurable por gimnasio (con
   la opción "no responsable o excluido"), y que el contador la confirme. Una tarifa por producto queda para
   después (migración 094 solo si la piden).
4. **Cliente sin identificar.** ¿Se permite facturar a "consumidor final"? *Recomiendo:* sí, como opción del
   gimnasio, prellenada en ventas sin cliente. Si el cliente pide la factura a su nombre o al de una empresa (NIT),
   se piden sus datos.
5. **Facturar después.** ¿Se puede facturar un cobro ya hecho, y hasta cuándo? *Recomiendo:* sí, solo el mismo día
   (Bogotá), con el permiso `facturacion:crear`.
6. **Anulación.** *Recomiendo:* nota crédito total y automática (concepto 2) al anular un cobro facturado. Si la
   factura todavía no se aceptó, se cancela sin transmitir. La anulación nunca se bloquea por Factus.
7. **Escritorio sin red.** *Recomiendo:* se puede pedir la factura. Se emite al sincronizar y el recibo dice
   "factura en trámite". No hay contingencia en papel en esta entrega.
8. **Código DIAN de cada medio.** *Recomiendo:* que el Jefe mapee cada medio (efectivo 10, Nequi 47 transferencia,
   tarjeta 48/49), que el contador lo valide y que sea obligatorio para activar. Nunca un código genérico.
9. **Llave Nequi.** ¿Una sola llave, o también Daviplata o Bancolombia? ¿Con QR? ¿En la landing pública?
   *Recomiendo:* una llave asociada a un medio (Nequi ahora, el modelo admite otro después), QR opcional como imagen
   que sube el Jefe y **no** en la landing pública: solo en caja, recibo y portal con sesión.
10. **Alertas.** ¿Este catálogo (§3.4) y estos valores? *Recomiendo:* inactivo = 15 días sin ingreso (igual que el
    reporte), vencidas = hasta 30 días después de la gracia, resolución a 30 días o rango al 90 %, y "Marcar
    atendida" con nota, que vuelve si cambia el hecho. Los dos días quedan editables en Parámetros.
11. **Permiso `facturacion`.** *Recomiendo:* submódulo nuevo, cerrado para recepcionista y entrenador. Pedir la
    factura al cobrar solo exige `caja:crear`. Ver el listado, reintentar y facturar después exigen
    `facturacion`. La configuración es solo del Jefe.
12. **Bug del reporte de inactivos** (`mora` en vez de `en_gracia`: los socios en gracia nunca salen). *Recomiendo:*
    corregirlo en esta rama, en un commit aparte con su prueba.

---

## 11. Orden de trabajo y commits (cuando se apruebe)

Un commit por punto, en español, terminando con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sin push y
sin tocar `main`.

1. `feat(db): migraciones 090-093 de facturación, llave de pago y alertas`
2. `feat(facturacion): configuración y credenciales cifradas por gimnasio`
3. `feat(facturacion): emisión con Factus desde caja y membresías`
4. `feat(facturacion): notas crédito al anular y reintento automático`
5. `feat(sync): facturación y llave de pago en la descarga y el envío de la estación`
6. `feat(pagos): llave Nequi por gimnasio y endpoint para el portal`
7. `feat(alertas): alertas internas para la web y el escritorio`
8. `fix(reportes): los socios en gracia cuentan como inactivos` (si se aprueba la 12)
9. `feat(web): configuración de facturación y llave Nequi`
10. `feat(web): factura y llave en POS, cobro de membresía y recibo`
11. `feat(web): pantalla de facturas y alertas con campana`
12. `docs: contratos, matriz y decisiones de la línea web de diciembre`

Al terminar entrego el reporte con el formato de `AGENTS.md` §6, incluida la sección "Cómo probarlo".
