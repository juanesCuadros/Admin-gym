# Plan de la línea móvil · App del socio (diciembre 2026)

**Estado:** propuesta, fase 1 (solo plan). Nada de código, commits ni push hasta que Juan apruebe.
**Rama:** `feat/movil-socio` (worktree `c4-movil`), sale de `origin/app-movil` (44ee07d, de Juan Esteban).
**Dueño:** agente de la línea móvil. Es dueño de `modules/portal_deportista`, de lo que necesite el QR en el portal y de `producto/gym-movil`. Sus migraciones van en el rango 110–119.
**Fecha:** 2-dic-2026.

---

## 1. Estado de la app hoy

### 1.1 Lo que hay en `origin/app-movil`

Son 2 commits del 26-nov sobre `main` 8a09240, con 46 archivos y unas 13.500 líneas (7.576 son el `package-lock.json`).

| Pieza | Qué hay |
|---|---|
| App | Expo 58, React Native 0.88.1, React 19.3, axios, AsyncStorage, react-native-svg, expo-image-picker y expo-image-manipulator |
| Navegación | Una máquina de estados a mano en `App.tsx` (`flowState` + `activeTab`). No usa Expo Router, aunque su `AGENTS.md` lo exige |
| Pantallas | PreLogin (correo), PIN, SetPassword, Onboarding personal, Onboarding medidas, Login, Home, Measurements (gráficas SVG), Attendance (calendario), ServiceNotAvailable y el modal de editar perfil con foto |
| Barra inferior | Inicio, Rutinas, Mediciones, Clases y Asistencias. **Rutinas y Clases se ven iguales a las activas, pero no hacen nada** |
| Tema | Colores y logo del gimnasio desde `/tenant/config/theme` (white-label) |
| URL del API | `EXPO_PUBLIC_API_URL`, o la deduce del túnel de Expo, de la LAN o del emulador. `metro.config.js` hace de proxy de `/api/v1` hacia `127.0.0.1:8000`, solo en desarrollo |
| Sesión | Token del portal (12 h, sin refresh) en **AsyncStorage**, sin cifrar. Al abrir la app, **cualquier error** al pedir el perfil, incluido no tener señal, borra la sesión |
| Publicación | `app.json` no define `android.package` ni `ios.bundleIdentifier`. Nombre `gym-movil`. No hay `eas.json` |
| Pruebas | Ninguna, ni en la app ni en el API |
| Otros | `LICENSE` es la MIT de la plantilla de Expo (copyright de Expo), no la del proyecto. `.claude/settings.json` quedó versionado |

**No verificado:** no hay `node_modules` en el worktree, así que no corrí `tsc` ni `expo lint`. Es el primer paso de la implementación.

### 1.2 Qué de lo que pidió Juan ya da el API

| Lo que pidió | ¿Lo da el API? | Dónde |
|---|---|---|
| Mi membresía (plan, vencimiento, estado) | **Sí** | `GET /portal/perfil` → `membresia_actual` (plan, inicio, vencimiento, días restantes, estado, congelada, precio) y `estado_general` |
| Pagos | **Sí** | `GET /portal/finanzas`: pagos de membresía y compras de tienda con totales. La web lo usa y **la app todavía no** |
| Asistencias | **Sí** | `GET /portal/asistencias` (últimas 150) |
| Medidas | **Sí** | `GET` y `POST /portal/mediciones` |
| Mi rutina asignada | **No** | Las tablas existen (`rutinas_asignadas`, `rutina_asignada_items`, `ejercicios` con GIF en `archivo_url`) y el personal las asigna desde la web (`RutinasAsignadasPage`). Solo hay rutas de staff; falta `GET /portal/rutina` |
| QR de entrada (E-44) | **Sí, pero no en `main`** | `GET /portal/credencial` → `{codigo, svg, serie, vence}`. Está en `feat/qr-firmado` (ver §1.3) |
| Llave Nequi del gimnasio | **No** | `tenant.metodos_pago` es solo una lista de nombres (`["efectivo","nequi"]`), sin la llave. Lo define el agente web (§5.4) |
| Alertas del socio en la app | **No** | No hay ruta. Los datos para calcularlas ya existen (estado, `dias_umbral_por_vencer`, `dias_gracia_mora`). `avisos_vencimiento` es otra cosa: guarda los avisos que el personal da a mano |

