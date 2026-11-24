import { NativeModules, Platform } from 'react-native';
import { useDeviceStore, type RemoteAvailabilityMode } from '../store/deviceStore';

type NativeRemotePlaybackModule = {
  start: (mode: RemoteAvailabilityMode) => Promise<boolean>;
  stop: () => Promise<boolean>;
};

const nativeModule = NativeModules.RemotePlaybackModule as NativeRemotePlaybackModule | undefined;
let pendingSync = Promise.resolve();

export function syncRemotePlaybackAvailability(
  mode: RemoteAvailabilityMode,
  enabled: boolean,
  isPlaying: boolean,
): Promise<void> {
  // Serialize rapid mode changes so a late start cannot undo a later stop.
  pendingSync = pendingSync.then(() => applyAvailability(mode, enabled, isPlaying));
  return pendingSync;
}

async function applyAvailability(
  mode: RemoteAvailabilityMode,
  enabled: boolean,
  isPlaying: boolean,
): Promise<void> {
  if (Platform.OS !== 'android' || !nativeModule) {
    useDeviceStore.setState({ backgroundServiceActive: false });
    return;
  }

  const shouldRun = enabled && (mode === 'always' || (mode === 'playback' && isPlaying));
  try {
    if (shouldRun) {
      const active = await nativeModule.start(mode);
      useDeviceStore.setState({ backgroundServiceActive: active });
      return;
    }
    await nativeModule.stop();
    useDeviceStore.setState({ backgroundServiceActive: false });
  } catch (error) {
    useDeviceStore.setState({
      backgroundServiceActive: false,
      error: `No se pudo cambiar la disponibilidad en segundo plano: ${String((error as Error).message)}`,
    });
  }
}
