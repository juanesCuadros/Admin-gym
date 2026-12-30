import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  PressableProps,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import { useTheme } from '../theme/ThemeContext';

/**
 * Animaciones de la app del socio, hechas con `Animated` de React Native (no hay que instalar nada).
 * Son cortas (150–250 ms) y se apagan solas si el teléfono tiene activado «Reducir movimiento».
 */

const DURACION = 220;
const SALIDA = Easing.out(Easing.cubic);

/** true si el teléfono pide reducir el movimiento (ajuste de accesibilidad). */
export const useReducirMovimiento = (): boolean => {
  const [reducir, setReducir] = useState(false);
  useEffect(() => {
    let vigente = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => vigente && setReducir(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducir);
    return () => {
      vigente = false;
      sub.remove();
    };
  }, []);
  return reducir;
};

type Desde = 'abajo' | 'derecha' | 'nada';

/**
 * Hace aparecer su contenido con un fundido y un desplazamiento corto.
 * - `desde="abajo"`: sube 10 px (cambio de pestaña, tarjetas).
 * - `desde="derecha"`: entra desde la derecha (pantallas a las que se «entra», como Pagos o una rutina).
 * Para repetir la animación, cambia su `key`.
 */
export const Aparecer: React.FC<{
  children: React.ReactNode;
  desde?: Desde;
  retraso?: number;
  duracion?: number;
  style?: StyleProp<ViewStyle>;
}> = ({ children, desde = 'abajo', retraso = 0, duracion = DURACION, style }) => {
  const reducir = useReducirMovimiento();
  const avance = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.timing(avance, {
      toValue: 1,
      duration: reducir ? 120 : duracion,
      delay: reducir ? 0 : retraso,
      easing: SALIDA,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [avance, duracion, retraso, reducir]);

  const distancia = reducir || desde === 'nada' ? 0 : desde === 'derecha' ? 28 : 10;
  const transform =
    desde === 'derecha'
      ? [{ translateX: avance.interpolate({ inputRange: [0, 1], outputRange: [distancia, 0] }) }]
      : [{ translateY: avance.interpolate({ inputRange: [0, 1], outputRange: [distancia, 0] }) }];

  return <Animated.View style={[{ opacity: avance, transform }, style]}>{children}</Animated.View>;
};

const UBICACION = new Set([
  'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'width', 'minWidth', 'maxWidth',
  'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'marginHorizontal', 'marginVertical',
  'position', 'top', 'bottom', 'left', 'right', 'zIndex',
]);

/**
 * Zona que se puede tocar y que se encoge apenas al presionarla (0.97) y vuelve con un pequeño rebote.
 * Úsala en lugar de TouchableOpacity para tarjetas y botones.
 */
export const Presionable: React.FC<
  Omit<PressableProps, 'style' | 'children'> & {
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
    escala?: number;
  }
> = ({ children, style, escala = 0.97, onPressIn, onPressOut, disabled, ...props }) => {
  const reducir = useReducirMovimiento();
  const valor = useRef(new Animated.Value(1)).current;

  const animar = (a: number) => {
    if (reducir) return;
    Animated.spring(valor, {
      toValue: a,
      useNativeDriver: true,
      speed: 40,
      bounciness: a === 1 ? 6 : 0,
    }).start();
  };

  // Lo que ubica el elemento (flex, ancho, márgenes) va en la zona táctil; lo visual, en la parte que se encoge.
  const plano = (StyleSheet.flatten(style) || {}) as Record<string, any>;
  const exterior: Record<string, any> = {};
  const interior: Record<string, any> = {};
  for (const k of Object.keys(plano)) {
    if (UBICACION.has(k)) exterior[k] = plano[k];
    else interior[k] = plano[k];
  }
  if (exterior.flex != null || exterior.flexGrow != null || exterior.width != null) interior.flex = interior.flex ?? 1;

  return (
    <Pressable
      {...props}
      style={exterior}
      disabled={disabled}
      onPressIn={(e) => {
        animar(escala);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        animar(1);
        onPressOut?.(e);
      }}
    >
      <Animated.View style={[interior, { transform: [{ scale: valor }] }]}>{children}</Animated.View>
    </Pressable>
  );
};

/** Valor que va de 0 a 1 al montarse (para llenar barras, hacer crecer puntos, etc.). */
export const useEntrada = (retraso = 0, duracion = 600): Animated.Value => {
  const reducir = useReducirMovimiento();
  const valor = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const anim = Animated.timing(valor, {
      toValue: 1,
      duration: reducir ? 0 : duracion,
      delay: reducir ? 0 : retraso,
      easing: SALIDA,
      useNativeDriver: false,
    });
    anim.start();
    return () => anim.stop();
  }, [valor, retraso, duracion, reducir]);
  return valor;
};

/** Punto que «aparece» creciendo, con un retraso para hacer cascada. */
export const PuntoAnimado: React.FC<{ retraso: number; style: StyleProp<ViewStyle> }> = ({ retraso, style }) => {
  const reducir = useReducirMovimiento();
  const valor = useRef(new Animated.Value(reducir ? 1 : 0)).current;
  useEffect(() => {
    if (reducir) {
      valor.setValue(1);
      return;
    }
    const anim = Animated.spring(valor, { toValue: 1, delay: retraso, useNativeDriver: true, speed: 14, bounciness: 10 });
    anim.start();
    return () => anim.stop();
  }, [valor, retraso, reducir]);
  return <Animated.View style={[style, { transform: [{ scale: valor }], opacity: valor }]} />;
};

