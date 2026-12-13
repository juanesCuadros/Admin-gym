import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { portalService } from '../api/portal.service';
import { useTheme } from '../theme/ThemeContext';
import type { AlertaSocio } from '../types/portal';

/**
 * Alertas del socio (decisión 7): aparecen al abrir la app, en Inicio. Las calcula el servidor con los días
 * "por vencer" y de gracia de cada gimnasio. Sin correo, WhatsApp ni push. Cerrar una la oculta hasta la
 * próxima vez que se abra la app.
 */
// Las cerradas siguen cerradas al cambiar de pestaña; vuelven a salir la próxima vez que se abra la app.
let cerradasEnEstaApertura: string[] = [];

export const AlertasSocioBanner: React.FC<{ onAccion?: (a: AlertaSocio) => void }> = ({ onAccion }) => {
  const { colors } = useTheme();
  const [alertas, setAlertas] = useState<AlertaSocio[]>([]);
  const [cerradas, setCerradas] = useState<string[]>(cerradasEnEstaApertura);

  useEffect(() => {
    let vigente = true;
    portalService
      .obtenerAlertas()
      .then((r) => vigente && setAlertas(r.alertas))
      .catch(() => {
        // Sin señal no hay alertas nuevas; el resto de Inicio sigue funcionando.
      });
    return () => {
      vigente = false;
    };
  }, []);

  const visibles = alertas.filter((a) => !cerradas.includes(a.codigo));
  if (visibles.length === 0) return null;

  const tono = (nivel: AlertaSocio['nivel']) =>
    nivel === 'urgente'
      ? { color: colors.error, fondo: 'rgba(239, 68, 68, 0.14)', icono: 'alert-circle' as const }
      : nivel === 'aviso'
        ? { color: colors.warning, fondo: 'rgba(245, 158, 11, 0.14)', icono: 'time' as const }
        : { color: '#38BDF8', fondo: 'rgba(56, 189, 248, 0.14)', icono: 'information-circle' as const };

  return (
    <View style={styles.lista}>
      {visibles.map((a) => {
        const t = tono(a.nivel);
        return (
          <TouchableOpacity
            key={a.codigo}
            activeOpacity={onAccion ? 0.8 : 1}
            onPress={() => onAccion?.(a)}
            style={[styles.alerta, { backgroundColor: t.fondo, borderColor: t.color }]}
          >
            <Ionicons name={t.icono} size={22} color={t.color} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.titulo, { color: colors.text }]}>{a.titulo}</Text>
              <Text style={[styles.mensaje, { color: colors.textSecondary }]}>{a.mensaje}</Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                cerradasEnEstaApertura = [...cerradasEnEstaApertura, a.codigo];
                setCerradas(cerradasEnEstaApertura);
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel="Cerrar aviso"
            >
              <Ionicons name="close" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  lista: { gap: 10, marginBottom: 16 },
  alerta: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 1, borderRadius: 14, padding: 12 },
  titulo: { fontSize: 14, fontWeight: '800' },
  mensaje: { fontSize: 12, marginTop: 2, lineHeight: 17 },
});
