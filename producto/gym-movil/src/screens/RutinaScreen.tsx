import React, { useCallback, useEffect, useState } from 'react';
import { Image, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { Aparecer, EsqueletoTarjeta, Presionable } from '../components/animaciones';
import { AvisoError, EstadoVacio, Etiqueta, Ficha, HojaModal, IconoCaja, Tarjeta, Titulo } from '../components/ui';
import { portalService } from '../api/portal.service';
import { useTheme } from '../theme/ThemeContext';
import type { ItemRutina, RutinaPortal } from '../types/portal';
import { fechaCorta, numeroReal, textoReal, urlReal } from '../utils/formato';

/**
 * Mis rutinas: solo lectura (decisión 8). Las asigna el entrenador desde la web.
 * Primero la lista de rutinas (todas iguales); al tocar una se abre con su cabecera de color y sus ejercicios,
 * y al tocar un ejercicio sube su detalle.
 */
interface Props {
  onSelectTab: (tab: MainTabKey) => void;
}

const descanso = (seg?: number | null) => {
  if (seg == null) return null;
  if (seg < 60) return `${seg} s`;
  const m = Math.floor(seg / 60);
  const s = seg % 60;
  return s ? `${m}:${String(s).padStart(2, '0')}` : `${m} min`;
};

/**
 * Deja la rutina lista para mostrar: quita los valores de relleno ("string", "", 0) que llegan cuando la
 * rutina se cargó desde la documentación de la API, para que no aparezcan en pantalla.
 */
const limpiarRutina = (r: RutinaPortal): RutinaPortal => ({
  ...r,
  nombre: textoReal(r.nombre) || 'Rutina',
  entrenador_nombre: textoReal(r.entrenador_nombre),
  items: r.items.map((it) => ({
    ...it,
    series: numeroReal(it.series),
    reps: textoReal(it.reps),
    peso_sugerido: textoReal(it.peso_sugerido),
    descanso_seg: numeroReal(it.descanso_seg),
    ejercicio: {
      ...it.ejercicio,
      nombre: textoReal(it.ejercicio.nombre) || 'Ejercicio',
      instrucciones: textoReal(it.ejercicio.instrucciones),
      grupo_muscular: textoReal(it.ejercicio.grupo_muscular),
      equipo: textoReal(it.ejercicio.equipo),
      archivo_url: urlReal(it.ejercicio.archivo_url),
    },
  })),
});

const totalSeries = (r: RutinaPortal) => r.items.reduce((acc, it) => acc + (it.series || 0), 0);
const seriesReps = (it: ItemRutina) =>
  it.series && it.reps ? `${it.series} × ${it.reps}` : it.series ? `${it.series} series` : it.reps || null;

export const RutinaScreen: React.FC<Props> = ({ onSelectTab }) => {
  const { colors } = useTheme();
  const [rutinas, setRutinas] = useState<RutinaPortal[] | null>(null);
  const [error, setError] = useState(false);
  const [abierta, setAbierta] = useState<RutinaPortal | null>(null);
  const [ejercicio, setEjercicio] = useState<ItemRutina | null>(null);
  const [actualizando, setActualizando] = useState(false);

  const cargar = useCallback(async () => {
    setError(false);
    try {
      const r = await portalService.obtenerRutina();
      setRutinas(r.rutinas.map(limpiarRutina));
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const actualizar = async () => {
    setActualizando(true);
    await cargar();
    setActualizando(false);
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.contenido}
        refreshControl={
          <RefreshControl
            refreshing={actualizando}
            onRefresh={actualizar}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surface}
          />
        }
      >
        {abierta ? (
          <Aparecer key={abierta.id} desde="derecha">
            <TouchableOpacity onPress={() => setAbierta(null)} style={styles.volver} accessibilityLabel="Volver a mis rutinas">
              <Ionicons name="chevron-back" size={24} color={colors.text} />
              <Text style={[styles.volverTexto, { color: colors.text }]}>Mis rutinas</Text>
            </TouchableOpacity>

            <Destacada rutina={abierta} />

            <Tarjeta style={styles.lista}>
              {abierta.items.map((it, i) => (
                <FilaEjercicio
                  key={`${abierta.id}-${it.orden}-${it.ejercicio.id}`}
                  item={it}
                  numero={i + 1}
                  ultima={i === abierta.items.length - 1}
                  onPress={() => setEjercicio(it)}
                />
              ))}
            </Tarjeta>
          </Aparecer>
        ) : (
          <Aparecer key="lista">
            <Titulo>Mis rutinas</Titulo>

            {!rutinas && !error && (
              <>
                <EsqueletoTarjeta lineas={2} />
                <EsqueletoTarjeta lineas={2} style={{ marginTop: 12 }} />
                <EsqueletoTarjeta lineas={2} style={{ marginTop: 12 }} />
              </>
            )}
            {error && !rutinas && (
              <TouchableOpacity onPress={cargar} activeOpacity={0.8}>
                <AvisoError texto="No pudimos cargar tus rutinas. Toca para reintentar." />
              </TouchableOpacity>
            )}
            {rutinas && rutinas.length === 0 && (
              <Tarjeta>
                <EstadoVacio
                  icono="barbell-outline"
                  titulo="Aún no tienes rutina"
                  texto="Pídele a tu entrenador que te asigne una. Aparecerá aquí."
                />
              </Tarjeta>
            )}

            {rutinas?.map((r, i) => (
              <Aparecer key={r.id} retraso={i * 50}>
                <Tarjeta style={[styles.rutina, i === 0 && { marginTop: 0 }]} onPress={() => setAbierta(r)}>
                  <View style={styles.rutinaFila}>
                    <IconoCaja icono="barbell-outline" tamano={44} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.rutinaNombre, { color: colors.text }]}>{r.nombre}</Text>
                      <View style={styles.fichas}>
                        <Ficha texto={`${r.items.length} ${r.items.length === 1 ? 'ejercicio' : 'ejercicios'}`} />
                        {totalSeries(r) > 0 && <Ficha texto={`${totalSeries(r)} series`} />}
                      </View>
                      <Text style={[styles.meta, { color: colors.textMuted }]}>
                        {r.entrenador_nombre ? `Asignada por ${r.entrenador_nombre} · ` : 'Asignada el '}
                        {fechaCorta(r.asignada_en)}
                        {i === 0 && rutinas.length > 1 ? ' · más reciente' : ''}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                  </View>
                </Tarjeta>
              </Aparecer>
            ))}
          </Aparecer>
        )}
      </ScrollView>
      <BottomTabBar activeTab="rutina" onSelectTab={onSelectTab} />

      <DetalleEjercicio item={ejercicio} onCerrar={() => setEjercicio(null)} />
    </SafeAreaView>
  );
};

