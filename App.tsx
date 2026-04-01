import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, AppState, Platform, PermissionsAndroid, InteractionManager } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AppNavigator } from './src/navigation';
import { useDownloadStore, usePlayerStore, useAlarmStore, useNetworkStore, useStartupStore } from './src/store';
import { useConfigStore } from './src/store/configStore';
import { useAuthStore } from './src/store/authStore';

function canRunAutoDownloadSync(): boolean {
  const config = useConfigStore.getState();
  const auth = useAuthStore.getState();
  if (config.appMode === 'local') return false;
  if (config.appMode === 'cloud') return config.isConfigured;
  if (config.appMode === 'tidal') {
    return auth.isReady && (!!auth.token || !!config.hasTidalCloudCredentials);
  }
  return false;
}

let lastAutoSyncAt = 0;
const AUTO_SYNC_MIN_INTERVAL_MS = 5 * 60 * 1000;

function shouldRunAutoSyncNow(): boolean {
  const now = Date.now();
  if (now - lastAutoSyncAt < AUTO_SYNC_MIN_INTERVAL_MS) return false;
  lastAutoSyncAt = now;
  return true;
}

export default function App() {
  useEffect(() => {
    useStartupStore.getState().initialize().then(() => {
      return InteractionManager.runAfterInteractions(async () => {
        await usePlayerStore.getState().initTrackPlayer();
        await usePlayerStore.getState().restorePlaybackSession();
        const appMode = useConfigStore.getState().appMode;
        // Do not run heavy playlist auto-sync during cold start in Tidal mode.
        // It can block startup interactions on lower-end devices.
        if (appMode !== 'tidal' && canRunAutoDownloadSync()) {
          await useDownloadStore.getState().syncAutoDownloadPlaylists().catch(console.warn);
        }
      });
    }).catch((error) => {
      console.error('Error during startup bootstrap:', error);
    });

    // Check if the app was launched by the Alarm Receiver (cold boot)
    useAlarmStore.getState().checkPendingAlarm();

    // Check if the app was brought to foreground by the Alarm Receiver (warm boot)
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        useAlarmStore.getState().checkPendingAlarm();
        const appMode = useConfigStore.getState().appMode;
        // In Tidal, foreground auto-sync can be expensive and lock UI on some devices.
        if (appMode !== 'tidal' && canRunAutoDownloadSync() && shouldRunAutoSyncNow()) {
          InteractionManager.runAfterInteractions(() => {
            useDownloadStore.getState().syncAutoDownloadPlaylists().catch(console.warn);
          });
        }
      }
    });

    // Request Notifications Permission for Android 13+
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        .then((result) => console.log('POST_NOTIFICATIONS:', result))
        .catch(console.warn);
    }

    // Start listening for network connectivity changes
    const unsubscribeNetwork = useNetworkStore.getState().startListening();

    return () => {
      appStateSub.remove();
      unsubscribeNetwork();
    };
  }, []);

  return (
    <GestureHandlerRootView style={styles.container}>
      <StatusBar style="light" />
      <AppNavigator />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#121212',
  },
});
