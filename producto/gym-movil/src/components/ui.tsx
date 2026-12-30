import React, { useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { Giro, Presionable, useEntrada, useHojaAnimada } from './animaciones';

/**
 * Piezas visuales compartidas de la app del socio. Solo presentación: no llaman a la API.
 * Tipografía del sistema con la escala de la app (títulos 23/800, etiquetas 11/700 en mayúsculas, etc.).
 */

type IconName = keyof typeof Ionicons.glyphMap;

/** "98.04" → "98,0". Los números se muestran con coma decimal. */
export const numero = (valor: number | string | null | undefined, decimales = 1): string => {
  if (valor === null || valor === undefined || valor === '') return '—';
  const n = Number(valor);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(decimales).replace('.', ',');
};

export const Titulo: React.FC<{ children: React.ReactNode; subtitulo?: string; derecha?: React.ReactNode }> = ({
  children,
  subtitulo,
  derecha,
}) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.tituloFila, { marginBottom: subtitulo ? 18 : 16 }]}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.titulo, { color: colors.text }]}>{children}</Text>
        {!!subtitulo && <Text style={[styles.subtitulo, { color: colors.textSecondary }]}>{subtitulo}</Text>}
      </View>
      {derecha}
    </View>
  );
};

export const Etiqueta: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { colors } = useTheme();
  return <Text style={[styles.etiqueta, { color: colors.textMuted }]}>{children}</Text>;
};

export const Seccion: React.FC<{ children: React.ReactNode; derecha?: string }> = ({ children, derecha }) => {
  const { colors } = useTheme();
  return (
    <View style={styles.seccionFila}>
      <Text style={[styles.seccion, { color: colors.text }]}>{children}</Text>
      {!!derecha && <Text style={[styles.seccionDerecha, { color: colors.textMuted }]}>{derecha}</Text>}
    </View>
  );
};

export const Tarjeta: React.FC<{
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}> = ({ children, style, onPress }) => {
  const { colors } = useTheme();
  const base = [styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }, style];
  if (onPress) {
    return (
      <Presionable onPress={onPress} style={base}>
        {children}
      </Presionable>
    );
  }
  return <View style={base}>{children}</View>;
};

export const Divisor: React.FC<{ style?: StyleProp<ViewStyle> }> = ({ style }) => {
  const { colors } = useTheme();
  return <View style={[{ height: StyleSheet.hairlineWidth * 2, backgroundColor: colors.border }, style]} />;
};

export type TonoEstado = 'success' | 'warning' | 'error' | 'info' | 'neutro';

export const EstadoPill: React.FC<{ tono: TonoEstado; texto: string }> = ({ tono, texto }) => {
  const { colors } = useTheme();
  const color = tono === 'neutro' ? colors.textSecondary : colors[tono];
  const fondo = tono === 'neutro' ? colors.surfaceSubtle : colors[`${tono}Soft` as const];
  return (
    <View style={[styles.pill, { backgroundColor: fondo }]}>
      <View style={[styles.pillPunto, { backgroundColor: color }]} />
      <Text style={[styles.pillTexto, { color }]}>{texto}</Text>
    </View>
  );
};

/** Dato con etiqueta arriba, valor grande y una línea de apoyo. Se usa en filas de 2 o 3 columnas. */
export const Dato: React.FC<{
  etiqueta: string;
  valor: string;
  unidad?: string;
  apoyo?: string;
  primero?: boolean;
  grande?: boolean;
  onPress?: () => void;
}> = ({ etiqueta, valor, unidad, apoyo, primero, grande = true, onPress }) => {
  const { colors } = useTheme();
  const contenido = (
    <>
      <Etiqueta>{etiqueta}</Etiqueta>
      <Text style={[grande ? styles.datoValor : styles.datoValorChico, { color: colors.text }]} numberOfLines={1}>
        {valor}
        {!!unidad && <Text style={[styles.datoUnidad, { color: colors.textSecondary }]}> {unidad}</Text>}
      </Text>
      {!!apoyo && (
        <Text style={[styles.datoApoyo, { color: colors.textMuted }]} numberOfLines={1}>
          {apoyo}
        </Text>
      )}
    </>
  );
  const estilo = [
    styles.dato,
    !primero && { borderLeftWidth: StyleSheet.hairlineWidth * 2, borderLeftColor: colors.border, paddingLeft: 16 },
  ];
  return onPress ? (
    <TouchableOpacity activeOpacity={0.7} onPress={onPress} style={estilo}>
      {contenido}
    </TouchableOpacity>
  ) : (
    <View style={estilo}>{contenido}</View>
  );
};

