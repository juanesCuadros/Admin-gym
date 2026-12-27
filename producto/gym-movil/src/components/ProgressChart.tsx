import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, LayoutChangeEvent } from 'react-native';
import Svg, { Defs, LinearGradient, Stop, Path, Line, Circle, Text as SvgText, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { MedicionPortalItem } from '../api/client';
import { useTheme } from '../theme/ThemeContext';

export type ChartMetricKey = 'imc' | 'grasa_pct' | 'musculo_pct';

const NOMBRES: Record<ChartMetricKey, string> = {
  imc: 'IMC',
  grasa_pct: '% grasa',
  musculo_pct: '% músculo',
};

const PISTAS: Record<ChartMetricKey, string> = {
  imc: 'Requiere peso y estatura registrada para calcular el IMC.',
  grasa_pct: 'Requiere peso, estatura y sexo para estimar el % de grasa.',
  musculo_pct: 'Requiere peso, estatura y sexo para estimar el % de músculo.',
};

export const calcularMusculoPct = (item: MedicionPortalItem): number | null => {
  if (item.masa_muscular == null || item.peso == null) return null;
  const muscKg = Number(item.masa_muscular);
  const pesoKg = Number(item.peso);
  if (!Number.isFinite(muscKg) || !Number.isFinite(pesoKg) || pesoKg <= 0) return null;
  return Number(((muscKg / pesoKg) * 100).toFixed(1));
};

/** Valor de una métrica para una medición (o null si no se puede calcular). */
export const valorMetrica = (item: MedicionPortalItem, metrica: ChartMetricKey): number | null => {
  const crudo =
    metrica === 'imc' ? item.imc : metrica === 'grasa_pct' ? item.grasa_pct : calcularMusculoPct(item);
  if (crudo == null) return null;
  const n = Number(crudo);
  return Number.isFinite(n) ? n : null;
};

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fechaCorta = (iso: string): string => {
  const p = iso.split('-');
  if (p.length !== 3) return iso;
  return `${Number(p[2])} ${MESES[Math.max(0, Math.min(11, Number(p[1]) - 1))]}`;
};

// Rangos del IMC (OMS). Los colores son fijos porque describen el rango, no el gimnasio.
const RANGOS_IMC = [
  { nombre: 'Bajo', desde: 15, hasta: 18.5, color: '#38BDF8' },
  { nombre: 'Normal', desde: 18.5, hasta: 25, color: '#22C55E' },
  { nombre: 'Sobrepeso', desde: 25, hasta: 30, color: '#F59E0B' },
  { nombre: 'Obesidad', desde: 30, hasta: 40, color: '#EF4444' },
];

interface ProgressChartProps {
  historial: MedicionPortalItem[];
  /** Métrica que se dibuja; la eligen las tarjetas de arriba en Mediciones. */
  metrica: ChartMetricKey;
}

/** Tarjeta con la evolución de una métrica y, para el IMC, la barra de rangos debajo. */
export const ProgressChart: React.FC<ProgressChartProps> = ({ historial, metrica }) => {
  const { colors } = useTheme();
  const [ancho, setAncho] = useState<number>(300);
  const [seleccion, setSeleccion] = useState<number | null>(null);

  const puntos = useMemo(
    () =>
      [...historial]
        .reverse()
        .map((item) => ({ id: item.id, fecha: item.fecha, valor: valorMetrica(item, metrica) }))
        .filter((p): p is { id: string; fecha: string; valor: number } => p.valor !== null),
    [historial, metrica]
  );

  const alto = 150;
  const padX = 14;
  const padTop = 12;
  const padBottom = 26;
  const plotW = Math.max(60, ancho - padX * 2);
  const plotH = alto - padTop - padBottom;

  const { coords, linea, area } = useMemo(() => {
    if (puntos.length === 0) return { coords: [], linea: '', area: '' };
    const vals = puntos.map((p) => p.valor);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const margen = max - min < 1 ? 1 : (max - min) * 0.25;
    const lo = min - margen;
    const rango = Math.max(0.1, max + margen - lo);
    const c = puntos.map((p, i) => ({
      ...p,
      i,
      x: puntos.length === 1 ? padX + plotW / 2 : padX + (i / (puntos.length - 1)) * plotW,
      y: padTop + plotH - ((p.valor - lo) / rango) * plotH,
    }));
    if (c.length < 2) return { coords: c, linea: '', area: '' };
    const l = c.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const base = (padTop + plotH).toFixed(1);
    const a = `${l} L ${c[c.length - 1].x.toFixed(1)} ${base} L ${c[0].x.toFixed(1)} ${base} Z`;
    return { coords: c, linea: l, area: a };
  }, [puntos, plotW, plotH]);

  const activo = seleccion !== null && seleccion < coords.length ? seleccion : coords.length - 1;
  const ultimoImc = metrica === 'imc' && puntos.length ? puntos[puntos.length - 1].valor : null;

  const onLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 100) setAncho(w);
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={[styles.titulo, { color: colors.text }]}>Evolución del {NOMBRES[metrica]}</Text>

      <View onLayout={onLayout} style={styles.lienzo}>
        {puntos.length === 0 ? (
          <View style={styles.vacio}>
            <Ionicons name="analytics-outline" size={26} color={colors.textMuted} />
            <Text style={[styles.vacioTexto, { color: colors.textMuted }]}>{PISTAS[metrica]}</Text>
          </View>
        ) : (
          <Svg width={ancho} height={alto}>
            <Defs>
              <LinearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={colors.primary} stopOpacity="0.22" />
                <Stop offset="100%" stopColor={colors.primary} stopOpacity="0" />
              </LinearGradient>
            </Defs>

            <Line x1={padX} y1={padTop + plotH} x2={padX + plotW} y2={padTop + plotH} stroke={colors.border} strokeWidth="1" />

            {coords.length === 1 && (
              <Line
                x1={padX}
                y1={coords[0].y}
                x2={padX + plotW}
                y2={coords[0].y}
                stroke={colors.border}
                strokeDasharray="4,5"
                strokeWidth="1"
              />
            )}

            {area ? <Path d={area} fill="url(#areaGrad)" /> : null}
            {linea ? (
              <Path d={linea} fill="none" stroke={colors.primary} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            ) : null}

            {coords.map((p) => {
              const mostrar = coords.length <= 5 || p.i === 0 || p.i === coords.length - 1 || p.i === activo;
              return mostrar ? (
                <SvgText
                  key={`f-${p.id}`}
                  x={p.x}
                  y={alto - 6}
                  fontSize="11"
                  fill={p.i === activo ? colors.text : colors.textMuted}
                  fontWeight={p.i === activo ? '700' : '400'}
                  textAnchor="middle"
                >
                  {fechaCorta(p.fecha)}
                </SvgText>
              ) : null;
            })}

            {coords.map((p) => {
              const sel = p.i === activo;
              return (
                <React.Fragment key={p.id}>
                  {sel && <Circle cx={p.x} cy={p.y} r="10" fill={colors.primary} fillOpacity="0.15" />}
                  <Circle
                    cx={p.x}
                    cy={p.y}
                    r={sel ? '5' : '3.5'}
                    fill={sel ? colors.primary : colors.surface}
                    stroke={colors.primary}
                    strokeWidth="2"
                  />
                  <Rect x={p.x - 18} y={padTop} width={36} height={plotH} fill="transparent" onPress={() => setSeleccion(p.i)} />
                </React.Fragment>
              );
            })}

            {coords[activo] && coords.length > 1 && (
              <SvgText
                x={Math.min(Math.max(coords[activo].x, padX + 16), padX + plotW - 16)}
                y={Math.max(coords[activo].y - 12, 10)}
                fontSize="11"
                fontWeight="700"
                fill={colors.text}
                textAnchor="middle"
              >
                {coords[activo].valor.toFixed(1).replace('.', ',')}
              </SvgText>
            )}
          </Svg>
        )}
      </View>

      {puntos.length === 1 && (
        <Text style={[styles.pista, { color: colors.textMuted }]}>Con tu próxima medición verás tu evolución.</Text>
      )}

      {ultimoImc !== null && <EscalaImc valor={ultimoImc} />}
    </View>
  );
};

