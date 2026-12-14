import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from './client';
import type {
  AlertasSocio,
  CredencialGuardada,
  CredencialPortal,
  FinanzasPortal,
  LlavesPortal,
  RutinasPortal,
} from '../types/portal';

const K_QR = '@gymdesk_qr_entrada';

export const portalService = {
  obtenerCredencial: async (): Promise<CredencialPortal> => {
    const res = await apiClient.get<CredencialPortal>('/portal/credencial');
    return res.data;
  },
  obtenerFinanzas: async (): Promise<FinanzasPortal> => {
    const res = await apiClient.get<FinanzasPortal>('/portal/finanzas');
    return res.data;
  },
  obtenerRutina: async (): Promise<RutinasPortal> => {
    const res = await apiClient.get<RutinasPortal>('/portal/rutina');
    return res.data;
  },
  obtenerAlertas: async (): Promise<AlertasSocio> => {
    const res = await apiClient.get<AlertasSocio>('/portal/alertas');
    return res.data;
  },
  /** Llaves del gimnasio para pagar (docs/CONTRATOS-API.md §W.2). Si aún no hay ninguna, `llaves` viene vacío. */
  obtenerLlavesPago: async (): Promise<LlavesPortal> => {
    const res = await apiClient.get<LlavesPortal>('/pagos/llaves-portal');
    // El servidor manda el QR como ruta relativa (`/api/v1/...`); el celular necesita la URL completa.
    const raiz = (apiClient.defaults.baseURL || '').replace(/\/api\/v1\/?$/, '');
    const absoluta = (u?: string | null) => (u && u.startsWith('/') ? `${raiz}${u}` : u || null);
    return { ...res.data, llaves: res.data.llaves.map((l) => ({ ...l, qr_url: absoluta(l.qr_url) })) };
  },
};

/**
 * Último QR de entrada guardado en el celular, para mostrarlo sin señal en la puerta. No es un riesgo guardarlo:
 * la estación rechaza un QR de una serie anterior (E-44). Se borra al cerrar sesión o si el socio ya no tiene plan.
 */
export const qrGuardado = {
  leer: async (): Promise<CredencialGuardada | null> => {
    try {
      const s = await AsyncStorage.getItem(K_QR);
      return s ? (JSON.parse(s) as CredencialGuardada) : null;
    } catch {
      return null;
    }
  },
  guardar: async (c: CredencialPortal): Promise<CredencialGuardada> => {
    const g: CredencialGuardada = { ...c, guardado_en: new Date().toISOString() };
    await AsyncStorage.setItem(K_QR, JSON.stringify(g)).catch(() => {});
    return g;
  },
  olvidar: async (): Promise<void> => {
    await AsyncStorage.removeItem(K_QR).catch(() => {});
  },
};
