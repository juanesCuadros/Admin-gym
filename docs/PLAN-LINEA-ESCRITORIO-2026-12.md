# Plan · Línea escritorio · diciembre 2026

**Fecha:** 2-dic-2026 · **Rama:** `feat/escritorio-facturacion-3b2` (sale de `main` 8a09240) · **Decide:** Juan
**Estado:** aprobado por Juan el 2-dic con los cambios de abajo. En construcción (fase 2).

## Decisiones de Juan (2-dic) · mandan sobre el resto del documento

| # | Pregunta | Decisión |
|---|---|---|
| 1 | Facturación electrónica | Sí, pero **primero en la web** y el escritorio reutiliza lo de la web. Va al final. Decisión **E-45** (E-44 ya es el QR firmado de `feat/qr-firmado`) |
| 2 | Factura sin red | Se emite al reconectar y el recibo dice **"en trámite"** (pendiente de confirmar con el contador) |
| 3 | Cuándo se factura | **Solo cuando el cliente la pide**: se ingresan cédula y datos, igual que en resttodash |
| 4 | Anular desde la estación | **No.** Solo el admin, desde la web, anula. Se quitan del plan las anulaciones de la estación (§2.1 y los tipos `venta_anular` / `membresia_anular`) |
| 5 | Alcance de la anulación en la estación | Ya no aplica |
| 6 | "Ajustar" y bandeja | Tabla de §2.3 aprobada. La bandeja (aplicar, ajustar, anular con devolución) va **solo en la web**, con el backend de sync de esta línea |
| 7 | E-42 | Sí: lo cobrado tras un cierre forzado va al siguiente turno de la estación |
| 8 | Actualizaciones | Firmadas, publicadas en el VPS, solo se instalan sin turno abierto |
| 9 | Certificado de firma de código | No por ahora |
| 10 | Errores y respaldo | Errores al servidor sin datos personales; respaldo de la base local solo en el equipo |
| 11 | Alertas y llave | Las alertas internas (por vencer, vencidas, inactivos) **aparecen cada vez que se abre la app**. La llave de pago sale en **todos** los recibos y es una **lista** (Nequi, Daviplata, Bre-B) definida por la web |

El contrato de facturación, llave y alertas lo fija la línea web en `c4-web/docs/PLAN-LINEA-WEB-2026-12.md` §5
(migraciones 090–093, `facturacion` y `facturas` al final de `/sync/pull`, `factura?` en los payloads de cobro,
`GET /sync/alertas`, `GET/POST /sync/facturas/{id}`). La §3 de este documento queda reemplazada por ese contrato.

### Avance (rama `feat/escritorio-facturacion-3b2`)

| Punto | Estado |
|---|---|
| E-42 | Hecho: `fix(escritorio): lo cobrado tras un cierre forzado…` (retenida `ESPERA_SIGUIENTE_TURNO` hasta que la estación abra su siguiente turno) |
| Bandeja con dinero | Hecho (servidor, migración 100, panel de la web) + estado de la revisión en la estación (migración local 0011) |
| Cuadre mensual | Hecho: `GET /sync/reportes/resultado` y pestaña "Cuadre del mes" |
| Registro de errores | Hecho: archivo con rotación, `POST /sync/errores`, migración 101, "Copiar diagnóstico" |
| Respaldo local | Hecho: antes de migrar y diario, verificado, 7 + 3 |
| Actualización automática | Hecho en código; falta la llave de firma (la genera Juan, ver `scripts/publicar-version.ps1`) |
| Llave de pago (paso 9) | Hecho: lista de llaves, QR guardado, al cobrar y en todos los recibos (migración 0012) |
| Alertas (paso 10) | Hecho: al abrir la app, filtradas por permiso, sin red muestran las últimas (migración 0013) |
| Factura electrónica (paso 11, E-45) | Hecho en código con el contrato final de la web (§5.1), no el propuesto en §3 (migración 0014). **Falta probar contra el sandbox de Factus** y confirmar con el contador la factura sin red |
| ALCANCE (paso 12) | Hecho: E-44 a E-48 y §8 |

Base: `ALCANCE_APP_ESCRITORIO.md` (E-01 a E-43, fases y §5.1), `ESPECIFICACION_APP_ESCRITORIO.md`, `AGENTS.md`,
`00_decisiones-consolidacion.md` (P-11, P-13, P-19) y el código de `producto/gym-desk-escritorio` y de
`producto/gym-jefe-api/app/modules/sync` en `main` 8a09240.

> **El plan de la web (`docs/PLAN-LINEA-WEB-2026-12.md`) no existía cuando se escribió este documento** (revisado en
> `c4-web`, rama `feat/web-facturacion-alertas`, sin commits nuevos). Todo lo de la §3 es **propuesta de contrato, a
> acordar con web**. No se construye nada de facturación, Nequi ni alertas hasta que la web confirme el contrato.

