/**
 * Textos legibles para el registro de auditoría. El código interno (`CAMBIO_ESTADO_GIMNASIO`,
 * `usuarios_internos`) se sigue mostrando completo en el detalle de cada registro.
 */

const ACCIONES: Record<string, string> = {
  LOGIN_EXITOSO: 'Inicio de sesión',
  LOGIN_FALLIDO: 'Inicio de sesión fallido',
  CREACION_GIMNASIO_PROVISIONING: 'Gimnasio creado',
  CREAR_GIMNASIO: 'Gimnasio creado',
  CAMBIO_ESTADO_GIMNASIO: 'Cambio de estado',
  CANCELAR_GIMNASIO: 'Gimnasio cancelado',
  REGISTRAR_PAGO: 'Pago registrado',
  ANULAR_PAGO: 'Pago anulado',
  ACTUALIZAR_PRECIO_SUSCRIPCION: 'Precio actualizado',
  REGENERAR_CREDENCIALES: 'Credenciales regeneradas',
  CREAR_EJERCICIO: 'Ejercicio creado',
  IMPORTAR_DATASET_EJERCICIOS: 'Ejercicios importados',
  EXPORTACION_GENERADA: 'Exportación generada',
};

const ENTIDADES: Record<string, string> = {
  usuarios_internos: 'Usuario interno',
  gimnasios: 'Gimnasio',
  exportaciones_gimnasio: 'Exportación',
  pagos: 'Pago',
  suscripciones: 'Suscripción',
  planes: 'Plan',
  ejercicios: 'Ejercicio',
  solicitudes_plan: 'Solicitud de plan',
};

/** `ALGO_ASI` o `algo_asi` → `Algo asi`. */
function humanizar(codigo: string): string {
  const t = codigo.replace(/_/g, ' ').trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : codigo;
}

export function etiquetaAccion(codigo: string | null | undefined): string {
  if (!codigo) return '—';
  return ACCIONES[codigo] ?? humanizar(codigo);
}

export function etiquetaEntidad(codigo: string | null | undefined): string {
  if (!codigo) return '—';
  return ENTIDADES[codigo] ?? humanizar(codigo);
}

/** Acciones que se pueden filtrar en la página de auditoría (valor = código que espera la API). */
export const ACCIONES_FILTRO: string[] = [
  'CREAR_GIMNASIO',
  'CAMBIO_ESTADO_GIMNASIO',
  'CANCELAR_GIMNASIO',
  'REGISTRAR_PAGO',
  'ANULAR_PAGO',
  'ACTUALIZAR_PRECIO_SUSCRIPCION',
  'REGENERAR_CREDENCIALES',
  'CREAR_EJERCICIO',
  'IMPORTAR_DATASET_EJERCICIOS',
];
