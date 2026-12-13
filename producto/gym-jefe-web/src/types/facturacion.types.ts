/** Facturación electrónica DIAN (Factus), llaves de pago y alertas — docs/PLAN-LINEA-WEB-2026-12.md. */

export type TipoDocumentoFactura = 'CC' | 'CE' | 'TI' | 'PAS' | 'PPT' | 'RC' | 'NIT';
export type TarifaIva = '19' | '5' | 'excluido' | null;
export type TipoItemFactura = 'membresia' | 'pase' | 'producto';
export type EstadoFactura = 'pendiente' | 'en_transmision' | 'aceptada' | 'rechazada' | 'cancelada';

export interface ClienteFactura {
  tipo_documento: TipoDocumentoFactura;
  documento: string;
  dv?: string | null;
  nombre: string;
  correo?: string | null;
  telefono?: string | null;
  direccion?: string | null;
}

/** Campo `factura` de un cobro: solo cuando el cliente pide factura electrónica. */
export interface SolicitudFactura {
  cliente?: ClienteFactura;
}

export interface FacturaResumen {
  id: string;
  estado: EstadoFactura;
  numero?: string | null;
  cufe?: string | null;
  qr_url?: string | null;
  public_url?: string | null;
  motivo?: string | null;
  observaciones_dian?: string | null;
  venta_id?: string | null;
  pago_membresia_id?: string | null;
  total: number;
  created_at: string;
}

export interface NotaCredito {
  id: string;
  estado: 'pendiente' | 'en_transmision' | 'aceptada' | 'rechazada';
  numero?: string | null;
  cufe?: string | null;
  qr_url?: string | null;
  motivo?: string | null;
  motivo_anulacion: string;
  total: number;
  intentos: number;
  created_at: string;
}

export interface FacturaListaItem extends FacturaResumen {
  cliente_nombre: string;
  cliente_documento: string;
  intentos: number;
  nota_credito_estado?: string | null;
}

export interface FacturaDetalle extends FacturaResumen {
  cliente: ClienteFactura;
  items: { name: string; quantity: string; price: string; taxes: { code: string; rate: string; is_excluded?: boolean }[] }[];
  pagos: { payment_method_code: string; amount: string }[];
  intentos: number;
  ultimo_intento_en?: string | null;
  aceptada_en?: string | null;
  origen: 'web' | 'estacion';
  solicitada_por_nombre?: string | null;
  nota_credito?: NotaCredito | null;
}

export interface FaltanteFacturacion {
  codigo: string;
  mensaje: string;
}

export interface EstadoFacturacion {
  activa: boolean;
  habilitada: boolean;
  ambiente: 'pruebas' | 'produccion';
  nit?: string | null;
  razon_social?: string | null;
  rango_prefijo?: string | null;
  resolucion_vence?: string | null;
  impuestos: Record<TipoItemFactura, TarifaIva>;
  medios_dian: Record<string, string>;
  metodos_pago: string[];
  faltantes: FaltanteFacturacion[];
  tipos_sin_iva: TipoItemFactura[];
  codigos_medio: Record<string, string>;
  version: number;
}

export interface ActualizarFacturacionRequest {
  version: number;
  impuestos: Record<TipoItemFactura, TarifaIva>;
  medios_dian: Record<string, string>;
}

// ---- Llaves de pago ----
export type TipoLlave = 'nequi' | 'daviplata' | 'breb' | 'llave';

export interface LlavePago {
  id: string;
  tipo: TipoLlave;
  valor: string;
  titular?: string | null;
  metodo: string;
  orden: number;
  activa: boolean;
  qr_url?: string | null;
}

export interface GuardarLlaveRequest {
  tipo: TipoLlave;
  valor: string;
  titular?: string | null;
  metodo: string;
  orden?: number;
  activa?: boolean;
}

// ---- Alertas ----
export type SeveridadAlerta = 'info' | 'aviso' | 'critica';

export interface Alerta {
  clave: string;
  tipo: string;
  severidad: SeveridadAlerta;
  titulo: string;
  detalle: string;
  entidad: string;
  entidad_id?: string | null;
  fecha_referencia?: string | null;
  dias?: number | null;
  datos: Record<string, unknown>;
  permiso_requerido: { submodulo: string; accion: string };
  atendida: boolean;
  atendida_en?: string | null;
  atendida_por?: string | null;
}

export interface AlertasResponse {
  generado_en: string;
  total: number;
  por_tipo: Record<string, number>;
  items: Alerta[];
}
