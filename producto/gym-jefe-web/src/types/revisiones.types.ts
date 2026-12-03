/** Lo que una estación de GymDesk Escritorio registró y quedó por revisar (contrato E.5). */
export type EstadoRevision = 'pendiente_revision' | 'revisado';

export type ResolucionRevision = 'visto' | 'aplicar' | 'ajustar' | 'anular';

/** Formas de "ajustar" un cobro (plan de la línea escritorio, dic-2026, §2.3). */
export type TipoAjuste = 'fecha_estacion' | 'mover_a_membresia';

export interface Revision {
  id: string;
  /** Sobre qué es: `checkins`, `staff`, `estaciones`, `huellas` (sin dinero) o `ventas`, `pagos_membresia`, `turnos_caja`, `egresos_caja`. */
  entidad: string;
  entidad_id?: string | null;
  /** Tipo de operación de la estación: `ingreso`, `venta`, `membresia_renovar`, `turno_abrir`… */
  tipo_operacion: string;
  motivo_codigo: string;
  motivo: string;
  detalle: Record<string, unknown>;
  estacion_nombre: string;
  registrado_por_nombre?: string | null;
  /** Instante ISO-8601 en que ocurrió en la estación. */
  ocurrida_en: string;
  recibida_en: string;
  estado_revision: EstadoRevision;
  /** Qué puede hacer el Jefe mientras está pendiente. */
  resoluciones_posibles: ResolucionRevision[];
  /** Si `ajustar` es posible, de qué forma. */
  ajustes_posibles: TipoAjuste[];
  resolucion?: ResolucionRevision | null;
  /** Qué cambió al ajustar o anular (antes y después). */
  ajuste?: Record<string, unknown> | null;
  revisado_por_nombre?: string | null;
  revisado_en?: string | null;
  nota_revision?: string | null;
}

export interface ListadoRevisiones {
  total: number;
  pendientes: number;
  items: Revision[];
}

export interface RevisarRevisionRequest {
  resolucion: ResolucionRevision;
  nota: string;
  ajuste?: { tipo: TipoAjuste; membresia_destino_id?: string };
  tipo_medio_reembolso?: 'efectivo' | 'otro';
}

/** Membresía vigente del cliente que puede recibir los días de un pago por revisar. */
export interface MembresiaDestino {
  id: string;
  plan_nombre: string;
  fecha_inicio: string;
  fecha_vencimiento: string;
}
