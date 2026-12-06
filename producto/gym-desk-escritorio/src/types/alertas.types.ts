/** Alerta interna del gimnasio, como la manda el servidor (`GET /sync/alertas`). */
export interface Alerta {
  clave: string;
  tipo: string;
  severidad: 'info' | 'aviso' | 'critica';
  titulo: string;
  detalle: string;
  entidad: string;
  entidad_id: string | null;
  fecha_referencia: string | null;
  dias: number | null;
  permiso_requerido: { submodulo: string; accion: string };
}

/** Las alertas que la persona con sesión puede ver, de lo último que se descargó. */
export interface AlertasVisibles {
  /** Cuándo las calculó el servidor; null si esta estación aún no recibió ninguna. */
  generado_en: string | null;
  items: Alerta[];
  ocultas: number;
}
