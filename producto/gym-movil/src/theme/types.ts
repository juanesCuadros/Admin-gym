// Identidad visual del gimnasio. Antes de entrar se usa la de GymDesk: sin sesión no se revela el gimnasio.
export interface TenantTheme {
  gym_name: string;
  logo_url: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
}

/** Modo de color de la app. Lo elige el socio con el botón de sol/luna en Inicio y se guarda en el teléfono. */
export type ModoColor = 'claro' | 'oscuro';

export interface ThemeColors {
  /** Color del gimnasio: es el único color fuerte de la app (botones principales, pestaña activa). */
  primary: string;
  /** El color del gimnasio muy suave, para fondos de botones secundarios y días marcados. */
  primarySoft: string;
  /** Texto sobre el color del gimnasio. */
  onPrimary: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
  surfaceSubtle: string;
  card: string;
  /** Fondo de las cajas de texto. */
  field: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  borderLight: string;
  /** Velo detrás de las hojas que suben desde abajo. */
  overlay: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  error: string;
  errorSoft: string;
  info: string;
  infoSoft: string;
}

export const DEFAULT_THEME: TenantTheme = {
  gym_name: 'GymDesk',
  logo_url: null,
  primary_color: '#FF5722',
  secondary_color: '#121212',
  accent_color: '#00E676',
};
