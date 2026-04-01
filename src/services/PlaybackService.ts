import TrackPlayer, { Event } from 'react-native-track-player';
import { checkSleepTimerExpiry } from '../store/sleepTimerStore';
import { usePlayerStore } from '../store/playerStore';

/**
 * Playback service registered with TrackPlayer.
 * This runs as a Foreground Service on Android, ensuring audio
 * continues playing when the app is in the background or the screen is locked.
 *
 * All remote events (notification controls, lock screen, headset buttons)
 * are handled here and forwarded to TrackPlayer's internal queue.
 */
export async function PlaybackService() {
    TrackPlayer.addEventListener(Event.RemotePlay, () => {
        TrackPlayer.play();
    });

    TrackPlayer.addEventListener(Event.RemotePause, () => {
        TrackPlayer.pause();
        // User explicitly paused from notification / headset — safe to idle-stop later.
        usePlayerStore.getState().scheduleBackgroundStop();
    });

    TrackPlayer.addEventListener(Event.RemoteStop, () => {
        TrackPlayer.stop();
        usePlayerStore.getState().scheduleBackgroundStop();
    });

    TrackPlayer.addEventListener(Event.RemoteNext, () => {
        TrackPlayer.skipToNext();
    });

    TrackPlayer.addEventListener(Event.RemotePrevious, () => {
        // Use custom playPrevious logic from playerStore:
        // - First press: restart current song from beginning
        // - Second consecutive press (within 1 second): go to previous song
        // - If within first 10 seconds: go to previous song
        usePlayerStore.getState().playPrevious();
    });

    TrackPlayer.addEventListener(Event.RemoteSeek, (event) => {
        TrackPlayer.seekTo(event.position);
    });

    // ── Sleep timer: check expiry on every progress tick (~1 s) ──
    // This fires even in background because PlaybackService runs as a
    // Foreground Service, guaranteeing the sleep timer will trigger.
    TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, () => {
        checkSleepTimerExpiry();
    });
}
