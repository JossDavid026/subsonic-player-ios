import { create } from 'zustand/react';
import { accountStorage as AsyncStorage } from '../services/tvAccountStorage';
import { accountSecureStorage as SecureStore } from '../services/tvAccountSecureStorage';
import NetInfo from '@react-native-community/netinfo';
import { authApi, type AuthUser } from '../api/auth';
import { useConfigStore } from './configStore';

const AUTH_TOKEN_KEY = 'auth_token';
const AUTH_USER_KEY = 'auth_user';
const AUTH_SKIP_KEY = 'auth_skip_local_only';

interface AuthState {
  user: AuthUser | null;
  token: string | null;
  isReady: boolean;
  isLoading: boolean;
  skippedLocalOnly: boolean;
  loadAuth: (options?: { skipConfigLoad?: boolean; skipScopedLoads?: boolean }) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  loginWithDeviceToken: (token: string) => Promise<void>;
  register: (email: string, name: string, password: string) => Promise<void>;
  skipToLocalOnly: () => Promise<void>;
  logout: () => Promise<void>;
  isAdmin: () => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  isReady: false,
  isLoading: false,
  skippedLocalOnly: false,

  loadAuth: async (options) => {
    try {
      const skipConfigLoad = Boolean(options?.skipConfigLoad);
      const skipScopedLoads = Boolean(options?.skipScopedLoads);
      const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
      const skip = (await AsyncStorage.getItem(AUTH_SKIP_KEY)) === '1';
      const userRaw = await AsyncStorage.getItem(AUTH_USER_KEY);
      const user = userRaw ? (JSON.parse(userRaw) as AuthUser) : null;

      if (token) {
        // Publish cached session immediately so requests can use Bearer
        set({ token, user: user || null });
        try {
          const me = await authApi.me(token);
          await AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(me.user));
          if (!skipConfigLoad) {
            await useConfigStore.getState().loadConfig();
          }

          if (!skipScopedLoads) {
            await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
            await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
          }
          set({ token, user: me.user, skippedLocalOnly: false, isReady: true });
          return;
        } catch {
          const net = await NetInfo.fetch().catch(() => null);
          const offline = !net || net.isConnected === false || net.isInternetReachable === false;
          if (offline && user) {
            // Keep local session data when offline.

            if (!skipScopedLoads) {
              await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
              await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
            }
            set({ token, user, skippedLocalOnly: false, isReady: true });
            return;
          }
          await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
          set({ token: null });
        }
      }

      set({
        token: null,
        user: user || null,
        skippedLocalOnly: skip,
        isReady: true,
      });
    } catch {
      set({ isReady: true });
    }
  },

  login: async (email: string, password: string) => {
    set({ isLoading: true });
    try {
      const { token, user } = await authApi.login(email.trim().toLowerCase(), password);
      await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
      await AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
      await AsyncStorage.removeItem(AUTH_SKIP_KEY);
      await useConfigStore.getState().loadConfig();

      await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
      await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
      set({ token, user, skippedLocalOnly: false, isLoading: false, isReady: true });
    } catch (e) {
      set({ isLoading: false });
      throw e;
    }
  },

  /**
   * Adopta una sesión emitida por el emparejamiento de TV. No hay contraseña
   * de por medio: el token ya es la credencial, y se persiste igual que el de
   * un login normal para que el resto de la app no distinga el origen.
   */
  loginWithDeviceToken: async (token: string) => {
    set({ isLoading: true });
    try {
      const { user } = await authApi.me(token);
      await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
      await AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
      await AsyncStorage.removeItem(AUTH_SKIP_KEY);
      await useConfigStore.getState().loadConfig();

      await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
      await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
      set({ token, user, skippedLocalOnly: false, isLoading: false, isReady: true });
    } catch (e) {
      set({ isLoading: false });
      throw e;
    }
  },

  register: async (email: string, name: string, password: string) => {
    set({ isLoading: true });
    try {
      const { token, user } = await authApi.register(email.trim().toLowerCase(), name.trim(), password);
      await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
      await AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
      await AsyncStorage.removeItem(AUTH_SKIP_KEY);
      await useConfigStore.getState().loadConfig();

      await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
      await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
      set({ token, user, skippedLocalOnly: false, isLoading: false, isReady: true });
    } catch (e) {
      set({ isLoading: false });
      throw e;
    }
  },

  skipToLocalOnly: async () => {
    await AsyncStorage.setItem(AUTH_SKIP_KEY, '1');
    await AsyncStorage.removeItem(AUTH_USER_KEY);
    await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
    await useConfigStore.getState().setAppMode('local');
    await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
    set({ skippedLocalOnly: true, token: null, user: null });
  },

  logout: async () => {
    const token = get().token;
    if (token) {
      authApi.logout(token).catch(() => {});
      await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
    }
    await AsyncStorage.removeItem(AUTH_USER_KEY);
    await AsyncStorage.removeItem(AUTH_SKIP_KEY);
    await useConfigStore.getState().clearConfig();
    await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
    await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();
    set({ user: null, token: null, skippedLocalOnly: false });
  },

  isAdmin: () => get().user?.role === 'admin',
}));
