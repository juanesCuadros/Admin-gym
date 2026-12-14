import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { portalService } from '../api/portal.service';
import { useTheme } from '../theme/ThemeContext';
import type { ItemRutina, RutinaPortal } from '../types/portal';
import { fechaLarga } from '../utils/formato';

/** Mi rutina: solo lectura (decisión 8). La asigna el entrenador desde la web. */
interface Props {
  onSelectTab: (tab: MainTabKey) => void;
}

const descanso = (seg?: number | null) => {
  if (seg == null) return null;
  if (seg < 60) return `${seg} s`;
  const m = Math.floor(seg / 60);
  const s = seg % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
};

export const RutinaScreen: React.FC<Props> = ({ onSelectTab }) => {
  const { colors } = useTheme();
  const [rutinas, setRutinas] = useState<RutinaPortal[] | null>(null);
  const [error, setError] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setError(false);
    try {
      const r = await portalService.obtenerRutina();
      setRutinas(r.rutinas);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.contenido}>
        <Text style={[styles.titulo, { color: colors.text }]}>Mi rutina</Text>

        {!rutinas && !error && <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />}
        {error && !rutinas && (
          <TouchableOpacity onPress={cargar} style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={{ color: colors.error }}>No pudimos cargar tu rutina. Toca para reintentar.</Text>
          </TouchableOpacity>
        )}
        {rutinas && rutinas.length === 0 && (
          <View style={[styles.tarjeta, styles.vacio, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Ionicons name="barbell-outline" size={40} color={colors.textSecondary} />
            <Text style={[styles.vacioTitulo, { color: colors.text }]}>Aún no tienes una rutina asignada</Text>
            <Text style={{ color: colors.textSecondary, textAlign: 'center' }}>
              Pídele a tu entrenador que te asigne una. Aparecerá aquí.
            </Text>
          </View>
        )}

        {rutinas?.map((r) => (
          <View key={r.id} style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.rutinaNombre, { color: colors.text }]}>{r.nombre}</Text>
            <Text style={[styles.meta, { color: colors.textSecondary }]}>
              {r.entrenador_nombre ? `Asignada por ${r.entrenador_nombre} · ` : ''}
              {fechaLarga(r.asignada_en)}
            </Text>
            {r.items.map((it) => (
              <Ejercicio
                key={`${r.id}-${it.orden}-${it.ejercicio.id}`}
                item={it}
                abierto={abierto === `${r.id}-${it.orden}`}
                onToggle={() => setAbierto(abierto === `${r.id}-${it.orden}` ? null : `${r.id}-${it.orden}`)}
              />
            ))}
          </View>
        ))}
      </ScrollView>
      <BottomTabBar activeTab="rutina" onSelectTab={onSelectTab} />
    </SafeAreaView>
  );
};

const Ejercicio: React.FC<{ item: ItemRutina; abierto: boolean; onToggle: () => void }> = ({ item, abierto, onToggle }) => {
  const { colors } = useTheme();
  const partes = [
    item.series ? `${item.series} series` : null,
    item.reps ? `${item.reps} rep.` : null,
    item.peso_sugerido || null,
    descanso(item.descanso_seg) ? `descanso ${descanso(item.descanso_seg)}` : null,
  ].filter(Boolean);
  const e = item.ejercicio;
  return (
    <TouchableOpacity activeOpacity={0.8} onPress={onToggle} style={[styles.ejercicio, { borderTopColor: colors.border }]}>
      <View style={styles.ejercicioFila}>
        <Text style={[styles.orden, { color: colors.primary }]}>{item.orden}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[styles.ejercicioNombre, { color: colors.text }]}>{e.nombre}</Text>
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{partes.join(' · ')}</Text>
        </View>
        <Ionicons name={abierto ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
      </View>
      {abierto && (
        <View style={styles.detalle}>
          {!!e.archivo_url && <Image source={{ uri: e.archivo_url }} style={styles.gif} resizeMode="contain" />}
          {!!(e.grupo_muscular || e.equipo) && (
            <Text style={[styles.meta, { color: colors.textSecondary }]}>
              {[e.grupo_muscular, e.equipo].filter(Boolean).join(' · ')}
            </Text>
          )}
          {!!e.instrucciones && <Text style={[styles.instrucciones, { color: colors.text }]}>{e.instrucciones}</Text>}
        </View>
      )}
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  contenido: { padding: 20, paddingBottom: 32 },
  titulo: { fontSize: 22, fontWeight: '800', marginBottom: 14 },
  tarjeta: { borderWidth: 1, borderRadius: 16, padding: 16, marginBottom: 14 },
  vacio: { alignItems: 'center', gap: 8 },
  vacioTitulo: { fontSize: 16, fontWeight: '800' },
  rutinaNombre: { fontSize: 18, fontWeight: '800' },
  meta: { fontSize: 12, marginTop: 2 },
  ejercicio: { borderTopWidth: 1, paddingVertical: 12, marginTop: 10 },
  ejercicioFila: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  orden: { fontSize: 18, fontWeight: '800', width: 24, textAlign: 'center' },
  ejercicioNombre: { fontSize: 15, fontWeight: '700' },
  detalle: { marginTop: 10, gap: 6 },
  gif: { width: '100%', height: 200, borderRadius: 10, backgroundColor: '#FFFFFF' },
  instrucciones: { fontSize: 13, lineHeight: 19 },
});
