// Fechas de negocio en Bogotá y dinero en COP. Colombia no tiene horario de verano (siempre UTC-5), así que no
// dependemos del soporte de zonas horarias de Intl en el motor JS del celular.

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

const BOGOTA_MS = -5 * 60 * 60 * 1000;

/** Hoy en Bogotá, como YYYY-MM-DD. */
export const hoyBogota = (): string => new Date(Date.now() + BOGOTA_MS).toISOString().slice(0, 10);

/** "2026-12-02" → "2 de diciembre de 2026". */
export const fechaLarga = (iso?: string | null): string => {
  if (!iso) return '—';
  const [a, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!a || !m || !d) return iso;
  return `${d} de ${MESES[m - 1]} de ${a}`;
};

/** "2026-12-17" → "17 de diciembre" si es de este año; si no, con el año. */
export const fechaCorta = (iso?: string | null): string => {
  if (!iso) return '—';
  const [a, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!a || !m || !d) return iso;
  const esteAno = Number(hoyBogota().slice(0, 4));
  return a === esteAno ? `${d} de ${MESES[m - 1]}` : `${d} de ${MESES[m - 1]} de ${a}`;
};

/** Fecha y hora de un timestamp (ISO con zona) en Bogotá: "2 de diciembre de 2026, 6:05 p. m.". */
export const fechaHoraBogota = (iso?: string | null): string => {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const b = new Date(t + BOGOTA_MS);
  const h = b.getUTCHours();
  const min = String(b.getUTCMinutes()).padStart(2, '0');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${fechaLarga(b.toISOString())}, ${h12}:${min} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};

/** 90000 → "$ 90.000" (COP enteros). */
export const cop = (valor?: number | string | null): string => {
  const n = Math.round(Number(valor ?? 0));
  if (!Number.isFinite(n)) return '$ 0';
  const signo = n < 0 ? '-' : '';
  const miles = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${signo}$ ${miles}`;
};

/** "hace 5 min", "hace 3 h", "hace 2 días" para mostrar qué tan viejo es un dato guardado. */
export const haceCuanto = (iso?: string | null): string => {
  if (!iso) return '';
  const seg = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seg < 90) return 'hace un momento';
  if (seg < 3600) return `hace ${Math.round(seg / 60)} min`;
  if (seg < 86400) return `hace ${Math.round(seg / 3600)} h`;
  const dias = Math.round(seg / 86400);
  return dias === 1 ? 'hace 1 día' : `hace ${dias} días`;
};

/** Días entre dos fechas YYYY-MM-DD (b - a). */
export const diasEntre = (a?: string | null, b?: string | null): number | null => {
  if (!a || !b) return null;
  const ta = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const tb = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round((tb - ta) / 86400000);
};

/** Lunes a domingo de la semana de hoy en Bogotá, como YYYY-MM-DD. */
export const semanaActualBogota = (): string[] => {
  const hoy = new Date(`${hoyBogota()}T00:00:00Z`);
  const desdeLunes = (hoy.getUTCDay() + 6) % 7;
  const lunes = hoy.getTime() - desdeLunes * 86400000;
  return Array.from({ length: 7 }, (_, i) => new Date(lunes + i * 86400000).toISOString().slice(0, 10));
};

/** Fecha corta en Bogotá de un timestamp con zona: "17 de diciembre". */
export const fechaCortaBogota = (iso?: string | null): string => {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return fechaCorta(new Date(t + BOGOTA_MS).toISOString());
};

/*
 * Limpieza de textos que llegan "de relleno".
 * Cuando se cargan datos desde la documentación de la API (Swagger), los campos que no se cambian se envían
 * con el texto de ejemplo "string" (y los números en 0). La app no debe mostrar eso: lo trata como vacío.
 */
const RELLENOS = new Set(['string', 'null', 'undefined', 'none', 'n/a', 'na', '-', '--', '—', 'texto', 'example', 'ejemplo']);

/** El texto limpio, o null si está vacío o es un valor de relleno ("string", "null", "-", …). */
export const textoReal = (valor?: string | null): string | null => {
  if (valor == null) return null;
  const limpio = String(valor).trim();
  if (!limpio || RELLENOS.has(limpio.toLowerCase())) return null;
  return limpio;
};

/** Una URL http(s) válida, o null (vacía, "string" o sin http:// / https://). */
export const urlReal = (valor?: string | null): string | null => {
  const t = textoReal(valor);
  return t && /^https?:\/\/\S+$/i.test(t) ? t : null;
};

/** Un número mayor que cero, o null (Swagger manda 0 por defecto). */
export const numeroReal = (valor?: number | null): number | null =>
  typeof valor === 'number' && Number.isFinite(valor) && valor > 0 ? valor : null;

/** Primera letra en mayúscula ("efectivo" → "Efectivo"). */
export const capitalizar = (valor?: string | null): string => {
  const t = (valor ?? '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
};