/** Barra con los cuatro rangos del IMC y un marcador en el valor actual. */
const EscalaImc: React.FC<{ valor: number }> = ({ valor }) => {
  const { colors } = useTheme();
  const min = RANGOS_IMC[0].desde;
  const max = RANGOS_IMC[RANGOS_IMC.length - 1].hasta;
  const pos = Math.max(0, Math.min(1, (valor - min) / (max - min)));
  const actual = RANGOS_IMC.find((r) => valor >= r.desde && valor < r.hasta) || (valor < min ? RANGOS_IMC[0] : RANGOS_IMC[3]);
  return (
    <View style={[styles.escala, { borderTopColor: colors.border }]}>
      <View>
        <View style={styles.escalaBarras}>
          {RANGOS_IMC.map((r, i) => (
            <View
              key={r.nombre}
              style={[
                styles.escalaTramo,
                {
                  flex: r.hasta - r.desde,
                  backgroundColor: r.color,
                  opacity: r === actual ? 1 : 0.3,
                  borderTopLeftRadius: i === 0 ? 4 : 0,
                  borderBottomLeftRadius: i === 0 ? 4 : 0,
                  borderTopRightRadius: i === RANGOS_IMC.length - 1 ? 4 : 0,
                  borderBottomRightRadius: i === RANGOS_IMC.length - 1 ? 4 : 0,
                },
              ]}
            />
          ))}
        </View>
        <View
          style={[
            styles.escalaMarcador,
            { left: `${Math.round(pos * 1000) / 10}%` as `${number}%`, backgroundColor: colors.surface, borderColor: colors.text },
          ]}
        />
      </View>
      <View style={styles.escalaNombres}>
        {RANGOS_IMC.map((r) => (
          <Text
            key={r.nombre}
            style={[
              styles.escalaNombre,
              {
                flex: r.hasta - r.desde,
                color: r === actual ? colors.text : colors.textMuted,
                fontWeight: r === actual ? '800' : '500',
              },
            ]}
            numberOfLines={1}
          >
            {r.nombre}
          </Text>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, padding: 16, marginTop: 12 },
  titulo: { fontSize: 14, fontWeight: '700' },
  lienzo: { width: '100%', minHeight: 150, justifyContent: 'center', marginTop: 8 },
  vacio: { alignItems: 'center', paddingVertical: 24, paddingHorizontal: 16, gap: 8 },
  vacioTexto: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
  pista: { fontSize: 12, textAlign: 'center', marginTop: 2 },
  escala: { borderTopWidth: 1, marginTop: 12, paddingTop: 14 },
  escalaBarras: { flexDirection: 'row', gap: 2 },
  escalaTramo: { height: 8 },
  escalaMarcador: {
    position: 'absolute',
    top: -4,
    width: 16,
    height: 16,
    marginLeft: -8,
    borderRadius: 8,
    borderWidth: 3,
  },
  escalaNombres: { flexDirection: 'row', gap: 2, marginTop: 8 },
  escalaNombre: { fontSize: 10, textAlign: 'center' },
});
