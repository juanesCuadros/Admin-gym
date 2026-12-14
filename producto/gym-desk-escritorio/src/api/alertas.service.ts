import type { AlertasVisibles } from '../types/alertas.types';
import { invocar } from './tauri';

/** Alertas internas: salen de lo último descargado (también sin red); marcar una como atendida exige conexión. */
export const alertasService = {
  listar: () => invocar<AlertasVisibles>('alertas_listar'),
  atender: (clave: string, nota?: string) => invocar<void>('alertas_atender', { clave, nota: nota?.trim() || null }),
};
