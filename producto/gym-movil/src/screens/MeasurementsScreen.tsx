import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { authApi, extractApiError, MedicionesPortalResponse } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { Aparecer, Esqueleto, EsqueletoLista, EsqueletoTarjeta, Presionable } from '../components/animaciones';
import { calcularMusculoPct, ChartMetricKey, ProgressChart, valorMetrica } from '../components/ProgressChart';
import {
  AvisoError,
  BotonPrimario,
  Campo,
  EstadoVacio,
  FilaLista,
  HojaModal,
  Seccion,
  Segmentado,
  Tarjeta,
  Titulo,
  numero,
} from '../components/ui';
import { fechaCorta } from '../utils/formato';

interface MeasurementsScreenProps {
  onSelectTab: (tab: MainTabKey) => void;
}

const SEXOS = [
  { key: 'M', label: 'Masculino' },
  { key: 'F', label: 'Femenino' },
] as const;

export const MeasurementsScreen: React.FC<MeasurementsScreenProps> = ({ onSelectTab }) => {
  const { perfil, recargarPerfil } = useAuth();
  const { colors } = useTheme();

  const [data, setData] = useState<MedicionesPortalResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Hoja de nueva medición
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [verPerimetros, setVerPerimetros] = useState(false);
  const [metrica, setMetrica] = useState<ChartMetricKey>('imc');
  const [actualizando, setActualizando] = useState(false);

  const [peso, setPeso] = useState('');
  const [alturaCm, setAlturaCm] = useState('');
  const [sexo, setSexo] = useState<'M' | 'F'>('M');
  const [cintura, setCintura] = useState('');
  const [cadera, setCadera] = useState('');
  const [pecho, setPecho] = useState('');
  const [brazo, setBrazo] = useState('');
  const [pierna, setPierna] = useState('');

  const cargarMediciones = useCallback(async () => {
    setError(null);
    try {
      const res = await authApi.obtenerMediciones();
      setData(res);
    } catch (err: any) {
      setError(extractApiError(err, 'No se pudo cargar tu progreso corporal.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    cargarMediciones();
  }, [cargarMediciones]);

  const actualizar = async () => {
    setActualizando(true);
    await cargarMediciones();
    setActualizando(false);
  };

  const abrirModal = () => {
    const altInicial = data?.resumen?.altura_cm ?? perfil?.altura_cm;
    const sexoInicial = data?.resumen?.sexo ?? perfil?.sexo;
    setPeso('');
    setAlturaCm(altInicial ? String(altInicial) : '');
    setSexo(sexoInicial === 'F' ? 'F' : 'M');
    setCintura('');
    setCadera('');
    setPecho('');
    setBrazo('');
    setPierna('');
    setVerPerimetros(false);
    setModalError(null);
    setModalOpen(true);
  };

  const toNumber = (val: string): number | undefined => {
    const clean = val.trim().replace(',', '.');
    if (!clean) return undefined;
    const n = Number(clean);
    return Number.isNaN(n) ? undefined : n;
  };

  const handleGuardarMedida = async () => {
    setModalError(null);
    const pesoNum = toNumber(peso);
    if (!pesoNum || pesoNum < 20 || pesoNum > 350) {
      setModalError('Ingresa un peso válido entre 20 y 350 kg.');
      return;
    }

    const alturaNum = toNumber(alturaCm);
    if (!alturaNum || alturaNum < 80 || alturaNum > 250) {
      setModalError('Ingresa tu estatura entre 80 y 250 cm para calcular IMC, % grasa y % músculo.');
      return;
    }

    setSaving(true);
    try {
      await authApi.registrarMedicion({
        peso: pesoNum,
        altura_cm: alturaNum,
        sexo,
        cintura: toNumber(cintura),
        cadera: toNumber(cadera),
        pecho: toNumber(pecho),
        brazo: toNumber(brazo),
        pierna: toNumber(pierna),
      });
      setModalOpen(false);
      await Promise.all([cargarMediciones(), recargarPerfil()]);
    } catch (err: any) {
      setModalError(extractApiError(err, 'No se pudo guardar la medición. Verifica los datos.'));
    } finally {
      setSaving(false);
    }
  };

  const historial = data?.historial || [];
  const ultima = historial[0] || null;
  const tarjetas: { key: ChartMetricKey; etiqueta: string; unidad: string }[] = [
    { key: 'imc', etiqueta: 'IMC', unidad: '' },
    { key: 'grasa_pct', etiqueta: 'Grasa', unidad: ' %' },
    { key: 'musculo_pct', etiqueta: 'Músculo', unidad: ' %' },
  ];

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safeArea, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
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
        <Titulo
          derecha={
            <Presionable
              onPress={abrirModal}
              accessibilityRole="button"
              accessibilityLabel="Nueva medición"
              style={[styles.nueva, { backgroundColor: colors.primary }]}
            >
              <Ionicons name="add" size={17} color={colors.onPrimary} />
              <Text style={[styles.nuevaTexto, { color: colors.onPrimary }]}>Nueva</Text>
            </Presionable>
          }
        >
          Mediciones
        </Titulo>

        {loading ? (
          <View accessibilityLabel="Cargando tus mediciones">
            <View style={styles.tarjetas}>
              {[0, 1, 2].map((i) => (
                <View key={i} style={[styles.tarjetaMetrica, { backgroundColor: colors.surfaceSubtle, borderColor: 'transparent' }]}>
                  <Esqueleto alto={10} ancho="50%" />
                  <Esqueleto alto={18} ancho="70%" style={{ marginTop: 8 }} />
                </View>
              ))}
            </View>
            <EsqueletoTarjeta lineas={5} style={{ marginTop: 12 }} />
            <EsqueletoLista filas={3} style={{ marginTop: 24 }} />
          </View>
        ) : error ? (
          <AvisoError texto={error} />
        ) : (
          <Aparecer>
            {/* Últimos valores: tocar una tarjeta cambia la gráfica */}
            <View style={styles.tarjetas}>
              {tarjetas.map((t) => {
                const activa = t.key === metrica;
                const v = ultima ? valorMetrica(ultima, t.key) : null;
                return (
                  <Presionable
                    key={t.key}
                    onPress={() => setMetrica(t.key)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: activa }}
                    style={[
                      styles.tarjetaMetrica,
                      activa
                        ? { backgroundColor: colors.surface, borderColor: colors.primary }
                        : { backgroundColor: colors.surfaceSubtle, borderColor: 'transparent' },
                    ]}
                  >
                    <Text style={[styles.tarjetaEtiqueta, { color: activa ? colors.primary : colors.textMuted }]}>
                      {t.etiqueta}
                    </Text>
                    <Text style={[styles.tarjetaValor, { color: colors.text }]} numberOfLines={1}>
                      {v !== null ? `${numero(v)}${t.unidad}` : '—'}
                    </Text>
                  </Presionable>
                );
              })}
            </View>

            {/* Gráfica de la métrica elegida */}
            {historial.length > 0 && (
              <Aparecer key={metrica} duracion={260}>
                <ProgressChart historial={historial} metrica={metrica} />
              </Aparecer>
            )}

            {/* Historial */}
            <Seccion
              derecha={
                historial.length > 0
                  ? `${historial.length} ${historial.length === 1 ? 'registro' : 'registros'}`
                  : undefined
              }
            >
              Historial
            </Seccion>

            {historial.length === 0 ? (
              <Tarjeta>
                <EstadoVacio
                  icono="trending-up-outline"
                  titulo="Aún no tienes mediciones"
                  texto="Toca «Nueva» para registrar tu peso y empezar a ver tu evolución."
                />
              </Tarjeta>
            ) : (
              <Tarjeta style={styles.lista}>
                {historial.map((item, i) => {
                  const mPct = calcularMusculoPct(item);
                  const composicion = [
                    item.grasa_pct != null ? `Grasa ${numero(item.grasa_pct)} %` : null,
                    mPct !== null ? `Músc. ${numero(mPct)} %` : null,
                  ].filter(Boolean);
                  const perimetros = [
                    item.cintura != null ? `cintura ${numero(item.cintura, 0)}` : null,
                    item.cadera != null ? `cadera ${numero(item.cadera, 0)}` : null,
                    item.pecho != null ? `pecho ${numero(item.pecho, 0)}` : null,
                    item.brazo != null ? `brazo ${numero(item.brazo, 0)}` : null,
                    item.pierna != null ? `pierna ${numero(item.pierna, 0)}` : null,
                  ].filter(Boolean);
                  const origen = item.origen === 'staff' ? 'Tomada en el gimnasio' : 'Registrada por ti';

                  return (
                    <FilaLista
                      key={item.id}
                      titulo={fechaCorta(item.fecha)}
                      detalle={perimetros.length > 0 ? `${origen} · ${perimetros.join(', ')} cm` : origen}
                      valor={item.peso != null ? `${numero(item.peso)} kg` : '—'}
                      valorDetalle={
                        composicion.length > 0
                          ? composicion.join(' · ')
                          : item.imc != null
                            ? `IMC ${numero(item.imc)}`
                            : undefined
                      }
                      ultima={i === historial.length - 1}
                    />
                  );
                })}
              </Tarjeta>
            )}
          </Aparecer>
        )}
      </ScrollView>

      <BottomTabBar activeTab="mediciones" onSelectTab={onSelectTab} />

      {/* Hoja para registrar una nueva medición */}
      <HojaModal
        visible={modalOpen}
        titulo="Nueva medición"
        onCerrar={() => setModalOpen(false)}
        pie={
          <BotonPrimario
            texto="Guardar medición"
            onPress={handleGuardarMedida}
            cargando={saving}
            deshabilitado={!peso.trim()}
          />
        }
      >
        {modalError && <AvisoError texto={modalError} style={{ marginBottom: 14 }} />}

        <View style={styles.row2}>
          <Campo
            etiqueta="Peso (kg)"
            value={peso}
            onChangeText={setPeso}
            keyboardType="decimal-pad"
            placeholder="Ej. 73,2"
            autoFocus
          />
          <Campo
            etiqueta="Estatura (cm)"
            value={alturaCm}
            onChangeText={setAlturaCm}
            keyboardType="decimal-pad"
            placeholder="Ej. 172"
          />
        </View>

        <Text style={[styles.label, { color: colors.textSecondary }]}>Sexo biológico</Text>
        <Segmentado opciones={SEXOS} valor={sexo} onCambio={setSexo} />
        <Text style={[styles.hint, { color: colors.textMuted }]}>Se usa para calcular tu % de grasa y músculo.</Text>

        {!verPerimetros ? (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setVerPerimetros(true)}
            style={[styles.perimetrosBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
          >
            <View style={[styles.perimetrosIcono, { backgroundColor: colors.surfaceSubtle }]}>
              <Ionicons name="resize-outline" size={18} color={colors.textSecondary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.perimetrosTitulo, { color: colors.text }]}>Agregar perímetros</Text>
              <Text style={[styles.hint, { color: colors.textMuted, marginTop: 2 }]}>
                Opcional · mejoran el cálculo de % grasa
              </Text>
            </View>
            <Ionicons name="add" size={20} color={colors.textMuted} />
          </TouchableOpacity>
        ) : (
          <View style={styles.perimetros}>
            <Text style={[styles.label, { color: colors.textSecondary, marginTop: 0 }]}>Perímetros en cm (opcional)</Text>
            <View style={styles.row2}>
              <Campo etiqueta="Cintura" value={cintura} onChangeText={setCintura} keyboardType="decimal-pad" placeholder="cm" />
              <Campo etiqueta="Cadera" value={cadera} onChangeText={setCadera} keyboardType="decimal-pad" placeholder="cm" />
            </View>
            <View style={[styles.row2, { marginTop: 12 }]}>
              <Campo etiqueta="Pecho" value={pecho} onChangeText={setPecho} keyboardType="decimal-pad" placeholder="cm" />
              <Campo etiqueta="Brazo" value={brazo} onChangeText={setBrazo} keyboardType="decimal-pad" placeholder="cm" />
            </View>
            <View style={[styles.row2, { marginTop: 12 }]}>
              <Campo etiqueta="Pierna" value={pierna} onChangeText={setPierna} keyboardType="decimal-pad" placeholder="cm" />
              <View style={{ flex: 1 }} />
            </View>
          </View>
        )}
      </HojaModal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 20, paddingBottom: 28 },
  nueva: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 38, paddingHorizontal: 14, borderRadius: 19 },
  nuevaTexto: { fontSize: 13, fontWeight: '800' },
  tarjetas: { flexDirection: 'row', gap: 8 },
  tarjetaMetrica: { flex: 1, borderRadius: 14, borderWidth: 1.5, paddingVertical: 12, paddingHorizontal: 14 },
  tarjetaEtiqueta: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase' },
  tarjetaValor: { fontSize: 20, fontWeight: '800', marginTop: 4 },
  lista: { paddingVertical: 0 },
  row2: { flexDirection: 'row', gap: 12 },
  label: { fontSize: 12, fontWeight: '700', marginTop: 18, marginBottom: 6 },
  hint: { fontSize: 12, marginTop: 6, lineHeight: 17 },
  perimetrosBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginTop: 18,
  },
  perimetrosIcono: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  perimetrosTitulo: { fontSize: 14, fontWeight: '700' },
  perimetros: { marginTop: 18 },
});
