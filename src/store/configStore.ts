import { create } from 'zustand/react';
import * as SecureStore from 'expo-secure-store';
import { InteractionManager } from 'react-native';
import type { ServerConfig } from '../types';
import { subsonicApi } from '../api/subsonic';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authApi } from '../api/auth';
import { computeCloudFingerprint } from '../utils/cloudFingerprint';

interface ConfigState {
  serverConfig: ServerConfig | null;
  isConfigured: boolean;
  appMode: 'cloud' | 'local' | 'tidal' | null;
  tidalUnlocked: boolean;
  tidalCloudUsername: string | null;
  hasTidalCloudCredentials: boolean;
  localLibraryPath: string | null;
  downloadLyricsForOffline: boolean;
  isLoading: boolean;
  error: string | null;

  // Actions
  loadConfig: () => Promise<void>;
  saveConfig: (config: ServerConfig) => Promise<boolean>;
  setAppMode: (
    mode: 'cloud' | 'local' | 'tidal' | null,
    options?: { deferHeavyReset?: boolean }
  ) => Promise<void>;
  setTidalUnlocked: (unlocked: boolean) => Promise<void>;
  setTidalCloudCredentials: (username: string, password: string) => Promise<void>;
  setLocalLibraryPath: (path: string | null) => Promise<void>;
  setDownloadLyricsForOffline: (enabled: boolean) => Promise<void>;
  clearConfig: () => Promise<void>;
  testConnection: (config: ServerConfig) => Promise<boolean>;
  saveConfigToAccount: (config: ServerConfig) => Promise<void>;
  clearConfigFromAccount: () => Promise<void>;
  getCloudFingerprint: () => string | null;
}

const CONFIG_KEY = 'subsonic_server_config';
const APP_MODE_KEY = 'subsonic_app_mode';
const LOCAL_LIB_PATH_KEY = 'subsonic_local_lib_path';
const TIDAL_UNLOCKED_KEY = 'subsonic_tidal_unlocked';
const TIDAL_CLOUD_USERNAME_KEY = 'subsonic_tidal_cloud_username';
const TIDAL_CLOUD_PASSWORD_KEY = 'subsonic_tidal_cloud_password';
const DOWNLOAD_LYRICS_KEY = 'subsonic_download_lyrics';
const AUTH_TOKEN_KEY = 'auth_token';