---

## 0. Lo que encontré y cambia el plan

| # | Hallazgo | Consecuencia |
|---|---|---|
| H-1 | `ALCANCE §8` y `P-19` dejan la facturación electrónica **fuera de alcance** y `VISION-Y-FASES §4.4` la deja "solo si un cliente la pide". El encargo la pide ahora | Contradicción entre documentos: se necesita una decisión nueva (pregunta 1) antes de construirla |
| H-2 | El repositorio `juanesCuadros/Admin-gym` es **privado** y Juan no es su administrador | GitHub Releases no sirve para el actualizador sin meter un token en la app (inaceptable). Propongo otro origen (pregunta 8) |
| H-3 | La anulación de la web (`CajaService.anular_venta` y `anular_pago_membresia`) ya existe, con idempotencia (080), devolución por medio de pago y reverso en el turno abierto de la web | La anulación de la estación reutiliza esa lógica; no se escribe una regla nueva de anulación |
| H-4 | `platform.sync_revisiones` ya admite `aplicar`, `ajustar`, `anular` y `visto` (070 y 071), pero `revisiones.py` solo implementa `visto` | La bandeja con dinero se construye sobre la tabla existente; falta definir qué es "ajustar" (pregunta 6) |
| H-5 | E-42 (cobro sobre un turno cerrado a la fuerza va al siguiente turno abierto) está **"pendiente de construir"**; hoy el servidor lo deja en el turno cerrado y por revisar | Es dinero de la 3B; propongo cerrarlo aquí (pregunta 7) |
| H-6 | La web ya tiene `GET /reportes/membresias-por-vencer`, `GET /reportes/deportistas-inactivos` y `GET /gastos/resultado` (ingresos menos gastos), todos con JWT de staff | La estación usa `device_token`: necesita rutas propias en `/sync` que deleguen en esos servicios (mismo patrón de `/sync/clientes/{id}/mediciones` con `staff_id`) |
| H-7 | La clave de la base local está protegida con DPAPI (`clave.bin`): solo la abre la misma cuenta de Windows | Un respaldo local copiado a otro equipo no abre. Cambia qué significa "respaldo" (pregunta 10) |
| H-8 | Hoy los errores solo van a `eprintln!` (consola invisible en el `.exe`) | No hay ningún registro de errores en una estación instalada |
| H-9 | El recibo se imprime con `window.print()` (diálogo de Windows), sin ESC/POS ni cajón | E-08 sigue sin construir; queda en la lista de hardware (§7) |

---

## 1. Orden de trabajo

Primero lo que no depende de nadie (3B-2 y fase 6); al final lo que depende del contrato con la web.

| Paso | Qué | Depende de | Commit |
|---|---|---|---|
| 1 | Anulaciones desde la estación, con motivo, con y sin red | Nada | `feat(escritorio): anular ventas y cobros de membresía desde la estación` |
| 2 | E-42: cobro sobre turno cerrado a la fuerza va al siguiente turno abierto | Pregunta 7 | `fix(escritorio): lo cobrado tras un cierre forzado va al siguiente turno` |
| 3 | Bandeja "Por revisar" con dinero (aplicar, ajustar, anular con devolución) + estado de la revisión en la estación | Pregunta 6 | `feat(escritorio): bandeja por revisar con dinero y estado en la estación` |
| 4 | Cuadre mensual en la estación (con red) | Nada | `feat(escritorio): cuadre mensual en la estación` |
| 5 | Prueba de aceptación 3B completa (`pruebas/prueba_3b.py`) | 1–4 | `test(escritorio): día sin red con anulaciones y revisiones` |
| 6 | Registro de errores (archivo local + subida al servidor) | Pregunta 10 | `feat(escritorio): registro de errores de la estación` |
| 7 | Respaldo de la base local (diario y antes de cada actualización) | Pregunta 10 | `feat(escritorio): respaldo automático de la base local` |
| 8 | Actualización automática firmada | Preguntas 8 y 9 | `feat(escritorio): actualización automática` |
| 9 | Llave Nequi al cobrar y en el recibo | Contrato web §3.2 | `feat(escritorio): llave Nequi al cobrar y en el recibo` |
| 10 | Alertas internas en Inicio | Contrato web §3.3 | `feat(escritorio): alertas de membresías y socios inactivos` |
| 11 | Facturación electrónica de ventas y membresías | Contrato web §3.1 y preguntas 1–3 | `feat(escritorio): factura electrónica de ventas y membresías` |
| 12 | ALCANCE actualizado (E-44 en adelante, fase 6 con criterio) y README | Respuestas de Juan | `docs(escritorio): decisiones de diciembre en el alcance` |

