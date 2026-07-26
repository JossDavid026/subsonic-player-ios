import { create } from 'zustand/react';
import * as SecureStore from 'expo-secure-store';
import { InteractionManager } from 'react-native';
import type { ServerConfig } from '../types';
import { subsonicApi } from '../api/subsonic';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authApi } from '../api/auth';
import { computeCloudFingerprint } from '../utils/cloudFingerprint';
import { ServerConfigService } from '../services/ServerConfigService';

interface ConfigState {
  serverConfig: ServerConfig | null;
  isConfigured: boolean;
  appMode: 'cloud' | 'local' | null;
  localLibraryPath: string | null;
  downloadLyricsForOffline: boolean;
  isLoading: boolean;
  error: string | null;

  // Actions
  loadConfig: () => Promise<void>;
  saveConfig: (config: ServerConfig) => Promise<boolean>;
  setAppMode: (
    mode: 'cloud' | 'local' | null,
    options?: { deferHeavyReset?: boolean }
  ) => Promise<void>;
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
const DOWNLOAD_LYRICS_KEY = 'subsonic_download_lyrics';
const AUTH_TOKEN_KEY = 'auth_token';

export const useConfigStore = create<ConfigState>((set, get) => ({
  serverConfig: null,
  isConfigured: false,
  appMode: null,
  localLibraryPath: null,
  downloadLyricsForOffline: false,
  isLoading: false,
  error: null,

  loadConfig: async () => {
    try {
      set({ isLoading: true, error: null });

      const configJson = await SecureStore.getItemAsync(CONFIG_KEY);
      const authToken = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
      const appMode = await AsyncStorage.getItem(APP_MODE_KEY) as 'cloud' | 'local' | null;
      const localPath = await AsyncStorage.getItem(LOCAL_LIB_PATH_KEY);
      const downloadLyricsForOffline = (await AsyncStorage.getItem(DOWNLOAD_LYRICS_KEY)) === '1';

      if (configJson) {
        const storedConfig: ServerConfig = JSON.parse(configJson);
        const validation = ServerConfigService.validate(storedConfig);
        if (!validation.config) throw new Error(validation.error || 'Invalid stored server configuration');
        const config = validation.config;
        subsonicApi.setConfig(config);
        const resolvedMode = appMode || 'cloud';
        subsonicApi.setAppMode(resolvedMode);
        set({
          serverConfig: config,
          isConfigured: true,
          appMode: appMode || 'cloud',
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false
        });
      } else if (authToken) {
        if (appMode === 'local') {
          subsonicApi.setAppMode(appMode);
          set({
            isConfigured: true,
            appMode,
            localLibraryPath: localPath,
            downloadLyricsForOffline,
            isLoading: false,
          });
          return;
        }
        try {
          const remote = await authApi.getNavidromeCredentials(authToken);
          if (remote?.credentials?.url && remote?.credentials?.username && remote?.credentials?.password) {
            const remoteConfig: ServerConfig = {
              url: remote.credentials.url,
              username: remote.credentials.username,
              password: remote.credentials.password,
              useLegacyAuth: Boolean(remote.credentials.useLegacyAuth),
            };
            const validation = ServerConfigService.validate(remoteConfig);
            if (!validation.config) throw new Error(validation.error || 'Invalid remote server configuration');
            const config = validation.config;
            subsonicApi.setConfig(config);
            subsonicApi.setAppMode('cloud');
            await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(config));
            await AsyncStorage.setItem(APP_MODE_KEY, 'cloud');
            set({
              serverConfig: config,
              isConfigured: true,
              appMode: 'cloud',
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
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false,
        });
      } else if (appMode === 'local') {
        subsonicApi.setAppMode(appMode);
        set({
          isConfigured: true,
          appMode,
          localLibraryPath: localPath,
          downloadLyricsForOffline,
          isLoading: false
        });
      } else {
        set({ 
          appMode: appMode,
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

      const validation = ServerConfigService.validate(config);
      if (!validation.config) {
        set({ error: validation.error, isLoading: false });
        return false;
      }
      config = validation.config;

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
        isConfigured: mode === 'local' || get().serverConfig !== null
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
      await AsyncStorage.removeItem(DOWNLOAD_LYRICS_KEY);
      set({
        serverConfig: null,
        isConfigured: false,
        appMode: null,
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

      const validation = ServerConfigService.validate(config);
      if (!validation.config) {
        set({ error: validation.error, isLoading: false });
        return false;
      }
      config = validation.config;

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