/** Ícono (o cualquier cosa) que da un pequeño rebote al montarse. Para la pestaña activa de la barra. */
export const Rebote: React.FC<{ children: React.ReactNode; activo: boolean }> = ({ children, activo }) => {
  const reducir = useReducirMovimiento();
  const valor = useRef(new Animated.Value(activo && !reducir ? 0.75 : 1)).current;
  useEffect(() => {
    if (!activo || reducir) return;
    const anim = Animated.spring(valor, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: 14 });
    anim.start();
    return () => anim.stop();
  }, [activo, valor, reducir]);
  return <Animated.View style={{ transform: [{ scale: valor }] }}>{children}</Animated.View>;
};

/** Ícono que gira mientras `girando` es true (por ejemplo, «Actualizar» mientras carga). */
export const Giro: React.FC<{ children: React.ReactNode; girando: boolean }> = ({ children, girando }) => {
  const valor = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!girando) {
      valor.stopAnimation();
      valor.setValue(0);
      return;
    }
    const anim = Animated.loop(
      Animated.timing(valor, { toValue: 1, duration: 800, easing: Easing.linear, useNativeDriver: true })
    );
    anim.start();
    return () => anim.stop();
  }, [girando, valor]);
  const rotate = valor.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>;
};

/* ---------- Esqueletos de carga ---------- */

/**
 * Bloque gris con un brillo suave que va y viene: ocupa el lugar de lo que está cargando,
 * así la pantalla no «salta» cuando llegan los datos.
 */
export const Esqueleto: React.FC<{ alto: number; ancho?: number | `${number}%`; radio?: number; style?: StyleProp<ViewStyle> }> = ({
  alto,
  ancho = '100%',
  radio = 8,
  style,
}) => {
  const { colors } = useTheme();
  const reducir = useReducirMovimiento();
  const pulso = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    if (reducir) return;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulso, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulso, { toValue: 0.55, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [pulso, reducir]);
  return (
    <Animated.View
      style={[{ height: alto, width: ancho, borderRadius: radio, backgroundColor: colors.surfaceSubtle, opacity: pulso }, style]}
    />
  );
};

/** Tarjeta vacía con líneas grises, del tamaño aproximado de una tarjeta real. */
export const EsqueletoTarjeta: React.FC<{ lineas?: number; alto?: number; style?: StyleProp<ViewStyle> }> = ({
  lineas = 2,
  alto,
  style,
}) => {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }, alto ? { height: alto } : null, style]}
      accessibilityLabel="Cargando"
    >
      <Esqueleto alto={11} ancho="35%" />
      <Esqueleto alto={20} ancho="60%" style={{ marginTop: 10 }} />
      {Array.from({ length: Math.max(0, lineas - 1) }).map((_, i) => (
        <Esqueleto key={i} alto={12} ancho={i % 2 ? '45%' : '80%'} style={{ marginTop: 10 }} />
      ))}
    </View>
  );
};

/** Lista de filas grises (historial, ingresos, pagos). */
export const EsqueletoLista: React.FC<{ filas?: number; conIcono?: boolean; style?: StyleProp<ViewStyle> }> = ({
  filas = 3,
  conIcono,
  style,
}) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.lista, { backgroundColor: colors.surface, borderColor: colors.border }, style]}>
      {Array.from({ length: filas }).map((_, i) => (
        <View
          key={i}
          style={[styles.fila, i < filas - 1 && { borderBottomWidth: 1, borderBottomColor: colors.border }]}
        >
          {conIcono && <Esqueleto alto={40} ancho={40} radio={12} />}
          <View style={{ flex: 1 }}>
            <Esqueleto alto={13} ancho="55%" />
            <Esqueleto alto={11} ancho="35%" style={{ marginTop: 8 }} />
          </View>
          <Esqueleto alto={15} ancho={60} />
        </View>
      ))}
    </View>
  );
};

/* ---------- Hoja que sube desde abajo ---------- */

/**
 * Controla la entrada y salida de una hoja: el velo se funde y la hoja sube.
 * Mantiene la hoja montada mientras se anima la salida.
 */
export const useHojaAnimada = (visible: boolean) => {
  const reducir = useReducirMovimiento();
  const [montada, setMontada] = useState(visible);
  const avance = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      setMontada(true);
      Animated.timing(avance, {
        toValue: 1,
        duration: reducir ? 120 : 260,
        easing: SALIDA,
        useNativeDriver: true,
      }).start();
    } else if (montada) {
      Animated.timing(avance, {
        toValue: 0,
        duration: reducir ? 100 : 200,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => finished && setMontada(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return {
    montada,
    veloStyle: { opacity: avance },
    hojaStyle: {
      transform: [{ translateY: avance.interpolate({ inputRange: [0, 1], outputRange: [reducir ? 0 : 600, 0] }) }],
      opacity: reducir ? avance : 1,
    },
  };
};

const styles = StyleSheet.create({
  tarjeta: { borderWidth: 1, borderRadius: 18, padding: 18 },
  lista: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 16 },
  fila: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
});
