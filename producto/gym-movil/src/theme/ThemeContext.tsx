import React, { createContext, useContext, useEffect, useState, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_THEME, ModoColor, TenantTheme, ThemeColors } from './types';

interface ThemeContextValue {
  theme: TenantTheme;
  colors: ThemeColors;
  setTenantTheme: (theme: Partial<TenantTheme>) => Promise<void>;
  resetTheme: () => Promise<void>;
  isLoadingTheme: boolean;
  /** Modo de color actual (claro u oscuro). */
  modo: ModoColor;
  esOscuro: boolean;
  /** Cambia entre claro y oscuro y lo recuerda en el teléfono. */
  alternarModo: () => void;
}

const STORAGE_THEME_KEY = '@gymos_tenant_theme';
const STORAGE_MODO_KEY = '@gymos_modo_color';

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/** "#FF5722" + 0.14 → "#FF572224". Si el color no es hex, se devuelve igual. */
export const conAlfa = (color: string, alfa: number): string => {
  const limpio = color.trim();
  const corto = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(limpio);
  const hex = corto ? `#${corto[1]}${corto[1]}${corto[2]}${corto[2]}${corto[3]}${corto[3]}` : limpio;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return color;
  const a = Math.round(Math.min(1, Math.max(0, alfa)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${a}`;
};

// Neutros de cada modo. El color del gimnasio se pone encima (white-labeling dinámico).
const CLARO = {
  background: '#F6F6F4',
  surface: '#FFFFFF',
  surfaceSubtle: '#F0F0EE',
  card: '#FFFFFF',
  field: '#F6F6F4',
  text: '#17171A',
  textSecondary: '#5E5E63',
  textMuted: '#8A8A8F',
  border: '#EAEAE7',
  borderLight: '#DADAD6',
  overlay: 'rgba(20, 20, 22, 0.45)',
  success: '#15803D',
  successSoft: '#E7F5EC',
  warning: '#B45309',
  warningSoft: '#FDF1E2',
  error: '#B91C1C',
  errorSoft: '#FDECEC',
  info: '#0369A1',
  infoSoft: '#E6F2FA',
};

const OSCURO = {
  background: '#0E0E10',
  surface: '#18181B',
  surfaceSubtle: '#222226',
  card: '#18181B',
  field: '#111113',
  text: '#F2F2F3',
  textSecondary: '#A3A3A8',
  textMuted: '#7C7C82',
  border: '#27272B',
  borderLight: '#3A3A40',
  overlay: 'rgba(0, 0, 0, 0.6)',
  success: '#4ADE80',
  successSoft: '#16301F',
  warning: '#FBBF24',
  warningSoft: '#33280F',
  error: '#F87171',
  errorSoft: '#3A1A1A',
  info: '#38BDF8',
  infoSoft: '#102A38',
};

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setTheme] = useState<TenantTheme>(DEFAULT_THEME);
  const [modo, setModo] = useState<ModoColor>('claro');
  const [isLoadingTheme, setIsLoadingTheme] = useState<boolean>(true);

  // Carga inicial del branding y del modo guardados para arranque instantáneo (Offline / Splash)
  useEffect(() => {
    const loadCachedTheme = async () => {
      try {
        const [cached, modoGuardado] = await Promise.all([
          AsyncStorage.getItem(STORAGE_THEME_KEY),
          AsyncStorage.getItem(STORAGE_MODO_KEY),
        ]);
        if (cached) {
          const parsed = JSON.parse(cached);
          setTheme((prev) => ({ ...prev, ...parsed }));
        }
        if (modoGuardado === 'claro' || modoGuardado === 'oscuro') {
          setModo(modoGuardado);
        }
      } catch (err) {
        console.warn('[ThemeContext] Error al cargar tema en cache:', err);
      } finally {
        setIsLoadingTheme(false);
      }
    };
    loadCachedTheme();
  }, []);

  const setTenantTheme = async (newTheme: Partial<TenantTheme>) => {
    setTheme((prev) => {
      const updated: TenantTheme = {
        ...prev,
        ...newTheme,
        primary_color: newTheme.primary_color || prev.primary_color || DEFAULT_THEME.primary_color,
        secondary_color: newTheme.secondary_color || prev.secondary_color || DEFAULT_THEME.secondary_color,
        accent_color: newTheme.accent_color || prev.accent_color || DEFAULT_THEME.accent_color,
      };
      AsyncStorage.setItem(STORAGE_THEME_KEY, JSON.stringify(updated)).catch((e) =>
        console.warn('[ThemeContext] Error guardando tema:', e)
      );
      return updated;
    });
  };

  const resetTheme = async () => {
    setTheme(DEFAULT_THEME);
    await AsyncStorage.removeItem(STORAGE_THEME_KEY).catch(() => {});
  };

  const alternarModo = () => {
    setModo((prev) => {
      const siguiente: ModoColor = prev === 'oscuro' ? 'claro' : 'oscuro';
      AsyncStorage.setItem(STORAGE_MODO_KEY, siguiente).catch(() => {});
      return siguiente;
    });
  };

  const esOscuro = modo === 'oscuro';

  // Paleta: neutros del modo + color del gimnasio.
  const colors: ThemeColors = useMemo(() => {
    const primary = theme.primary_color || DEFAULT_THEME.primary_color;
    const secondary = theme.secondary_color || DEFAULT_THEME.secondary_color;
    const accent = theme.accent_color || DEFAULT_THEME.accent_color;
    const base = esOscuro ? OSCURO : CLARO;

    return {
      ...base,
      primary,
      primarySoft: conAlfa(primary, esOscuro ? 0.2 : 0.12),
      onPrimary: '#FFFFFF',
      secondary,
      accent,
    };
  }, [theme.primary_color, theme.secondary_color, theme.accent_color, esOscuro]);

  return (
    <ThemeContext.Provider
      value={{ theme, colors, setTenantTheme, resetTheme, isLoadingTheme, modo, esOscuro, alternarModo }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextValue => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme debe ser usado dentro de un ThemeProvider');
  }
  return context;
};