### 1.3 Corrección sobre `feat/qr-firmado`

El encargo dice que esa rama es solo documentación. **No es así.** Trae 4 commits que no están en `main` y que ya están en `origin`:

- 4d58205: API. Migración `082_credencial_qr.sql`, `GET /portal/credencial`, `/sync/pull` con llaves públicas y `/sync/push` con método `qr`. Trae 14 pruebas.
- 8eec7e3: portal web. Tarjeta "Tu QR de entrada", que guarda el último QR para mostrarlo sin señal.
- 1014408: escritorio. Verifica la firma Ed25519 sin red, con la migración local 0011.
- 330e720: documentación. E-44 y los contratos E.3 y E.6.

Probé la unión con `git merge-tree`: une con `feat/movil-socio` **sin conflictos**. La app depende de esa rama para el QR.

---

## 2. Revisión del trabajo de Juan Esteban

Severidad: **A** = bloquea la salida a producción, **M** = arreglar antes de publicar la app, **B** = limpieza.
No reescribo nada sin aprobación (§8, pregunta 11).

### 2.1 ¿`modules/tenant` respeta RLS?

**Sí respeta RLS.** Llama a `fijar_gimnasio()`, que fija `app.gimnasio_id`, y las políticas de `platform.tenant` y del resto de tablas filtran por ese valor. Aun así, tiene problemas:

| # | Sev. | Hallazgo |
|---|---|---|
| R-1 | M | **El contexto de RLS lo elige el cliente.** `GET /tenant/config/theme` acepta el header `X-Tenant-Id` sin autenticación y con él fija `app.gimnasio_id`. Hoy solo lee la marca, que ya es pública, así que no filtra datos. Pero el patrón es peligroso: cualquier consulta que se agregue después correría en el gimnasio que diga el cliente. Además responde 403 `GIMNASIO_SUSPENDIDO` y con eso revela el estado de cualquier gimnasio a quien tenga su UUID |
| R-2 | B | **`app.current_tenant_id` no lo usa ninguna política.** Se fija en `dependencies.py` (staff y deportista) y en `tenant/service.py`, pero RLS solo mira `app.gimnasio_id` (`platform.current_gimnasio_id()`). Agrega una consulta más por request y da a entender que hay dos mecanismos. Los comentarios citan una "Sección 4.2/4.3" que no existe en `docs/` |
| R-3 | B | **Duplica una ruta que ya existe:** `GET /my-gym/public-branding/{subdominio}` (pre-login, por subdominio) |
| R-4 | B | **Claims inventados en el token del portal:** `permissions: ["routines:read", "classes:book", "ratings:write", …]`, más `user_id`, `tenant_id` y `role` duplicados. Nadie los valida, y `classes:book` y `ratings:write` son funciones que no existen. Esto choca con "no inventes reglas" del `AGENTS.md` |
| R-5 | B | **`app_movil_activa`** sale de `branding` y por defecto vale `true`. Ninguna pantalla del Jefe ni del SA lo cambia, y solo la app lo revisa. El servidor no lo exige |

### 2.2 ¿`resolver-correo` permite enumerar correos sin autenticación?

**Sí (severidad A).** `POST /tenant/resolver-correo` es pública, no tiene límite por IP y responde distinto según exista o no el correo:

- **Correo inscrito:** 200 con nombre, logo, colores y subdominio del gimnasio, más `requiere_activacion`.
- **Correo no inscrito:** 404 `DEPORTISTA_NO_REGISTRADO`.
- **Gimnasio con suscripción vencida:** el error de suscripción.

Cualquiera puede probar una lista de correos y saber **a qué gimnasio va cada persona** y si ya activó su cuenta. Eso es un dato personal (Ley 1581). Además, deshace la defensa que `main` ya tiene: `/portal/auth/iniciar` responde igual exista o no el correo y exige el subdominio justamente para evitar esto.

También choca con un tema postergado: "login con correo repetido" (`00_decisiones-consolidacion.md` §3). `cuentas_app.correo` es único en toda la plataforma, pero un mismo correo puede tener ficha en dos gimnasios, y la función elige uno sin avisar.