export const EstadoVacio: React.FC<{ icono: IconName; titulo: string; texto?: string }> = ({ icono, titulo, texto }) => {
  const { colors } = useTheme();
  return (
    <View style={styles.vacio}>
      <View style={[styles.vacioIcono, { backgroundColor: colors.surfaceSubtle }]}>
        <Ionicons name={icono} size={24} color={colors.textMuted} />
      </View>
      <Text style={[styles.vacioTitulo, { color: colors.text }]}>{titulo}</Text>
      {!!texto && <Text style={[styles.vacioTexto, { color: colors.textMuted }]}>{texto}</Text>}
    </View>
  );
};

export const AvisoError: React.FC<{ texto: string; style?: StyleProp<ViewStyle> }> = ({ texto, style }) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.aviso, { backgroundColor: colors.errorSoft }, style]}>
      <Ionicons name="alert-circle-outline" size={18} color={colors.error} />
      <Text style={[styles.avisoTexto, { color: colors.error }]}>{texto}</Text>
    </View>
  );
};

export const BotonPrimario: React.FC<{
  texto: string;
  icono?: IconName;
  onPress: () => void;
  cargando?: boolean;
  deshabilitado?: boolean;
  style?: StyleProp<ViewStyle>;
}> = ({ texto, icono, onPress, cargando, deshabilitado, style }) => {
  const { colors } = useTheme();
  const inactivo = !!cargando || !!deshabilitado;
  return (
    <Presionable
      onPress={onPress}
      disabled={inactivo}
      accessibilityRole="button"
      accessibilityState={{ disabled: inactivo, busy: !!cargando }}
      style={[styles.botonPrimario, { backgroundColor: colors.primary, opacity: inactivo ? 0.6 : 1 }, style]}
    >
      {cargando ? (
        <ActivityIndicator color={colors.onPrimary} />
      ) : (
        <>
          {icono && <Ionicons name={icono} size={20} color={colors.onPrimary} />}
          <Text style={[styles.botonPrimarioTexto, { color: colors.onPrimary }]}>{texto}</Text>
        </>
      )}
    </Presionable>
  );
};

export const BotonSecundario: React.FC<{
  texto: string;
  icono?: IconName;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  /** Hace girar el ícono mientras algo carga (por ejemplo, «Actualizar»). */
  girando?: boolean;
}> = ({ texto, icono, onPress, style, girando = false }) => {
  const { colors } = useTheme();
  return (
    <Presionable
      onPress={onPress}
      accessibilityRole="button"
      style={[styles.botonSecundario, { borderColor: colors.border }, style]}
    >
      {icono && (
        <Giro girando={girando}>
          <Ionicons name={icono} size={18} color={colors.textSecondary} />
        </Giro>
      )}
      <Text style={[styles.botonSecundarioTexto, { color: colors.text }]}>{texto}</Text>
    </Presionable>
  );
};

/** Botón redondo solo con ícono (cambiar tema, cerrar sesión, cerrar hoja). */
export const BotonIcono: React.FC<{
  icono: IconName;
  onPress: () => void;
  etiqueta: string;
  tamano?: number;
  relleno?: boolean;
}> = ({ icono, onPress, etiqueta, tamano = 40, relleno }) => {
  const { colors } = useTheme();
  return (
    <Presionable
      onPress={onPress}
      accessibilityLabel={etiqueta}
      accessibilityRole="button"
      escala={0.9}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      style={{
        width: tamano,
        height: tamano,
        borderRadius: tamano / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: relleno ? colors.surfaceSubtle : colors.surface,
        borderWidth: relleno ? 0 : 1,
        borderColor: colors.border,
      }}
    >
      <Ionicons name={icono} size={tamano > 36 ? 19 : 17} color={colors.textSecondary} />
    </Presionable>
  );
};

/** Pastilla suave con el color del gimnasio, para acciones secundarias como «Nueva». */
export const BotonSuave: React.FC<{ texto: string; icono?: IconName; onPress: () => void }> = ({
  texto,
  icono,
  onPress,
}) => {
  const { colors } = useTheme();
  return (
    <Presionable
      onPress={onPress}
      accessibilityRole="button"
      style={[styles.botonSuave, { backgroundColor: colors.primarySoft }]}
    >
      {icono && <Ionicons name={icono} size={17} color={colors.primary} />}
      <Text style={[styles.botonSuaveTexto, { color: colors.primary }]}>{texto}</Text>
    </Presionable>
  );
};

