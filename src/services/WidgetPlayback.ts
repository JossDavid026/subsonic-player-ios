import { AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from './CacheManager';
import type { Song } from '../types';
import type { WidgetStyle } from '../widgets/designs';

interface WidgetPlaybackState {
    currentSong: Song | null;
    isPlaying: boolean;
    position: number;
    duration: number;
    repeatMode: 'none' | 'all' | 'one';
    shuffleMode: boolean;
}

let lastMetadata = '';
let lastPlayback = '';

type WidgetConsumers = { count: number; hasLyrics: boolean; screenOn: boolean };
let consumers: WidgetConsumers = { count: 0, hasLyrics: false, screenOn: false };
export const hasWidgetConsumers = () => consumers.count > 0 && consumers.screenOn;
export const hasLyricWidgetConsumer = () => hasWidgetConsumers() && consumers.hasLyrics;

/** One initial discovery, then native lifecycle events; never poll per progress event. */
export function observeWidgetConsumers(onChange: () => void) {
    if (Platform.OS !== 'android' || !NativeModules.WidgetModule) return () => {};
    let revision = 0;
    let stopped = false;
    const accept = (value: WidgetConsumers) => {
        consumers = value;
        lastMetadata = ''; lastPlayback = '';
        onChange(); // Replays the current JS snapshot when a widget is added or the screen wakes.
    };
    const listener = DeviceEventEmitter.addListener('WidgetConsumersChanged', (value: WidgetConsumers) => {
        revision++;
        accept(value);
    });
    const refresh = () => {
        const request = ++revision;
        void NativeModules.WidgetModule.getWidgetConsumers?.().then((value: WidgetConsumers) => {
            if (!stopped && request === revision) accept(value);
        }).catch(() => {});
    };
    const app = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    refresh();
    return () => { stopped = true; listener.remove(); app.remove(); };
}

/** Los avances sólo publican progreso; nunca vuelven a descargar la portada. */
export function syncWidgetPlayback(player: WidgetPlaybackState, primary: string, style: WidgetStyle) {
    const widget = NativeModules.WidgetModule;
    if (Platform.OS !== 'android' || !widget || !hasWidgetConsumers()) return;
    const song = player.currentSong;
    const metadata = JSON.stringify([song?.id, song?.title, song?.artist, song?.coverArt, player.isPlaying, primary, style]);
    const step = player.duration > 0 ? Math.floor(Math.max(0, Math.min(1, player.position / player.duration)) * 100) : 0;
    const playback = JSON.stringify([song?.id, step, player.duration, player.repeatMode, player.shuffleMode]);
    if (playback !== lastPlayback) {
        widget.updatePlayback?.(player.position, player.duration, player.repeatMode, player.shuffleMode);
        lastPlayback = playback;
    }
    if (metadata === lastMetadata) return;
    const art = song?.coverArt;
    const isLocal = art && /^(file:|content:|\/)/.test(art);
    const artworkUrl = isLocal ? art : song ? CacheManager.getCoverArtUri(art, subsonicApi.getCoverArtUrl(art, 600)) : null;
    widget.updateWidget?.(song?.title || 'Subsonic Player', song?.artist || 'Elige una pista…', player.isPlaying, artworkUrl || null, primary, style);
    lastMetadata = metadata;
}