### 2.3 ¿Los cambios en `sync/clientes.py` pueden romper el escritorio?

**La estación sigue funcionando** con fotos reales de la cámara: el JPEG se decodifica, la tabla acepta `image/webp` y el escritorio no vuelve a descargar la foto. Pero el cambio **no puede ir a `main` así**:

| # | Sev. | Hallazgo |
|---|---|---|
| S-1 | A | **Rompe una prueba que hoy pasa.** `test_e11_sync_clientes.py::test_registrar_con_foto_y_sin_foto` manda un JPEG falso (`FF D8 FF E0` + ceros) y exige que se guarde idéntico y como `image/jpeg`. Con Pillow ese contenido falla (422) y, aun con un JPEG real, se guardaría como WebP. El `AGENTS.md` pide pytest completo en verde antes de unir. *Lo deduje leyendo el código: no lo ejecuté, porque aquí no hay Docker ni Pillow* |
| S-2 | M | **Cambia el contrato de E-41 sin decisión.** La foto que toma recepción queda recortada a 320×320 WebP en vez de guardarse tal cual. Afecta a la ficha web y a cualquier uso futuro de la foto, como identificar al socio en la puerta |
| S-3 | M | **Bloquea el servidor.** Pillow decodifica hasta 6 MB y 25 MP dentro de un `async def`, sin `run_in_threadpool`. Mientras procesa, el worker no atiende a nadie más, incluidas las estaciones que sincronizan |
| S-4 | B | **Límites inconsistentes.** El servidor acepta 6 MB, pero `MAX_FOTO_BASE64` (3 MB) y el escritorio siguen en 3 MB. Quedan `import` sin usar (`base64`, `binascii`), un `import` a mitad del archivo, y Pillow llega solo como dependencia de `qrcode[pil]`, no declarada |

### 2.4 Otros hallazgos

| # | Sev. | Hallazgo |
|---|---|---|
| O-1 | M | **El socio puede reemplazar y borrar la foto que tomó recepción**, porque `PUT` y `DELETE /portal/perfil/foto` escriben en la misma fila de `deportista_fotos`. Si esa foto sirve para identificar a la persona, el socio podría poner la de otro. El `DELETE` no queda en auditoría y el `PUT` sí. La migración 074 dice "solo la ve el personal" y ahora también la ve y la cambia el socio. Necesita una decisión (pregunta 2) |
| O-2 | M | **CORS en producción.** `main.py` ahora acepta `http://localhost:<cualquier puerto>` con credenciales también en producción, y deja `localhost:8081` fijo en el código. La app nativa no necesita CORS: esto solo sirve para Expo Web y debería salir de `CORS_ORIGINS` en `.env` |
| O-3 | M | **Token en AsyncStorage (sin cifrar)** en vez de `expo-secure-store` |
| O-4 | M | **Sin señal, la app cierra la sesión** (§1.1). Con eso no se puede mostrar el QR guardado en la puerta |
| O-5 | B | Las pestañas deshabilitadas se ven como activas. La regla de `VISION-Y-FASES.md` dice: "lo que no está se oculta del menú" |
| O-6 | B | `LICENSE` de la plantilla de Expo, `app.json` sin identificadores, `.claude/settings.json` versionado y 5 `console.warn` |
| O-7 | B | No agrega ni una prueba (§6) |

### 2.5 Deuda previa en `portal_deportista` (no es de Juan Esteban, pero ahora es mi módulo)

| # | Sev. | Hallazgo |
|---|---|---|
| D-1 | M | En `obtener_perfil`, `int(row["dias_gracia_mora"] or 3)` y `int(row["dias_umbral_por_vencer"] or 5)`. Un gimnasio con 0 días de gracia queda con 3. El `AGENTS.md` lo prohíbe expresamente ("usa `is not None`"), y las alertas (§3.7) heredarían el error |
| D-2 | B | No existe ninguna prueba del portal en `tests/`: ni login, ni perfil, ni finanzas, ni cross-tenant |

---

## 3. Alcance propuesto, pantalla por pantalla (estilo Smart Fit)

Todo es para el socio y solo lee, salvo las medidas, el perfil y la foto, que ya existen. No hay pagos dentro de la app.

