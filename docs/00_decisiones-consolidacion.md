# GymOS — Registro de decisiones de la consolidación

Trazabilidad de lo decidido al consolidar los requisitos del **Super-Admin (SA)** y del **Sistema Web del Gimnasio (GW)**.
Documentos resultantes: `requisitos_consolidados_superadmin.md` · `requisitos_consolidados_sistema-web.md`.

---

## 1. Contradicciones resueltas entre documentos

| # | Resolución |
|---|---|
| 1 | Anular un pago **recalcula** la fecha de corte desde el historial; nunca se restaura un valor anterior |
| 2 | Estados guardados del gimnasio: `prueba`, `activo`, `suspendido`, `cancelado`. Por vencer, en gracia y bloqueado son **calculados** |
| 3 | SA con rol único. Salen del alcance la pantalla Equipo y el MFA |
| 4 | Sin outbox, jobs, webhooks ni n8n **en el servidor**: nada de colas ni procesos en segundo plano. **Aclaración de Juan (12-nov-2026):** la cola de la app de escritorio es local a la estación y es compatible con esta decisión. El servidor procesa `/sync/push` de forma síncrona: valida, persiste y audita en la misma transacción (`ALCANCE_APP_ESCRITORIO.md`, E-03 y E-15) |
| 5 | Catálogo `free-exercise-db`: Unlicense (dominio público), 800+ ejercicios, 2 imágenes JPG por ejercicio, solo en inglés. Se dice "imagen", no "GIF" |
| 6 | La Pantalla TV es un modo de visualización de Control de ingreso |
| 7 | "Ola" solo se usa para el orden de construcción entre sistemas; en los requisitos se usa Must/Should/Could |
| 8 | IDs con prefijo `SA-` / `GW-`. GW se organiza con los módulos 00–13 de `vistas_00` |
| 9 | Mora del deportista = `en_gracia` (abre con alerta). Fuera de la gracia = `vencido` |
| 10 | El Jefe crea el staff desde pantalla |
| 11 | RF-13 (reenviar credenciales) era imposible porque la contraseña no se guarda: se fusiona en "Regenerar y enviar por correo" |

## 2. Decisiones tomadas