Cada commit compila solo y pasa `cargo test`, `npm run build`, `npm test` y el pytest de `sync`.

---

## 2. Diseño de cada punto

### 2.1 Anulaciones desde la estación (3B-2, E-36)

**Regla (ya existe, no se inventa):** GW-RF-12 y GW-RF-16: exige permiso (`caja.eliminar`) y motivo; la anulación es
total; reintegra stock; no se anula dos veces; el reverso va al **turno abierto actual** aunque el cobro sea de un turno
cerrado (P-11); un pago mixto devuelve a cada medio lo que se pagó con él; el vencimiento se **recalcula desde el
historial** (resolución 1 de `00_decisiones`). E-36: **la estación solo anula lo que ella registró.**

**En la estación (con o sin red):**

| Qué | Cómo |
|---|---|
| Dónde | Caja → Movimientos: botón "Anular" en cada venta o cobro de membresía registrado por esta estación y no anulado |
| Validación local | Turno abierto en la estación; permiso `caja.eliminar` descargado (el Jefe siempre); motivo de 4 a 255 letras; que no esté anulado ya |
| Efecto local inmediato (misma transacción que la cola) | Fila en `caja_anulaciones` con el id de su operación; devolución por medio en `caja_anulacion_medios`; stock local +N por producto; pase de día local `anulada = 1`; membresía: si es una renovación y es el último cambio local, vuelve a `fecha_vencimiento_anterior`; si es una venta, la membresía local queda cancelada |
| Turno | El efectivo esperado del turno abierto **resta la devolución en efectivo** (igual que `_calcular_acumulados_turno`, que ya cuenta `devoluciones_efectivo`) |
| Cola | Tipos nuevos `venta_anular` y `membresia_anular`, con `depende_de` = la operación del cobro (si aún no subió, se retiene, E-23) |
| Descarga | La descarga no deshace la anulación local mientras la operación no haya subido (mismo mecanismo de `descarga.rs` para las membresías) |
| Recibo | Comprobante de anulación imprimible (motivo, medios devueltos) |

**En el servidor (`modules/sync/anulaciones.py`, nuevo):** valida que el cobro sea de esta estación (venta o pago ligado
a un turno con `estacion_id` = la estación) y que el turno de la devolución sea de la estación; reutiliza el núcleo de
`CajaService.anular_venta` / `anular_pago_membresia` (se extrae a una función interna que recibe el turno de la
devolución; la web sigue usando el suyo). Conflictos que **no rechazan** (E-16) y quedan por revisar:

| Código | Cuándo | Qué se registra |
|---|---|---|
| `ANULACION_YA_HECHA` | La web ya había anulado ese cobro | **Propuesta (pregunta 4):** la devolución de la estación se registra igual (el dinero ya salió del cajón) y queda por revisar: hay doble devolución |
| `TURNO_CERRADO_EN_SERVIDOR` | El turno de la estación fue cerrado a la fuerza | Igual que hoy, o al siguiente turno si se aprueba E-42 |
| `STAFF_SIN_PERMISO` / `STAFF_DESACTIVADO` | Quien anuló perdió el permiso o fue desactivado mientras no había red | Se registra igual y se marca (mismo patrón de `_permiso_caja`) |

Para que la estación sepa si la **web** anuló uno de sus cobros: la descarga agrega `cobros_estacion` (ventas y pagos
de turnos de esta estación, últimos 40 días, con `anulado`) para marcarlos anulados en Movimientos.

### 2.2 E-42 · Cobro sobre turno cerrado a la fuerza

Si la pregunta 7 se aprueba: en `sync/caja.py` y `sync/membresias.py`, cuando el turno de la estación está cerrado a la
fuerza, el cobro se registra en el **siguiente turno abierto de esa estación** (el que la estación abra después); si no
hay ninguno todavía, la operación queda `retenida` hasta que llegue su `turno_abrir`. Siempre queda por revisar
(`TURNO_CERRADO_EN_SERVIDOR`). El turno cerrado no se toca (P-11).

### 2.3 Bandeja "Por revisar" con dinero (E-31, E-34, §5.1)

E-31 la pone en la web (Configuración → Estaciones, solo el Jefe). Se completa allí; la estación **muestra** el estado.

**Servidor (`modules/sync/revisiones.py`):** `POST /sync/revisiones/{id}/revisar` acepta `resolucion` =
`visto | aplicar | ajustar | anular`, con nota obligatoria, una sola vez, auditoría, `FOR UPDATE`, y
`X-Idempotency-Key`. `resoluciones_posibles` se calcula por motivo con esta tabla (**propuesta, pregunta 6**):