**Barra inferior (5):** Inicio · Rutina · **QR** (botón central) · Progreso · Perfil. Clases no aparece hasta que exista.

| # | Pantalla | Contenido | API | Estado |
|---|---|---|---|---|
| 3.1 | **Acceso** | Correo, luego PIN (primera vez o recuperación) y contraseña. El tema del gimnasio llega **después** de entrar (pregunta 1) | `/portal/auth/*` (cambio menor) | Rehacer PreLogin |
| 3.2 | **Inicio** | Tarjeta de membresía: plan, estado con color, "vence el…" y días. Debajo, la alerta del momento, el botón "Mi QR", las asistencias del mes y el último peso | `/portal/perfil` y `/portal/alertas` | Ajustar Home |
| 3.3 | **QR de entrada** | QR a pantalla completa con brillo alto, nombre del socio, "vigente hasta…" y "actualizado hace…". Guarda el último QR para mostrarlo **sin señal**. Muestra mensajes para `SIN_MEMBRESIA`, `QR_NO_CONFIGURADO` y el error con reintento. Igual que la web: el SVG se dibuja con `SvgXml` de react-native-svg, sin dependencia nueva | `/portal/credencial` | Nueva |
| 3.4 | **Mi membresía y pagos** | Detalle del plan y su estado (incluye congelada). Historial de pagos de membresía y compras de tienda, con anulados marcados, en COP y fechas de Bogotá. Tarjeta **"Paga con Nequi"**: llave, titular, botón copiar y el texto "Después de pagar, muestra el comprobante en recepción; el personal confirma el pago". No hay enlace ni registro de pago desde la app | `/portal/perfil`, `/portal/finanzas` y `/portal/gimnasio` | Nueva |
| 3.5 | **Asistencias** | Calendario e historial. Muestra "QR" cuando el método es `qr` | `/portal/asistencias` | Existe; dentro de Perfil o de Progreso |
| 3.6 | **Progreso (medidas)** | Gráficas y registrar una medida | `/portal/mediciones` | Existe |
| 3.7 | **Alertas** | Una franja en Inicio y una lista (campana). Se calculan con las reglas del gimnasio, **no con un "3 días" fijo** (§5.5). El socio puede descartarlas en su celular. Sin correo, WhatsApp ni push | `/portal/alertas` | Nueva |
| 3.8 | **Mi rutina** | Rutina activa asignada por el entrenador: ejercicios en orden, con series, repeticiones, peso sugerido, descanso, GIF e instrucciones. **Solo lectura** en esta versión | `/portal/rutina` | Nueva |
| 3.9 | **Perfil** | Datos, foto (según la pregunta 2), datos del gimnasio (dirección, horarios, teléfono), cerrar sesión y, si se publica en tiendas, "eliminar mi cuenta de la app" | `/portal/perfil`, `/portal/gimnasio` y `/portal/cuenta` | Ajustar |

**Fuera de este alcance:** reservar clases, registrar sesiones de entrenamiento, notificaciones push (la tabla `notificaciones_tokens` existe pero no se usa), pagar dentro de la app, subir el comprobante (pregunta 6) y varias sedes.

**Base técnica de la app** (en los commits de la implementación):

- Token y refresh en `expo-secure-store`.
- La sesión solo se cierra con un 401 real, no por falta de señal.
- Las llamadas van en `src/api/*.service.ts` y los tipos en `src/types/`, igual que la web.
- Se definen `android.package`, `ios.bundleIdentifier`, el nombre y `eas.json`.
- La URL del API de producción va fija por perfil de build.
- La versión de la app viaja en el header `X-App-Version`.
- La navegación se queda como está (sin migrar a Expo Router): cambiarla es reescribir el trabajo de Juan Esteban sin necesidad. Se anota como decisión.

---

## 4. ¿La app y el portal web comparten el mismo API?

**Recomendación: sí, un solo `/portal/*` para los dos.**

| A favor | Por qué |
|---|---|
| Una sola regla de negocio | El estado (activo, por vencer, gracia, vencido, congelado) se calcula una vez en el servidor. Con dos APIs se terminan contradiciendo |
| Seguridad ya probada | El portal saca el socio del token (cero IDOR), fija RLS y tiene la defensa contra fuerza bruta y enumeración de 8a09240 |
| El QR ya está así | `/portal/credencial` lo usan la web y la app por igual |
| Menos pruebas y menos mantenimiento | Una suite y un contrato en `CONTRATOS-API.md` |

