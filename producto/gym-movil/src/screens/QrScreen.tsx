import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { SvgXml } from 'react-native-svg';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { Aparecer, Esqueleto } from '../components/animaciones';
import { BotonSecundario, EstadoVacio, Tarjeta, Titulo } from '../components/ui';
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

// La tarjeta del QR es blanca también en modo oscuro: así el lector lo toma mejor. Sus colores son fijos.
const TEXTO_SOBRE_BLANCO = '#17171A';
const TEXTO_SOBRE_BLANCO_2 = '#5E5E63';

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
        <Titulo subtitulo="Muéstralo en el lector de la recepción.">Tu QR de entrada</Titulo>

        {estado === 'cargando' && !credencial && (
          <View style={[styles.qrTarjeta, { borderColor: colors.border, backgroundColor: colors.surface }]} accessibilityLabel="Cargando tu QR">
            <Esqueleto alto={230} ancho={230} radio={12} />
            <Esqueleto alto={16} ancho="45%" style={{ marginTop: 18 }} />
            <Esqueleto alto={12} ancho="35%" style={{ marginTop: 8 }} />
          </View>
        )}

        {credencial && (estado === 'listo' || estado === 'cargando') && (
          <Aparecer key={credencial.serie}>
            <View style={[styles.qrTarjeta, { borderColor: colors.border }]}>
              <View style={[styles.estado, { backgroundColor: vencido ? '#FDECEC' : '#E7F5EC' }]}>
                <View style={[styles.estadoPunto, { backgroundColor: vencido ? '#B91C1C' : '#15803D' }]} />
                <Text style={[styles.estadoTexto, { color: vencido ? '#B91C1C' : '#15803D' }]}>
                  {vencido ? 'Vencido' : 'Activo'}
                </Text>
              </View>
              <View style={styles.qrCaja}>
                <SvgXml xml={credencial.svg} width="100%" height="100%" />
              </View>
              <Text style={styles.nombre} numberOfLines={1}>
                {nombre}
              </Text>
              <Text style={[styles.vence, vencido && { color: '#B91C1C', fontWeight: '700' }]}>
                {vencido
                  ? `Tu plan venció el ${fechaLarga(credencial.vence)}`
                  : `Válido hasta el ${fechaLarga(credencial.vence)}`}
              </Text>
            </View>
            {sinConexion && (
              <View style={[styles.aviso, { backgroundColor: colors.warningSoft }]}>
                <Ionicons name="cloud-offline-outline" size={16} color={colors.warning} />
                <Text style={[styles.avisoTexto, { color: colors.warning }]}>
                  Sin conexión: es el QR guardado {haceCuanto(credencial.guardado_en)}.
                </Text>
              </View>
            )}
          </Aparecer>
        )}

        {estado === 'sin_membresia' && (
          <Aparecer>
          <Tarjeta>
            <EstadoVacio
              icono="card-outline"
              titulo="Aún no tienes un plan"
              texto="Cuando el gimnasio te registre un plan, aquí aparece tu QR de entrada."
            />
          </Tarjeta>
          </Aparecer>
        )}
        {estado === 'no_configurado' && (
          <Aparecer>
          <Tarjeta>
            <EstadoVacio
              icono="qr-code-outline"
              titulo="El QR aún no está disponible"
              texto="Tu gimnasio todavía no activa la entrada con QR. Pregunta en recepción."
            />
          </Tarjeta>
          </Aparecer>
        )}
        {estado === 'error' && (
          <Aparecer>
          <Tarjeta>
            <EstadoVacio
              icono="cloud-offline-outline"
              titulo="No pudimos cargar tu QR"
              texto="Revisa tu conexión e intenta de nuevo."
            />
          </Tarjeta>
          </Aparecer>
        )}

        {(estado !== 'cargando' || !!credencial) && (
          <BotonSecundario
            texto={estado === 'cargando' ? 'Actualizando…' : 'Actualizar'}
            icono="refresh"
            girando={estado === 'cargando'}
            onPress={() => estado !== 'cargando' && cargar()}
            style={{ marginTop: 14 }}
          />
        )}
        {estado === 'listo' && !!credencial?.guardado_en && !sinConexion && (
          <Text style={[styles.actualizado, { color: colors.textMuted }]}>
            Actualizado {haceCuanto(credencial.guardado_en)}
          </Text>
        )}
      </ScrollView>
      <BottomTabBar activeTab="qr" onSelectTab={onSelectTab} />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  contenido: { padding: 20, paddingBottom: 32 },
  qrTarjeta: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderRadius: 24,
    paddingTop: 40,
    paddingHorizontal: 24,
    paddingBottom: 22,
    alignItems: 'center',
  },
  estado: {
    position: 'absolute',
    top: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 24,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  estadoPunto: { width: 6, height: 6, borderRadius: 3 },
  estadoTexto: { fontSize: 12, fontWeight: '700' },
  // El SVG no trae fondo: va sobre blanco y con margen, así lo lee el lector desde la pantalla.
  qrCaja: { width: '100%', aspectRatio: 1, backgroundColor: '#FFFFFF', padding: 6 },
  nombre: { fontSize: 17, fontWeight: '800', marginTop: 16, color: TEXTO_SOBRE_BLANCO },
  vence: { fontSize: 13, marginTop: 4, color: TEXTO_SOBRE_BLANCO_2 },
  aviso: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 12, marginTop: 12 },
  avisoTexto: { fontSize: 12, flex: 1, lineHeight: 17 },
  actualizado: { fontSize: 12, textAlign: 'center', marginTop: 10 },
});