export const useConfigStore = create<ConfigState>((set, get) => ({
  serverConfig: null,
  isConfigured: false,
  appMode: null,
  tidalUnlocked: false,
  tidalCloudUsername: null,
  hasTidalCloudCredentials: false,
  localLibraryPath: null,
  downloadLyricsForOffline: false,
  isLoading: false,
  error: null,

  loadConfig: async () => {
    try {
      set({ isLoading: true, error: null });

      const configJson = await SecureStore.getItemAsync(CONFIG_KEY);
      const authToken = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
      const appMode = await AsyncStorage.getItem(APP_MODE_KEY) as 'cloud' | 'local' | 'tidal' | null;
      const localPath = await AsyncStorage.getItem(LOCAL_LIB_PATH_KEY);
      const tidalUnlocked = (await AsyncStorage.getItem(TIDAL_UNLOCKED_KEY)) === '1';
      const tidalCloudUsername = await AsyncStorage.getItem(TIDAL_CLOUD_USERNAME_KEY);
      const tidalCloudPassword = await SecureStore.getItemAsync(TIDAL_CLOUD_PASSWORD_KEY);
      const downloadLyricsForOffline = (await AsyncStorage.getItem(DOWNLOAD_LYRICS_KEY)) === '1';
      const hasTidalCloudCredentials = Boolean(tidalCloudUsername && tidalCloudPassword);
      if (hasTidalCloudCredentials) {
        subsonicApi.setTidalCloudCredentials(tidalCloudUsername!, tidalCloudPassword!);
      } else {
        subsonicApi.setTidalCloudCredentials('david', '');
      }

      if (configJson) {
        const config: ServerConfig = JSON.parse(configJson);
        subsonicApi.setConfig(config);
        const resolvedMode = appMode || 'cloud';
        subsonicApi.setAppMode(resolvedMode);
        set({
          serverConfig: config,
          isConfigured: true,
          appMode: appMode || 'cloud',
          tidalUnlocked,
          tidalCloudUsername,
          hasTidalCloudCredentials,
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false
        });
      } else if (authToken) {
        if (appMode === 'local' || appMode === 'tidal') {
          subsonicApi.setAppMode(appMode);
          set({
            isConfigured: true,
            appMode,
            tidalUnlocked,
            tidalCloudUsername,
            hasTidalCloudCredentials,
            localLibraryPath: localPath,
            downloadLyricsForOffline,
            isLoading: false,
          });
          return;
        }
        try {
          const remote = await authApi.getNavidromeCredentials(authToken);
          if (remote?.credentials?.url && remote?.credentials?.username && remote?.credentials?.password) {
            const config: ServerConfig = {
              url: remote.credentials.url,
              username: remote.credentials.username,
              password: remote.credentials.password,
              useLegacyAuth: Boolean(remote.credentials.useLegacyAuth),
            };
            subsonicApi.setConfig(config);
            subsonicApi.setAppMode('cloud');
            await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(config));
            await AsyncStorage.setItem(APP_MODE_KEY, 'cloud');
            set({
              serverConfig: config,
              isConfigured: true,
              appMode: 'cloud',
              tidalUnlocked,
              tidalCloudUsername,
              hasTidalCloudCredentials,
              localLibraryPath: localPath,
              downloadLyricsForOffline,
              isLoading: false,
            });
            return;
          }
        } catch {
          // ignore remote load failure and continue fallback flow
        }
        set({
          appMode: appMode,
          tidalUnlocked,
          tidalCloudUsername,
          hasTidalCloudCredentials,
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false,
        });
      } else if (appMode === 'local' || appMode === 'tidal') {
        subsonicApi.setAppMode(appMode);
        set({
          isConfigured: true,
          appMode,
          tidalUnlocked,
          tidalCloudUsername,
          hasTidalCloudCredentials,
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false
        });
      } else {
        set({ 
          appMode: appMode,
          tidalUnlocked,
          tidalCloudUsername,
          hasTidalCloudCredentials,
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false 
        });
      }
    } catch (error) {
      console.error('Error loading config:', error);
      set({
        error: 'Failed to load configuration',
        isLoading: false
      });
    }
  },

  saveConfig: async (config: ServerConfig): Promise<boolean> => {
    try {
      set({ isLoading: true, error: null });

      // Test connection first
      subsonicApi.setConfig(config);
      const isConnected = await subsonicApi.ping();

      if (!isConnected) {
        set({
          error: 'Could not connect to server. Please check your settings.',
          isLoading: false
        });
        return false;
      }

      // Save to secure storage
      await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(config));
      await AsyncStorage.setItem(APP_MODE_KEY, 'cloud');

      subsonicApi.setAppMode('cloud');

      set({
        serverConfig: config,
        isConfigured: true,
        appMode: 'cloud',
        isLoading: false,
        error: null
      });

      return true;
    } catch (error) {
      console.error('Error saving config:', error);
      set({
        error: 'Failed to save configuration',
        isLoading: false
      });
      return false;
    }
  },

  setAppMode: async (mode, options) => {
    try {
      const previousMode = get().appMode;
      const deferHeavyReset = Boolean(options?.deferHeavyReset);
      if (mode) {
        await AsyncStorage.setItem(APP_MODE_KEY, mode);
        subsonicApi.setAppMode(mode);
      } else {
        await AsyncStorage.removeItem(APP_MODE_KEY);
      }
      set({ 
        appMode: mode,
        isConfigured: mode === 'local' || mode === 'tidal' || get().serverConfig !== null 
      });

      if (previousMode !== mode) {
        // Mode switch should feel like a clean app restart:
        // clear visible library remnants and hard-reset player queue/session.
        const doHeavyReset = async () => {
          const { useLibraryStore } = await import('./libraryStore');
          const { usePlayerStore } = await import('./playerStore');
          useLibraryStore.setState({ artists: [], albums: [], playlists: [] });
          await useLibraryStore.getState().loadCustomPlaylistImages();
          await usePlayerStore.getState().resetForModeSwitch();
        };

        if (deferHeavyReset) {
          InteractionManager.runAfterInteractions(() => {
            setTimeout(() => {
              doHeavyReset().catch((error) => {
                console.warn('[Config] deferred mode reset warning:', error);
              });
            }, 400);
          });
        } else {
          await doHeavyReset();
        }
      }
    } catch (error) {
      console.error('Error saving app mode:', error);
    }
  },

  setTidalUnlocked: async (unlocked) => {
    try {
      if (unlocked) {
        await AsyncStorage.setItem(TIDAL_UNLOCKED_KEY, '1');
      } else {
        await AsyncStorage.removeItem(TIDAL_UNLOCKED_KEY);
      }
      set({ tidalUnlocked: unlocked });
    } catch (error) {
      console.error('Error saving tidal unlocked state:', error);
    }
  },

  setTidalCloudCredentials: async (username, password) => {
    try {
      const trimmedUsername = username.trim();
      if (!trimmedUsername || !password) {
        return;
      }
      await AsyncStorage.setItem(TIDAL_CLOUD_USERNAME_KEY, trimmedUsername);
      await SecureStore.setItemAsync(TIDAL_CLOUD_PASSWORD_KEY, password);
      subsonicApi.setTidalCloudCredentials(trimmedUsername, password);
      set({
        tidalCloudUsername: trimmedUsername,
        hasTidalCloudCredentials: true,
      });
    } catch (error) {
      console.error('Error saving tidal cloud credentials:', error);
    }
  },

  setLocalLibraryPath: async (path) => {
    try {
      if (path) {
        await AsyncStorage.setItem(LOCAL_LIB_PATH_KEY, path);
      } else {
        await AsyncStorage.removeItem(LOCAL_LIB_PATH_KEY);
      }
      set({ localLibraryPath: path });
    } catch (error) {
      console.error('Error saving local library path:', error);
    }
  },

  setDownloadLyricsForOffline: async (enabled) => {
    try {
      if (enabled) {
        await AsyncStorage.setItem(DOWNLOAD_LYRICS_KEY, '1');
      } else {
        await AsyncStorage.removeItem(DOWNLOAD_LYRICS_KEY);
      }
      set({ downloadLyricsForOffline: enabled });
    } catch (error) {
      console.error('Error saving lyrics download setting:', error);
    }
  },

  clearConfig: async () => {
    try {
      await SecureStore.deleteItemAsync(CONFIG_KEY);
      await AsyncStorage.removeItem(APP_MODE_KEY);
      await AsyncStorage.removeItem(LOCAL_LIB_PATH_KEY);
      await AsyncStorage.removeItem(TIDAL_UNLOCKED_KEY);
      await AsyncStorage.removeItem(TIDAL_CLOUD_USERNAME_KEY);
      await AsyncStorage.removeItem(DOWNLOAD_LYRICS_KEY);
      await SecureStore.deleteItemAsync(TIDAL_CLOUD_PASSWORD_KEY);
      subsonicApi.setTidalCloudCredentials('david', '');
      set({
        serverConfig: null,
        isConfigured: false,
        appMode: null,
        tidalUnlocked: false,
        tidalCloudUsername: null,
        hasTidalCloudCredentials: false,
        localLibraryPath: null,
        downloadLyricsForOffline: false,
        error: null
      });
    } catch (error) {
      console.error('Error clearing config:', error);
    }
  },

  testConnection: async (config: ServerConfig): Promise<boolean> => {
    try {
      set({ isLoading: true, error: null });

      subsonicApi.setConfig(config);
      const isConnected = await subsonicApi.ping();

      set({ isLoading: false });

      if (!isConnected) {
        set({ error: 'Could not connect to server' });
      }

      return isConnected;
    } catch (error) {
      console.error('Error testing connection:', error);
      set({
        error: 'Connection test failed',
        isLoading: false
      });
      return false;
    }
  },

  saveConfigToAccount: async (config: ServerConfig) => {
    const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
    if (!token) throw new Error('No active session');
    await authApi.saveNavidromeCredentials(token, {
      url: config.url,
      username: config.username,
      password: config.password,
      useLegacyAuth: Boolean(config.useLegacyAuth),
    });
  },

  clearConfigFromAccount: async () => {
    const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
    if (!token) return;
    await authApi.deleteNavidromeCredentials(token);
  },

  getCloudFingerprint: () => {
    const cfg = get().serverConfig;
    if (!cfg?.url || !cfg?.username) return null;
    return computeCloudFingerprint(cfg);
  },
}));

export default useConfigStore;