/** Selector de opciones en una franja gris; la elegida queda en blanco (o superficie en oscuro). */
export function Segmentado<T extends string>({
  opciones,
  valor,
  onCambio,
  alto = 38,
}: {
  opciones: ReadonlyArray<{ key: T; label: string }>;
  valor: T | null;
  onCambio: (v: T) => void;
  alto?: number;
}) {
  const { colors, esOscuro } = useTheme();
  return (
    <View style={[styles.segmentado, { backgroundColor: colors.surfaceSubtle }]}>
      {opciones.map((o) => {
        const activo = o.key === valor;
        return (
          <TouchableOpacity
            key={o.key}
            activeOpacity={0.8}
            onPress={() => onCambio(o.key)}
            style={[
              styles.segmento,
              { height: alto },
              activo && {
                backgroundColor: esOscuro ? colors.borderLight : colors.surface,
                shadowColor: '#000',
                shadowOpacity: esOscuro ? 0 : 0.08,
                shadowRadius: 2,
                shadowOffset: { width: 0, height: 1 },
                elevation: esOscuro ? 0 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.segmentoTexto,
                { color: activo ? colors.text : colors.textSecondary, fontWeight: activo ? '700' : '500' },
              ]}
            >
              {o.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** Caja de texto con su etiqueta arriba. */
export const Campo: React.FC<TextInputProps & { etiqueta: string; contenedor?: StyleProp<ViewStyle> }> = ({
  etiqueta,
  contenedor,
  style,
  onFocus,
  onBlur,
  ...props
}) => {
  const { colors } = useTheme();
  const [foco, setFoco] = useState(false);
  return (
    <View style={[{ flex: 1 }, contenedor]}>
      <Text style={[styles.campoEtiqueta, { color: colors.textSecondary }]}>{etiqueta}</Text>
      <TextInput
        placeholderTextColor={colors.textMuted}
        {...props}
        onFocus={(e) => {
          setFoco(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFoco(false);
          onBlur?.(e);
        }}
        style={[
          styles.campo,
          {
            color: colors.text,
            backgroundColor: colors.field,
            borderColor: foco ? colors.primary : colors.border,
          },
          style,
        ]}
      />
    </View>
  );
};

/** Hoja que sube desde abajo, con asa, título y botón de cerrar. El pie (botón de guardar) queda fijo. */
export const HojaModal: React.FC<{
  visible: boolean;
  titulo: string;
  onCerrar: () => void;
  children: React.ReactNode;
  pie?: React.ReactNode;
}> = ({ visible, titulo, onCerrar, children, pie }) => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // El velo se oscurece con fundido y la hoja sube; al cerrar, la hoja baja antes de desmontarse.
  const { montada, veloStyle, hojaStyle } = useHojaAnimada(visible);
  return (
    <Modal visible={montada} animationType="none" transparent statusBarTranslucent onRequestClose={onCerrar}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }, veloStyle]} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.hojaVelo}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onCerrar} accessibilityLabel="Cerrar" />
        <Animated.View
          style={[
            styles.hoja,
            { backgroundColor: colors.background, paddingBottom: Math.max(insets.bottom, 16) + 8 },
            hojaStyle,
          ]}
        >
          <View style={[styles.hojaAsa, { backgroundColor: colors.borderLight }]} />
          <View style={styles.hojaCabecera}>
            <Text style={[styles.hojaTitulo, { color: colors.text }]} numberOfLines={2}>
              {titulo}
            </Text>
            <BotonIcono icono="close" etiqueta="Cerrar" onPress={onCerrar} tamano={34} relleno />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {children}
          </ScrollView>
          {pie && <View style={{ paddingTop: 14 }}>{pie}</View>}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

/** Cuadro con un ícono. Neutro (gris con ícono del color del texto) salvo que se pida el color del gimnasio. */
export const IconoCaja: React.FC<{ icono: IconName; tamano?: number; destacado?: boolean }> = ({
  icono,
  tamano = 40,
  destacado,
}) => {
  const { colors } = useTheme();
  return (
    <View
      style={{
        width: tamano,
        height: tamano,
        borderRadius: Math.round(tamano * 0.3),
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: destacado ? colors.primarySoft : colors.surfaceSubtle,
      }}
    >
      <Ionicons name={icono} size={Math.round(tamano * 0.5)} color={destacado ? colors.primary : colors.text} />
    </View>
  );
};

/** Ficha pequeña: «4 × 10-12», «20 kg», «Pecho». La destacada usa el color del gimnasio. */
export const Ficha: React.FC<{ texto: string; destacada?: boolean }> = ({ texto, destacada }) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.ficha, { backgroundColor: destacada ? colors.primarySoft : colors.surfaceSubtle }]}>
      <Text style={[styles.fichaTexto, { color: destacada ? colors.primary : colors.textSecondary }]}>{texto}</Text>
    </View>
  );
};

/** Barra de progreso (0 a 1) con el color del gimnasio. Se llena desde cero al aparecer. */
export const Barra: React.FC<{ valor: number; style?: StyleProp<ViewStyle> }> = ({ valor, style }) => {
  const { colors } = useTheme();
  const pct = Math.max(0, Math.min(1, Number.isFinite(valor) ? valor : 0));
  const entrada = useEntrada(150, 700);
  const ancho = entrada.interpolate({ inputRange: [0, 1], outputRange: ['0%', `${Math.round(pct * 100)}%`] });
  return (
    <View
      style={[styles.barra, { backgroundColor: colors.surfaceSubtle }, style]}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}
    >
      <Animated.View style={[styles.barraRelleno, { width: ancho, backgroundColor: colors.primary }]} />
    </View>
  );
};

