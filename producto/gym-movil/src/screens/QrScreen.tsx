import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { SvgXml } from 'react-native-svg';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { esErrorDeRed } from '../api/client';
import { portalService, qrGuardado } from '../api/portal.service';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import type { CredencialGuardada } from '../types/portal';
import { fechaLarga, haceCuanto, hoyBogota } from '../utils/formato';

/**
 * QR de entrada (E-44). La estación de recepción lo lee y verifica la firma sin internet.
 * Se pide de nuevo cada vez que se abre (si renovaron el plan, llega el nuevo). Sin señal se muestra el último
 * guardado: la estación rechaza un QR reemplazado, así que guardar uno viejo no es un riesgo.
 *
 * PENDIENTE DE PROBAR CON EL LECTOR: Juan va a comprar un lector QR 2D que lea pantallas (decisión 10).
 */
type Estado = 'cargando' | 'listo' | 'sin_membresia' | 'no_configurado' | 'error';

interface Props {
  onSelectTab: (tab: MainTabKey) => void;
}

const codigoDe = (err: any): string | undefined =>
  err?.response?.data?.error?.codigo ?? err?.response?.data?.detail?.codigo;

export const QrScreen: React.FC<Props> = ({ onSelectTab }) => {
  const { colors } = useTheme();
  const { perfil, user } = useAuth();
  const [estado, setEstado] = useState<Estado>('cargando');
  const [credencial, setCredencial] = useState<CredencialGuardada | null>(null);
  const [sinConexion, setSinConexion] = useState(false);

  const cargar = useCallback(async () => {
    setEstado('cargando');
    const guardado = await qrGuardado.leer();
    if (guardado) setCredencial(guardado);
    try {
      const nuevo = await portalService.obtenerCredencial();
      setCredencial(await qrGuardado.guardar(nuevo));
      setSinConexion(false);
      setEstado('listo');
    } catch (err) {
      const codigo = codigoDe(err);
      if (codigo === 'SIN_MEMBRESIA') {
        await qrGuardado.olvidar();
        setCredencial(null);
        setEstado('sin_membresia');
      } else if (codigo === 'QR_NO_CONFIGURADO') {
        setEstado('no_configurado');
      } else if (guardado) {
        setSinConexion(esErrorDeRed(err));
        setEstado('listo');
      } else {
        setEstado('error');
      }
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const vencido = credencial ? credencial.vence < hoyBogota() : false;
  const nombre = perfil?.nombre || user?.nombre || '';

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.contenido}>
        <Text style={[styles.titulo, { color: colors.text }]}>Tu QR de entrada</Text>
        <Text style={[styles.sub, { color: colors.textSecondary }]}>
          Muéstralo en recepción. Sube el brillo de la pantalla si el lector no lo toma.
        </Text>

        {estado === 'cargando' && !credencial && (
          <View style={styles.centro}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        )}

        {credencial && (estado === 'listo' || estado === 'cargando') && (
          <View style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <View style={styles.qrFondo}>
              <SvgXml xml={credencial.svg} width="100%" height="100%" />
            </View>
            <Text style={[styles.nombre, { color: colors.text }]} numberOfLines={1}>
              {nombre}
            </Text>
            <Text style={[styles.vence, { color: vencido ? colors.error : colors.textSecondary }]}>
              {vencido ? `Tu plan venció el ${fechaLarga(credencial.vence)}` : `Plan vigente hasta el ${fechaLarga(credencial.vence)}`}
            </Text>
            {sinConexion && (
              <View style={[styles.aviso, { backgroundColor: 'rgba(245, 158, 11, 0.15)' }]}>
                <Ionicons name="cloud-offline-outline" size={16} color={colors.warning} />
                <Text style={[styles.avisoTexto, { color: colors.warning }]}>
                  Sin conexión: es el QR guardado {haceCuanto(credencial.guardado_en)}.
                </Text>
              </View>
            )}
          </View>
        )}

        {estado === 'sin_membresia' && (
          <Mensaje
            icono="card-outline"
            titulo="Aún no tienes un plan"
            texto="Cuando el gimnasio te registre un plan, aquí aparece tu QR de entrada."
          />
        )}
        {estado === 'no_configurado' && (
          <Mensaje
            icono="qr-code-outline"
            titulo="El QR todavía no está disponible"
            texto="Tu gimnasio aún no activa la entrada con QR. Pregunta en recepción."
          />
        )}
        {estado === 'error' && (
          <Mensaje icono="alert-circle-outline" titulo="No pudimos cargar tu QR" texto="Revisa tu conexión e intenta de nuevo." />
        )}

        {estado !== 'cargando' && (
          <TouchableOpacity style={[styles.boton, { borderColor: colors.border }]} onPress={cargar}>
            <Ionicons name="refresh" size={16} color={colors.text} />
            <Text style={[styles.botonTexto, { color: colors.text }]}>Actualizar</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
      <BottomTabBar activeTab="qr" onSelectTab={onSelectTab} />
    </SafeAreaView>
  );
};

const Mensaje: React.FC<{ icono: keyof typeof Ionicons.glyphMap; titulo: string; texto: string }> = ({
  icono,
  titulo,
  texto,
}) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.tarjeta, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Ionicons name={icono} size={40} color={colors.textSecondary} />
      <Text style={[styles.nombre, { color: colors.text, marginTop: 12 }]}>{titulo}</Text>
      <Text style={[styles.vence, { color: colors.textSecondary, textAlign: 'center' }]}>{texto}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  contenido: { padding: 20, paddingBottom: 32 },
  titulo: { fontSize: 22, fontWeight: '800' },
  sub: { fontSize: 13, marginTop: 4, marginBottom: 18 },
  centro: { paddingVertical: 60, alignItems: 'center' },
  tarjeta: { borderWidth: 1, borderRadius: 18, padding: 20, alignItems: 'center' },
  // El QR va sobre blanco (el SVG no trae fondo) y con margen: así lo lee el lector desde la pantalla.
  qrFondo: { width: '100%', aspectRatio: 1, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12 },
  nombre: { fontSize: 17, fontWeight: '800', marginTop: 14 },
  vence: { fontSize: 13, marginTop: 4 },
  aviso: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 10, borderRadius: 10, marginTop: 12 },
  avisoTexto: { fontSize: 12, flex: 1 },
  boton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    height: 44,
    marginTop: 16,
  },
  botonTexto: { fontSize: 14, fontWeight: '700' },
});
