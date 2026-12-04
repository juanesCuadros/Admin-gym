import type { EstadoActualizacion } from '../types/estacion.types';
import { invocar } from './tauri';

/** Actualizaciones firmadas de GymDesk (fase 6). Solo se instalan sin turno de caja abierto. */
export const actualizacionService = {
  buscar: () => invocar<EstadoActualizacion>('actualizacion_buscar'),
  /** Descarga, instala y reinicia GymDesk. Falla con CAJA_ABIERTA si hay un turno abierto. */
  instalar: () => invocar<void>('actualizacion_instalar'),
};
