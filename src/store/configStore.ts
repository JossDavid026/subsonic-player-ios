import { create } from 'zustand/react';
import * as SecureStore from 'expo-secure-store';
import type { ServerConfig } from '../types';
import { subsonicApi } from '../api/subsonic';
import AsyncStorage from '@react-native-async-storage/async-storage';

interface ConfigState {
  serverConfig: ServerConfig | null;
  isConfigured: boolean;
  appMode: 'cloud' | 'local' | null;
  localLibraryPath: string | null;
  isLoading: boolean;
  error: string | null;

  // Actions
  loadConfig: () => Promise<void>;
  saveConfig: (config: ServerConfig) => Promise<boolean>;
  setAppMode: (mode: 'cloud' | 'local' | null) => Promise<void>;
  setLocalLibraryPath: (path: string | null) => Promise<void>;
  clearConfig: () => Promise<void>;
  testConnection: (config: ServerConfig) => Promise<boolean>;
}

const CONFIG_KEY = 'subsonic_server_config';
const APP_MODE_KEY = 'subsonic_app_mode';
const LOCAL_LIB_PATH_KEY = 'subsonic_local_lib_path';

export const useConfigStore = create<ConfigState>((set, get) => ({
  serverConfig: null,
  isConfigured: false,
  appMode: null,
  localLibraryPath: null,
  isLoading: false,
  error: null,

  loadConfig: async () => {
    try {
      set({ isLoading: true, error: null });

      const configJson = await SecureStore.getItemAsync(CONFIG_KEY);
      const appMode = await AsyncStorage.getItem(APP_MODE_KEY) as 'cloud' | 'local' | null;
      const localPath = await AsyncStorage.getItem(LOCAL_LIB_PATH_KEY);

      if (configJson) {
        const config: ServerConfig = JSON.parse(configJson);
        subsonicApi.setConfig(config);
        set({
          serverConfig: config,
          isConfigured: true,
          appMode: appMode || 'cloud',
          localLibraryPath: localPath,
          isLoading: false
        });
      } else if (appMode === 'local') {
        set({
          isConfigured: true,
          appMode: 'local',
          localLibraryPath: localPath,
          isLoading: false
        });
      } else {
        set({ 
          appMode: appMode,
          localLibraryPath: localPath,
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

  setAppMode: async (mode) => {
    try {
      if (mode) {
        await AsyncStorage.setItem(APP_MODE_KEY, mode);
      } else {
        await AsyncStorage.removeItem(APP_MODE_KEY);
      }
      set({ 
        appMode: mode,
        isConfigured: mode === 'local' || get().serverConfig !== null 
      });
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

  clearConfig: async () => {
    try {
      await SecureStore.deleteItemAsync(CONFIG_KEY);
      await AsyncStorage.removeItem(APP_MODE_KEY);
      await AsyncStorage.removeItem(LOCAL_LIB_PATH_KEY);
      set({
        serverConfig: null,
        isConfigured: false,
        appMode: null,
        localLibraryPath: null,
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
}));

export default useConfigStore;