**Diferencias propias de la app**, que se resuelven sin un API aparte:

1. **Sesión larga.** Refresh con rotación (§5.1). A la web también le sirve, pero es opcional para ella.
2. **Versiones viejas en los celulares.** Los cambios al `/portal/*` deben ser **compatibles hacia atrás**: solo agregar campos, nunca quitar ni renombrar. Con `X-App-Version` el servidor puede responder `426 APP_DESACTUALIZADA` cuando haga falta.
3. **Sin señal.** Lo resuelve el cliente, guardando el QR y el último perfil.

El módulo `/tenant/*` queda **sobrando**: su función pasa a `/portal/*` (pregunta 1).

---

## 5. Endpoints que faltan

Todos van en `modules/portal_deportista`, con token del portal, error en el formato `{codigo, mensaje}` y el socio tomado del token. Se documentan en `CONTRATOS-API.md` (nueva sección E.7).

### 5.1 Sesión de la app (migración 110)

| Ruta | Entra | Sale | Errores |
|---|---|---|---|
| `POST /portal/auth/login` y `/establecer-password` (cambio) | Igual que hoy | Se **agrega** `refresh_token` (la web lo puede ignorar) | Los de hoy |
| `POST /portal/auth/refresh` | `{refresh_token}` | `{access_token, refresh_token}` (rota el refresh) | `401 SESION_INVALIDA`. Si se reusa uno ya rotado, se revoca toda la familia: `401 SESION_REVOCADA`. Si el socio o el gimnasio están inactivos: `403` |
| `POST /portal/auth/logout` | `{refresh_token}` | `204` | — |

Sigue el patrón de `sesiones_staff` y de `test_auth_refresh_rotacion.py`. **La duración la decide Juan** (pregunta 5).

### 5.2 Acceso sin `resolver-correo` (si Juan aprueba la opción B de la pregunta 1)

En `/auth/iniciar`, `/auth/validar-pin` y `/auth/login`, `subdominio` pasa a ser **opcional**. Sin subdominio, el servidor resuelve el gimnasio con `gimnasio_id_por_correo_deportista`, y la respuesta es **idéntica** exista o no el correo ("Si tu correo está inscrito, te enviamos un código"). El tema del gimnasio llega con el login (`deportista.gimnasio` + colores) o con `GET /portal/tema`, ya con token. El límite por IP del login (15 intentos en 30 min) y el de la cuenta (5 en 30 min) ya existen. La web no cambia: sigue mandando el subdominio.

### 5.3 `GET /portal/rutina`

Sale `{rutinas: [{id, nombre, asignada_en, entrenador_nombre, items: [{orden, series, reps, peso_sugerido, descanso_seg, ejercicio: {id, nombre, instrucciones, grupo_muscular, equipo, archivo_url}}]}]}`. Trae solo las rutinas con `activa = true` del socio, la más reciente primero. Sin rutina devuelve una lista vacía, no un 404. Devuelve lista porque la asignación no impide tener varias activas.

### 5.4 `GET /portal/gimnasio` · llaves de pago (**a acordar con web**)

Al revisar, `c4-web/docs/PLAN-LINEA-WEB-2026-12.md` **todavía no existe**. Propongo este contrato, que debe confirmar el agente web:

```
GET /portal/gimnasio  →  {
  nombre, direccion?, ciudad?, telefono?, horarios?, redes,
  llaves_pago: [ { tipo: "nequi" | "daviplata" | "bre_b" | "otra", valor, titular, nota? } ]
}
```

- **Dónde se guardan y quién las edita:** lo decide la web. Mi propuesta es una columna `tenant.llaves_pago jsonb`, en una migración del rango de la web, y una pantalla del Jefe en Configuración, con auditoría. La app solo lee.
- **Por qué una lista genérica y no solo "nequi":** así caben Daviplata o una llave Bre-B sin otra migración.
- **Lista vacía:** la tarjeta "Paga con Nequi" no aparece.

