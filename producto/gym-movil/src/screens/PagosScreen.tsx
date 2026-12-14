import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { portalService } from '../api/portal.service';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import type { FinanzasPortal, LlavePago, LlavesPortal } from '../types/portal';
import { cop, fechaHoraBogota, fechaLarga } from '../utils/formato';

/**
 * Mi membresía y pagos. La tarjeta "Paga tu plan" muestra la llave DEL GIMNASIO (Nequi, Bre-B…) para que el socio
 * le pague; no hay pago dentro de la app ni se sube comprobante (decisión 6): el personal confirma el pago en caja.
 * La llave sale de GET /pagos/llaves-portal (módulo de la web). Si la ruta aún no existe o no hay llave, no se muestra.
 */
interface Props {
  onVolver: () => void;
}

const TIPO_LLAVE: Record<string, string> = {
  celular: 'Celular',
  cedula: 'Cédula',
  correo: 'Correo',
  alfanumerica: 'Llave',
  comercio: 'Código de comercio',
};

const ESTADO: Record<string, string> = {
  activo: 'Al día',
  por_vencer: 'Por vencer',
  en_gracia: 'Vencido, en días de gracia',
  vencido: 'Vencido',
  congelado: 'Congelado',
  cancelado: 'Cancelado',
  sin_membresia: 'Sin plan',
};

