import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Aparecer } from './src/components/animaciones';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { MainTabKey } from './src/components/BottomTabBar';
import { PreLoginScreen } from './src/screens/PreLoginScreen';
import { PinScreen } from './src/screens/PinScreen';
import { SetPasswordScreen } from './src/screens/SetPasswordScreen';
import { OnboardingPersonalScreen } from './src/screens/OnboardingPersonalScreen';
import { OnboardingMeasurementsScreen } from './src/screens/OnboardingMeasurementsScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { MeasurementsScreen } from './src/screens/MeasurementsScreen';
import { AttendanceScreen } from './src/screens/AttendanceScreen';
import { QrScreen } from './src/screens/QrScreen';
import { PagosScreen } from './src/screens/PagosScreen';
import { RutinaScreen } from './src/screens/RutinaScreen';

// Pantallas de la barra inferior más las que se abren desde Inicio (con botón de volver).
type Pantalla = MainTabKey | 'pagos';

const RootNavigator: React.FC = () => {
  const { flowState, isBooting } = useAuth();
  const { colors, isLoadingTheme, esOscuro } = useTheme();
  const [activeTab, setActiveTab] = useState<Pantalla>('inicio');

  useEffect(() => {
    if (flowState !== 'authenticated') {
      setActiveTab('inicio');
    }
  }, [flowState]);

  if (isBooting || isLoadingTheme) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={esOscuro ? 'light' : 'dark'} />
      {flowState !== 'authenticated' && (
        // Pantallas de ingreso y registro: cada paso aparece con un fundido corto.
        <Aparecer key={flowState} desde="nada" style={styles.container}>
          {flowState === 'prelogin' && <PreLoginScreen />}
          {flowState === 'pin' && <PinScreen />}
          {flowState === 'set_password' && <SetPasswordScreen />}
          {flowState === 'onboarding_personal' && <OnboardingPersonalScreen />}
          {flowState === 'onboarding_measurements' && <OnboardingMeasurementsScreen />}
          {flowState === 'login' && <LoginScreen />}
        </Aparecer>
      )}
      {flowState === 'authenticated' && activeTab === 'inicio' && (
        <HomeScreen onSelectTab={setActiveTab} onAbrirPagos={() => setActiveTab('pagos')} />
      )}
      {flowState === 'authenticated' && activeTab === 'rutina' && <RutinaScreen onSelectTab={setActiveTab} />}
      {flowState === 'authenticated' && activeTab === 'qr' && <QrScreen onSelectTab={setActiveTab} />}
      {flowState === 'authenticated' && activeTab === 'pagos' && (
        // Pagos es una pantalla a la que se «entra»: llega desde la derecha.
        <Aparecer desde="derecha" style={styles.container}>
          <PagosScreen onVolver={() => setActiveTab('inicio')} />
        </Aparecer>
      )}
      {flowState === 'authenticated' && activeTab === 'mediciones' && (
        <MeasurementsScreen onSelectTab={setActiveTab} />
      )}
      {flowState === 'authenticated' && activeTab === 'asistencias' && (
        <AttendanceScreen onSelectTab={setActiveTab} />
      )}
    </View>
  );
};

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <RootNavigator />
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
