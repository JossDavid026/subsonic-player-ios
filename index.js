import { registerRootComponent } from 'expo';
import TrackPlayer from 'react-native-track-player';
import { AppRegistry, Platform } from 'react-native';

import App from './App';
import { PlaybackService } from './src/services/PlaybackService';
import { remotePlaybackTask } from './src/services/RemotePlaybackTask';
import { prepareTVStorageScope } from './src/services/tvAccountStorage';
import { isTelevision } from './src/services/television';

// Register the background entry point for the TrackPlayer service
function withAccountScope(task) {
  if (!isTelevision) return task;
  return async (...args) => {
    await prepareTVStorageScope();
    return task(...args);
  };
}

TrackPlayer.registerPlaybackService(() => withAccountScope(PlaybackService));
if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask('RemotePlaybackAvailability', () => withAccountScope(remotePlaybackTask));
  if (!isTelevision) {
    AppRegistry.registerHeadlessTask('PlaylistStemDownload', () => require('./src/store/downloadStore').downloadPlaylistStemTrack);
    AppRegistry.registerHeadlessTask('KeepOfflineDownloads', () => require('./src/store/downloadStore').keepOfflineDownloads);
  }
}

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