### 5.5 `GET /portal/alertas` (**a acordar con web**)

Sale `{alertas: [{codigo, nivel: "info" | "aviso" | "urgente", titulo, mensaje, fecha_referencia?, dias?}]}`. **Se calculan al pedirlas, no se guardan.**

| `codigo` | Cuándo (reglas que ya existen, sin inventar) |
|---|---|
| `MEMBRESIA_POR_VENCER` | Estado `por_vencer`: vence en `dias_umbral_por_vencer` días o menos (parámetro del gimnasio, 5 por defecto). El "3 días" del ejemplo de Juan solo aplica si el gimnasio pone 3 |
| `MEMBRESIA_EN_GRACIA` | Ya venció y sigue dentro de `dias_gracia_mora` |
| `MEMBRESIA_VENCIDA` | Pasó la gracia |
| `MEMBRESIA_CONGELADA` | Membresía congelada, con la fecha de fin si la tiene |
| `SIN_MEMBRESIA` | Nunca tuvo una o se canceló |

Si la web va a mostrar las mismas alertas en el portal, conviene un solo cálculo en el servidor. Si el agente web define alertas distintas, por ejemplo "pago confirmado", se agregan como nuevos `codigo` sin romper la app.

### 5.6 `GET /portal/credencial` (QR)

**No se escribe:** ya existe en `feat/qr-firmado`. Solo hace falta que esa rama llegue a `main` antes que la app, o que se una a `feat/movil-socio` con aprobación (pregunta 4).

### 5.7 Condicionales

| Ruta | Cuándo |
|---|---|
| `DELETE /portal/cuenta` `{password}` | **Solo si se publica en tiendas**: Play y Apple exigen que el usuario pueda eliminar su cuenta. Desactiva `cuentas_app`, revoca las sesiones y deja auditoría. La ficha del socio en el gimnasio no se toca, porque es del gimnasio (Ley 1581) |
| Encabezado `X-App-Version` → `426 APP_DESACTUALIZADA` | Cuando haya una versión mínima. La mínima va en `.env` |

---

## 6. Migraciones (rango 110–119)

| N.º | Archivo | Qué hace | Condición |
|---|---|---|---|
| 110 | `110_sesiones_portal.sql` | Tabla `platform.sesiones_deportista` (`id, gimnasio_id, cuenta_app_id, refresh_hash UNIQUE, familia_id, expira_en, rotado_en, revocado_en, created_at`) con `ENABLE` y `FORCE RLS` más la política `tenant_isolation`. Función `platform.gimnasio_id_por_refresh_deportista(text)` SECURITY DEFINER, que solo devuelve el id, con `REVOKE` de PUBLIC y `GRANT` a `gymos_platform`. Idempotente | Si se aprueba la pregunta 5 |
| 111 | `111_foto_socio.sql` | Separa la foto que sube el socio de la que toma recepción. Puede ser una columna `origen` o una tabla aparte; se decide en la pregunta 2 | Solo si la respuesta es "separar" |
| 112 | `112_intentos_portal_sin_gimnasio.sql` | (Agregada en la fase 2.) Funciones SECURITY DEFINER para registrar y contar intentos de login sin gimnasio, para que un correo que no existe se bloquee igual que uno que sí | Arreglo 1 |
| — | 082 (de `feat/qr-firmado`) | Ya existe. No es de esta línea | — |
| — | Llaves de pago | Rango de la web | A acordar con web |

Rutina, alertas y gimnasio **no necesitan migración**.

---

## 7. Pruebas

**API (pytest contra PostgreSQL real, base propia `gymos_c4m` creada con `crear-bd-carril.ps1`)**

