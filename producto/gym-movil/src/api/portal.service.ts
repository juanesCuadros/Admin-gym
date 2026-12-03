import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from './client';
import type {
  AlertasSocio,
  CredencialGuardada,
  CredencialPortal,
  FinanzasPortal,
  LlavePagoPortal,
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
  /** Ruta del módulo de la web (`modules/llave_pago`). Mientras no esté unida responde 404: no se muestra nada. */
  obtenerLlavePago: async (): Promise<LlavePagoPortal> => {
    const res = await apiClient.get<LlavePagoPortal>('/pagos/llave-portal');
    return res.data;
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