/** Cabecera con el color del gimnasio de la rutina abierta. */
const Destacada: React.FC<{ rutina: RutinaPortal; etiqueta?: string; onPress?: () => void }> = ({
  rutina,
  etiqueta,
  onPress,
}) => {
  const { colors } = useTheme();
  const series = totalSeries(rutina);
  const contenido = (
    <>
      <View style={styles.destacadaFondo} pointerEvents="none">
        <Ionicons name="barbell-outline" size={120} color={colors.onPrimary} style={{ opacity: 0.16 }} />
      </View>
      {!!etiqueta && <Text style={[styles.destacadaEtiqueta, { color: colors.onPrimary }]}>{etiqueta}</Text>}
      <Text style={[styles.destacadaNombre, { color: colors.onPrimary }]}>{rutina.nombre}</Text>
      <View style={styles.destacadaDatos}>
        <View style={styles.destacadaDato}>
          <Ionicons name="barbell-outline" size={15} color={colors.onPrimary} />
          <Text style={[styles.destacadaDatoTexto, { color: colors.onPrimary }]}>
            {rutina.items.length} {rutina.items.length === 1 ? 'ejercicio' : 'ejercicios'}
          </Text>
        </View>
        {series > 0 && (
          <View style={styles.destacadaDato}>
            <Ionicons name="repeat-outline" size={15} color={colors.onPrimary} />
            <Text style={[styles.destacadaDatoTexto, { color: colors.onPrimary }]}>{series} series</Text>
          </View>
        )}
      </View>
      <View style={styles.destacadaPie}>
        <Text style={[styles.destacadaMeta, { color: colors.onPrimary }]}>
          {rutina.entrenador_nombre ? `Asignada por ${rutina.entrenador_nombre} · ` : 'Asignada el '}
          {fechaCorta(rutina.asignada_en)}
        </Text>
        {onPress && (
          <View style={styles.destacadaDato}>
            <Text style={[styles.destacadaDatoTexto, { color: colors.onPrimary }]}>Ver</Text>
            <Ionicons name="chevron-forward" size={14} color={colors.onPrimary} />
          </View>
        )}
      </View>
    </>
  );
  const estilo = [styles.destacada, { backgroundColor: colors.primary }];
  return onPress ? (
    <TouchableOpacity activeOpacity={0.85} onPress={onPress} style={estilo}>
      {contenido}
    </TouchableOpacity>
  ) : (
    <View style={estilo}>{contenido}</View>
  );
};

