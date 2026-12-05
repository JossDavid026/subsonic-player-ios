import { startDeviceAgent } from './src/services/DeviceAgent';
import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, AppState, Platform, PermissionsAndroid, InteractionManager } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AppNavigator } from './src/navigation';
import { useDownloadStore, usePlayerStore, useAlarmStore, useNetworkStore, useStartupStore } from './src/store';
import { useConfigStore } from './src/store/configStore';
import { useAuthStore } from './src/store/authStore';
import { useDeviceStore } from './src/store/deviceStore';
import { syncRemotePlaybackAvailability } from './src/services/RemotePlaybackAvailability';
import { startListeningSync } from './src/services/ListeningRecorder';
import { TVAccountGate } from './src/screens/tv/TVAccountsScreen';
import { isTelevision } from './src/services/television';
import { startTvRemoteReceiver } from './src/services/TvRemoteReceiver';


function canRunAutoDownloadSync(): boolean {
  if (isTelevision) return false;
  const config = useConfigStore.getState();
  if (config.appMode === 'local') return false;
  if (config.appMode === 'cloud') return config.isConfigured;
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
  if (isTelevision) return <TVAccountGate><PlayerApp /></TVAccountGate>;
  return <PlayerApp />;
}

function PlayerApp() {
  const availabilityMode = useDeviceStore((state) => state.availabilityMode);
  const remotePreferencesReady = useDeviceStore((state) => state.hydrated);
  const isPlaying = usePlayerStore((state) => state.player.isPlaying && !state.player.radioPrivate);
  const appMode = useConfigStore((state) => state.appMode);
  const isConfigured = useConfigStore((state) => state.isConfigured);
  const token = useAuthStore((state) => state.token);

  useEffect(() => startDeviceAgent(), []);
  useEffect(() => { if (isTelevision) return startTvRemoteReceiver(); }, []);
  useEffect(() => startListeningSync(), []);
  useEffect(() => {
    if (!remotePreferencesReady) return;
    void syncRemotePlaybackAvailability(
      availabilityMode,
      appMode === 'cloud' && isConfigured && Boolean(token),
      isPlaying,
    );
  }, [appMode, availabilityMode, isConfigured, isPlaying, remotePreferencesReady, token]);
  useEffect(() => {
    const unsubscribeAlarms = useAlarmStore.getState().startListening();
    // Native ringing is independent of hydration; do not wait for startup/network health checks.
    const pendingAlarm = useAlarmStore.getState().checkPendingAlarm();
    const alarmAgenda = useAlarmStore.getState().reconcileAlarms();
    useStartupStore.getState().initialize().then(() => {
      return InteractionManager.runAfterInteractions(async () => {
        await pendingAlarm;
        await alarmAgenda;
        await useAlarmStore.getState().checkPendingAlarm();
        await useAlarmStore.getState().restorePlaybackIfIdle();
        if (canRunAutoDownloadSync()) {
          await useDownloadStore.getState().syncAutoDownloadPlaylists().catch(console.warn);
        }
      });
    }).catch((error) => {
      console.error('Error during startup bootstrap:', error);
    });

    // Check if the app was brought to foreground by the Alarm Receiver (warm boot)
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        useAlarmStore.getState().checkPendingAlarm();
        useAlarmStore.getState().reconcileAlarms();
        if (canRunAutoDownloadSync() && shouldRunAutoSyncNow()) {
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
      unsubscribeAlarms();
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