| Motivo | aplicar (queda como lo registró la estación) | ajustar | anular con devolución |
|---|---|---|---|
| `PRECIO_DISTINTO`, `DESCUENTO_FUERA_DE_REGLA` | Sí | No (no existe devolución parcial: GW-RF-12 es total) | Sí |
| `STOCK_NEGATIVO`, `PRODUCTO_INACTIVO` | Sí | No (el stock se corrige en Inventario con su movimiento) | Sí |
| `DEPORTISTA_DESACTIVADO`, `DEPORTISTA_DESCONOCIDO` | Sí | No | Sí |
| `FECHA_RENOVACION_DISTINTA` | Sí (queda la del servidor, que ya manda por E-36) | Sí: elegir la fecha de la estación; se guarda como ajuste de vencimiento auditado | Sí |
| `MEMBRESIA_YA_EXISTIA`, `MEMBRESIA_CANCELADA`, `PLAN_INACTIVO` | Sí (el pago queda, la vigencia no cambia) | Sí: pasar los días pagados a la membresía vigente del cliente | Sí |
| `TURNO_SIMULTANEO`, `TURNO_CERRADO_EN_SERVIDOR`, `RESUMEN_NO_COINCIDE` | Sí | No | No (es un turno, no un cobro) |
| `ANULACION_YA_HECHA` | Sí (se acepta la doble devolución como pérdida) | No | No |
| Sin dinero (ingresos, staff, huellas) | — | — | Solo `visto`, como hoy |

"Anular con devolución" llama a la anulación de la web: reverso en el **turno abierto de la web** del Jefe (P-11, E-33:
la web no toca el turno de la estación). Sin turno web abierto responde `NO_HAY_TURNO_ABIERTO`, igual que hoy.

**Web (`gym-jefe-web`, solo `RevisionesEstacionesPanel.tsx`, `revisiones.service.ts` y sus tipos):** botones según
`resoluciones_posibles`, `ConfirmDialog` con nota obligatoria, y para "ajustar" el formulario del ajuste. Toco solo
esos archivos; si la web también los necesita, se coordina antes (riesgo R-6).

**Estación:** la descarga agrega `revisiones` (las de esta estación, con `sync_xid` en `sync_revisiones`). En
Pendientes, cada operación por revisar muestra "Revisado por X: aplicado / ajustado / anulado, con la nota", y si se
anuló, Movimientos lo marca. El Jefe no resuelve desde la estación (pregunta 6).

### 2.4 Cuadre mensual (E-35)

Exige conexión. Ruta nueva `GET /sync/reportes/resultado?desde&hasta&staff_id` que valida en el servidor que la persona
esté activa y tenga `gastos.leer` (fail-closed) y delega en `GastosService.reporte_resultado` (el mismo número que ve
la web). En la estación: Caja → "Cuadre del mes" con selector de mes, ingresos por fuente y medio, gastos y resultado.
Sin red: mensaje "Necesita conexión" y, debajo, el resumen local de los turnos de **esta** estación en ese mes
(marcado como "solo esta estación").

### 2.5 Registro de errores (fase 6)

| Pieza | Diseño |
|---|---|
| Archivo local | `%APPDATA%\com.gymdeskcolombia.escritorio\registros\gymdesk.log`, rotación 5 archivos × 1 MB, con `tauri-plugin-log` |
| Qué entra | Errores de Rust (`ErrorApp` con código), pánicos (gancho `std::panic::set_hook`), errores de React (`ErrorBoundary` + `window.onerror` → comando `registrar_error`), fallos de red con su código |
| Qué **no** entra (Ley 1581) | Nombres, documentos, salud, fotos, huellas, tokens, PIN. Filtro de claves igual a `_CLAVES_PROHIBIDAS` de `push.py` y prueba que lo verifica |
| Subida | Tabla local `errores_por_subir` (tope 500, los más viejos se descartan: no es dinero) → `POST /sync/errores` en lotes de 50 → `platform.estacion_errores` (versión, código, mensaje, conteo, primera y última vez). El Jefe los ve en Estaciones; MVC en una consulta |
| Soporte | Botón "Copiar diagnóstico" en Configuración (versión, estado de la cola, últimos 200 renglones del registro) |

### 2.6 Respaldo de la base local (fase 6)

- **Cuándo:** al abrir la app si el último tiene más de 24 h, y **siempre antes de aplicar migraciones locales** (es
  decir, después de cada actualización).
- **Cómo:** `VACUUM INTO` sobre la conexión SQLCipher (queda cifrado con la misma clave) a
  `respaldos\gymdesk-AAAAMMDD-HHMM.db`; luego se abre y se verifica (`PRAGMA integrity_check` y conteo de la cola).
  Conserva 7 diarios y los 3 últimos de antes de actualizar.
- **Restaurar:** solo el Jefe, con la app reiniciando en modo restauración. Lo restaurado reenvía su cola: lo que el
  servidor ya tenía vuelve como `duplicada` (idempotencia), nada se cobra dos veces.