export const PagosScreen: React.FC<Props> = ({ onVolver }) => {
  const { colors } = useTheme();
  const { perfil } = useAuth();
  const [finanzas, setFinanzas] = useState<FinanzasPortal | null>(null);
  const [llaves, setLlaves] = useState<LlavesPortal | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(false);
  const [copiada, setCopiada] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(false);
    const [f, l] = await Promise.allSettled([portalService.obtenerFinanzas(), portalService.obtenerLlavesPago()]);
    if (f.status === 'fulfilled') setFinanzas(f.value);
    else setError(true);
    setLlaves(l.status === 'fulfilled' && l.value.llaves.length > 0 ? l.value : null);
    setCargando(false);
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const copiar = async (llave: LlavePago) => {
    await Clipboard.setStringAsync(llave.valor);
    setCopiada(llave.id);
    setTimeout(() => setCopiada(null), 2000);
  };

  const m = perfil?.membresia_actual;
  const estado = m?.estado || perfil?.estado_general || 'sin_membresia';

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={[styles.barra, { borderBottomColor: colors.border }]}>
        <TouchableOpacity onPress={onVolver} style={styles.volver} accessibilityLabel="Volver">
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.barraTitulo, { color: colors.text }]}>Mi membresía y pagos</Text>
      </View>

      <ScrollView contentContainerStyle={styles.contenido}>
        <View style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[styles.kicker, { color: colors.textSecondary }]}>MI PLAN</Text>
          <Text style={[styles.plan, { color: colors.text }]}>{m?.plan_nombre || 'Sin plan activo'}</Text>
          <Text style={[styles.linea, { color: colors.textSecondary }]}>Estado: {ESTADO[estado] || estado}</Text>
          {m && (
            <>
              <Text style={[styles.linea, { color: colors.textSecondary }]}>
                Vence el {fechaLarga(m.fecha_vencimiento)}
                {m.dias_restantes >= 0 ? ` (${m.dias_restantes === 1 ? '1 día' : `${m.dias_restantes} días`})` : ''}
              </Text>
              <Text style={[styles.linea, { color: colors.textSecondary }]}>Valor del plan: {cop(m.precio)}</Text>
            </>
          )}
        </View>

        {llaves?.llaves.map((llave) => (
          <View key={llave.id} style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.primary }]}>
            <Text style={[styles.kicker, { color: colors.textSecondary }]}>
              PAGA TU PLAN POR {(llave.metodo || 'transferencia').toUpperCase()}
            </Text>
            <Text style={[styles.linea, { color: colors.textSecondary }]}>
              {TIPO_LLAVE[llave.tipo || ''] || 'Llave'} de {llaves.gimnasio_nombre || 'tu gimnasio'}
            </Text>
            <Text style={[styles.llave, { color: colors.text }]} selectable>
              {llave.valor}
            </Text>
            {!!llave.titular && (
              <Text style={[styles.linea, { color: colors.textSecondary }]}>A nombre de {llave.titular}</Text>
            )}
            {!!llave.qr_url && (
              <View style={styles.qrLlave}>
                <Image source={{ uri: llave.qr_url }} style={styles.qrImagen} resizeMode="contain" />
              </View>
            )}
            <TouchableOpacity style={[styles.boton, { backgroundColor: colors.primary }]} onPress={() => copiar(llave)}>
              <Ionicons name={copiada === llave.id ? 'checkmark' : 'copy-outline'} size={18} color="#FFFFFF" />
              <Text style={styles.botonTexto}>{copiada === llave.id ? 'Copiada' : 'Copiar llave'}</Text>
            </TouchableOpacity>
            <Text style={[styles.nota, { color: colors.textMuted }]}>
              Después de pagar, muestra el comprobante en recepción. El personal confirma el pago y tu plan se
              actualiza.
            </Text>
          </View>
        ))}

        <Text style={[styles.seccion, { color: colors.text }]}>Pagos de membresía</Text>
        {cargando && !finanzas && <ActivityIndicator color={colors.primary} style={{ marginVertical: 20 }} />}
        {error && !finanzas && (
          <TouchableOpacity onPress={cargar} style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.linea, { color: colors.error }]}>No pudimos cargar tus pagos. Toca para reintentar.</Text>
          </TouchableOpacity>
        )}
        {finanzas && finanzas.pagos_membresias.length === 0 && (
          <Text style={[styles.vacio, { color: colors.textSecondary }]}>Aún no tienes pagos registrados.</Text>
        )}
        {finanzas?.pagos_membresias.map((p) => (
          <View key={p.id} style={[styles.fila, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.filaTitulo, { color: colors.text }]}>{p.plan_nombre}</Text>
              <Text style={[styles.filaSub, { color: colors.textSecondary }]}>
                {fechaHoraBogota(p.created_at)} · {p.metodo}
              </Text>
              {p.fecha_vencimiento && (
                <Text style={[styles.filaSub, { color: colors.textMuted }]}>Cubre hasta el {fechaLarga(p.fecha_vencimiento)}</Text>
              )}
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={[styles.monto, { color: p.anulado ? colors.textMuted : colors.text }, p.anulado && styles.tachado]}>
                {cop(p.monto)}
              </Text>
              {p.anulado && <Text style={[styles.anulado, { color: colors.error }]}>Anulado</Text>}
            </View>
          </View>
        ))}

        {finanzas && finanzas.compras_tienda.length > 0 && (
          <>
            <Text style={[styles.seccion, { color: colors.text }]}>Compras en el gimnasio</Text>
            {finanzas.compras_tienda.map((c) => (
              <View key={c.id} style={[styles.fila, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.filaTitulo, { color: colors.text }]} numberOfLines={2}>
                    {c.items.map((i) => `${i.cantidad} × ${i.descripcion}`).join(', ') || 'Compra'}
                  </Text>
                  <Text style={[styles.filaSub, { color: colors.textSecondary }]}>
                    {fechaHoraBogota(c.created_at)} · {c.metodo}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[styles.monto, { color: c.anulada ? colors.textMuted : colors.text }, c.anulada && styles.tachado]}>
                    {cop(c.total)}
                  </Text>
                  {c.anulada && <Text style={[styles.anulado, { color: colors.error }]}>Anulada</Text>}
                </View>
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  barra: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1 },
  volver: { padding: 6, marginRight: 6 },
  barraTitulo: { fontSize: 17, fontWeight: '800' },
  contenido: { padding: 20, paddingBottom: 32 },
  tarjeta: { borderWidth: 1, borderRadius: 16, padding: 16, marginBottom: 14 },
  kicker: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  plan: { fontSize: 18, fontWeight: '800', marginTop: 4, marginBottom: 6 },
  linea: { fontSize: 13, marginTop: 3 },
  llave: { fontSize: 24, fontWeight: '800', marginTop: 8, letterSpacing: 0.5 },
  qrLlave: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 10, marginTop: 12, alignSelf: 'center' },
  qrImagen: { width: 180, height: 180 },
  boton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 46, borderRadius: 12, marginTop: 14 },
  botonTexto: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  nota: { fontSize: 12, marginTop: 10 },
  seccion: { fontSize: 16, fontWeight: '800', marginTop: 10, marginBottom: 10 },
  vacio: { fontSize: 13, marginBottom: 10 },
  fila: { flexDirection: 'row', borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 10, gap: 10 },
  filaTitulo: { fontSize: 14, fontWeight: '700' },
  filaSub: { fontSize: 12, marginTop: 2 },
  monto: { fontSize: 15, fontWeight: '800' },
  tachado: { textDecorationLine: 'line-through' },
  anulado: { fontSize: 11, fontWeight: '700', marginTop: 2 },
});
