import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Image, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { authApi } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { BottomTabBar, MainTabKey } from '../components/BottomTabBar';
import { ProfileEditModal } from '../components/ProfileEditModal';
import { AlertasSocioBanner } from '../components/AlertasSocio';
import { Aparecer, PuntoAnimado } from '../components/animaciones';
import { Barra, BotonIcono, BotonPrimario, Etiqueta, EstadoPill, Tarjeta, TonoEstado, numero } from '../components/ui';
import { diasEntre, hoyBogota, semanaActualBogota } from '../utils/formato';

interface HomeScreenProps {
  onSelectTab: (tab: MainTabKey) => void;
  onAbrirPagos: () => void;
}

const LETRAS_SEMANA = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

export const HomeScreen: React.FC<HomeScreenProps> = ({ onSelectTab, onAbrirPagos }) => {
  const { user, perfil, avatarDataUrl, cerrarSesion, recargarPerfil } = useAuth();
  const { colors, theme, esOscuro, alternarModo } = useTheme();
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [diasAsistidos, setDiasAsistidos] = useState<Set<string>>(new Set());

  const [actualizando, setActualizando] = useState(false);

  // Días entrenados de esta semana, para los puntos de «Esta semana». Usa la misma consulta de la pestaña
  // Asistencias; si falla (sin señal), los puntos quedan vacíos y el resto de Inicio sigue igual.
  const cargarSemana = useCallback(async () => {
    try {
      const r = await authApi.obtenerAsistencias();
      const set = new Set<string>(r.dias_asistidos_mes || []);
      for (const h of r.historial || []) {
        if (h.resultado === 'abrio' || h.resultado === 'alerta_mora') set.add(h.fecha_local);
      }
      setDiasAsistidos(set);
    } catch {
      // sin señal: los puntos quedan como estaban
    }
  }, []);

  useEffect(() => {
    cargarSemana();
  }, [cargarSemana]);

  // Deslizar hacia abajo: vuelve a pedir el perfil y la semana.
  const actualizar = async () => {
    setActualizando(true);
    await Promise.allSettled([recargarPerfil(), cargarSemana()]);
    setActualizando(false);
  };

  const membresia = perfil?.membresia_actual;
  const estadoMemb = membresia?.estado || perfil?.estado_general || 'sin_membresia';

  const badgeEstado: { label: string; tono: TonoEstado } = (() => {
    switch (estadoMemb) {
      case 'activo':
        return { label: 'Al día', tono: 'success' };
      case 'por_vencer':
        return { label: 'Por vencer', tono: 'warning' };
      case 'congelado':
        return { label: 'Congelada', tono: 'info' };
      case 'en_gracia':
      case 'vencido':
        return { label: 'Vencida', tono: 'error' };
      default:
        return { label: 'Sin plan', tono: 'neutro' };
    }
  })();

  const diasRestantes = membresia ? Math.max(0, membresia.dias_restantes ?? 0) : 0;
  const diasPlan = membresia ? diasEntre(membresia.fecha_inicio, membresia.fecha_vencimiento) : null;
  const avance = diasPlan && diasPlan > 0 ? diasRestantes / diasPlan : 0;

  const semana = semanaActualBogota();
  const hoy = hoyBogota();
  const entrenosSemana = semana.filter((d) => diasAsistidos.has(d)).length;

  const displayName = perfil?.nombre || user?.nombre || 'Atleta';
  const gymName = perfil?.gimnasio_nombre || theme.gym_name;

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
        <Aparecer>
        {/* Gimnasio + tema + salir */}
        <View style={styles.topBar}>
          <View style={styles.topBarLeft}>
            {theme.logo_url ? (
              <Image source={{ uri: theme.logo_url }} style={styles.topLogo} resizeMode="contain" />
            ) : (
              <>
                <View style={[styles.topBadge, { backgroundColor: colors.primary }]}>
                  <Text style={[styles.topBadgeText, { color: colors.onPrimary }]}>
                    {(gymName || 'G').charAt(0).toUpperCase()}
                  </Text>
                </View>
                <Text style={[styles.topGymName, { color: colors.text }]} numberOfLines={1}>
                  {gymName}
                </Text>
              </>
            )}
          </View>
          <View style={styles.topActions}>
            <BotonIcono
              icono={esOscuro ? 'sunny-outline' : 'moon-outline'}
              etiqueta={esOscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              onPress={alternarModo}
            />
            <BotonIcono icono="log-out-outline" etiqueta="Cerrar sesión" onPress={cerrarSesion} />
          </View>
        </View>

        {/* Perfil: foto y datos al lado */}
        <View style={styles.profileRow}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setEditProfileOpen(true)}
            style={styles.avatarWrapper}
            accessibilityLabel="Cambiar foto de perfil"
          >
            {avatarDataUrl ? (
              <Image source={{ uri: avatarDataUrl }} style={styles.userAvatar} />
            ) : (
              <View style={[styles.userAvatar, styles.userAvatarFallback, { backgroundColor: colors.surfaceSubtle }]}>
                <Text style={[styles.userAvatarInitial, { color: colors.textSecondary }]}>
                  {displayName.charAt(0).toUpperCase()}
                </Text>
              </View>
            )}
            <View style={[styles.cameraMiniBadge, { backgroundColor: colors.primary, borderColor: colors.background }]}>
              <Ionicons name="camera" size={11} color={colors.onPrimary} />
            </View>
          </TouchableOpacity>

          <View style={{ flex: 1 }}>
            <Text style={[styles.welcomeSub, { color: colors.textSecondary }]}>Hola,</Text>
            <Text style={[styles.welcomeTitle, { color: colors.text }]} numberOfLines={2}>
              {displayName}
            </Text>
            <View style={styles.docAndEditRow}>
              <Text style={[styles.documentText, { color: colors.textMuted }]}>
                Doc. {perfil?.documento || user?.documento || '—'}
              </Text>
              <TouchableOpacity
                onPress={() => setEditProfileOpen(true)}
                style={styles.editProfileLink}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              >
                <Ionicons name="create-outline" size={14} color={colors.primary} />
                <Text style={[styles.editProfileText, { color: colors.primary }]}>Editar perfil</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        <AlertasSocioBanner onAccion={onAbrirPagos} />

        {/* Membresía: días restantes con barra, y botón de pagos */}
        <Tarjeta>
          <View style={styles.membershipHeader}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Etiqueta>Tu membresía</Etiqueta>
              <Text style={[styles.membershipPlan, { color: colors.text }]}>
                {membresia?.plan_nombre || 'Sin membresía'}
              </Text>
            </View>
            <EstadoPill tono={badgeEstado.tono} texto={badgeEstado.label} />
          </View>

          {membresia ? (
            <View style={styles.diasFila}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.diasTexto, { color: colors.textSecondary }]}>
                  <Text style={{ color: colors.text, fontWeight: '800' }}>
                    {diasRestantes === 1 ? '1 día' : `${diasRestantes} días`}
                  </Text>{' '}
                  {diasRestantes === 1 ? 'restante' : 'restantes'}
                </Text>
                <Barra valor={avance} style={{ marginTop: 8 }} />
              </View>
              <BotonIcono icono="cash-outline" etiqueta="Pagos y cómo pagar" onPress={onAbrirPagos} tamano={38} />
            </View>
          ) : (
            <View style={styles.diasFila}>
              <Text style={[styles.diasTexto, { color: colors.textSecondary, flex: 1 }]}>
                Acércate a recepción para activar tu plan.
              </Text>
              <BotonIcono icono="cash-outline" etiqueta="Pagos y cómo pagar" onPress={onAbrirPagos} tamano={38} />
            </View>
          )}
        </Tarjeta>

        <BotonPrimario
          texto="Mostrar mi QR de entrada"
          icono="qr-code"
          onPress={() => onSelectTab('qr')}
          style={{ marginTop: 12 }}
        />

        {/* Peso actual y entrenos de la semana */}
        <View style={styles.kpiRow}>
          <Tarjeta style={styles.kpi} onPress={() => onSelectTab('mediciones')}>
            <Etiqueta>Peso actual</Etiqueta>
            <Text style={[styles.kpiValor, { color: colors.text }]}>
              {perfil?.ultimo_peso_kg ? numero(perfil.ultimo_peso_kg) : '—'}
              {!!perfil?.ultimo_peso_kg && <Text style={[styles.kpiUnidad, { color: colors.textSecondary }]}> kg</Text>}
            </Text>
            <Text style={[styles.kpiApoyo, { color: colors.textMuted }]}>
              {perfil?.altura_cm ? `Estatura ${numero(perfil.altura_cm, 0)} cm` : 'Sin estatura'}
            </Text>
          </Tarjeta>

          <Tarjeta style={styles.kpi} onPress={() => onSelectTab('asistencias')}>
            <Etiqueta>Esta semana</Etiqueta>
            <Text style={[styles.kpiValor, { color: colors.text }]}>
              {entrenosSemana}
              <Text style={[styles.kpiUnidad, { color: colors.textSecondary }]}>
                {entrenosSemana === 1 ? ' entreno' : ' entrenos'}
              </Text>
            </Text>
            <View style={styles.semana}>
              {semana.map((dia, i) => {
                const fue = diasAsistidos.has(dia);
                const esHoy = dia === hoy;
                return (
                  <View key={dia} style={styles.semanaDia}>
                    <View style={[styles.punto, { backgroundColor: colors.surfaceSubtle }, esHoy && !fue && { borderWidth: 1.5, borderColor: colors.primary }]}>
                      {fue && (
                        <PuntoAnimado retraso={250 + i * 60} style={[styles.punto, { backgroundColor: colors.primary }]} />
                      )}
                    </View>
                    <Text style={[styles.semanaLetra, { color: colors.textMuted }]}>{LETRAS_SEMANA[i]}</Text>
                  </View>
                );
              })}
            </View>
          </Tarjeta>
        </View>
        </Aparecer>
      </ScrollView>

      <BottomTabBar activeTab="inicio" onSelectTab={onSelectTab} />

      <ProfileEditModal visible={editProfileOpen} onClose={() => setEditProfileOpen(false)} />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 20, paddingBottom: 28 },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  topBarLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 12, gap: 10 },
  topLogo: { width: 110, height: 36 },
  topBadge: { width: 32, height: 32, borderRadius: 9, justifyContent: 'center', alignItems: 'center' },
  topBadgeText: { fontWeight: '800', fontSize: 16 },
  topGymName: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  topActions: { flexDirection: 'row', gap: 8 },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 20 },
  avatarWrapper: { width: 64, height: 64 },
  userAvatar: { width: 64, height: 64, borderRadius: 32 },
  userAvatarFallback: { justifyContent: 'center', alignItems: 'center' },
  userAvatarInitial: { fontSize: 24, fontWeight: '800' },
  cameraMiniBadge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 3,
    justifyContent: 'center',
    alignItems: 'center',
  },
  welcomeSub: { fontSize: 13 },
  welcomeTitle: { fontSize: 23, fontWeight: '800', letterSpacing: -0.4, lineHeight: 27 },
  docAndEditRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginTop: 5 },
  documentText: { fontSize: 12 },
  editProfileLink: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  editProfileText: { fontSize: 12, fontWeight: '700' },
  membershipHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  membershipPlan: { fontSize: 18, fontWeight: '800', marginTop: 4 },
  diasFila: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 16 },
  diasTexto: { fontSize: 13 },
  kpiRow: { flexDirection: 'row', gap: 12, marginTop: 12 },
  kpi: { flex: 1, padding: 16 },
  kpiValor: { fontSize: 22, fontWeight: '800', marginTop: 6 },
  kpiUnidad: { fontSize: 13, fontWeight: '600' },
  kpiApoyo: { fontSize: 12, marginTop: 2 },
  semana: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  semanaDia: { alignItems: 'center', gap: 5 },
  punto: { width: 14, height: 14, borderRadius: 7 },
  semanaLetra: { fontSize: 10 },
});
