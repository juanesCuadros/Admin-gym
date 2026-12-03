import React, { createContext, useContext, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActualizarPerfilPayload,
  authApi,
  esErrorDeRed,
  extractApiError,
  registrarFinDeSesion,
  FotoPerfilResponse,
  PerfilDeportistaResponse,
  RegistrarMedicionPayload,
} from '../api/client';
import { qrGuardado } from '../api/portal.service';
import { useTheme } from '../theme/ThemeContext';

export type AppFlowState =
  | 'prelogin'
  | 'pin'
  | 'set_password'
  | 'onboarding_personal'
  | 'onboarding_measurements'
  | 'login'
  | 'authenticated';

interface UserProfile {
  id: string;
  nombre: string;
  correo: string;
  documento: string;
  gimnasio_id: string;
  gimnasio_nombre: string;
}

interface AuthContextValue {
  flowState: AppFlowState;
  user: UserProfile | null;
  perfil: PerfilDeportistaResponse | null;
  avatarDataUrl: string | null;
  savedEmail: string;
  esPrimerIngreso: boolean;
  infoMessage: string | null;
  isLoading: boolean;
  isBooting: boolean;
  errorMessage: string | null;
  ingresarCorreo: (correo: string) => void;
  validarPin: (pin: string) => Promise<boolean>;
  reenviarPin: () => Promise<boolean>;
  solicitarCodigo: (primeraVez: boolean) => Promise<boolean>;
  crearPassword: (password: string, confirmacion: string) => Promise<boolean>;
  confirmarDatosPersonales: (payload: ActualizarPerfilPayload) => Promise<boolean>;
  actualizarDatosPerfil: (payload: ActualizarPerfilPayload) => Promise<PerfilDeportistaResponse>;
  subirFotoPerfil: (fotoBase64: string) => Promise<FotoPerfilResponse>;
  eliminarFotoPerfil: () => Promise<void>;
  guardarMedidasIniciales: (payload: RegistrarMedicionPayload) => Promise<boolean>;
  omitirMedidas: () => void;
  iniciarSesion: (password: string) => Promise<boolean>;
  recargarPerfil: () => Promise<void>;
  cerrarSesion: () => Promise<void>;
  volverAPreLogin: () => void;
  clearError: () => void;
}