| Archivo | Qué prueba |
|---|---|
| `test_m1_portal_sesion.py` | Login con refresh; rotación; el reuso de un refresh revoca la familia; logout; un socio o gimnasio inactivo no refresca |
| `test_m2_portal_acceso.py` | Mismo cuerpo, código y forma de respuesta con correo existente e inexistente (sin enumeración); límite por IP; correo en dos gimnasios; la web con subdominio sigue igual |
| `test_m3_portal_rutina.py` | Solo las rutinas activas del socio; sin rutina, lista vacía; la de otro socio y la de otro gimnasio no se ven |
| `test_m4_portal_alertas.py` | Cada estado con umbral y gracia del gimnasio, **incluidos 0 días** (corrige D-1); congelada; sin membresía; fechas de Bogotá |
| `test_m5_portal_gimnasio.py` | Llaves de pago según el contrato acordado con la web; lista vacía; no se ven las de otro gimnasio |
| `test_m6_portal_foto.py` | JPEG y PNG reales pasan a WebP; un archivo falso da 422; el socio no toca la foto de otro; el comportamiento con la foto de recepción según la pregunta 2 |
| Cross-tenant | Cada ruta nueva con el token de un gimnasio A sobre datos de un gimnasio B → nada o 404 |
| Suite completa | `pytest` completo en verde, **incluido `test_e11_sync_clientes.py`** (S-1) |

**App**

- `npx tsc --noEmit`, `npx expo lint` y `npx expo-doctor` sin errores.
- Pruebas unitarias con `jest-expo`, solo para la lógica pura: textos de alertas, formato COP y de fechas, caché del QR y manejo de 401 frente a falta de señal.
- **"Cómo verlo"** en un Android físico con el API local, una lista "debes ver" por cada paquete:
  1. Entrar.
  2. Ver la membresía.
  3. Abrir el QR en modo avión.
  4. Ver los pagos.
  5. Copiar la llave Nequi.
  6. Ver la rutina.
  7. Ver una alerta "por vencer".
  8. Cerrar sesión.

**Con el escritorio:** la estación lee el QR **en la pantalla del celular** con el lector real de recepción. Un QR viejo (de una serie anterior) se rechaza. Ver la pregunta 10.

---

## 8. Distribución

