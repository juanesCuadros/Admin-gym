import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  AsistenciaPortalItem,
  AsistenciasPortalResponse,
  authApi,
  extractApiError,
} from '../api/client';
import { useTheme } from '../theme/ThemeContext';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { Aparecer, Esqueleto, EsqueletoLista, EsqueletoTarjeta } from '../components/animaciones';
import { AvisoError, Etiqueta, FilaLista, IconoCaja, Seccion, Tarjeta, Titulo } from '../components/ui';
import { fechaCorta } from '../utils/formato';

interface AttendanceScreenProps {
  onSelectTab: (tab: MainTabKey) => void;
}

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const getLocalTodayIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const AttendanceScreen: React.FC<AttendanceScreenProps> = ({ onSelectTab }) => {
  const { colors } = useTheme();

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const [viewYear, setViewYear] = useState<number>(() => Number(todayIso.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState<number>(() => Number(todayIso.slice(5, 7))); // 1..12
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const [data, setData] = useState<AsistenciasPortalResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actualizando, setActualizando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargarAsistencias = useCallback(async () => {
    setError(null);
    try {
      const res = await authApi.obtenerAsistencias();
      setData(res);
    } catch (err: any) {
      setError(extractApiError(err, 'No se pudo cargar tu calendario de asistencias.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    cargarAsistencias();
  }, [cargarAsistencias]);

  // Conjunto de días con ingreso válido (resultado 'abrio' o 'alerta_mora', más dias_asistidos_mes)
  const { attendedMap, attendedDatesSet } = useMemo(() => {
    const map = new Map<string, AsistenciaPortalItem[]>();
    const set = new Set<string>();

    if (data?.historial) {
      for (const item of data.historial) {
        if (item.resultado === 'abrio' || item.resultado === 'alerta_mora') {
          set.add(item.fecha_local);
          const prev = map.get(item.fecha_local) || [];
          prev.push(item);
          map.set(item.fecha_local, prev);
        }
      }
    }
    if (data?.dias_asistidos_mes && (!data.historial || data.historial.length === 0)) {
      for (const d of data.dias_asistidos_mes) {
        set.add(d);
      }
    }
    return { attendedMap: map, attendedDatesSet: set };
  }, [data]);

  // Construcción de celdas del mes visible (Lunes = col 0 .. Domingo = col 6)
  const calendarCells = useMemo(() => {
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const firstDayJs = new Date(viewYear, viewMonth - 1, 1).getDay(); // 0=Dom .. 6=Sáb
    const offsetMonday = (firstDayJs + 6) % 7;

    const cells: Array<
      | { type: 'empty'; key: string }
      | {
          type: 'day';
          key: string;
          day: number;
          iso: string;
          attended: boolean;
          isToday: boolean;
          isFuture: boolean;
        }
    > = [];

    for (let i = 0; i < offsetMonday; i++) {
      cells.push({ type: 'empty', key: `empty-start-${i}` });
    }

    const monthStr = String(viewMonth).padStart(2, '0');
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${monthStr}-${String(d).padStart(2, '0')}`;
      cells.push({
        type: 'day',
        key: iso,
        day: d,
        iso,
        attended: attendedDatesSet.has(iso),
        isToday: iso === todayIso,
        isFuture: iso > todayIso,
      });
    }

    const remainder = cells.length % 7;
    if (remainder !== 0) {
      const padEnd = 7 - remainder;
      for (let i = 0; i < padEnd; i++) {
        cells.push({ type: 'empty', key: `empty-end-${i}` });
      }
    }

    return cells;
  }, [viewYear, viewMonth, attendedDatesSet, todayIso]);

  const rows = useMemo(() => {
    const r: Array<typeof calendarCells> = [];
    for (let i = 0; i < calendarCells.length; i += 7) {
      r.push(calendarCells.slice(i, i + 7));
    }
    return r;
  }, [calendarCells]);

  const goPrevMonth = () => {
    setSelectedDate(null);
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    const currY = Number(todayIso.slice(0, 4));
    const currM = Number(todayIso.slice(5, 7));
    if (viewYear > currY || (viewYear === currY && viewMonth >= currM)) return;
    setSelectedDate(null);
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const isCurrentOrFutureMonth =
    viewYear > Number(todayIso.slice(0, 4)) ||
    (viewYear === Number(todayIso.slice(0, 4)) && viewMonth >= Number(todayIso.slice(5, 7)));

  const selectedDayLogs = selectedDate ? attendedMap.get(selectedDate) || [] : [];

  const validHistory = useMemo(
    () =>
      (data?.historial || []).filter(
        (h) => h.resultado === 'abrio' || h.resultado === 'alerta_mora'
      ),
    [data]
  );

  const formatMetodo = (m: string) => {
    if (m === 'huella') return 'Huella dactilar';
    if (m === 'documento' || m === 'manual') return 'Recepción';
    if (m === 'qr') return 'Entrada con QR';
    return m;
  };

  const horaBonita = (h: string) => {
    // "18:05" o "18:05:12" → "6:05 p. m."
    const [hh, mm] = h.split(':').map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mm)) return h;
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
  };

  const etiquetaDia = (iso: string) => (iso === todayIso ? 'Hoy' : fechaCorta(iso));

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safeArea, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={actualizando}
            onRefresh={async () => {
              setActualizando(true);
              await cargarAsistencias();
              setActualizando(false);
            }}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surface}
          />
        }
      >
        <Titulo>Mis asistencias</Titulo>

        {loading ? (
          <View accessibilityLabel="Cargando tus asistencias">
            <View style={styles.kpiRow}>
              {[0, 1].map((i) => (
                <View key={i} style={[styles.kpi, styles.kpiEsqueleto, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Esqueleto alto={40} ancho={40} radio={12} />
                  <View style={{ flex: 1 }}>
                    <Esqueleto alto={10} ancho="60%" />
                    <Esqueleto alto={18} ancho="45%" style={{ marginTop: 8 }} />
                  </View>
                </View>
              ))}
            </View>
            <EsqueletoTarjeta lineas={6} alto={320} style={{ marginTop: 12 }} />
            <EsqueletoLista filas={3} style={{ marginTop: 24 }} />
          </View>
        ) : error ? (
          <AvisoError texto={error} />
        ) : (
          <Aparecer>
            {/* Resumen */}
            <View style={styles.kpiRow}>
              <Tarjeta style={styles.kpi}>
                <IconoCaja icono="calendar-outline" />
                <View style={{ flex: 1 }}>
                  <Etiqueta>Este mes</Etiqueta>
                  <Text style={[styles.kpiValor, { color: colors.text }]}>
                    {data?.asistencias_mes_actual ?? 0}
                    <Text style={[styles.kpiUnidad, { color: colors.textSecondary }]}>
                      {data?.asistencias_mes_actual === 1 ? ' día' : ' días'}
                    </Text>
                  </Text>
                </View>
              </Tarjeta>
              <Tarjeta style={styles.kpi}>
                <IconoCaja icono="checkmark-circle-outline" />
                <View style={{ flex: 1 }}>
                  <Etiqueta>En total</Etiqueta>
                  <Text style={[styles.kpiValor, { color: colors.text }]}>
                    {data?.asistencias_totales ?? 0}
                    <Text style={[styles.kpiUnidad, { color: colors.textSecondary }]}>
                      {data?.asistencias_totales === 1 ? ' visita' : ' visitas'}
                    </Text>
                  </Text>
                </View>
              </Tarjeta>
            </View>

            {/* Calendario del mes */}
            <Tarjeta style={{ marginTop: 12 }}>
              <View style={styles.monthHeader}>
                <TouchableOpacity
                  onPress={goPrevMonth}
                  accessibilityLabel="Mes anterior"
                  style={[styles.monthNavBtn, { borderColor: colors.border }]}
                >
                  <Ionicons name="chevron-back" size={16} color={colors.textSecondary} />
                </TouchableOpacity>

                <Text style={[styles.monthTitle, { color: colors.text }]}>
                  {MONTH_NAMES[viewMonth - 1]} {viewYear}
                </Text>

                <TouchableOpacity
                  onPress={goNextMonth}
                  disabled={isCurrentOrFutureMonth}
                  accessibilityLabel="Mes siguiente"
                  style={[styles.monthNavBtn, { borderColor: colors.border, opacity: isCurrentOrFutureMonth ? 0.35 : 1 }]}
                >
                  <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>

              <View style={styles.weekRow}>
                {WEEKDAYS.map((wd, idx) => (
                  <View key={idx} style={styles.weekdayCell}>
                    <Text style={[styles.weekdayText, { color: colors.textMuted }]}>{wd}</Text>
                  </View>
                ))}
              </View>

              <Aparecer key={`${viewYear}-${viewMonth}`} desde="nada" duracion={180}>
              {rows.map((row, rIdx) => (
                <View key={`row-${rIdx}`} style={styles.weekRow}>
                  {row.map((cell) => {
                    if (cell.type === 'empty') {
                      return <View key={cell.key} style={styles.dayCell} />;
                    }
                    const isSelected = selectedDate === cell.iso;
                    return (
                      <TouchableOpacity
                        key={cell.key}
                        activeOpacity={0.75}
                        disabled={cell.isFuture}
                        onPress={() => setSelectedDate((prev) => (prev === cell.iso ? null : cell.iso))}
                        style={styles.dayCell}
                      >
                        <View
                          style={[
                            styles.dayCircle,
                            cell.attended && { backgroundColor: colors.primarySoft },
                            cell.isToday && { borderWidth: 1.5, borderColor: colors.primary },
                            isSelected && !cell.isToday && { borderWidth: 1.5, borderColor: colors.text },
                            cell.isFuture && { opacity: 0.4 },
                          ]}
                        >
                          <Text
                            style={[
                              styles.dayNumber,
                              {
                                color: cell.isToday ? colors.primary : cell.attended ? colors.text : colors.textSecondary,
                                fontWeight: cell.attended || cell.isToday ? '800' : '500',
                              },
                            ]}
                          >
                            {cell.day}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ))}
              </Aparecer>

              {selectedDate && (
                <View style={[styles.dayDetailBox, { backgroundColor: colors.surfaceSubtle }]}>
                  <Ionicons
                    name={selectedDayLogs.length > 0 ? 'checkmark-circle' : 'calendar-clear-outline'}
                    size={18}
                    color={selectedDayLogs.length > 0 ? colors.success : colors.textMuted}
                  />
                  <Text style={[styles.dayDetailText, { color: colors.text }]}>
                    {selectedDayLogs.length > 0
                      ? `${etiquetaDia(selectedDate)} · Entró a las ${horaBonita(selectedDayLogs[0].hora_local)} (${formatMetodo(selectedDayLogs[0].metodo)})`
                      : `${etiquetaDia(selectedDate)} · Sin ingreso este día`}
                  </Text>
                </View>
              )}
            </Tarjeta>

            {/* Últimos ingresos */}
            <Seccion>Ingresos recientes</Seccion>
            {validHistory.length === 0 ? (
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                Todavía no hay ingresos. Cada vez que entres al gimnasio quedará marcado en el calendario.
              </Text>
            ) : (
              <Tarjeta style={styles.lista}>
                {validHistory.slice(0, 15).map((item, i, arr) => (
                  <FilaLista
                    key={item.id}
                    titulo={`${etiquetaDia(item.fecha_local)}, ${horaBonita(item.hora_local)}`}
                    detalle={formatMetodo(item.metodo)}
                    ultima={i === arr.length - 1}
                  />
                ))}
              </Tarjeta>
            )}
          </Aparecer>
        )}
      </ScrollView>

      <BottomTabBar activeTab="asistencias" onSelectTab={onSelectTab} />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 20, paddingBottom: 28 },
  kpiRow: { flexDirection: 'row', gap: 12 },
  kpi: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  kpiEsqueleto: { borderWidth: 1, borderRadius: 18 },
  kpiValor: { fontSize: 20, fontWeight: '800', marginTop: 2 },
  kpiUnidad: { fontSize: 13, fontWeight: '600' },
  monthHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  monthNavBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  monthTitle: { fontSize: 16, fontWeight: '800' },
  weekRow: { flexDirection: 'row', marginBottom: 4 },
  weekdayCell: { flex: 1, alignItems: 'center', paddingVertical: 4 },
  weekdayText: { fontSize: 11, fontWeight: '600' },
  dayCell: { flex: 1, height: 40, alignItems: 'center', justifyContent: 'center' },
  dayCircle: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  dayNumber: { fontSize: 13 },
  dayDetailBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
  },
  dayDetailText: { fontSize: 13, flex: 1 },
  emptyText: { fontSize: 13, lineHeight: 19 },
  lista: { paddingVertical: 0 },
});
