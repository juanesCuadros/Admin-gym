const ETIQUETAS: Record<string, string> = { nequi: 'Nequi', daviplata: 'Daviplata', breb: 'Bre-B', llave: 'Llave' };

/** Nombre para mostrar del tipo de llave (`breb` → "Bre-B"). */
export const etiquetaLlave = (tipo: string) => ETIQUETAS[tipo] ?? tipo;