| Vía | Costo | A favor | En contra |
|---|---|---|---|
| **APK directo** | 0 | Sale hoy, sin revisión de nadie. Sirve para el piloto | El socio debe permitir "instalar apps desconocidas" y no hay actualizaciones automáticas (sí hay actualizaciones del JS con EAS Update). **Google exige verificar al desarrollador también para apps fuera de Play:** desde el 30-sep-2026 en Brasil, Indonesia, Singapur y Tailandia, y **en todo el mundo en 2027**, así que también en Colombia ([guía de Google](https://developer.android.com/developer-verification/guides), [Android Authority](https://www.androidauthority.com/android-sideloading-changes-timeline-3679204/)). Mala imagen para un SaaS |
| **Google Play** | 25 USD, una vez | Instalación normal y actualizaciones automáticas. La mayoría de socios en Colombia usa Android | Una **cuenta personal** creada después del 13-nov-2023 debe hacer una prueba cerrada con **12 testers durante 14 días** antes de publicar ([Google](https://support.google.com/googleplay/android-developer/answer/14151465)). Una cuenta de organización pide un D-U-N-S; que esté exenta de la prueba lo dicen terceros, y hay que confirmarlo. Pide política de privacidad pública, formulario de seguridad de datos y eliminación de cuenta |
| **App Store** | 99 USD al año | Llega a los socios con iPhone | Revisión más estricta: cuenta de prueba para el revisor y eliminación de cuenta. **Una sola app "GymDesk" multigimnasio está bien. Una app con marca propia por gimnasio tendría que publicarse en la cuenta de cada gimnasio** (regla de Apple sobre apps hechas con plantillas). Con EAS Build no hace falta una Mac |

**Cobro de membresías y tiendas:** pagar por Nequi a la llave del gimnasio es un servicio físico que se usa fuera de la app. Ni Apple ni Google exigen su sistema de pagos para eso, y además la app no cobra: solo muestra la llave.

**Recomendación**

1. Una sola app, **"GymDesk"**, con el tema de cada gimnasio. No una app por gimnasio.
2. Piloto con **APK** para el primer gimnasio mientras corre la prueba de 14 días de Play.
3. **Google Play** como canal oficial de Android, con cuenta de organización si GymDesk tiene NIT y puede sacar el D-U-N-S.
4. **iPhone después:** mientras tanto, esos socios usan el **portal web** desde Safari, con el mismo API y el mismo QR. Se paga Apple cuando un gimnasio lo pida.

---

## 9. Orden de trabajo, después de la aprobación

| Paquete | Contenido | Depende de |
|---|---|---|
| M0 | `npm install`, `tsc`, lint y base `gymos_c4m`. Medir el estado real de la app | — |
| M1 | Arreglos de la revisión aprobados (§2), en **commits separados encima** de los de Juan Esteban, sin reescribir su historia | Preguntas 1, 2, 3 y 11 |
| M2 | API: refresh (110), rutina, alertas y gimnasio, más pruebas, más `CONTRATOS-API.md` E.7 | Preguntas 5, 6 y 7, y la web en el caso de las llaves |
| M3 | App: base técnica (SecureStore, sesión sin señal, identificadores), QR, membresía y pagos, rutina, alertas y perfil | `feat/qr-firmado` (pregunta 4) |
| M4 | Build de prueba (APK), "Cómo verlo" en un celular real y ficha de Play | Pregunta 9 |

Cada paquete cierra con su "Cómo verlo" (lista "debes ver"). Nada va a `main` ni se hace push sin la decisión de Juan.

---

## 10. Preguntas para Juan

| # | Pregunta | Recomendación |
|---|---|---|
| 1 | **Acceso:** ¿quitamos `/tenant/resolver-correo` (permite enumerar correos)? Opción A: el socio escribe una vez el "código del gimnasio" (subdominio). Opción B: solo el correo, el servidor resuelve el gimnasio sin revelarlo y el tema llega después de entrar | **B.** Se siente como Smart Fit (solo correo) y no filtra a qué gimnasio va cada persona. `/tenant/*` se retira |
| 2 | **Foto:** ¿el socio puede reemplazar o borrar la foto que tomó recepción (E-41)? | **No.** El socio tiene su avatar aparte (migración 111) y la de recepción solo la cambia el personal. Borrar queda en auditoría |
| 3 | **`sync/clientes.py`:** ¿revertimos la compresión de las fotos de la estación? | **Sí, revertir en la estación**, para que E-41 quede como se decidió y `test_e11` siga en verde. La compresión queda solo para el portal, fuera del hilo del servidor |
| 4 | **Orden:** ¿`feat/qr-firmado` va a `main` antes que la app, o la uno a `feat/movil-socio`? | **Primero a `main`.** Es independiente, ya tiene pruebas y la app solo la consume. Si se demora, la uno a mi rama, sin conflictos |
| 5 | **Sesión del socio:** ¿cuánto dura sin volver a pedir la contraseña? | **30 días con refresh rotativo** (migración 110). Se cierra de inmediato si el socio o el gimnasio se desactivan |
| 6 | **Llave de pago** (a acordar con web): ¿lista genérica de llaves (Nequi, Daviplata, Bre-B)? ¿El socio sube el comprobante? | **Lista genérica, sin comprobante en la v1.** Lo confirma recepción, como dijiste |
| 7 | **Alertas:** ¿usan el "por vencer" de cada gimnasio (5 días por defecto) en vez de "3 días" fijo? | **Sí, el parámetro del gimnasio:** es regla existente y evita inventar otra |
| 8 | **Rutina y Clases:** ¿la rutina es solo lectura en la v1 y quitamos la pestaña Clases? | **Sí a las dos.** Registrar entrenamientos y reservar clases, después |
| 9 | **Distribución y nombre:** ¿una sola app "GymDesk" (paquete tipo `com.gymdesk.socio`), piloto con APK, Play como canal oficial e iPhone por el portal web por ahora? ¿GymDesk tiene NIT para una cuenta de organización? | **Sí.** El paquete no se puede cambiar una vez publicado: hay que elegirlo bien desde el principio |
| 10 | **Lector:** ¿el lector de recepción lee un QR en la pantalla de un celular? Muchos lectores láser 1D no pueden | **Probarlo antes de prometer el QR.** Si no lo lee, se necesita un lector 2D (imager) |
| 11 | **Juan Esteban:** ¿cómo coordinamos? | **Le compartes la sección 2.** Yo hago los arreglos aprobados en commits separados encima de los suyos, sin rebase ni squash de su historia, y él los revisa. Mientras yo trabajo en `feat/movil-socio`, él no edita los mismos archivos; si quiere seguir en la app, nos repartimos pantallas. ¿Sigue activo en el proyecto? |
