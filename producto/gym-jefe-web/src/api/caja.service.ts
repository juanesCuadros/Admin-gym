import { facturacionService } from './facturacion.service';
import { apiClient, toApiError } from './client';
import {
  AbrirTurnoRequest,
  CerrarTurnoRequest,
  CierreForzadoRequest,
  CerrarTurnoAjenoRequest,
  TurnoResumenDto,
  FiltrosTurnos,
  ListadoTurnosResponse,
  RegistrarVentaRequest,
  VentaResponseDto,
  RegistrarPagoMembresiaRequest,
  PagoMembresiaResponseDto,
  RegistrarEgresoRequest,
  EgresoResponseDto,
  HistorialMovimientosTurnoResponse,
  PreciosPasesResponse,
} from '../types/caja.types';

/** Contrato 1.5 (C-03): misma clave en el reintento = la operación no se repite. */
const conClave = (idempotencyKey: string) => ({ headers: { 'X-Idempotency-Key': idempotencyKey } });

/**
 * Anular un cobro facturado y aceptado deja una nota crédito pendiente: se envía a la DIAN sin esperar.
 * Si Factus no responde, el servidor la reintenta. La anulación nunca espera a Factus (decisión 4).
 */
function enviarNotaCredito(respuesta: { nota_credito_id?: string | null } | null | undefined) {
  if (respuesta?.nota_credito_id) facturacionService.transmitirNota(respuesta.nota_credito_id).catch(() => undefined);
}

export const cajaService = {
  /** Precio configurado de los pases (Configuración · Parámetros). */
  async getPreciosPases(): Promise<PreciosPasesResponse> {
    const response = await apiClient.get<PreciosPasesResponse>('/caja/precios-pases');
    return response.data;
  },

  async abrirTurno(data: AbrirTurnoRequest, idempotencyKey: string): Promise<TurnoResumenDto> {
    const response = await apiClient.post<TurnoResumenDto>('/caja/turnos/abrir', data, conClave(idempotencyKey));
    return response.data;
  },

  /**
   * Turno abierto del gimnasio (turno único, contrato 1.1): puede ser de otra persona (`es_propio: false`).
   * `null` cuando no hay turno abierto: el backend lo responde como 404 `NO_HAY_TURNO_ABIERTO`.
   */
  async getTurnoActual(): Promise<TurnoResumenDto | null> {
    try {
      const response = await apiClient.get<TurnoResumenDto>('/caja/turnos/actual');
      return response.data;
    } catch (err) {
      const e = toApiError(err);
      if (e.status === 404 && e.codigo === 'NO_HAY_TURNO_ABIERTO') return null;
      throw e;
    }
  },

  async cerrarTurno(data: CerrarTurnoRequest, idempotencyKey: string): Promise<TurnoResumenDto> {
    const response = await apiClient.post<TurnoResumenDto>('/caja/turnos/cerrar', data, conClave(idempotencyKey));
    return response.data;
  },

  /** Contrato 1.1: cierra el turno que abrió otra persona; el descuadre queda a nombre de quien lo abrió. */
  async cerrarTurnoAjeno(turnoId: string, data: CerrarTurnoAjenoRequest, idempotencyKey: string): Promise<TurnoResumenDto> {
    const response = await apiClient.post<TurnoResumenDto>(
      `/caja/turnos/${turnoId}/cerrar-ajeno`,
      data,
      conClave(idempotencyKey)
    );
    return response.data;
  },

  async cierreForzado(turnoId: string, data: CierreForzadoRequest, idempotencyKey: string): Promise<TurnoResumenDto> {
    const response = await apiClient.post<TurnoResumenDto>(
      `/caja/turnos/${turnoId}/cierre-forzado`,
      data,
      conClave(idempotencyKey)
    );
    return response.data;
  },

  /** Turnos cerrados (GW-RF-10, GW-RF-13). Las fechas son días de Bogotá sobre la apertura del turno. */
  async listarTurnos(params: FiltrosTurnos): Promise<ListadoTurnosResponse> {
    const response = await apiClient.get<ListadoTurnosResponse>('/caja/turnos', { params });
    return response.data;
  },

  /** GW-RF-10 CA2: solo el Jefe. El arqueo no cambia. */
  async revisarTurno(turnoId: string, nota: string): Promise<void> {
    await apiClient.post(`/caja/turnos/${turnoId}/revision`, { nota });
  },

  async getMovimientos(turnoId: string): Promise<HistorialMovimientosTurnoResponse> {
    const response = await apiClient.get<HistorialMovimientosTurnoResponse>(`/caja/turnos/${turnoId}/movimientos`);
    return response.data;
  },

  async registrarVenta(data: RegistrarVentaRequest, idempotencyKey: string): Promise<VentaResponseDto> {
    const response = await apiClient.post<VentaResponseDto>('/caja/ventas', data, {
      headers: {
        'X-Idempotency-Key': idempotencyKey,
      },
    });
    return response.data;
  },

  async anularVenta(
    ventaId: string,
    motivo: string,
    tipoMedioReembolso: 'efectivo' | 'otro',
    idempotencyKey: string
  ): Promise<any> {
    const response = await apiClient.post(
      `/caja/ventas/${ventaId}/anular`,
      { motivo, tipo_medio_reembolso: tipoMedioReembolso },
      conClave(idempotencyKey)
    );
    enviarNotaCredito(response.data);
    return response.data;
  },

  async registrarPagoMembresia(data: RegistrarPagoMembresiaRequest, idempotencyKey: string): Promise<PagoMembresiaResponseDto> {
    const response = await apiClient.post<PagoMembresiaResponseDto>('/caja/pagos-membresia', data, {
      headers: {
        'X-Idempotency-Key': idempotencyKey,
      },
    });
    return response.data;
  },

  async anularPagoMembresia(pagoId: string, motivo: string, idempotencyKey: string): Promise<any> {
    const response = await apiClient.post(`/caja/pagos-membresia/${pagoId}/anular`, { motivo }, conClave(idempotencyKey));
    enviarNotaCredito(response.data);
    return response.data;
  },

  async registrarEgreso(data: RegistrarEgresoRequest, idempotencyKey: string): Promise<EgresoResponseDto> {
    const response = await apiClient.post<EgresoResponseDto>('/caja/egresos', data, conClave(idempotencyKey));
    return response.data;
  },
};
