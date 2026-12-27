import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { Presionable, Rebote } from './animaciones';

// Solo lo que existe va en la barra (regla de VISION-Y-FASES: lo que no está se oculta, no se muestra
// "en construcción"). Clases queda fuera por decisión de Juan.
export type MainTabKey = 'inicio' | 'rutina' | 'qr' | 'mediciones' | 'asistencias';

interface BottomNavItem {
  key: MainTabKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}

const BOTTOM_NAV_ITEMS: BottomNavItem[] = [
  { key: 'inicio', label: 'Inicio', icon: 'home-outline', activeIcon: 'home' },
  { key: 'rutina', label: 'Rutina', icon: 'barbell-outline', activeIcon: 'barbell' },
  { key: 'qr', label: 'Mi QR', icon: 'qr-code-outline', activeIcon: 'qr-code' },
  { key: 'mediciones', label: 'Mediciones', icon: 'trending-up-outline', activeIcon: 'trending-up' },
  { key: 'asistencias', label: 'Asistencias', icon: 'checkmark-circle-outline', activeIcon: 'checkmark-circle' },
];

interface BottomTabBarProps {
  activeTab: MainTabKey;
  onSelectTab: (tab: MainTabKey) => void;
}

/** Barra inferior. «Mi QR» va al centro, en un botón redondo con el color del gimnasio: es lo que más se usa. */
export const BottomTabBar: React.FC<BottomTabBarProps> = ({ activeTab, onSelectTab }) => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[
        styles.bottomBar,
        {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      {BOTTOM_NAV_ITEMS.map((item) => {
        const isActive = activeTab === item.key;
        const labelStyle = [
          styles.navLabel,
          { color: isActive ? colors.text : colors.textMuted, fontWeight: isActive ? ('700' as const) : ('500' as const) },
        ];

        if (item.key === 'qr') {
          return (
            <Presionable
              key={item.key}
              style={styles.navItem}
              escala={0.92}
              onPress={() => onSelectTab(item.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel="Mi QR de entrada"
            >
              <View style={[styles.qrBoton, { backgroundColor: colors.primary, borderColor: colors.surface }]}>
                <Rebote activo={isActive}>
                  <Ionicons name="qr-code" size={24} color={colors.onPrimary} />
                </Rebote>
              </View>
              <Text style={labelStyle} numberOfLines={1}>
                {item.label}
              </Text>
            </Presionable>
          );
        }

        return (
          <TouchableOpacity
            key={item.key}
            style={styles.navItem}
            activeOpacity={0.75}
            onPress={() => onSelectTab(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
          >
            <Rebote activo={isActive}>
              <Ionicons
                name={isActive ? item.activeIcon : item.icon}
                size={22}
                color={isActive ? colors.primary : colors.textMuted}
              />
            </Rebote>
            <Text style={labelStyle} numberOfLines={1}>
              {item.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderTopWidth: 1,
    paddingTop: 8,
    paddingHorizontal: 4,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  qrBoton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 4,
    marginTop: -26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navLabel: {
    fontSize: 11,
  },
});
