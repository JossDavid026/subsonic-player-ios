import { registerRootComponent } from 'expo';
import TrackPlayer from 'react-native-track-player';
import { AppRegistry, Platform } from 'react-native';

import App from './App';
import { PlaybackService } from './src/services/PlaybackService';
import { remotePlaybackTask } from './src/services/RemotePlaybackTask';
import { prepareTVStorageScope } from './src/services/tvAccountStorage';

// Register the background entry point for the TrackPlayer service
function withAccountScope(task) {
  if (!Platform.isTV) return task;
  return async (...args) => {
    await prepareTVStorageScope();
    return task(...args);
  };
}

TrackPlayer.registerPlaybackService(() => withAccountScope(PlaybackService));
AppRegistry.registerHeadlessTask('RemotePlaybackAvailability', () => withAccountScope(remotePlaybackTask));
AppRegistry.registerHeadlessTask('PlaylistStemDownload', () => withAccountScope(
  require('./src/store/downloadStore').downloadPlaylistStemTrack,
));

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