| ID | Tema | Decisión |
|---|---|---|
| P-01 | Efecto del estado del gimnasio | Aviso con contador desde 5 días antes del corte. Funciona con aviso los días 1–3 después del corte. **Desde el día 4 queda todo bloqueado.** Prueba vencida: bloqueo inmediato |
| P-01 / P-09 | Cancelación | Bloqueo inmediato → enlace de exportación válido 30 días → eliminación definitiva **manual** (el SA avisa "listo para eliminar") → se libera el subdominio. Si vuelve, entra como cliente nuevo y firma contrato |
| P-02 | Bloqueo por no pago | Automático y **calculado** (sin procesos programados). La suspensión manual se mantiene |
| P-02 | Pago del gimnasio en gracia o bloqueado | En gracia, el periodo continúa desde la fecha de corte. Bloqueado o suspendido, el ancla pasa a ser la fecha del pago |
| B | Prueba | 5 días |
| P-03 / G | Acceso del Jefe | "Olvidé mi contraseña" en GW. El SA regenera credenciales y puede editar el correo del Jefe (cambio de dueño) |
| P-04 | Métricas cruzadas en el SA | Vista con solo conteos por gimnasio y permiso de lectura únicamente sobre esa vista |
| P-05 | Exportación | Enlace de descarga desde servidor propio |
| P-06 | Landing | El Jefe edita el contenido desde GymOS; MVC mantiene la plantilla |
| P-08 | Prueba → activo | La fecha de corte se ancla en la fecha del pago |
| P-10 | Renovación vencida (**C2**) | Si hizo check-in en algún día de gracia, el nuevo periodo cuenta desde el vencimiento; si no, desde el día de la renovación |
| P-11 | Turno cerrado | Es inmutable; los reversos van al turno abierto |
| P-12 | Recepción | Por ahora son vistas web. Huella, torniquete y modo sin internet quedan para la fase de escritorio |
| P-13 | Cajas | Un solo turno abierto por gimnasio. **Con GymDesk Escritorio (Juan, 22-nov-2026, A1):** con red nada cambia: abrir turno, desde la web o desde una estación, se consulta al servidor y se rechaza si ya hay uno abierto. Sin red, la estación abre y avisa que no pudo confirmarlo. Un turno abierto en una estación es de esa estación: mientras esté abierto, la web no cobra ni anula contra él y muestra "La caja está abierta en la estación <nombre>". Si al reconectar había otro turno abierto, el de la estación se registra igual, con todos sus movimientos, y queda por revisar como turno simultáneo; cada uno se cierra con su propio arqueo. Si el Jefe cierra a la fuerza el turno de una estación sin red, lo que ella siga cobrando se registra y queda por revisar |
| P-14 | Planes grupales | Modelo B: un pago crea N membresías individuales. Titular = pagador, mayor de edad y beneficiario. No se vende incompleto ni se cambian beneficiarios (ver GW-RF-52) |
| P-15 | Visitantes y menores | Registro mínimo con consentimiento. Menores: datos y autorización del acudiente |
| P-16 | Valores técnicos | Sesión 1 h (configurable por gimnasio entre 15 min y 8 h; en el SA fija). 5 intentos de login con bloqueo de 15 min. Enlace de recuperación 1 h. Credenciales temporales 72 h. "Por vencer" = 5 días en SA y GW |
| P-17 | Reservas | No se puede reservar una clase con fecha posterior al vencimiento |
| P-18 | Descuentos | Permitidos: precio editable con permiso, motivo, auditoría y tope en % configurable |
| P-19 | Facturación electrónica | ~~No entra en v1~~ **Decidido por Juan el 02-dic-2026: entra.** Ver las filas "Facturación (02-dic)" al final de esta tabla |
| P-20 | Cambio y cancelación de plan (deportista) | El plan nuevo empieza cuando termina el actual. La cancelación es inmediata, sin reembolso, y la controla la matriz de permisos |
| P-21 | Clase cancelada con pases pagados | Recepción anula la venta |
| P-22 | "Inactivo" | Se separa en `desactivado` (estado del registro) y "sin asistencia N días" (métrica de reporte) |
| P-23 | Idioma del catálogo | Nombre en español opcional con respaldo en inglés; traducción progresiva |
| P-24 | Numeración | Módulos 00–13 de `vistas_00` |
| P-26 | Congelamiento | Solo membresías vigentes. Mínimo y tope de días configurables por gimnasio |
| F | Parámetros por gimnasio | Días de gracia · días "por vencer" · mínimo y tope de congelamiento · permitir descuentos y tope en % · duración de sesión · ventana de reserva · límite para cancelar reserva |

Todos los supuestos S-xx y SW-xx de la revisión quedaron aceptados e integrados como reglas, salvo S-01, SW-02, SW-07 y SW-09, que se eliminaron. SW-21 se reemplazó por la regla de turno ajeno de `vistas_00`.

## 3. Postergados

| Tema | Motivo |
|---|---|
| ~~Fase escritorio: huella, torniquete, modo sin internet~~ | **En curso desde el 12-nov-2026.** Stack: Tauri 2 + React + TypeScript + Vite (reemplaza a Electron). Alcance y fases en `ALCANCE_APP_ESCRITORIO.md` |
| P-25: recierre del torniquete y salida con huella | Depende del hardware |
| App móvil: activación por invitación, login con correo repetido, alineación de mediciones con la v4 | La app es un documento académico por ahora |
| Contratos de servicio y de tratamiento de datos (Ley 1581) | Legal; validar con abogado |
| Aviso de vencimiento por correo | Requiere proceso programado y servidor de correo |
| Máximo de reservas activas por deportista e ingresos por día por deportista | Parámetros para después |

## 4. Abiertos menores (no bloquean el desarrollo)

| Tema | Pendiente |
|---|---|
| Parámetros por gimnasio | Valores iniciales con los que se crea cada gimnasio en el provisioning |
| Exportación al cancelar | Lista exacta de datos incluidos (propuesta: deportistas, membresías, pagos, asistencia) |

## 5. Interpretaciones a verificar

