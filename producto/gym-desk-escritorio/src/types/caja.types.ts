/** Caja de la estación (fase 3A). Montos en pesos colombianos enteros. */

export interface TurnoLocal {
  id: string;
  staff_id: string;
  abierto_por_nombre: string | null;
  base_inicial: number;
  abierto_en: string;
  /** AAAA-MM-DD, día de Bogotá en que se abrió. */
  fecha_negocio: string;
  /** Se abrió sin red: no se pudo confirmar que no hubiera otro turno abierto en el gimnasio. */
  sin_confirmar: boolean;
  estado: 'abierto' | 'cerrado';
  cerrado_en: string | null;
  cerrado_por_nombre: string | null;
  efectivo_contado: number | null;
  total_esperado_efectivo: number | null;
  diferencia: number | null;
  nota_cierre: string | null;
}

export interface PorMetodo {
  metodo: string;
  tipo_medio: 'efectivo' | 'otro';
  monto: number;
}

export interface TotalesCaja {
  base_inicial: number;
  ventas_efectivo: number;
  ventas_otro: number;
  /** Ventas y renovaciones de membresía. */
  membresias_efectivo: number;
  membresias_otro: number;
  egresos_efectivo: number;
  total_esperado_efectivo: number;
  num_ventas: number;
  num_membresias: number;
  num_egresos: number;
  por_metodo: PorMetodo[];
}

export interface ResumenTurno {
  turno: TurnoLocal;
  totales: TotalesCaja;
}

/** Llave de pago del gimnasio (la define la web). `qr` es la imagen lista para mostrar, o null si aún no se baja. */
export interface LlavePago {
  id: string;
  tipo: 'nequi' | 'daviplata' | 'breb' | 'llave' | string;
  valor: string;
  titular: string | null;
  metodo: string | null;
  qr: string | null;
}

/** Datos del comprador de una factura electrónica (los pide el cliente en el mostrador). */
export interface ClienteFactura {
  tipo_documento: 'CC' | 'CE' | 'TI' | 'PAS' | 'PPT' | 'RC' | 'NIT';
  documento: string;
  /** Solo con NIT. */
  dv?: string;
  nombre: string;
  correo?: string;
  telefono?: string;
  direccion?: string;
}

/** Estado de la factura de un cobro: `ninguna` si no se pidió; `solicitada` = en trámite; `no_emitida` = la revisa el Jefe. */
export interface EstadoFactura {
  estado: 'ninguna' | 'solicitada' | 'no_emitida' | 'pendiente' | 'en_transmision' | 'aceptada' | 'rechazada' | 'cancelada';
  numero: string | null;
  cufe: string | null;
  /** Texto de la DIAN con el que se dibuja el QR. */
  qr_url: string | null;
  public_url: string | null;
  motivo: string | null;
  comprador: string | null;
}

export interface DatosMostrador {
  metodos_pago: string[];
  llaves_pago: LlavePago[];
  /** El gimnasio puede facturar: se ofrece "Factura electrónica" al cobrar. */
  facturacion_activa: boolean;
  precio_pase_dia: number | null;
  precio_pase_clase: number | null;
  permitir_descuentos: boolean;
  tope_descuento_pct: number;
  puede_descontar: boolean;
  puede_operar: boolean;
}

export interface EstadoCaja {
  turno: ResumenTurno | null;
  mostrador: DatosMostrador;
}

export interface ProductoVenta {
  id: string;
  nombre: string;
  precio: number;
  /** Lo que queda, contando lo vendido aquí que aún no ha subido. */
  disponible: number;
}

export type TipoLinea = 'producto' | 'pase_dia' | 'pase_clase';

export interface NuevoItem {
  tipo: TipoLinea;
  producto_id?: string;
  cantidad: number;
  /** Precio de un pase que el gimnasio no tiene configurado. */
  precio?: number;
  precio_cobrado?: number;
  motivo_descuento?: string;
}

export interface NuevaVenta {
  deportista_id?: string;
  items: NuevoItem[];
  metodo?: string;
  pagos?: { metodo: string; monto: number }[];
  valor_recibido?: number;
  /** Anotación de quien cobra (opcional, hasta 300 letras). */
  nota?: string;
  /** Solo si el cliente pide factura electrónica. */
  factura?: ClienteFactura;
}

