import TrackPlayer, { Event } from 'react-native-track-player';
import { checkSleepTimerExpiry } from '../store/sleepTimerStore';
import { usePlayerStore } from '../store/playerStore';
import { startListeningRecorder } from './ListeningRecorder';

let attached = false;

/**
 * Playback service registered with TrackPlayer.
 * This runs as a Foreground Service on Android, ensuring audio
 * continues playing when the app is in the background or the screen is locked.
 *
 * All remote events (notification controls, lock screen, headset buttons)
 * are handled here and forwarded to TrackPlayer's internal queue.
 */
export async function PlaybackService() {
    if (attached) return;
    attached = true;
    void startListeningRecorder();
    TrackPlayer.addEventListener(Event.RemotePlay, () => {
        void usePlayerStore.getState().playFromPlaybackService().catch(console.warn);
    });

    TrackPlayer.addEventListener(Event.RemotePause, () => {
        void usePlayerStore.getState().pauseFromPlaybackService().catch(console.warn);
    });

    TrackPlayer.addEventListener(Event.RemoteStop, () => {
        void usePlayerStore.getState().stopFromPlaybackService().catch(console.warn);
    });

    TrackPlayer.addEventListener(Event.RemoteNext, () => {
        const store = usePlayerStore.getState();
        const skip = store.player.radioPrivate ? store.playNext() : TrackPlayer.skipToNext();
        void skip.catch(console.warn);
    });

    TrackPlayer.addEventListener(Event.RemotePrevious, () => {
        // Use custom playPrevious logic from playerStore:
        // - First press: restart current song from beginning
        // - Second consecutive press (within 1 second): go to previous song
        // - If within first 10 seconds: go to previous song
        void usePlayerStore.getState().playPrevious().catch(console.warn);
    });

    TrackPlayer.addEventListener(Event.RemoteSeek, (event) => {
        const store = usePlayerStore.getState();
        const seek = store.player.radioPrivate ? store.seekTo(event.position * 1000) : TrackPlayer.seekTo(event.position);
        void seek.catch(console.warn);
    });

    // ── Sleep timer: check expiry on every progress tick (~1 s) ──
    // This fires even in background because PlaybackService runs as a
    // Foreground Service, guaranteeing the sleep timer will trigger.
    TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, () => {
        checkSleepTimerExpiry();
    });
}