const STORAGE_USER_KEY = '@gymos_user_profile';
// Último perfil recibido: con él la app abre sin señal (por ejemplo, para mostrar el QR en la puerta).
const STORAGE_PERFIL_KEY = '@gymdesk_ultimo_perfil';

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { setTenantTheme, resetTheme } = useTheme();

  const [flowState, setFlowState] = useState<AppFlowState>('prelogin');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [perfil, setPerfil] = useState<PerfilDeportistaResponse | null>(null);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [savedEmail, setSavedEmail] = useState<string>('');
  const [setupToken, setSetupToken] = useState<string>('');
  const [esPrimerIngreso, setEsPrimerIngreso] = useState<boolean>(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [isBooting, setIsBooting] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const cargarFotoSiExiste = async (tieneFoto?: boolean) => {
    if (!tieneFoto) {
      setAvatarDataUrl(null);
      return;
    }
    try {
      const f = await authApi.obtenerFotoPerfil();
      setAvatarDataUrl(f.tiene_foto && f.data_url ? f.data_url : null);
    } catch {
      // Silencioso si no tiene foto
    }
  };

  const guardarPerfil = async (p: PerfilDeportistaResponse) => {
    setPerfil(p);
    await AsyncStorage.setItem(STORAGE_PERFIL_KEY, JSON.stringify(p)).catch(() => {});
  };

  const limpiarEstadoLocal = async () => {
    await AsyncStorage.multiRemove([STORAGE_USER_KEY, STORAGE_PERFIL_KEY]).catch(() => {});
    await qrGuardado.olvidar();
    await resetTheme();
    setUser(null);
    setPerfil(null);
    setAvatarDataUrl(null);
    setSavedEmail('');
    setSetupToken('');
    setInfoMessage(null);
    setFlowState('prelogin');
  };

  // El servidor rechazó el refresh (sesión vencida, revocada o socio desactivado): se vuelve a entrar.
  useEffect(() => {
    registrarFinDeSesion(() => {
      limpiarEstadoLocal();
      setErrorMessage('Tu sesión terminó. Vuelve a ingresar con tu contraseña.');
    });
    return () => registrarFinDeSesion(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const checkActiveSession = async () => {
      try {
        const haySesion = await authApi.haySesionGuardada();
        const savedUser = await AsyncStorage.getItem(STORAGE_USER_KEY);
        if (haySesion && savedUser) {
          setUser(JSON.parse(savedUser) as UserProfile);
          const perfilGuardado = await AsyncStorage.getItem(STORAGE_PERFIL_KEY);
          if (perfilGuardado) setPerfil(JSON.parse(perfilGuardado) as PerfilDeportistaResponse);
          // Entra de una con lo guardado; el perfil se actualiza cuando haya señal.
          setFlowState('authenticated');
          try {
            const p = await authApi.obtenerPerfil();
            await guardarPerfil(p);
            await cargarFotoSiExiste(p.tiene_foto);
          } catch (err) {
            // Sin señal se sigue con lo guardado. Un rechazo del servidor ya cerró la sesión (interceptor).
            if (!esErrorDeRed(err) && !perfilGuardado) {
              await limpiarEstadoLocal();
            }
          }
        }
      } catch {
        // Datos guardados ilegibles: se pide entrar de nuevo.
        await limpiarEstadoLocal();
      } finally {
        setIsBooting(false);
      }
    };
    checkActiveSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearError = () => setErrorMessage(null);

  // Colores y logo del gimnasio: solo con sesión (antes de entrar no se revela a qué gimnasio va el correo).
  const aplicarTemaDelGimnasio = async () => {
    try {
      const tema = await authApi.obtenerTema();
      await setTenantTheme({
        gym_name: tema.gimnasio_nombre,
        logo_url: tema.logo_url ?? null,
        primary_color: tema.primary_color ?? undefined,
        secondary_color: tema.secondary_color ?? undefined,
        accent_color: tema.accent_color ?? undefined,
      });
    } catch {
      // Sin tema se queda el de GymDesk; no impide usar la app.
    }
  };

  // El servidor no dice si el correo existe: siempre se pasa a la contraseña, con la opción de pedir un código.
  const ingresarCorreo = (correo: string) => {
    setSavedEmail(correo.trim().toLowerCase());
    setErrorMessage(null);
    setInfoMessage(null);
    setFlowState('login');
  };

  const reenviarPin = async (): Promise<boolean> => {
    if (!savedEmail) return false;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await authApi.iniciarAcceso(savedEmail, true);
      setInfoMessage(res.mensaje);
      setFlowState('pin');
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'No se pudo enviar el código. Intenta en unos minutos.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  // Primera vez: después de crear la contraseña sigue el registro de datos y medidas. Olvido: entra directo.
  const solicitarCodigo = async (primeraVez: boolean): Promise<boolean> => {
    setEsPrimerIngreso(primeraVez);
    return reenviarPin();
  };

  const validarPin = async (pin: string): Promise<boolean> => {
    if (!savedEmail) return false;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await authApi.validarPin(savedEmail, pin.trim());
      setSetupToken(res.setup_token);
      setInfoMessage(res.mensaje);
      setFlowState('set_password');
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'El código ingresado es incorrecto o ha expirado.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const crearPassword = async (password: string, confirmacion: string): Promise<boolean> => {
    if (!setupToken) return false;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await authApi.establecerPassword(setupToken, password, confirmacion);
      await authApi.guardarSesion(res);
      await aplicarTemaDelGimnasio();

      const profile: UserProfile = {
        id: res.deportista.id,
        nombre: res.deportista.nombre,
        correo: res.deportista.correo,
        documento: res.deportista.documento,
        gimnasio_id: res.deportista.gimnasio_id,
        gimnasio_nombre: res.deportista.gimnasio_nombre,
      };
      await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(profile));
      setUser(profile);
      setSetupToken('');

      const p = await authApi.obtenerPerfil();
      await guardarPerfil(p);
      await cargarFotoSiExiste(p.tiene_foto);

      if (esPrimerIngreso) {
        setFlowState('onboarding_personal');
      } else {
        setFlowState('authenticated');
      }
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'No se pudo guardar tu contraseña. Verifica los requisitos.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const actualizarDatosPerfil = async (payload: ActualizarPerfilPayload): Promise<PerfilDeportistaResponse> => {
    const updated = await authApi.actualizarPerfil(payload);
    await guardarPerfil(updated);
    if (user) {
      const updatedUser: UserProfile = { ...user, nombre: updated.nombre };
      setUser(updatedUser);
      await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(updatedUser));
    }
    return updated;
  };

  const confirmarDatosPersonales = async (payload: ActualizarPerfilPayload): Promise<boolean> => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      await actualizarDatosPerfil(payload);
      setFlowState('onboarding_measurements');
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'Revisa los datos personales ingresados.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const subirFotoPerfil = async (fotoBase64: string): Promise<FotoPerfilResponse> => {
    const res = await authApi.subirFotoPerfil(fotoBase64);
    setAvatarDataUrl(res.data_url || null);
    setPerfil((prev) => (prev ? { ...prev, tiene_foto: true } : prev));
    return res;
  };

  const eliminarFotoPerfil = async (): Promise<void> => {
    await authApi.eliminarFotoPerfil();
    setAvatarDataUrl(null);
    setPerfil((prev) => (prev ? { ...prev, tiene_foto: false } : prev));
  };

  const guardarMedidasIniciales = async (payload: RegistrarMedicionPayload): Promise<boolean> => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      await authApi.registrarMedicion(payload);
      const updated = await authApi.obtenerPerfil();
      await guardarPerfil(updated);
      setFlowState('authenticated');
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'Revisa los valores de tus medidas corporales.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const omitirMedidas = () => {
    setErrorMessage(null);
    setFlowState('authenticated');
  };

  const iniciarSesion = async (password: string): Promise<boolean> => {
    if (!savedEmail) return false;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await authApi.login(savedEmail, password);
      await authApi.guardarSesion(res);
      await aplicarTemaDelGimnasio();

      const profile: UserProfile = {
        id: res.deportista.id,
        nombre: res.deportista.nombre,
        correo: res.deportista.correo,
        documento: res.deportista.documento,
        gimnasio_id: res.deportista.gimnasio_id,
        gimnasio_nombre: res.deportista.gimnasio_nombre,
      };
      await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(profile));
      setUser(profile);

      const p = await authApi.obtenerPerfil();
      await guardarPerfil(p);
      await cargarFotoSiExiste(p.tiene_foto);
      setFlowState('authenticated');
      return true;
    } catch (err: any) {
      setErrorMessage(extractApiError(err, 'Contraseña incorrecta o credenciales no válidas.'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const recargarPerfil = async () => {
    try {
      const p = await authApi.obtenerPerfil();
      await guardarPerfil(p);
      await cargarFotoSiExiste(p.tiene_foto);
    } catch (e) {
      console.warn('[AuthContext] Error recargando perfil:', e);
    }
  };

  const cerrarSesion = async () => {
    await authApi.cerrarSesion();
    await limpiarEstadoLocal();
    setErrorMessage(null);
  };

  const volverAPreLogin = () => {
    setErrorMessage(null);
    setInfoMessage(null);
    setSetupToken('');
    setFlowState('prelogin');
  };

  return (
    <AuthContext.Provider
      value={{
        flowState,
        user,
        perfil,
        avatarDataUrl,
        savedEmail,
        esPrimerIngreso,
        infoMessage,
        isLoading,
        isBooting,
        errorMessage,
        ingresarCorreo,
        validarPin,
        reenviarPin,
        solicitarCodigo,
        crearPassword,
        confirmarDatosPersonales,
        actualizarDatosPerfil,
        subirFotoPerfil,
        eliminarFotoPerfil,
        guardarMedidasIniciales,
        omitirMedidas,
        iniciarSesion,
        recargarPerfil,
        cerrarSesion,
        volverAPreLogin,
        clearError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth debe ser usado dentro de un AuthProvider');
  }
  return context;
};