| Tema | Cómo quedó escrito |
|---|---|
| "Se le bloquea todo" | Bloquea el sistema web para todos los roles **y la landing pública** |
| Suspensión manual | Tiene el mismo efecto que el bloqueo por no pago |
| "No se permita cambiar" (P-14) | Se refiere a cambiar **beneficiarios**, no a cambiar de plan |

## Decisiones de Juan de oct-nov 2026

| Tema | Decisión |
|---|---|
| Pago a entrenadores (27-oct) | Configurable por entrenador: sueldo fijo, valor por clase dictada o % de comisión, con la base que elija el Jefe (membresías que vendió o clientes asignados). El sistema calcula lo que se debe en el periodo y lo registra solo el Jefe |
| Gastos (27-oct) | Categoría, beneficiario (staff o externo) y método (efectivo de la caja del turno o transferencia), con reporte de ingresos menos gastos. Por defecto solo el Jefe; se puede habilitar con el permiso `gastos` |
| Avisos de vencimiento (27-oct) | Sin automatizar: recepción ve la lista, un botón abre WhatsApp desde su número y queda marcado a quién se le avisó |
| Lista de espera de clases (27-oct) | No se hace: clase llena no admite más reservas |
| Huella y torniquete (27-oct) | En espera del hardware del primer cliente |
| Dinero cobrado sin red (12-nov) | Nunca se pierde ni se descarta. Un conflicto de negocio al sincronizar se registra igual y queda "por revisar" con su motivo; se resuelve aplicando, ajustando o anulando con devolución, siempre con motivo, auditoría y reverso en el turno abierto (P-11). Detalle en `ALCANCE_APP_ESCRITORIO.md`, E-16 |
| PIN del personal en escritorio (12-nov) | 4 números, propio de cada estación. Se crea después del primer ingreso con contraseña; crearlo o cambiarlo pide la contraseña |
| Mediciones (3-nov) | La fecha de nacimiento se queda en el registro y la estatura pasa a mediciones. Sexo y estatura son obligatorios para medir; nunca se calcula con valores supuestos |
| Auditoría (3-nov) | Se quita la pantalla y su enlace; se sigue registrando todo |
| Pase de día (4-nov) | Exige cliente registrado y permite entrar ese día, incluso varias veces. Al desactivado se le sigue negando |
| Caja y turno de trabajo (4-nov) | Sigue una sola caja por gimnasio (P-13). Recepción entra sin abrir caja y se le pide solo al cobrar; reemplaza GW-RF-00.1 CA4. El turno de trabajo es aparte: varias personas a la vez, registra entrada y salida y calcula las horas. No toca dinero |
| Pantalla TV (4-nov) | Se abre desde la sesión sin emparejar. Saluda con el primer nombre y no recibe ingresos negados ni el documento |
| Facturación (02-dic) | Factura electrónica de venta (tipo 01) por Factus, **solo cuando el cliente la pide**, con su documento y datos. Sin POS electrónico. Cada gimnasio factura con su NIT. Las credenciales de Factus las carga MVC desde el Super-Admin |
| Impuestos (02-dic) | IVA por tipo de ítem (membresía, pase, producto): 19 %, 5 % o excluido. Sin valor por defecto; lo fija el contador. Pendiente del contador: IVA por ítem y contingencia sin red |
| Anulación de lo facturado (02-dic) | Solo el Jefe, desde la web. La nota crédito es automática y la anulación nunca se bloquea porque Factus esté caído. La estación no anula |
| Facturar después (02-dic) | Se puede facturar un cobro ya hecho, el mismo día, con el permiso `facturacion` (cerrado para recepción y entrenador) |
| Sin red en el escritorio (02-dic) | La factura se emite al sincronizar y el recibo dice "en trámite" |
| Llaves de pago (02-dic) | Llave **del gimnasio** para que el socio le pague, en lista (Nequi, Daviplata, Bre-B, llave) con QR opcional. No hay llave de GymDesk para cobrarles a los gimnasios |
| Alertas (02-dic) | Solo internas, sin correo ni WhatsApp. Aparecen cada vez que se abre la web, el escritorio o la app. Inactivo = 15 días sin ingreso; vencidas hasta 30 |
