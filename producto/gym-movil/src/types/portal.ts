// Tipos de las rutas del portal que usa la app (contratos en docs/CONTRATOS-API.md, E.6 y E.7).

/** GET /portal/credencial (E-44). `codigo` es lo que lee el lector; `svg`, el mismo QR dibujado. */
export interface CredencialPortal {
  codigo: string;
  svg: string;
  serie: number;
  vence: string; // YYYY-MM-DD
}

/** QR guardado en el celular para mostrarlo sin señal. */
export interface CredencialGuardada extends CredencialPortal {
  guardado_en: string; // ISO
}

export interface PagoMembresiaPortal {
  id: string;
  membresia_id?: string | null;
  plan_nombre: string;
  monto: number | string;
  metodo: string;
  dias_agregados: number;
  fecha_inicio?: string | null;
  fecha_vencimiento?: string | null;
  anulado: boolean;
  created_at: string;
}

export interface CompraItemPortal {
  id: string;
  tipo: string;
  descripcion: string;
  cantidad: number;
  precio_unitario: number | string;
  subtotal: number | string;
}

export interface CompraTiendaPortal {
  id: string;
  total: number | string;
  metodo: string;
  anulada: boolean;
  created_at: string;
  items: CompraItemPortal[];
}

/** GET /portal/finanzas */
export interface FinanzasPortal {
  total_invertido_membresias: number | string;
  total_compras_tienda: number | string;
  cantidad_pagos_membresia: number;
  cantidad_compras_tienda: number;
  pagos_membresias: PagoMembresiaPortal[];
  compras_tienda: CompraTiendaPortal[];
}

/**
 * GET /pagos/llaves-portal (docs/CONTRATOS-API.md §W.2). Las llaves DEL GIMNASIO para que el socio le pague; el
 * personal confirma el pago en caja. Solo viajan las activas y del gimnasio del socio.
 */
export interface LlavePago {
  id: string;
  tipo: 'celular' | 'cedula' | 'correo' | 'alfanumerica' | 'comercio' | string;
  valor: string;
  titular?: string | null;
  metodo: string;
  orden: number;
  activa: boolean;
  qr_url?: string | null;
}

export interface LlavesPortal {
  gimnasio_nombre: string;
  llaves: LlavePago[];
}

export interface EjercicioRutina {
  id: string;
  nombre: string;
  instrucciones?: string | null;
  grupo_muscular?: string | null;
  equipo?: string | null;
  archivo_url?: string | null;
}

export interface ItemRutina {
  orden: number;
  series?: number | null;
  reps?: string | null;
  peso_sugerido?: string | null;
  descanso_seg?: number | null;
  ejercicio: EjercicioRutina;
}

export interface RutinaPortal {
  id: string;
  nombre: string;
  asignada_en: string;
  entrenador_nombre?: string | null;
  items: ItemRutina[];
}

/** GET /portal/rutina */
export interface RutinasPortal {
  rutinas: RutinaPortal[];
}

export interface AlertaSocio {
  codigo:
    | 'MEMBRESIA_POR_VENCER'
    | 'MEMBRESIA_EN_GRACIA'
    | 'MEMBRESIA_VENCIDA'
    | 'MEMBRESIA_CONGELADA'
    | 'MEMBRESIA_CANCELADA'
    | 'SIN_MEMBRESIA';
  nivel: 'info' | 'aviso' | 'urgente';
  titulo: string;
  mensaje: string;
  fecha_referencia?: string | null;
  dias?: number | null;
}

/** GET /portal/alertas */
export interface AlertasSocio {
  estado: string;
  alertas: AlertaSocio[];
}
