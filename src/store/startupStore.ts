import { create } from 'zustand/react';
import NetInfo from '@react-native-community/netinfo';
import { CacheManager } from '../services/CacheManager';
import { subsonicApi } from '../api/subsonic';
import { useAuthStore } from './authStore';
import { useConfigStore } from './configStore';

type StartupStatus =
  | 'idle'
  | 'booting'
  | 'hydrating_session'
  | 'hydrating_config'
  | 'hydrating_scoped_data'
  | 'healthcheck_network'
  | 'healthcheck_backend'
  | 'healthcheck_finalizing'
  | 'ready'
  | 'error';

export interface StartupHealthReport {
  mode: 'cloud' | 'local' | 'tidal' | 'unknown';
  isOffline: boolean;
  networkQuality: 'good' | 'fair' | 'poor';
  backendReachable: boolean | null;
  shouldUseLightStartup: boolean;
  checkedAt: number;
}

interface StartupStore {
  status: StartupStatus;
  isReady: boolean;
  error: string | null;
  health: StartupHealthReport | null;
  initialize: () => Promise<void>;
  reset: () => void;
}

let startupPromise: Promise<void> | null = null;
const STARTUP_CHECK_TIMEOUT_MS = 3500;

async function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('startup_check_timeout')), timeoutMs);
  });
  try {
    return await Promise.race([task, timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export const useStartupStore = create<StartupStore>((set, get) => ({
  status: 'idle',
  isReady: false,
  error: null,
  health: null,

  initialize: async () => {
    if (get().isReady) return;
    if (startupPromise) return startupPromise;

    startupPromise = (async () => {
      try {
        set({ status: 'booting', error: null });

        await CacheManager.init();

        set({ status: 'hydrating_config' });
        await useConfigStore.getState().loadConfig();
        const cfg = useConfigStore.getState();
        // Prefer Navidrome/cloud during boot to avoid heavy Tidal startup on slow networks.
        if (cfg.serverConfig && cfg.appMode === 'tidal') {
          await cfg.setAppMode('cloud', { deferHeavyReset: true });
        }

        set({ status: 'hydrating_session' });
        await useAuthStore.getState().loadAuth({
          skipConfigLoad: true,
          skipScopedLoads: true,
        });

        set({ status: 'hydrating_scoped_data' });
        await (await import('./listeningStatsStore')).useListeningStatsStore.getState().load();
        await (await import('./downloadStore')).useDownloadStore.getState().loadDownloads();

        const appMode = useConfigStore.getState().appMode;
        const mode: StartupHealthReport['mode'] =
          appMode === 'cloud' || appMode === 'local' || appMode === 'tidal' ? appMode : 'unknown';

        set({ status: 'healthcheck_network' });
        const net = await NetInfo.fetch().catch(() => null);
        const isOffline = !net || net.isConnected === false || net.isInternetReachable === false;
        const connectionType = String(net?.type || 'unknown');
        const details: any = net?.details || {};
        const strength = typeof details.strength === 'number' ? details.strength : null;
        const gen = details.cellularGeneration;
        let networkQuality: StartupHealthReport['networkQuality'] = 'fair';
        if (isOffline) {
          networkQuality = 'poor';
        } else if (connectionType === 'cellular') {
          networkQuality = gen === '2g' || gen === '3g' ? 'poor' : 'fair';
        } else if (connectionType === 'wifi' || connectionType === 'ethernet') {
          if (strength !== null) {
            networkQuality = strength < 35 ? 'poor' : strength < 55 ? 'fair' : 'good';
          } else {
            networkQuality = 'good';
          }
        }

        set({ status: 'healthcheck_backend' });
        let backendReachable: boolean | null = null;
        if (!isOffline && mode !== 'local' && mode !== 'unknown') {
          try {
            backendReachable = await withTimeout(subsonicApi.ping(), STARTUP_CHECK_TIMEOUT_MS);
          } catch {
            backendReachable = false;
          }
        }

        const shouldUseLightStartup =
          isOffline ||
          networkQuality !== 'good' ||
          backendReachable === false;

        set({ status: 'healthcheck_finalizing' });
        set({
          health: {
            mode,
            isOffline,
            networkQuality,
            backendReachable,
            shouldUseLightStartup,
            checkedAt: Date.now(),
          },
        });

        set({ status: 'ready', isReady: true, error: null });

      } catch (error) {
        console.error('[Startup] bootstrap failed:', error);
        set({
          status: 'error',
          isReady: true,
          error: error instanceof Error ? error.message : 'startup_failed',
        });
      } finally {
        startupPromise = null;
      }
    })();

    return startupPromise;
  },

  reset: () => {
    startupPromise = null;
    set({ status: 'idle', isReady: false, error: null, health: null });
  },
}));

export default useStartupStore;