const FilaEjercicio: React.FC<{ item: ItemRutina; numero: number; ultima: boolean; onPress: () => void }> = ({
  item,
  numero,
  ultima,
  onPress,
}) => {
  const { colors } = useTheme();
  const [falloImagen, setFalloImagen] = useState(false);
  const sr = seriesReps(item);
  return (
    <Presionable
      onPress={onPress}
      escala={0.98}
      accessibilityRole="button"
      style={[styles.ejercicio, !ultima && { borderBottomWidth: 1, borderBottomColor: colors.border }]}
    >
      <View style={[styles.miniatura, { backgroundColor: colors.surfaceSubtle }]}>
        {item.ejercicio.archivo_url && !falloImagen ? (
          <Image
            source={{ uri: item.ejercicio.archivo_url }}
            style={styles.miniaturaImagen}
            resizeMode="cover"
            onError={() => setFalloImagen(true)}
          />
        ) : (
          <Ionicons name="barbell-outline" size={22} color={colors.textMuted} />
        )}
        <View style={[styles.numero, { backgroundColor: colors.text, borderColor: colors.surface }]}>
          <Text style={[styles.numeroTexto, { color: colors.background }]}>{numero}</Text>
        </View>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.ejercicioNombre, { color: colors.text }]} numberOfLines={2}>
          {item.ejercicio.nombre}
        </Text>
        {(!!sr || !!item.peso_sugerido) && (
          <View style={styles.fichas}>
            {!!sr && <Ficha texto={sr} destacada />}
            {!!item.peso_sugerido && <Ficha texto={item.peso_sugerido} />}
          </View>
        )}
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
    </Presionable>
  );
};

const DetalleEjercicio: React.FC<{ item: ItemRutina | null; onCerrar: () => void }> = ({ item, onCerrar }) => {
  const { colors } = useTheme();
  const [falloImagen, setFalloImagen] = useState(false);
  const e = item?.ejercicio;
  // Cada ejercicio vuelve a intentar cargar su imagen.
  useEffect(() => setFalloImagen(false), [e?.id]);
  const datos = item
    ? [
        { etiqueta: 'Series', valor: item.series ? String(item.series) : '—' },
        { etiqueta: 'Repeticiones', valor: item.reps || '—' },
        { etiqueta: 'Peso', valor: item.peso_sugerido || '—' },
        { etiqueta: 'Descanso', valor: descanso(item.descanso_seg) || '—' },
      ]
    : [];
  return (
    <HojaModal visible={!!item} titulo={e?.nombre || ''} onCerrar={onCerrar}>
      {!!e && (
        <>
          <View style={[styles.imagenCaja, { borderColor: colors.border }]}>
            {e.archivo_url && !falloImagen ? (
              <Image
                source={{ uri: e.archivo_url }}
                style={styles.imagen}
                resizeMode="contain"
                onError={() => setFalloImagen(true)}
                accessibilityLabel={`Cómo se hace: ${e.nombre}`}
              />
            ) : (
              <Ionicons name="image-outline" size={40} color="#B8B8BC" />
            )}
          </View>
          {!!(e.grupo_muscular || e.equipo) && (
            <View style={[styles.fichas, { marginTop: 14 }]}>
              {!!e.grupo_muscular && <Ficha texto={e.grupo_muscular} />}
              {!!e.equipo && <Ficha texto={e.equipo} />}
            </View>
          )}
          <View style={styles.datos}>
            {datos.map((d) => (
              <View key={d.etiqueta} style={[styles.dato, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Etiqueta>{d.etiqueta}</Etiqueta>
                <Text style={[styles.datoValor, { color: colors.text }]}>{d.valor}</Text>
              </View>
            ))}
          </View>
          {!!e.instrucciones && (
            <Text style={[styles.instrucciones, { color: colors.textSecondary }]}>{e.instrucciones}</Text>
          )}
        </>
      )}
    </HojaModal>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  contenido: { padding: 20, paddingBottom: 32 },
  volver: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: -6, marginTop: 4, marginBottom: 14 },
  volverTexto: { fontSize: 17, fontWeight: '800' },
  destacada: { borderRadius: 18, padding: 18, overflow: 'hidden' },
  destacadaFondo: { position: 'absolute', right: -18, bottom: -26 },
  destacadaEtiqueta: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 4 },
  destacadaNombre: { fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  destacadaDatos: { flexDirection: 'row', gap: 16, marginTop: 12 },
  destacadaDato: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  destacadaDatoTexto: { fontSize: 13, fontWeight: '700' },
  destacadaPie: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 },
  destacadaMeta: { fontSize: 12 },
  rutina: { marginTop: 12, padding: 16 },
  rutinaFila: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  rutinaNombre: { fontSize: 15, fontWeight: '800' },
  fichas: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  meta: { fontSize: 12, marginTop: 6 },
  lista: { marginTop: 12, paddingVertical: 4, paddingHorizontal: 16 },
  ejercicio: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 },
  miniatura: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  miniaturaImagen: { width: 48, height: 48, borderRadius: 12 },
  numero: {
    position: 'absolute',
    left: -4,
    top: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  numeroTexto: { fontSize: 11, fontWeight: '800' },
  ejercicioNombre: { fontSize: 14, fontWeight: '700' },
  imagenCaja: {
    height: 180,
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  imagen: { width: '100%', height: '100%' },
  datos: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  dato: { width: '48%', flexGrow: 1, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 },
  datoValor: { fontSize: 18, fontWeight: '800', marginTop: 6 },
  instrucciones: { fontSize: 14, lineHeight: 21, marginTop: 16 },
});
