import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

// Tokens del portal. En el celular van cifrados (Keystore / Keychain) con expo-secure-store; en la vista web
// de desarrollo (Expo Web) no existe SecureStore y se usa AsyncStorage.
const K_ACCESS = 'gymdesk_access_token';
const K_REFRESH = 'gymdesk_refresh_token';
const K_VIEJO = '@gymos_jwt_token'; // versión anterior de la app (AsyncStorage, sin cifrar)

const enWeb = Platform.OS === 'web';

const leer = (k: string) => (enWeb ? AsyncStorage.getItem(k) : SecureStore.getItemAsync(k));
const escribir = (k: string, v: string) => (enWeb ? AsyncStorage.setItem(k, v) : SecureStore.setItemAsync(k, v));
const borrar = (k: string) => (enWeb ? AsyncStorage.removeItem(k) : SecureStore.deleteItemAsync(k));

export const almacenSesion = {
  obtenerAccess: () => leer(K_ACCESS),
  obtenerRefresh: () => leer(K_REFRESH),
  guardar: async (access: string, refresh?: string | null) => {
    await escribir(K_ACCESS, access);
    if (refresh) await escribir(K_REFRESH, refresh);
  },
  borrar: async () => {
    await Promise.all([borrar(K_ACCESS), borrar(K_REFRESH), AsyncStorage.removeItem(K_VIEJO)]);
  },
  hayRefresh: async () => !!(await leer(K_REFRESH)),
};
