import React, { useCallback, useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { portalService } from '../api/portal.service';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { Aparecer, EsqueletoLista, Presionable } from '../components/animaciones';
import { AvisoError, Barra, Etiqueta, EstadoPill, IconoCaja, Seccion, Tarjeta, TonoEstado } from '../components/ui';
import type { FinanzasPortal, LlavePago, LlavesPortal } from '../types/portal';
import { capitalizar, cop, diasEntre, fechaCorta, fechaCortaBogota } from '../utils/formato';

/**
 * Mi membresía y pagos. La tarjeta "Cómo pagar" muestra la llave DEL GIMNASIO (Nequi, Bre-B…) para que el socio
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

/** Ícono según el método de pago. */
const iconoMetodo = (metodo?: string | null): keyof typeof Ionicons.glyphMap => {
  const m = (metodo || '').toLowerCase();
  if (m.includes('efectivo')) return 'cash-outline';
  if (m.includes('tarjeta') || m.includes('datafono')) return 'card-outline';
  if (m.includes('nequi') || m.includes('daviplata') || m.includes('transfer') || m.includes('bre')) return 'phone-portrait-outline';
  return 'receipt-outline';
};

const ESTADO: Record<string, { label: string; tono: TonoEstado }> = {
  activo: { label: 'Al día', tono: 'success' },
  por_vencer: { label: 'Por vencer', tono: 'warning' },
  en_gracia: { label: 'En días de gracia', tono: 'error' },
  vencido: { label: 'Vencido', tono: 'error' },
  congelado: { label: 'Congelado', tono: 'info' },
  cancelado: { label: 'Cancelado', tono: 'neutro' },
  sin_membresia: { label: 'Sin plan', tono: 'neutro' },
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
  const estadoInfo = ESTADO[estado] || { label: estado, tono: 'neutro' as TonoEstado };
  const diasRestantes = m ? Math.max(0, m.dias_restantes ?? 0) : 0;
  const diasPlan = m ? diasEntre(m.fecha_inicio, m.fecha_vencimiento) : null;
  const avance = diasPlan && diasPlan > 0 ? diasRestantes / diasPlan : 0;
  const pagos = finanzas?.pagos_membresias || [];
  const compras = finanzas?.compras_tienda || [];

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.barra}>
        <TouchableOpacity onPress={onVolver} style={styles.volver} accessibilityLabel="Volver">
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.barraTitulo, { color: colors.text }]}>Membresía y pagos</Text>
      </View>

      <ScrollView contentContainerStyle={styles.contenido}>
        {/* Plan: días restantes con barra; vence y valor abajo */}
        <Tarjeta>
          <View style={styles.cabecera}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Etiqueta>Tu plan</Etiqueta>
              <Text style={[styles.plan, { color: colors.text }]}>{m?.plan_nombre || 'Sin plan activo'}</Text>
            </View>
            <EstadoPill tono={estadoInfo.tono} texto={estadoInfo.label} />
          </View>
          {m && (
            <>
              <Text style={[styles.dias, { color: colors.textSecondary }]}>
                <Text style={{ color: colors.text, fontWeight: '800' }}>
                  {diasRestantes === 1 ? '1 día' : `${diasRestantes} días`}
                </Text>{' '}
                {diasRestantes === 1 ? 'restante' : 'restantes'}
              </Text>
              <Barra valor={avance} style={{ marginTop: 8 }} />
              <View style={[styles.columnas, { borderTopColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Etiqueta>Vence</Etiqueta>
                  <Text style={[styles.columnaValor, { color: colors.text }]}>{fechaCorta(m.fecha_vencimiento)}</Text>
                </View>
                <View style={[styles.columna, { borderLeftColor: colors.border }]}>
                  <Etiqueta>Valor</Etiqueta>
                  <Text style={[styles.columnaValor, { color: colors.text }]}>{cop(m.precio)}</Text>
                </View>
              </View>
            </>
          )}
        </Tarjeta>

        {/* Cómo pagar: llaves del gimnasio */}
        {!!llaves && <Seccion>Cómo pagar</Seccion>}
        {llaves?.llaves.map((llave, i) => (
          <Tarjeta key={llave.id} style={i > 0 ? { marginTop: 12 } : undefined}>
            <View style={styles.llaveFila}>
              <IconoCaja icono={iconoMetodo(llave.metodo)} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Etiqueta>
                  {capitalizar(llave.metodo) || 'Transferencia'} de {llaves.gimnasio_nombre || 'tu gimnasio'}
                </Etiqueta>
                <Text style={[styles.llave, { color: colors.text }]} selectable numberOfLines={2}>
                  {llave.valor}
                </Text>
              </View>
            </View>
            <View style={styles.titularFila}>
              <Text style={[styles.linea, { color: colors.textSecondary, flex: 1 }]} numberOfLines={2}>
                {llave.titular
                  ? `A nombre de ${llave.titular}`
                  : TIPO_LLAVE[llave.tipo || ''] || 'Llave'}
              </Text>
              <Presionable
                onPress={() => copiar(llave)}
                escala={0.94}
                style={[styles.copiar, { backgroundColor: colors.primarySoft }]}
                accessibilityRole="button"
                accessibilityLabel="Copiar llave"
              >
                <Ionicons name={copiada === llave.id ? 'checkmark' : 'copy-outline'} size={15} color={colors.primary} />
                <Text style={[styles.copiarTexto, { color: colors.primary }]}>
                  {copiada === llave.id ? 'Copiada' : 'Copiar'}
                </Text>
              </Presionable>
            </View>
            {!!llave.qr_url && (
              <View style={styles.qrLlave}>
                <Image source={{ uri: llave.qr_url }} style={styles.qrImagen} resizeMode="contain" />
              </View>
            )}
            <Text style={[styles.nota, { color: colors.textMuted }]}>
              Muestra el comprobante en recepción para confirmar el pago.
            </Text>
          </Tarjeta>
        ))}

        {/* Pagos de membresía */}
        <Seccion>Pagos</Seccion>
        {cargando && !finanzas && <EsqueletoLista filas={3} conIcono />}
        {error && !finanzas && (
          <TouchableOpacity onPress={cargar} activeOpacity={0.8}>
            <AvisoError texto="No pudimos cargar tus pagos. Toca para reintentar." />
          </TouchableOpacity>
        )}
        {finanzas && pagos.length === 0 && (
          <Text style={[styles.vacio, { color: colors.textMuted }]}>Aún no tienes pagos registrados.</Text>
        )}
        {pagos.length > 0 && (
          <Aparecer>
          <Tarjeta style={styles.lista}>
            {pagos.map((p, i) => (
              <FilaPago
                key={p.id}
                icono={iconoMetodo(p.metodo)}
                titulo={p.plan_nombre}
                detalle={`${fechaCortaBogota(p.created_at)} · ${capitalizar(p.metodo)}`}
                valor={cop(p.monto)}
                valorDetalle={p.anulado ? 'Anulado' : p.fecha_vencimiento ? `hasta ${fechaCorta(p.fecha_vencimiento)}` : undefined}
                anulado={p.anulado}
                ultima={i === pagos.length - 1}
              />
            ))}
          </Tarjeta>
          </Aparecer>
        )}

        {/* Compras en el gimnasio */}
        {compras.length > 0 && (
          <>
            <Seccion>Compras en el gimnasio</Seccion>
            <Tarjeta style={styles.lista}>
              {compras.map((c, i) => (
                <FilaPago
                  key={c.id}
                  icono="bag-handle-outline"
                  titulo={c.items.map((it) => `${it.cantidad} × ${it.descripcion}`).join(', ') || 'Compra'}
                  detalle={`${fechaCortaBogota(c.created_at)} · ${capitalizar(c.metodo)}`}
                  valor={cop(c.total)}
                  valorDetalle={c.anulada ? 'Anulada' : undefined}
                  anulado={c.anulada}
                  ultima={i === compras.length - 1}
                />
              ))}
            </Tarjeta>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

/** Fila de un pago o compra: ícono del método, qué fue y cuándo, y el valor. */
const FilaPago: React.FC<{
  icono: keyof typeof Ionicons.glyphMap;
  titulo: string;
  detalle: string;
  valor: string;
  valorDetalle?: string;
  anulado?: boolean;
  ultima?: boolean;
}> = ({ icono, titulo, detalle, valor, valorDetalle, anulado, ultima }) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.fila, !ultima && { borderBottomWidth: 1, borderBottomColor: colors.border }]}>
      <IconoCaja icono={icono} tamano={36} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.filaTitulo, { color: colors.text }]} numberOfLines={2}>
          {titulo}
        </Text>
        <Text style={[styles.filaDetalle, { color: colors.textMuted }]} numberOfLines={1}>
          {detalle}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text
          style={[
            styles.filaValor,
            { color: anulado ? colors.textMuted : colors.text },
            anulado && { textDecorationLine: 'line-through' },
          ]}
        >
          {valor}
        </Text>
        {!!valorDetalle && (
          <Text style={[styles.filaDetalle, { color: anulado ? colors.error : colors.textMuted }]}>{valorDetalle}</Text>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  barra: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 },
  volver: { padding: 6, marginRight: 4 },
  barraTitulo: { fontSize: 17, fontWeight: '800' },
  contenido: { padding: 20, paddingTop: 12, paddingBottom: 32 },
  cabecera: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  plan: { fontSize: 18, fontWeight: '800', marginTop: 4 },
  dias: { fontSize: 13, marginTop: 16 },
  columnas: { flexDirection: 'row', marginTop: 16, paddingTop: 14, borderTopWidth: 1 },
  columna: { flex: 1, borderLeftWidth: 1, paddingLeft: 14 },
  columnaValor: { fontSize: 15, fontWeight: '800', marginTop: 4 },
  llaveFila: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  llave: { fontSize: 22, fontWeight: '800', letterSpacing: 0.4, marginTop: 2 },
  titularFila: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  copiar: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17 },
  copiarTexto: { fontSize: 13, fontWeight: '700' },
  linea: { fontSize: 13 },
  qrLlave: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 10, marginTop: 14, alignSelf: 'center' },
  qrImagen: { width: 180, height: 180 },
  nota: { fontSize: 12, marginTop: 12, lineHeight: 18 },
  vacio: { fontSize: 13 },
  lista: { paddingVertical: 0, paddingHorizontal: 16 },
  fila: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13 },
  filaTitulo: { fontSize: 14, fontWeight: '700' },
  filaDetalle: { fontSize: 12, marginTop: 2 },
  filaValor: { fontSize: 15, fontWeight: '800' },
});