- **Límite (H-7):** el respaldo solo abre en el mismo equipo y la misma cuenta de Windows. El respaldo real de los datos
  es el servidor; el local protege contra una base dañada o una actualización fallida (pregunta 10).

### 2.7 Actualización automática (fase 6)

| Pieza | Propuesta |
|---|---|
| Mecanismo | `tauri-plugin-updater` (+ `tauri-plugin-process`), firma propia del actualizador (llave minisign generada por Juan; la privada **nunca** en el repo) |
| Origen (pregunta 8) | `https://gymdeskcolombia.com/descargas/gymdesk/latest.json` y el instalador firmado, servidos por el nginx del VPS (hoy ya se sirve `GymDesk-setup.exe` desde `gym-jefe-web/public/descargas`). Alternativa: un repo **público** solo de publicaciones en GitHub |
| Cuándo se instala | Busca al abrir y cada 6 h. Si hay versión nueva, aviso en la franja superior. **Nunca** se instala con un turno de caja abierto ni con operaciones en `enviando`; se instala al pulsar "Actualizar ahora" o al cerrar la app. NSIS en modo pasivo, `currentUser` (sin administrador) |
| Antes de instalar | Respaldo (2.6) y envío de la cola si hay red |
| Versión | `tauri.conf.json` y `Cargo.toml` con la misma versión semántica; la estación ya manda `X-GymDesk-Version` en `/sync/pull` |
| Versión mínima | El servidor puede responder `VERSION_NO_SOPORTADA` en `/sync/pull` (variable de entorno `GYMDESK_VERSION_MINIMA`, sin migración). **`/sync/push` nunca la rechaza** (E-16, igual que E-18) |
| Publicar | Script `scripts/publicar-version.ps1`: compila, firma, genera `latest.json` y deja los archivos listos para copiar al VPS; lo corre Juan |

### 2.8 Llave Nequi (contrato §3.2)

Se descarga con el gimnasio (funciona sin red). En el panel de pago, al elegir el medio marcado como Nequi, se muestra
la llave grande, el titular y, si la web lo guarda, el QR (guardado en la base local para verlo sin red). En el recibo,
una línea "Nequi: <llave>" (pregunta 11).

### 2.9 Alertas internas (contrato §3.3)

| Alerta | Sin red | Con red |
|---|---|---|
| Membresías por vencer y vencidas (en gracia y vencidas) | Se calculan en la estación con la regla de acceso que ya está en Rust (`acceso/regla.rs`) y `dias_umbral_por_vencer` / `dias_gracia_mora` descargados | Igual; la prueba compara los conteos con `/reportes/membresias-por-vencer` |
| Socios inactivos | Último resultado guardado, con "actualizado hace X" | Se leen del servidor (necesita los ingresos de todas las estaciones y de la web) |
| Marcar atendida | No | Sí, si el contrato de la web lo trae |

Se muestran en Inicio como tarjetas con conteo y lista (nombre, plan, días), y en la ficha del cliente. Quién las ve:
el permiso que fije la web.

### 2.10 Facturación electrónica DIAN vía Factus (contrato §3.1)

**Principio:** la estación **nunca** habla con Factus ni guarda sus credenciales. El servidor emite; la estación pide,
guarda el estado y lo imprime.

| Momento | Con red | Sin red |
|---|---|---|
| Al cobrar | Si el gimnasio factura (config descargada), el panel de pago pide el adquirente: consumidor final, el cliente de la venta, u otro (tipo y número de documento, nombre o razón social, correo). Se guarda en la misma transacción que el cobro y se encola `factura_solicitar` con `depende_de` = el cobro | Igual: se encola y queda `pendiente_emision` |
| Recibo | Si el servidor responde en ese mismo ciclo: número, CUFE y QR | "Comprobante de pago. Su factura electrónica se emitirá al reconectar y llegará a su correo" (texto exacto según pregunta 2) |
| Al reconectar | La cola sube el cobro y luego la solicitud; el servidor emite con `reference_code` = id de la solicitud (idempotente: un reintento nunca crea dos facturas). La descarga trae el número, CUFE y QR; "Reimprimir" en Movimientos ya los muestra |
| Factus caído o rechazo DIAN | La solicitud queda en el servidor como `pendiente` o `rechazada` con su motivo, visible en la estación; el cobro **no** se afecta (E-16). Quién reintenta lo define la web (sin procesos en segundo plano, E-15) |
| Anulación de un cobro facturado | La anulación sigue igual; el servidor genera la nota crédito según lo defina la web. La estación muestra su número cuando baja |

Datos que la estación ya guarda y bastan para facturar (VISION §4.4): cliente, ítems con precio de lista y cobrado,
descuento, medio de pago por monto. Lo que falta del cliente (correo, dirección) lo tiene el servidor; la estación solo
manda `deportista_id` o lo escrito en el mostrador.

