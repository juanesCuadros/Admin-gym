import { apiClient } from './client';
import {
  EjerciciosPaginadosResponse,
  EjercicioResponse,
  CrearEjercicioPropioRequest,
  PlantillasPaginadasResponse,
  RutinaPlantillaResponse,
  CrearPlantillaRequest,
  AsignarRutinaRequest,
  PersonalizarRutinaAsignadaRequest,
  RutinaAsignadaResponse,
} from '../types/entrenamiento.types';

export const entrenamientoService = {
  // Ejercicios
  async getEjercicios(params?: {
    skip?: number;
    limit?: number;
    grupo_muscular?: string;
    propio?: boolean;
    solo_activos?: boolean;
  }): Promise<EjerciciosPaginadosResponse> {
    const response = await apiClient.get<EjerciciosPaginadosResponse>('/entrenamiento/ejercicios', { params });
    return response.data;
  },

  /**
   * Todos los ejercicios activos en la sede (globales y propios), para elegirlos al armar una plantilla.
   * La API entrega máximo 100 por página, así que se piden las páginas necesarias.
   */
  async getTodosLosEjercicios(): Promise<EjercicioResponse[]> {
    const todos: EjercicioResponse[] = [];
    for (let pagina = 0; pagina < 20; pagina++) {
      const response = await apiClient.get<EjerciciosPaginadosResponse>('/entrenamiento/ejercicios', {
        params: { skip: pagina * 100, limit: 100, solo_activos_sede: true },
      });
      todos.push(...response.data.items);
      if (todos.length >= response.data.total || response.data.items.length === 0) break;
    }
    return todos;
  },

  async crearEjercicio(data: CrearEjercicioPropioRequest): Promise<EjercicioResponse> {
    const response = await apiClient.post<EjercicioResponse>('/entrenamiento/ejercicios', data);
    return response.data;
  },

  async cambiarEstadoEjercicio(id: string, activo: boolean): Promise<any> {
    const response = await apiClient.patch(`/entrenamiento/ejercicios/${id}/estado`, { activo });
    return response.data;
  },

  // Plantillas
  async getPlantillas(params?: { skip?: number; limit?: number; busqueda?: string }): Promise<PlantillasPaginadasResponse> {
    const response = await apiClient.get<PlantillasPaginadasResponse>('/entrenamiento/plantillas', { params });
    return response.data;
  },

  async getPlantilla(id: string): Promise<RutinaPlantillaResponse> {
    const response = await apiClient.get<RutinaPlantillaResponse>(`/entrenamiento/plantillas/${id}`);
    return response.data;
  },

  async crearPlantilla(data: CrearPlantillaRequest): Promise<RutinaPlantillaResponse> {
    const response = await apiClient.post<RutinaPlantillaResponse>('/entrenamiento/plantillas', data);
    return response.data;
  },

  // Rutinas Asignadas
  // Rutas según `app/modules/entrenamiento/router.py`.
  async asignarRutina(data: AsignarRutinaRequest): Promise<RutinaAsignadaResponse> {
    const response = await apiClient.post<RutinaAsignadaResponse>('/entrenamiento/asignar-rutina', data);
    return response.data;
  },

  async getRutinasDeportista(deportistaId: string, soloActivas = false): Promise<RutinaAsignadaResponse[]> {
    const response = await apiClient.get<RutinaAsignadaResponse[]>(
      `/entrenamiento/deportistas/${deportistaId}/rutinas`,
      { params: { solo_activas: soloActivas } }
    );
    return response.data;
  },

  async getRutinaAsignada(id: string): Promise<RutinaAsignadaResponse> {
    const response = await apiClient.get<RutinaAsignadaResponse>(`/entrenamiento/rutinas-asignadas/${id}`);
    return response.data;
  },

  /** Activa o archiva una rutina asignada. */
  async cambiarEstadoRutina(id: string, activa: boolean): Promise<RutinaAsignadaResponse> {
    const response = await apiClient.patch<RutinaAsignadaResponse>(`/entrenamiento/rutinas-asignadas/${id}/estado`, {
      activa,
    });
    return response.data;
  },

  async personalizarRutina(
    rutinaAsignadaId: string,
    data: PersonalizarRutinaAsignadaRequest
  ): Promise<RutinaAsignadaResponse> {
    const response = await apiClient.put<RutinaAsignadaResponse>(
      `/entrenamiento/rutinas-asignadas/${rutinaAsignadaId}/personalizar`,
      data
    );
    return response.data;
  },
};
