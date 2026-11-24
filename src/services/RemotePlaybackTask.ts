import { DeviceEventEmitter, NativeModules } from 'react-native';
import { startDeviceAgent } from './DeviceAgent';

/** Keeps JS timers alive; the UI and task share one command consumer. */
export function remotePlaybackTask(): Promise<void> {
  const stopAgent = startDeviceAgent();
  return new Promise(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      subscription.remove();
      stopAgent();
      resolve();
    };
    const subscription = DeviceEventEmitter.addListener('remotePlaybackAvailabilityStopped', finish);
    // The service may have stopped before JS registered its event listener.
    NativeModules.RemotePlaybackModule.isRunning().then((active: boolean) => {
      if (!active) finish();
    }).catch(finish);
  });
}