---

## 3. Contrato que necesito de la web (a acordar con web)

Todo por el canal de la estación (`device_token`), en `modules/sync`. La lógica de facturar, la llave y las alertas es
de la web; yo solo agrego el transporte en `/sync` si la web prefiere que lo haga yo (rango 100–109).

### 3.1 Facturación

| Pieza | Propuesta |
|---|---|
| Configuración (descarga, en `gimnasio`) | `facturacion: {activa: bool, modo: "todas" \| "a_solicitud", permite_consumidor_final: bool}` |
| Operación de `/sync/push` | `factura_solicitar` · payload `{cobro_tipo: "venta" \| "pago_membresia", cobro_id: uuid, adquirente: {tipo: "consumidor_final"} \| {tipo: "deportista", deportista_id} \| {tipo: "otro", tipo_documento, documento, dv?, razon_social?, nombres?, correo, telefono?}}` · `depende_de: [cobro_id]` |
| Respuesta | `aplicada` con `{factura_id, estado: "pendiente" \| "emitida" \| "rechazada", numero?, cufe?, qr_url?, url_publica?, error?}`. Conflictos (correo inválido, documento inválido) → `pendiente_revision`, nunca `invalida` |
| Descarga | Tabla `facturas` (las de cobros de esta estación): `id, cobro_tipo, cobro_id, estado, numero, cufe, qr_url, url_publica, error, nota_credito_numero`. Necesita `sync_xid` y el disparador de la 070 |
| Idempotencia | `reference_code` de Factus = `factura_id` = id de la operación de la estación |
| Por decidir con la web | Quién y cuándo reintenta la emisión sin jobs; contingencia DIAN (pregunta 2); nota crédito al anular |

### 3.2 Llave Nequi

En la descarga de `gimnasio`: `nequi: {metodo: "Nequi", llave: "...", titular: "...", qr_png_base64?: "..."} \| null`,
donde `metodo` es el nombre exacto del medio en `metodos_pago` (son texto libre).

### 3.3 Alertas

| Pieza | Propuesta |
|---|---|
| Configuración (descarga) | `alertas: {dias_inactivo: int, permiso: "<submodulo>"}` |
| Lectura con red | `GET /sync/alertas?staff_id=` → `{generadas_en, por_vencer: [...], vencidas: [...], inactivos: [{deportista_id, nombre, ultimo_ingreso, dias}]}` |
| Marcar atendida (si existe en la web) | `POST /sync/alertas/{id}/atender` con `staff_id` y nota opcional |

---

## 4. Migraciones

### 4.1 Servidor (rango 100–109; nada en `portal_deportista`)

| Archivo | Qué hace |
|---|---|
| `100_escritorio_anulaciones.sql` | `devoluciones.operacion_id uuid` (traza la devolución hasta la operación de la estación, como E-38) con índice; `sync_xid` + disparadores de la 070 en `ventas` y `pagos_membresia` si la descarga `cobros_estacion` lo necesita |
| `101_escritorio_revisiones_dinero.sql` | `sync_revisiones`: `ajuste jsonb`, `movimiento_resultante jsonb` (ids de devolución o de pago), `idempotency_key` única por gimnasio; `sync_xid` + disparador para que baje a la estación |
| `102_escritorio_errores.sql` | `platform.estacion_errores` con `gimnasio_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` y política `tenant_isolation` |
| `103_escritorio_facturas_sync.sql` | Solo si la web no lo trae: `sync_xid` + disparador en su tabla de facturas (se acuerda; la tabla es de la web) |
| 104–109 | Reservados |

Todas idempotentes (`IF NOT EXISTS`, `DROP ... IF EXISTS`). Ojo con producción: `schema_migrations` aún no existe y
`main` tiene dos 041 y dos 042; las mías no chocan con eso pero se aplican a mano o con `migrar.sh` por nombre.

### 4.2 Locales (SQLite, siguen en 0011; los publicados no se editan)

| Archivo | Qué hace |
|---|---|
| `0011_anulaciones.sql` | `caja_anulaciones` (id = operación, tipo, cobro_id, turno_id, motivo, staff, hora, fecha de negocio) y `caja_anulacion_medios`, con disparadores sin borrar ni editar; `cobros_anulados_servidor` para lo que anuló la web |
| `0012_revisiones.sql` | `revisiones` (lo que baja: operación, motivo, estado, resolución, quién, nota) |
| `0013_errores.sql` | `errores_por_subir` (con tope; es la única tabla de la que se borra, y no tiene dinero) |
| `0014_nequi_alertas.sql` | Columnas de Nequi y alertas en `gimnasio`; `alertas_cache`; `UPDATE sync_estado SET cursor = NULL` |
| `0015_facturas.sql` | `facturas` (solicitud local: cobro, adquirente, estado, número, CUFE, QR) y columna de configuración en `gimnasio`; cursor a NULL |