export interface ItemVendido {
  tipo: TipoLinea;
  producto_id: string | null;
  descripcion: string;
  cantidad: number;
  precio_lista: number;
  precio_cobrado: number;
  subtotal: number;
  motivo_descuento: string | null;
}

export interface VentaRegistrada {
  id: string;
  turno_id: string;
  deportista_nombre: string | null;
  items: ItemVendido[];
  total: number;
  tipo_medio: 'efectivo' | 'otro' | 'mixto';
  metodo: string;
  pagos: PorMetodo[];
  valor_recibido: number | null;
  cambio: number | null;
  ocurrida_en: string;
}

export interface EgresoRegistrado {
  id: string;
  turno_id: string;
  monto: number;
  motivo: string;
  ocurrido_en: string;
}

// ---------------------------------------------------------------------------
// Membresías (fase 3B, parte 1)
// ---------------------------------------------------------------------------
export interface MembresiaActual {
  id: string;
  plan_id: string;
  plan_nombre: string;
  fecha_vencimiento: string;
}

export interface Renovacion {
  precio_lista: number;
  dias: number;
  /** AAAA-MM-DD en que quedaría vencida si se renueva hoy. */
  fecha_vencimiento_nueva: string;
}

export interface PlanVenta {
  id: string;
  nombre: string;
  precio: number;
  duracion_dias: number;
  fecha_vencimiento: string;
}

export interface OpcionesMembresia {
  cliente: import('./ingreso.types').ClienteEvaluado;
  membresia: MembresiaActual | null;
  renovacion: Renovacion | null;
  planes: PlanVenta[];
  /** Por qué no se puede cobrar aquí; se hace en la web. */
  aviso: string | null;
}

export interface NuevoCobroMembresia {
  deportista_id: string;
  accion: 'renovar' | 'vender';
  plan_id?: string;
  precio_cobrado?: number;
  motivo_descuento?: string;
  metodo?: string;
  pagos?: { metodo: string; monto: number }[];
  valor_recibido?: number;
  /** Anotación de quien cobra (opcional, hasta 300 letras). */
  nota?: string;
  /** Solo si el cliente pide factura electrónica. */
  factura?: ClienteFactura;
}

export interface CobroMembresiaRegistrado {
  id: string;
  tipo: 'venta' | 'renovacion';
  turno_id: string;
  membresia_id: string;
  deportista_nombre: string;
  plan_nombre: string;
  fecha_vencimiento_anterior: string | null;
  fecha_vencimiento_nueva: string;
  precio_lista: number;
  precio_cobrado: number;
  tipo_medio: 'efectivo' | 'otro' | 'mixto';
  metodo: string;
  pagos: PorMetodo[];
  valor_recibido: number | null;
  cambio: number | null;
  ocurrida_en: string;
}

export interface MovimientoCaja {
  id: string;
  tipo: 'venta' | 'membresia' | 'egreso';
  ocurrido_en: string;
  concepto: string;
  metodo: string;
  /** Positivo lo que entra, negativo lo que sale. */
  monto: number;
  registrado_por: string | null;
  /** Estado de su envío: pendiente, enviando, aplicada, pendiente_revision, error, retenida. */
  envio: string;
}

export interface CierreDiario {
  fecha: string;
  turnos: ResumenTurno[];
  totales: TotalesCaja;
  efectivo_contado: number;
  diferencia: number;
  turnos_abiertos: number;
  sin_subir: number;
}

/** Ingresos menos gastos del gimnasio en el periodo, tal como lo da el servidor (mismo reporte de la web). */
export interface ResultadoServidor {
  desde: string;
  hasta: string;
  ingresos: number | string;
  gastos: number | string;
  resultado: number | string;
  gastos_por_categoria: Record<string, number | string>;
}

/** Cuadre mensual (E-35): el del gimnasio con red y, siempre, lo de esta estación. */
export interface CuadreMensual {
  /** AAAA-MM */
  mes: string;
  desde: string;
  hasta: string;
  servidor: ResultadoServidor | null;
  aviso: string | null;
  estacion: { turnos: number; totales: TotalesCaja; sin_subir: number };
}