/** Fila de una lista dentro de una tarjeta: título y detalle a la izquierda, valor a la derecha. */
export const FilaLista: React.FC<{
  titulo: string;
  detalle?: string;
  valor?: string;
  valorDetalle?: string;
  ultima?: boolean;
  tachado?: boolean;
  nota?: string;
  notaColor?: string;
}> = ({ titulo, detalle, valor, valorDetalle, ultima, tachado, nota, notaColor }) => {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.fila,
        !ultima && { borderBottomWidth: StyleSheet.hairlineWidth * 2, borderBottomColor: colors.border },
      ]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.filaTitulo, { color: colors.text }]} numberOfLines={2}>
          {titulo}
        </Text>
        {!!detalle && <Text style={[styles.filaDetalle, { color: colors.textMuted }]}>{detalle}</Text>}
      </View>
      {(!!valor || !!valorDetalle || !!nota) && (
        <View style={{ alignItems: 'flex-end', maxWidth: '55%' }}>
          {!!valor && (
            <Text
              style={[
                styles.filaValor,
                { color: tachado ? colors.textMuted : colors.text },
                tachado && { textDecorationLine: 'line-through' },
              ]}
            >
              {valor}
            </Text>
          )}
          {!!valorDetalle && (
            <Text style={[styles.filaDetalle, { color: colors.textMuted, textAlign: 'right' }]}>{valorDetalle}</Text>
          )}
          {!!nota && <Text style={[styles.filaNota, { color: notaColor || colors.textMuted }]}>{nota}</Text>}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  tituloFila: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 },
  titulo: { fontSize: 23, fontWeight: '800', letterSpacing: -0.4 },
  subtitulo: { fontSize: 13, marginTop: 4, lineHeight: 19 },
  etiqueta: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' },
  seccionFila: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 24,
    marginBottom: 10,
  },
  seccion: { fontSize: 16, fontWeight: '800' },
  seccionDerecha: { fontSize: 12 },
  tarjeta: { borderWidth: 1, borderRadius: 18, padding: 18 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 24,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  pillPunto: { width: 6, height: 6, borderRadius: 3 },
  pillTexto: { fontSize: 12, fontWeight: '700' },
  dato: { flex: 1 },
  datoValor: { fontSize: 22, fontWeight: '800', marginTop: 6 },
  datoValorChico: { fontSize: 18, fontWeight: '800', marginTop: 6 },
  datoUnidad: { fontSize: 13, fontWeight: '600' },
  datoApoyo: { fontSize: 12, marginTop: 2 },
  vacio: { alignItems: 'center', paddingVertical: 24, paddingHorizontal: 12 },
  vacioIcono: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  vacioTitulo: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
  vacioTexto: { fontSize: 13, marginTop: 6, lineHeight: 19, textAlign: 'center', maxWidth: 280 },
  aviso: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 12 },
  avisoTexto: { fontSize: 13, flex: 1, lineHeight: 18 },
  botonPrimario: {
    height: 52,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
  },
  botonPrimarioTexto: { fontSize: 15, fontWeight: '800' },
  botonSecundario: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  botonSecundarioTexto: { fontSize: 14, fontWeight: '700' },
  botonSuave: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 19,
  },
  botonSuaveTexto: { fontSize: 13, fontWeight: '700' },
  segmentado: { flexDirection: 'row', gap: 4, padding: 3, borderRadius: 12 },
  segmento: { flex: 1, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segmentoTexto: { fontSize: 14 },
  campoEtiqueta: { fontSize: 12, fontWeight: '700', marginBottom: 6 },
  campo: { height: 46, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontSize: 15 },
  hojaVelo: { flex: 1, justifyContent: 'flex-end' },
  hoja: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 10,
    maxHeight: '92%',
  },
  hojaAsa: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, marginBottom: 14 },
  hojaCabecera: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 },
  hojaTitulo: { fontSize: 20, fontWeight: '800', letterSpacing: -0.3, flex: 1, marginRight: 12 },
  fila: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  filaTitulo: { fontSize: 14, fontWeight: '700' },
  filaDetalle: { fontSize: 12, marginTop: 2 },
  filaValor: { fontSize: 15, fontWeight: '800' },
  filaNota: { fontSize: 11, fontWeight: '700', marginTop: 2 },
  ficha: { height: 24, paddingHorizontal: 9, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  fichaTexto: { fontSize: 12, fontWeight: '700' },
  barra: { height: 6, borderRadius: 3, overflow: 'hidden' },
  barraRelleno: { height: 6, borderRadius: 3 },
});
