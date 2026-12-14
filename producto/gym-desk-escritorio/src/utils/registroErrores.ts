import { estacionService } from '../api/estacion.service';

/**
 * Los errores de la interfaz que nadie atrapa van al registro de la estación (fase 6). El núcleo en Rust quita
 * correos, documentos y claves antes de guardarlos, y los sube al servidor cuando hay red.
 */
export function vigilarErroresDeInterfaz(): void {
  window.addEventListener('error', (e) => {
    const lugar = e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : '';
    void estacionService.registrarErrorInterfaz('ERROR_INTERFAZ', `${e.message}${lugar}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { codigo?: string; mensaje?: string; message?: string } | undefined;
    // Los errores de negocio ya llegan con su código y su mensaje para el usuario: no son fallas.
    if (r && typeof r === 'object' && 'codigo' in r && r.codigo !== 'ERROR_INTERNO') return;
    void estacionService.registrarErrorInterfaz('PROMESA_SIN_ATRAPAR', String(r?.message ?? r?.mensaje ?? r));
  });
}
