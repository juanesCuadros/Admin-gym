import { apiClient } from './client';
import type { EstadoRevision, ListadoRevisiones, MembresiaDestino, Revision, RevisarRevisionRequest } from '../types/revisiones.types';

/** Bandeja "Por revisar" de las estaciones de escritorio. Solo el Jefe (contrato E.5). */
export const revisionesService = {
  async listar(estado: EstadoRevision, limit: number, offset: number): Promise<ListadoRevisiones> {
    const res = await apiClient.get<ListadoRevisiones>('/sync/revisiones', { params: { estado, limit, offset } });
    return res.data;
  },

  /**
   * Cierra una revisión: visto (sin dinero), aplicar, ajustar o anular con devolución. La nota es obligatoria y
   * solo se revisa una vez. La clave evita que un doble envío resuelva (o devuelva dinero) dos veces.
   */
  async revisar(id: string, datos: RevisarRevisionRequest, clave: string): Promise<Revision> {
    const res = await apiClient.post<Revision>(`/sync/revisiones/${id}/revisar`, datos, {
      headers: { 'X-Idempotency-Key': clave },
    });
    return res.data;
  },

  /** Membresías vigentes del cliente a las que se pueden pasar los días de un pago. */
  async destinos(id: string): Promise<MembresiaDestino[]> {
    const res = await apiClient.get<MembresiaDestino[]>(`/sync/revisiones/${id}/destinos`);
    return res.data;
  },
};
