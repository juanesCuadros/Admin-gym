import { apiClient } from './client';
import type {
  ActualizarFacturacionRequest,
  AlertasResponse,
  ClienteFactura,
  EstadoFacturacion,
  EstadoFactura,
  FacturaDetalle,
  FacturaListaItem,
  FacturaResumen,
  GuardarLlaveRequest,
  LlavePago,
  NotaCredito,
} from '../types/facturacion.types';

export const facturacionService = {
  /** Estado sin credenciales: caja lo consulta para ofrecer "Factura electrónica". */
  async estado(): Promise<EstadoFacturacion> {
    return (await apiClient.get<EstadoFacturacion>('/facturacion/estado')).data;
  },

  /** Solo el Jefe: IVA por tipo de ítem y código DIAN de cada medio de pago. */
  async actualizarConfig(data: ActualizarFacturacionRequest): Promise<EstadoFacturacion> {
    return (await apiClient.put<EstadoFacturacion>('/facturacion/config', data)).data;
  },

  async listar(params: {
    estado?: EstadoFactura;
    desde?: string;
    hasta?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: FacturaListaItem[]; total: number }> {
    return (await apiClient.get('/facturacion/facturas', { params })).data;
  },

  async detalle(id: string): Promise<FacturaDetalle> {
    return (await apiClient.get<FacturaDetalle>(`/facturacion/facturas/${id}`)).data;
  },

  /** Transmite ahora (espera a Factus ~15 s). Después de cobrar y en "Reintentar". */
  async transmitir(id: string): Promise<FacturaResumen> {
    const res = await apiClient.post<FacturaResumen>(`/facturacion/facturas/${id}/transmitir`, null, {
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      timeout: 40000,
    });
    return res.data;
  },

  async facturarDespues(
    data: { venta_id?: string; pago_membresia_id?: string; cliente: ClienteFactura },
    clave: string
  ): Promise<FacturaResumen> {
    return (await apiClient.post<FacturaResumen>('/facturacion/facturas', data, { headers: { 'X-Idempotency-Key': clave } })).data;
  },

  async corregirCliente(id: string, cliente: ClienteFactura): Promise<FacturaResumen> {
    return (await apiClient.patch<FacturaResumen>(`/facturacion/facturas/${id}/cliente`, { cliente })).data;
  },

  async enviarCorreo(id: string, correo?: string): Promise<{ mensaje: string }> {
    return (await apiClient.post(`/facturacion/facturas/${id}/enviar-correo`, { correo: correo || null })).data;
  },

  async transmitirNota(id: string): Promise<NotaCredito> {
    const res = await apiClient.post<NotaCredito>(`/facturacion/notas-credito/${id}/transmitir`, null, {
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      timeout: 40000,
    });
    return res.data;
  },
};

export const llavesPagoService = {
  async listar(): Promise<LlavePago[]> {
    return (await apiClient.get<LlavePago[]>('/pagos/llaves')).data;
  },
  async crear(data: GuardarLlaveRequest): Promise<LlavePago> {
    return (await apiClient.post<LlavePago>('/pagos/llaves', data)).data;
  },
  async editar(id: string, data: GuardarLlaveRequest): Promise<LlavePago> {
    return (await apiClient.put<LlavePago>(`/pagos/llaves/${id}`, data)).data;
  },
  async eliminar(id: string): Promise<void> {
    await apiClient.delete(`/pagos/llaves/${id}`);
  },
  async subirQr(id: string, archivo: File): Promise<LlavePago> {
    const form = new FormData();
    form.append('archivo', archivo);
    return (await apiClient.post<LlavePago>(`/pagos/llaves/${id}/qr`, form)).data;
  },
  async quitarQr(id: string): Promise<LlavePago> {
    return (await apiClient.delete<LlavePago>(`/pagos/llaves/${id}/qr`)).data;
  },
};

export const alertasService = {
  async listar(params?: { tipo?: string; incluir_atendidas?: boolean }): Promise<AlertasResponse> {
    return (await apiClient.get<AlertasResponse>('/alertas', { params })).data;
  },
  async resumen(): Promise<AlertasResponse> {
    return (await apiClient.get<AlertasResponse>('/alertas/resumen')).data;
  },
  async atender(clave: string, nota?: string): Promise<void> {
    await apiClient.post('/alertas/atender', { clave, nota: nota || null });
  },
};
