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