Las tablas nuevas de la descarga se agregan **al final** de `_TABLAS` en `pull.py` (el cursor guarda la posición).

---

## 5. Pruebas y criterio de terminado

### 5.1 3B parte 2 (propuesta de criterio, al estilo de la 3A)

**Terminado cuando** `pruebas/prueba_3b.py`, contra la API y PostgreSQL reales y con reloj simulado:

1. Simula un día **sin red**: turno, 10 ventas (efectivo, otro y mixto), 4 renovaciones y 2 ventas de membresía,
   3 anulaciones (una venta mixta, una renovación y una venta de un turno **ya cerrado** de la estación, cuyo reverso
   cae en el turno abierto), 2 egresos y cierre.
2. Reconecta y exige: resumen del turno del servidor = estación **peso por peso y por medio de pago**; conteos iguales
   de ventas, anuladas, devoluciones, pagos de membresía y egresos; stock igual; vencimientos de las membresías
   tocadas iguales; cero duplicados al reenviar todo el lote dos veces.
3. Provoca 3 conflictos: la web anula antes una venta que la estación también anula (`ANULACION_YA_HECHA`), una
   renovación con fecha distinta y una venta con precio distinto. Los tres terminan por revisar **sin perder un peso**;
   el Jefe los resuelve con aplicar, ajustar y anular, y la estación muestra cada resolución tras la descarga.
4. Cuadre mensual de la estación = `GET /gastos/resultado` de la web para el mismo mes.

Además: `cargo test` (anulaciones locales, totales del turno con devoluciones, descarga que no deshace una anulación sin
subir, permiso y motivo), pytest completo de `gym-jefe-api` (un test por cada fila de la tabla de 2.3 y por cada
código de conflicto), `npm run build` de las dos apps y la ventana real con capturas solo de la ventana de GymDesk.

### 5.2 Fase 6 (propuesta de criterio)

| Pieza | Terminado cuando |
|---|---|
| Errores | Un pánico provocado y un error de React quedan en el archivo y suben al servidor; una prueba busca nombres, documentos y tokens en el registro y no encuentra ninguno; sin red se acumulan y suben al reconectar |
| Respaldo | `cargo test`: el respaldo abre con la clave, pasa `integrity_check` y tiene los mismos conteos (cola incluida); una restauración seguida de sincronización deja el servidor sin duplicados |
| Actualización | En una máquina de prueba: versión N con turno abierto y 20 operaciones sin subir → no se instala; se cierra el turno → se actualiza a N+1, la base migra, la cola sigue y sube completa, conteos iguales. Un `latest.json` con firma mala se rechaza. Una actualización a mitad (equipo apagado) no daña la base: se recupera con el respaldo previo |
| Entrega | **Una noche real sin red** en la estación instalada del gimnasio y, al reconectar, conteos iguales (requisito del ALCANCE §3) + manual de instalación |

### 5.3 Nequi, alertas y facturación

| Pieza | Terminado cuando |
|---|---|
| Nequi | La llave se ve al cobrar y sale en el recibo **sin red**; cambiarla en la web la cambia en la estación en la siguiente descarga |
| Alertas | Sin red, los conteos de por vencer y vencidas de la estación = los del servidor para 40 clientes en cada situación (patrón de `prueba_acceso.py`) |
| Facturación | Contra el **sandbox de Factus** (sin simulaciones, regla de `AGENTS.md`): 10 cobros sin red con factura solicitada → al reconectar, 10 facturas emitidas, ninguna duplicada aunque el lote se reenvíe; un rechazo provocado queda visible y el cobro intacto; la reimpresión muestra número, CUFE y QR |

---

## 6. Riesgos

| # | Riesgo | Mitigación |
|---|---|---|
| R-1 | Facturar sin red puede no cumplir la norma DIAN si la emisión diferida no es aceptable | Pregunta 2; validar con el contador del gimnasio y con Factus **antes** de construir el punto 11 |
| R-2 | Doble devolución si la web y la estación anulan lo mismo sin red | Se registra y queda por revisar (`ANULACION_YA_HECHA`); la descarga de `cobros_estacion` reduce la ventana |
| R-3 | La anulación local de una renovación no coincide con el recálculo del servidor (otros pagos de la web en medio) | Manda el servidor; la descarga corrige la membresía local cuando la anulación sube; prueba dedicada |
| R-4 | Una actualización rompe una estación sin red y sin soporte en sitio | Respaldo previo obligatorio, nunca con turno abierto, versión mínima solo en `/pull`, publicación manual por Juan |
| R-5 | La llave privada del actualizador se pierde o se filtra | Fuera del repo, copia cifrada con age (como los respaldos del VPS); si se pierde, hay que reinstalar a mano cada estación |
| R-6 | Choque de archivos con el agente web en `gym-jefe-web` (panel de revisiones) y en `caja/service.py` (extraer el núcleo de anular) | Toco solo los archivos listados; cambios a `caja/service.py` en un commit aparte y avisados en el reporte |
| R-7 | El plan de la web no existe aún: el contrato de §3 puede cambiar | Los puntos 9–11 van al final; los 1–8 no dependen de la web |
| R-8 | SmartScreen bloquea el instalador sin certificado de firma de código | Pregunta 9 |
| R-9 | `VACUUM INTO` con SQLCipher no conserva el cifrado como se espera | Se verifica en `cargo test` antes de construir el resto; alternativa: API de respaldo de SQLite con la misma clave |
| R-10 | Producción sin `schema_migrations` y con números duplicados | Mis migraciones son idempotentes y se listan con su orden para aplicarlas a mano |

---

## 7. Bloqueado por hardware (no se trabaja ahora)

| Pieza | Decisión | Estado | Qué falta |
|---|---|---|---|
| Huella real | E-43 / E-10 | Pieza `digitalpersona` escrita pero **sin probar**; el lector U.are.U 4000B de desarrollo no ha llegado; acceso al SDK de HID sin confirmar | El aparato, el SDK de HID y probar captura, registro y comparación 1:N; después, bajar las plantillas a otras estaciones (pendiente de E-43) y migrar las huellas del programa actual |
| Puerta / torniquete por relé USB o puerto serial | E-07 | Solo existen relé Wi-Fi Shelly y "dirección web" | El aparato del gimnasio (hoy no se ve torniquete) y probar el pulso con él |
| Relé Shelly / URL | E-07 | Construido | Prueba con el aparato real |
| Impresora térmica ESC/POS directa (58/80 mm) y cajón | E-08 | Hoy se imprime con el diálogo de Windows | La impresora del gimnasio |
| Lector de código de barras / QR | E-09 | Funciona como teclado | Nada: no está bloqueado |
| Noche real sin red | ALCANCE §3 | Pendiente | Estación instalada en el gimnasio |

---

## 8. Preguntas para Juan (cada una con mi recomendación)

| # | Pregunta | Recomiendo |
|---|---|---|
| 1 | El ALCANCE (§8) y P-19 dejan la facturación electrónica fuera. ¿La agrego como decisión nueva (E-44: "la estación pide la factura; la emite siempre el servidor vía Factus")? | Sí |
| 2 | Factura de un cobro hecho **sin red**: ¿emisión diferida al reconectar (con comprobante provisional) o contingencia formal DIAN (talonario o rango de contingencia y transmisión posterior)? | Emisión diferida, **validada antes con el contador y con Factus**. Si exigen contingencia formal, entra como entrega aparte |
| 3 | ¿El gimnasio factura todas las ventas (consumidor final por defecto) o solo cuando el cliente la pide? | Que sea configuración del gimnasio en la web y la estación la obedezca |
| 4 | Si la web y la estación anulan el mismo cobro mientras no había red, ¿se registra la devolución de la estación y queda por revisar? | Sí (`ANULACION_YA_HECHA`): el dinero ya salió del cajón y no se puede perder (E-16) |
| 5 | ¿La estación puede anular cualquier cobro que ella registró (también de turnos cerrados), con el reverso en su turno abierto? | Sí, es lo que dicen GW-RF-12 CA2 y E-36 |
| 6 | ¿Apruebas la tabla de 2.3 (qué significa "ajustar" por motivo) y que la bandeja siga solo en la web, con la estación mostrando el estado? | Sí a las dos |
| 7 | ¿Construyo E-42 en esta entrega (lo cobrado tras un cierre forzado va al siguiente turno abierto de la estación)? | Sí |
| 8 | Actualizaciones: el repo es privado. ¿Las publico en el VPS (`gymdeskcolombia.com/descargas/gymdesk/`) con firma propia, instalando solo sin turno abierto? | Sí, VPS; la llave privada solo en tu equipo con copia cifrada |
| 9 | ¿Compramos certificado de firma de código para Windows (evita el aviso de SmartScreen; tiene costo anual)? | No por ahora; antes del segundo cliente |
| 10 | Errores y respaldo: ¿suben los errores al servidor (sin datos personales) y el respaldo queda solo en el equipo (diario y antes de actualizar, sin copia a USB)? | Sí a los dos; el respaldo real es el servidor |
| 11 | Nequi y alertas: ¿la llave sale en **todos** los recibos o solo cuando se paga con Nequi? ¿Recepción ve las alertas? | En todos los recibos; las alertas, con el permiso que defina la web |
