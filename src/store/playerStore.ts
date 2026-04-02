import { create } from 'zustand/react';
import TrackPlayer, {
    State,
    Capability,
    RepeatMode,
    Event,
    AppKilledPlaybackBehavior,
} from 'react-native-track-player';
import type { Song } from '../types';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';
import { handleSleepTimerTrackChange } from './sleepTimerStore';
import { useThemeStore } from './themeStore';
import { useWidgetStore } from './widgetStore';
import { useListeningStatsStore } from './listeningStatsStore';
import { useNetworkStore } from './networkStore';
import { useConfigStore } from './configStore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';
import type { ToastAndroidStatic } from 'react-native';
import { Alert, Platform, ToastAndroid } from 'react-native';

const { WidgetModule } = NativeModules;

// ---- Types ----

interface PlayerState {
    currentSong: Song | null;
    queue: Song[];
    originalQueue: Song[];
    currentIndex: number;
    isPlaying: boolean;
    position: number;
    duration: number;
    repeatMode: 'none' | 'all' | 'one';
    shuffleMode: boolean;
    shuffleOrder: string[]; // logical order of IDs for lazy shuffle
    shufflePointer: number; // pointer in shuffleOrder
    volume: number;
    lastError: string | null;
    /** User toggle to allow idle auto-stop of TrackPlayer */
    idleStopEnabled: boolean;
}

type AppMode = 'local' | 'cloud' | 'tidal' | null;

interface PlaybackSession {
    queue: Song[];
    originalQueue: Song[];
    currentIndex: number;
    currentSong: Song | null;
    position: number;
    duration: number;
    appMode: AppMode;
    shuffleMode: boolean;
    repeatMode: 'none' | 'all' | 'one';
    savedAt: number;
}

interface PlaybackHistoryEntry {
    song: Song;
    playedAt: number;
    appMode: AppMode;
}

interface PlayerStore {
    player: PlayerState;
    isTrackPlayerReady: boolean;
    lastPlaybackSession: PlaybackSession | null;
    playbackHistory: PlaybackHistoryEntry[];

    // Init
    initTrackPlayer: () => Promise<void>;
    ensureNativeQueueSynced: () => Promise<void>;
    persistPlaybackSession: () => Promise<void>;
    restorePlaybackSession: () => Promise<boolean>;
    clearPlaybackSession: () => Promise<void>;
    pushPlaybackHistory: (song: Song) => Promise<void>;

    // Power/cleanup
    scheduleBackgroundStop: () => void;
    cancelBackgroundStop: () => void;

    // Settings
    setIdleStopEnabled: (enabled: boolean) => void;

    // Playback actions
    setCurrentSong: (song: Song | null) => void;
    setQueue: (songs: Song[]) => void;
    addToQueue: (song: Song) => void;
    addNext: (song: Song) => void;
    removeFromQueue: (index: number) => void;
    reorderQueue: (fromIndex: number, toIndex: number) => Promise<void>;
    playNext: () => Promise<void>;
    playPrevious: () => Promise<void>;
    togglePlay: () => Promise<void>;
    setIsPlaying: (playing: boolean) => void;
    setPosition: (position: number) => void;
    setDuration: (duration: number) => void;
    setRepeatMode: (mode: 'none' | 'all' | 'one') => void;
    toggleShuffle: () => void;
    setVolume: (volume: number) => void;
    loadAndPlaySong: (song: Song) => Promise<void>;
    playSong: (song: Song, queue?: Song[]) => Promise<void>;
    seekTo: (positionMs: number) => Promise<void>;

    // Star (modifies queue state)
    toggleStar: (id: string, type: 'song' | 'album' | 'artist', currentlyStarred: boolean) => Promise<void>;
    clearError: () => void;
    resetForModeSwitch: () => Promise<void>;
}

// ---- Helpers ----

/**
 * Build a Track object for react-native-track-player from a Song and its resolved URI.
 */
function buildTrack(song: Song, uri: string) {
    const isLocal = song.id.startsWith('local-');
    const remoteArtworkUrl = isLocal ? null : subsonicApi.getCoverArtUrl(song.coverArt, 600);
    // Use cached cover art for offline support (lock screen, notifications)
    const artworkUrl = isLocal ? null : CacheManager.getCoverArtUri(song.coverArt, remoteArtworkUrl);
    const track = {
        id: song.id,
        url: uri,
        title: song.title,
        artist: song.artist,
        album: song.album,
        duration: song.duration,
        artwork: artworkUrl || undefined,
    };

    // Help ExoPlayer parse manifest URLs that don't end in standard extensions.
    const lowered = uri.toLowerCase();
    if (lowered.includes('.m3u8') || lowered.includes('manifesttype=hls')) {
        (track as any).type = 'hls';
    } else if (lowered.includes('.mpd') || lowered.includes('manifesttype=mpeg_dash')) {
        (track as any).type = 'dash';
    }

    return track;
}

type TPTrack = ReturnType<typeof buildTrack>;

function isValidTrack(track: TPTrack | null): track is TPTrack {
    return track !== null;
}

function notifyError(message: string) {
    if (Platform.OS === 'android') {
        (ToastAndroid as ToastAndroidStatic)?.show(message, ToastAndroid.LONG);
    } else {
        Alert.alert('Error', message);
    }
}

/**
 * Resolve the playback URI for a song.
 * ALWAYS prioritises the local cached/downloaded file. Only falls back
 * to remote streaming when there is no valid local file.
 * For Tidal songs, resolves the tidal:// placeholder to a real stream URL.
 */
async function getResolvedUri(song: Song, startDownload: boolean = true): Promise<string> {
    // 0. Check if this is a strictly local scanned file
    if (song.id.startsWith('local-') && song.path) {
        return song.path;
    }

    // 1. Check for a valid cached/downloaded file first — zero network cost
    const localUri = CacheManager.getLocalUri(song.id, song.suffix);
    if (localUri) {
        console.log(`[Resolve] Using local file: ${song.title}`);
        CacheManager._touchEntry(song.id).catch(() => { });
        return localUri;
    }

    // 2. Not cached locally — get remote URL
    const remoteUrl = subsonicApi.getStreamUrl(song.id);

    // 3. For Tidal, the stream URL is a placeholder (tidal://id) that must be resolved
    if (remoteUrl.startsWith('tidal://')) {
        try {
            const resolvedUrl = await subsonicApi.resolveStreamUrl(song.id);
            if (resolvedUrl) {
                let streamKind = 'unknown';
                const lower = resolvedUrl.toLowerCase();
                if (lower.includes('.m3u8') || lower.includes('manifesttype=hls')) streamKind = 'hls';
                else if (lower.includes('.mpd') || lower.includes('manifesttype=mpeg_dash')) streamKind = 'dash';
                else if (lower.includes('.m4a') || lower.includes('.mp4') || lower.includes('.aac')) streamKind = 'progressive';
                console.log(`[Resolve] Tidal stream resolved (${streamKind}): ${song.title}`);
                return resolvedUrl;
            }
            console.warn(`[Resolve] Tidal stream resolution returned empty for: ${song.title}`);
            return '';
        } catch (e) {
            console.error(`[Resolve] Tidal stream resolution failed for: ${song.title}`, e);
            return '';
        }
    }

    // 4. Subsonic: use cache manager for streaming + optional background download.
    // On cellular/poor links we avoid implicit background download to reduce data usage.
    const net = useNetworkStore.getState();
    const shouldBackgroundDownload = startDownload && !net.isCellular && !net.isPoorConnection;
    return CacheManager.getPlaybackUri(song, remoteUrl, shouldBackgroundDownload);
}

async function resolveTrackForQueue(song: Song, startDownload: boolean = true): Promise<TPTrack | null> {
    try {
        const uri = await getResolvedUri(song, startDownload);
        if (!uri || !uri.trim()) {
            console.warn(`[Resolve] URL vacia, se omite: ${song.title}`);
            return null;
        }
        return buildTrack(song, uri);
    } catch (err) {
        console.warn(`[Resolve] No se pudo resolver track: ${song.title}`, err);
        return null;
    }
}

// Guard to prevent concurrent togglePlay calls
let isTogglePlayRunning = false;

// Track the last song that started downloading to prevent race conditions
let lastTriggeredSongId: string | null = null;

// Track consecutive skip-back presses for notification player behavior:
// - First press: restart current song from beginning
// - Second consecutive press (within 1 second): go to previous song
let lastSkipBackTimestamp: number = 0;
const SKIP_BACK_DOUBLE_PRESS_WINDOW_MS = 1000; // 1 second window for double press detection

// Progressive queue loading constants and state
const INITIAL_BATCH_SIZE = 15;   // Songs loaded before playback starts
const BACKGROUND_BATCH_SIZE = 20; // Songs per background batch
const BATCH_DELAY_MS = 300;       // Pause between background batches to avoid overwhelming
const QUEUE_PREFETCH_COUNT = 25;   // Next songs to pre-cache
const QUEUE_PREFETCH_CONCURRENCY = 4;
let queueLoadSessionId = 0;       // Incremented on every playSong call; background loader checks this to cancel

// Background idle shutdown timer to avoid keeping the service alive forever
const BACKGROUND_IDLE_STOP_MS = 120_000; // 2 min of inactivity in background
let backgroundStopTimeout: ReturnType<typeof setTimeout> | null = null;
let trackPlayerListenersAttached = false;
let persistSessionTimeout: ReturnType<typeof setTimeout> | null = null;
const PLAYBACK_SESSION_KEY = 'playback_session_v1';
const PLAYBACK_HISTORY_KEY = 'playback_history_v1';
const MAX_PLAYBACK_HISTORY = 40;
const SESSION_PERSIST_MIN_INTERVAL_MS = 20_000;
let lastPersistedSessionSignature: string | null = null;
let lastPersistedSessionAt = 0;

function buildPlaybackSessionSnapshot(player: PlayerState): PlaybackSession | null {
    if (!player.currentSong || player.queue.length === 0 || player.currentIndex < 0) return null;
    return {
        queue: player.queue,
        originalQueue: player.originalQueue,
        currentIndex: player.currentIndex,
        currentSong: player.currentSong,
        position: player.position,
        duration: player.duration,
        appMode: subsonicApi.appMode,
        shuffleMode: player.shuffleMode,
        repeatMode: player.repeatMode,
        savedAt: Date.now(),
    };
}

async function writePlaybackSessionToStorage(session: PlaybackSession | null) {
    if (!session) {
        await AsyncStorage.removeItem(PLAYBACK_SESSION_KEY);
        return;
    }
    await AsyncStorage.setItem(PLAYBACK_SESSION_KEY, JSON.stringify(session));
}

function buildSessionSignature(session: PlaybackSession | null): string {
    if (!session || !session.currentSong) return 'empty';
    const positionBucket = Math.floor((session.position || 0) / 20_000);
    return [
        session.appMode || 'none',
        session.currentSong.id,
        session.currentIndex,
        session.queue.length,
        session.shuffleMode ? '1' : '0',
        session.repeatMode,
        positionBucket,
    ].join('|');
}

async function readPlaybackSessionFromStorage(): Promise<PlaybackSession | null> {
    try {
        const raw = await AsyncStorage.getItem(PLAYBACK_SESSION_KEY);
        return raw ? JSON.parse(raw) as PlaybackSession : null;
    } catch {
        return null;
    }
}

async function readPlaybackHistoryFromStorage(): Promise<PlaybackHistoryEntry[]> {
    try {
        const raw = await AsyncStorage.getItem(PLAYBACK_HISTORY_KEY);
        return raw ? JSON.parse(raw) as PlaybackHistoryEntry[] : [];
    } catch {
        return [];
    }
}

async function prefetchSongForSmoothPlayback(song: Song): Promise<void> {
    const net = useNetworkStore.getState();
    if (net.isCellular || net.isPoorConnection) return;
    if (subsonicApi.appMode === 'tidal') return;

    // Skip strictly local files.
    if (song.id.startsWith('local-') && song.path) return;

    const alreadyLocal = CacheManager.getLocalUri(song.id, song.suffix);
    if (alreadyLocal) return;

    try {
        const remote = subsonicApi.getStreamUrl(song.id);
        if (remote.startsWith('tidal://')) {
            const resolved = await subsonicApi.resolveStreamUrl(song.id);
            if (!resolved) return;
            if (!CacheManager.isOfflineDownloadSupportedUrl(resolved)) return;
            await CacheManager.downloadSong(song, resolved);
            return;
        }
        // Subsonic/local-cloud path: this starts background caching.
        await getResolvedUri(song, true);
    } catch (e) {
        console.warn('[QueuePrefetch] song prefetch failed:', song.title, e);
    }
}

function getUpcomingQueueSongs(queue: Song[], fromIndex: number, count: number): Song[] {
    if (queue.length === 0 || fromIndex < 0) return [];
    const start = fromIndex + 1;
    if (start >= queue.length) return [];
    return queue.slice(start, Math.min(queue.length, start + count));
}

async function prefetchUpcomingQueueSongs(queue: Song[], fromIndex: number, expectedSessionId: number) {
    if (subsonicApi.appMode === 'tidal') return;
    const upcoming = getUpcomingQueueSongs(queue, fromIndex, QUEUE_PREFETCH_COUNT);
    if (upcoming.length === 0) return;

    console.log(`[QueuePrefetch] Starting prefetch for next ${upcoming.length} song(s)`);

    for (let i = 0; i < upcoming.length; i += QUEUE_PREFETCH_CONCURRENCY) {
        // Stop prefetching if queue/play session changed.
        if (queueLoadSessionId !== expectedSessionId) return;

        const batch = upcoming.slice(i, i + QUEUE_PREFETCH_CONCURRENCY);
        await Promise.allSettled(batch.map((song) => prefetchSongForSmoothPlayback(song)));
    }
}

function mapNativeTrackToSong(t: any): Song {
    return {
        id: String(t?.id || ''),
        parent: '',
        isDir: false,
        title: String(t?.title || ''),
        album: String(t?.album || ''),
        artist: String(t?.artist || ''),
        duration: Number(t?.duration || 0),
        coverArt: typeof t?.artwork === 'string' ? t.artwork : undefined,
    };
}

// ---- Store ----

export const usePlayerStore = create<PlayerStore>((set, get) => ({
    // Ensure the native TrackPlayer queue is hydrated from our Zustand state when the
    // service has been killed or reset (common after background/OS reclaim). Without
    // this, pause/resume or skip can silently fail because the native queue is empty.
    // NOTE: keep this helper inside the store to access get/set.
    ensureNativeQueueSynced: async () => {
        const { player } = get();

        if (player.queue.length === 0) return;

        const tpQueue = await TrackPlayer.getQueue();
        if (tpQueue.length > 0) return;

        // Save the current position so we can restore it after rehydration
        const savedPosition = player.position; // in ms

        try {
            await TrackPlayer.reset();

            const tracks = (await Promise.all(
                player.queue.map((s) => resolveTrackForQueue(s, s.id === player.currentSong?.id))
            )).filter(isValidTrack);

            if (tracks.length === 0) return;

            await TrackPlayer.add(tracks);
            const targetIndex = player.currentIndex >= 0 ? Math.min(player.currentIndex, tracks.length - 1) : 0;
            await TrackPlayer.skip(targetIndex);

            // Restore the playback position so resume doesn't restart from zero
            if (savedPosition > 0) {
                await TrackPlayer.seekTo(savedPosition / 1000);
            }
        } catch (err) {
            console.error('[TrackPlayer] Rehydrate queue failed:', err);
            set((state) => ({
                player: { ...state.player, lastError: 'No se pudo restaurar la cola de reproducción.' },
            }));
            notifyError('No se pudo restaurar la cola de reproducción.');
        }
    },

    player: {
        currentSong: null,
        queue: [],
        originalQueue: [],
        currentIndex: -1,
        isPlaying: false,
        position: 0,
        duration: 0,
        repeatMode: 'none',
        shuffleMode: false,
        shuffleOrder: [],
        shufflePointer: 0,
        volume: 1.0,
        lastError: null,
        idleStopEnabled: true,
    },
    isTrackPlayerReady: false,
    lastPlaybackSession: null,
    playbackHistory: [],

    persistPlaybackSession: async () => {
        const session = buildPlaybackSessionSnapshot(get().player);
        set({ lastPlaybackSession: session });
        const signature = buildSessionSignature(session);
        const now = Date.now();
        if (
            signature === lastPersistedSessionSignature &&
            now - lastPersistedSessionAt < SESSION_PERSIST_MIN_INTERVAL_MS
        ) {
            return;
        }
        await writePlaybackSessionToStorage(session);
        lastPersistedSessionSignature = signature;
        lastPersistedSessionAt = now;
    },

    restorePlaybackSession: async () => {
        const existingNativeQueue = await TrackPlayer.getQueue().catch(() => []);
        if (existingNativeQueue.length > 0) return false;

        const session = await readPlaybackSessionFromStorage();
        const history = await readPlaybackHistoryFromStorage();
        if (history.length > 0) {
            set({ playbackHistory: history });
        }
        if (!session) return false;

        const currentMode = subsonicApi.appMode;
        if (session.appMode !== currentMode) {
            set({ lastPlaybackSession: session });
            return false;
        }

        const tracks = (await Promise.all(
            session.queue.map((song) => resolveTrackForQueue(song, song.id === session.currentSong?.id))
        )).filter(isValidTrack);

        if (tracks.length === 0) {
            await get().clearPlaybackSession();
            return false;
        }

        const targetSongId = session.currentSong?.id;
        const restoredQueue = session.queue.filter((song) => tracks.some((track) => String(track.id) === song.id));
        const restoredIndex = Math.max(0, restoredQueue.findIndex((song) => song.id === targetSongId));
        const restoredSong = restoredQueue[restoredIndex] || restoredQueue[0] || null;

        await TrackPlayer.reset();
        await TrackPlayer.add(tracks);
        await TrackPlayer.skip(restoredIndex >= 0 ? restoredIndex : 0);
        if (session.position > 0) {
            await TrackPlayer.seekTo(session.position / 1000);
        }

        set({
            lastPlaybackSession: {
                ...session,
                queue: restoredQueue,
                originalQueue: session.originalQueue.length > 0 ? session.originalQueue : restoredQueue,
                currentIndex: restoredIndex,
                currentSong: restoredSong,
            },
            playbackHistory: history,
            player: {
                ...get().player,
                queue: restoredQueue,
                originalQueue: session.originalQueue.length > 0 ? session.originalQueue : restoredQueue,
                currentIndex: restoredIndex,
                currentSong: restoredSong,
                isPlaying: false,
                position: session.position,
                duration: session.duration || restoredSong?.duration || 0,
                shuffleMode: session.shuffleMode,
                repeatMode: session.repeatMode,
            },
        });
        return true;
    },

    clearPlaybackSession: async () => {
        set({ lastPlaybackSession: null });
        await writePlaybackSessionToStorage(null);
    },

    pushPlaybackHistory: async (song: Song) => {
        const entry: PlaybackHistoryEntry = {
            song,
            playedAt: Date.now(),
            appMode: subsonicApi.appMode,
        };
        const next = [entry, ...get().playbackHistory.filter((item) => item.song.id !== song.id)].slice(0, MAX_PLAYBACK_HISTORY);
        set({ playbackHistory: next });
        await AsyncStorage.setItem(PLAYBACK_HISTORY_KEY, JSON.stringify(next));
    },

    // ── Background idle stop helpers ──
    scheduleBackgroundStop: () => {
        // Clear any previous timeout
        if (backgroundStopTimeout) {
            clearTimeout(backgroundStopTimeout);
            backgroundStopTimeout = null;
        }

        // Schedule a stop only when not actively playing and user allows it
        const { player } = get();
        if (player.isPlaying || !player.idleStopEnabled) return;

        backgroundStopTimeout = setTimeout(async () => {
            try {
                await TrackPlayer.stop();
                await TrackPlayer.reset();
                console.log('[TrackPlayer] Stopped after idle timeout');
            } catch (e) {
                console.warn('[TrackPlayer] Idle stop error:', e);
            } finally {
                backgroundStopTimeout = null;
            }
        }, BACKGROUND_IDLE_STOP_MS);
    },

    cancelBackgroundStop: () => {
        if (backgroundStopTimeout) {
            clearTimeout(backgroundStopTimeout);
            backgroundStopTimeout = null;
        }
    },

    setIdleStopEnabled: (enabled: boolean) => {
        set((state) => ({
            player: { ...state.player, idleStopEnabled: enabled },
        }));
        if (!enabled) {
            // If user disables idle stop, clear any pending timeout
            if (backgroundStopTimeout) {
                clearTimeout(backgroundStopTimeout);
                backgroundStopTimeout = null;
            }
        } else {
            // If enabling and currently paused, schedule stop respecting flag
            const { player } = get();
            if (!player.isPlaying) {
                get().scheduleBackgroundStop();
            }
        }
    },

    initTrackPlayer: async () => {
        const { isTrackPlayerReady } = get();
        if (isTrackPlayerReady) {
            console.log('[TrackPlayer] Already initialized, skipping setup.');
            return;
        }

        try {
            try {
                await TrackPlayer.setupPlayer({
                    autoHandleInterruptions: true,
                });
            } catch (err: any) {
                const message = String(err?.message || err || '');
                if (message.includes('already been initialized')) {
                    console.log('[TrackPlayer] Native player already initialized. Reusing existing instance.');
                } else {
                    throw err;
                }
            }

            await TrackPlayer.updateOptions({
                android: {
                    appKilledPlaybackBehavior: AppKilledPlaybackBehavior.ContinuePlayback,
                },
                capabilities: [
                    Capability.Play,
                    Capability.Pause,
                    Capability.SkipToNext,
                    Capability.SkipToPrevious,
                    Capability.SeekTo,
                    Capability.Stop,
                ],
                compactCapabilities: [
                    Capability.Play,
                    Capability.Pause,
                    Capability.SkipToNext,
                ],
                notificationCapabilities: [
                    Capability.Play,
                    Capability.Pause,
                    Capability.SkipToNext,
                    Capability.SkipToPrevious,
                    Capability.SeekTo,
                ],
                progressUpdateEventInterval: 1,
            });

            if (!trackPlayerListenersAttached) {
                // Listen for playback state changes
                TrackPlayer.addEventListener(Event.PlaybackState, (event) => {
                // Only update isPlaying for definitive states to avoid flickering
                // during transient states like Buffering, Connecting, etc.
                const isPlaying = event.state === State.Playing;
                const isPaused = event.state === State.Paused || event.state === State.Stopped || event.state === State.None || event.state === State.Ended || event.state === State.Error;

                if (isPlaying || isPaused) {
                    set((state) => ({
                        player: { ...state.player, isPlaying },
                    }));
                    if (persistSessionTimeout) clearTimeout(persistSessionTimeout);
                    persistSessionTimeout = setTimeout(() => {
                        get().persistPlaybackSession().catch(console.warn);
                    }, isPlaying ? 1200 : 0);
                }

                // Reset idle stop when user resumes
                if (isPlaying) {
                    get().cancelBackgroundStop();
                } else if (event.state === State.Error) {
                    // Release the service after a hard playback error
                    get().scheduleBackgroundStop();
                }
                // Do NOT schedule idle stop on every State.Paused: Android often emits Paused for
                // short audio-focus dips, between-track gaps, or rebuffering. That incorrectly
                // armed a 2 min stop() and felt like random pauses. Idle stop is scheduled from
                // togglePlay (user pause), RemotePause in PlaybackService, and queue end.

                const { player } = get();
                if (player.currentSong) {
                    const artworkUrl = CacheManager.getCoverArtUri(player.currentSong.coverArt, subsonicApi.getCoverArtUrl(player.currentSong.coverArt, 600));
                    const widgetStyle = useWidgetStore.getState().widgetStyle;
                    const primaryColor = useThemeStore.getState().currentTheme.colors.primary;
                    WidgetModule?.updateWidget(player.currentSong.title, player.currentSong.artist, isPlaying, artworkUrl || null, primaryColor, widgetStyle);
                }
                });

                // Listen for track changes
                TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, async (event) => {
                if (event.track) {
                    const { player } = get();
                    const songIndex = player.queue.findIndex((s) => s.id === event.track?.id);

                    if (songIndex >= 0 && songIndex !== player.currentIndex) {
                        const newSong = player.queue[songIndex];

                        if (lastTriggeredSongId && lastTriggeredSongId !== newSong.id) {
                            CacheManager.cancelDownload(lastTriggeredSongId);
                        }
                        lastTriggeredSongId = newSong.id;

                        set((state) => ({
                            player: {
                                ...state.player,
                                currentSong: newSong,
                                currentIndex: songIndex,
                                shufflePointer: player.shuffleMode
                                    ? Math.max(0, player.shuffleOrder.findIndex((id) => id === newSong.id))
                                    : state.player.shufflePointer,
                            },
                        }));

                        const isPlaying = get().player.isPlaying;
                        const artworkUrl = CacheManager.getCoverArtUri(newSong.coverArt, subsonicApi.getCoverArtUrl(newSong.coverArt, 600));
                        const widgetStyle = useWidgetStore.getState().widgetStyle;
                        const primaryColor = useThemeStore.getState().currentTheme.colors.primary;
                        WidgetModule?.updateWidget(newSong.title, newSong.artist, isPlaying, artworkUrl || null, primaryColor, widgetStyle);

                        await getResolvedUri(newSong, true);

                        const nextIndex = songIndex + 1;
                        if (nextIndex < player.queue.length) {
                            const nextSong = player.queue[nextIndex];
                            const nextLocal = CacheManager.getLocalUri(nextSong.id, nextSong.suffix);
                            if (!nextLocal) {
                                CacheManager.isCached(nextSong.id).then((alreadyCached) => {
                                    if (!alreadyCached) {
                                        console.log(`[Pre-fetch] Descargando en background: ${nextSong.title}`);
                                        getResolvedUri(nextSong, true)
                                            .catch((err) => {
                                                console.warn('[Pre-fetch] Error:', err);
                                                set((state) => ({
                                                    player: { ...state.player, lastError: 'No se pudo precargar la siguiente canción.' },
                                                }));
                                                notifyError('No se pudo precargar la siguiente canción.');
                                            });
                                    } else {
                                        console.log(`[Pre-fetch] Ya en caché: ${nextSong.title}`);
                                    }
                                }).catch((err) => {
                                    console.warn('[Pre-fetch] Check error:', err);
                                    set((state) => ({
                                        player: { ...state.player, lastError: 'No se pudo verificar caché de la siguiente canción.' },
                                    }));
                                    notifyError('No se pudo verificar caché de la siguiente canción.');
                                });
                            } else {
                                console.log(`[Pre-fetch] Ya en local: ${nextSong.title}`);
                            }
                        }

                        // Lazy shuffle: refill/trim window around new pointer
                        if (player.shuffleMode) {
                            const pointer = Math.max(0, player.shuffleOrder.findIndex((id) => id === newSong.id));
                            const orderedIds = player.shuffleOrder;
                            // Window sizes and threshold
                            const start = Math.max(0, pointer - 5);
                            const end = Math.min(orderedIds.length, pointer + 20 + 1);

                            const ensureWindowLoaded = async () => {
                                const tpQueue = await TrackPlayer.getQueue();
                                const existingIds = new Set(tpQueue.map((t) => t.id as string));
                                const sliceIds = orderedIds.slice(start, end);
                                for (const id of sliceIds) {
                                    if (!existingIds.has(id)) {
                                        const song = player.originalQueue.find((s) => s.id === id);
                                        if (!song) continue;
                                        try {
                                            const track = await resolveTrackForQueue(song, song.id === newSong.id);
                                            if (!track) continue;
                                            await TrackPlayer.add(track);
                                        } catch (err) {
                                            console.warn('[Shuffle] no se pudo añadir a ventana', id, err);
                                        }
                                    }
                                }
                            };

                            const trimWindow = async () => {
                                const tpQueue = await TrackPlayer.getQueue();
                                const keepIds = new Set(orderedIds.slice(start, end));
                                const removeIndexes: number[] = [];
                                tpQueue.forEach((t, idx) => {
                                    const id = t.id as string;
                                    if (!keepIds.has(id)) removeIndexes.push(idx);
                                });
                                if (removeIndexes.length > 0) {
                                    await TrackPlayer.remove(removeIndexes);
                                }
                            };

                            const refillIfNeeded = async () => {
                                const tpQueue = await TrackPlayer.getQueue();
                                const aheadIds = orderedIds.slice(pointer, Math.min(orderedIds.length, pointer + 20 + 1));
                                const tpAhead = tpQueue.filter((t) => aheadIds.includes(t.id as string)).length;
                                if (tpAhead <= 4) {
                                    await ensureWindowLoaded();
                                }
                            };

                            await ensureWindowLoaded();
                            await trimWindow();
                            await refillIfNeeded();
                        }

                        useListeningStatsStore.getState().recordPlay(newSong);
                        get().pushPlaybackHistory(newSong).catch(console.warn);

                        setTimeout(() => {
                            subsonicApi.scrobble(newSong.id);
                        }, Math.min(30000, (newSong.duration * 1000) / 2));

                        handleSleepTimerTrackChange();

                        // Keep the next N songs cached to avoid playback interruptions.
                        prefetchUpcomingQueueSongs(player.queue, songIndex, queueLoadSessionId)
                            .catch((err) => console.warn('[QueuePrefetch] failed:', err));

                        get().persistPlaybackSession().catch(console.warn);
                    }
                }
                });

                // Listen for track ending to handle repeat/shuffle
                TrackPlayer.addEventListener(Event.PlaybackQueueEnded, async () => {
                const { player } = get();
                if (player.repeatMode === 'all' && player.queue.length > 0) {
                    await TrackPlayer.skip(0);
                    await TrackPlayer.play();
                } else {
                    // Queue finished, schedule idle stop to release service
                    get().scheduleBackgroundStop();
                }
                });

                // Listen for progress updates
                TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, (event) => {
                set((state) => ({
                    player: {
                        ...state.player,
                        position: (event.position || 0) * 1000,
                        duration: (event.duration || 0) * 1000,
                    },
                }));
                if (persistSessionTimeout) clearTimeout(persistSessionTimeout);
                persistSessionTimeout = setTimeout(() => {
                    get().persistPlaybackSession().catch(console.warn);
                }, 10000);
                });

                // Listen for error events
                TrackPlayer.addEventListener(Event.PlaybackError, (event) => {
                console.error('[TrackPlayer] Error:', event);
                set((state) => ({
                    player: { ...state.player, isPlaying: false }
                }));
                });

                trackPlayerListenersAttached = true;
            }

            // Rehydrate Zustand from native player when app process returns,
            // so reopening the app does not interrupt/pause active playback.
            try {
                const tpQueue = await TrackPlayer.getQueue();
                if (tpQueue.length > 0) {
                    const nativeState = await TrackPlayer.getPlaybackState();
                    let activeIndex = 0;
                    const anyTP = TrackPlayer as any;
                    if (typeof anyTP.getActiveTrackIndex === 'function') {
                        const idx = await anyTP.getActiveTrackIndex();
                        if (typeof idx === 'number' && idx >= 0) activeIndex = idx;
                    } else if (typeof anyTP.getCurrentTrack === 'function') {
                        const idx = await anyTP.getCurrentTrack();
                        if (typeof idx === 'number' && idx >= 0) activeIndex = idx;
                    }
                    const queueSongs = tpQueue.map(mapNativeTrackToSong).filter((s) => s.id);
                    const clampedIndex = Math.max(0, Math.min(activeIndex, queueSongs.length - 1));
                    const currentSong = queueSongs[clampedIndex] || null;
                    set((state) => ({
                        player: {
                            ...state.player,
                            queue: queueSongs,
                            originalQueue: queueSongs,
                            currentIndex: queueSongs.length > 0 ? clampedIndex : -1,
                            currentSong,
                            isPlaying: nativeState.state === State.Playing,
                        },
                    }));
                    const history = await readPlaybackHistoryFromStorage();
                    set({ playbackHistory: history });
                }
            } catch (rehydrateErr) {
                console.warn('[TrackPlayer] Native rehydrate warning:', rehydrateErr);
            }

            set({ isTrackPlayerReady: true });
            console.log('[TrackPlayer] Initialized successfully');
        } catch (error) {
            console.error('[TrackPlayer] Setup error:', error);
        }
    },

    // ---- Player actions ----

    setCurrentSong: (song: Song | null) => {
        set((state) => ({
            player: { ...state.player, currentSong: song },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    setQueue: (songs: Song[]) => {
        set((state) => ({
            player: {
                ...state.player,
                queue: songs,
                originalQueue: state.player.shuffleMode ? state.player.originalQueue : songs,
                currentIndex: songs.length > 0 ? 0 : -1
            },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    addToQueue: (song: Song) => {
        const addTrackToQueue = async () => {
            const track = await resolveTrackForQueue(song);
            if (!track) return;
            await TrackPlayer.add(track);
        };
        addTrackToQueue().catch(console.error);

        set((state) => ({
            player: {
                ...state.player,
                queue: [...state.player.queue, song],
                originalQueue: [...state.player.originalQueue, song]
            },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    addNext: (song: Song) => {
        const { player } = get();
        const insertIndex = player.currentIndex >= 0 ? player.currentIndex + 1 : 0;

        const addTrackToQueue = async () => {
            const track = await resolveTrackForQueue(song);
            if (!track) return;
            await TrackPlayer.add(track, insertIndex);
        };
        addTrackToQueue().catch(console.error);

        set((state) => {
            const newQueue = [...state.player.queue];
            newQueue.splice(insertIndex, 0, song);

            let newOriginalQueue = state.player.originalQueue;
            if (state.player.shuffleMode) {
                newOriginalQueue = [...state.player.originalQueue];
                newOriginalQueue.push(song);
            } else {
                newOriginalQueue = [...newQueue];
            }

            return {
                player: {
                    ...state.player,
                    queue: newQueue,
                    originalQueue: newOriginalQueue
                },
            };
        });
        get().persistPlaybackSession().catch(console.warn);
    },

    removeFromQueue: (index: number) => {
        TrackPlayer.remove([index]).catch(console.error);

        set((state) => {
            const newQueue = [...state.player.queue];
            const removedSong = newQueue[index];
            newQueue.splice(index, 1);

            let newIndex = state.player.currentIndex;

            if (index < state.player.currentIndex) {
                newIndex--;
            } else if (index === state.player.currentIndex) {
                return {
                    player: {
                        ...state.player,
                        queue: newQueue,
                        currentIndex: newQueue.length > 0 ? 0 : -1,
                        currentSong: newQueue.length > 0 ? newQueue[0] : null,
                        isPlaying: false,
                    },
                };
            }

            const originalIndex = state.player.originalQueue.findIndex(s => s.id === removedSong?.id);
            const newOriginalQueue = [...state.player.originalQueue];
            if (originalIndex >= 0) {
                newOriginalQueue.splice(originalIndex, 1);
            }

            return {
                player: {
                    ...state.player,
                    queue: newQueue,
                    originalQueue: newOriginalQueue,
                    currentIndex: newIndex
                },
            };
        });
        get().persistPlaybackSession().catch(console.warn);
    },

    reorderQueue: async (fromIndex: number, toIndex: number) => {
        const { player } = get();

        // Validate indices against the JS queue to prevent out-of-bounds crashes
        if (
            fromIndex < 0 || fromIndex >= player.queue.length ||
            toIndex < 0 || toIndex >= player.queue.length
        ) {
            console.warn('[reorderQueue] Invalid indices:', { fromIndex, toIndex, queueLength: player.queue.length });
            return;
        }

        // Update JS state first (synchronous, always safe)
        set((state) => {
            const newQueue = [...state.player.queue];
            const [item] = newQueue.splice(fromIndex, 1);
            newQueue.splice(toIndex, 0, item);

            let newIndex = state.player.currentIndex;
            if (newIndex === fromIndex) {
                newIndex = toIndex;
            } else if (fromIndex < newIndex && toIndex >= newIndex) {
                newIndex--;
            } else if (fromIndex > newIndex && toIndex <= newIndex) {
                newIndex++;
            }

            let newOriginalQueue = state.player.originalQueue;
            if (!state.player.shuffleMode) {
                newOriginalQueue = [...newQueue];
            }

            return {
                player: {
                    ...state.player,
                    queue: newQueue,
                    originalQueue: newOriginalQueue,
                    currentIndex: newIndex,
                },
            };
        });

        // Now sync the native queue safely
        try {
            const tpQueue = await TrackPlayer.getQueue();
            if (fromIndex < tpQueue.length && toIndex < tpQueue.length) {
                await TrackPlayer.move(fromIndex, toIndex);
            } else {
                // Native queue is out of sync — rebuild it entirely
                console.warn('[reorderQueue] Native queue out of sync, rebuilding...');
                const updatedPlayer = get().player;
                await TrackPlayer.reset();
                const tracks = (await Promise.all(
                    updatedPlayer.queue.map((s) => resolveTrackForQueue(s, s.id === updatedPlayer.currentSong?.id))
                )).filter(isValidTrack);
                if (tracks.length > 0) {
                    await TrackPlayer.add(tracks);
                    const targetIndex = updatedPlayer.currentIndex >= 0
                        ? Math.min(updatedPlayer.currentIndex, tracks.length - 1)
                        : 0;
                    await TrackPlayer.skip(targetIndex);
                    if (updatedPlayer.position > 0) {
                        await TrackPlayer.seekTo(updatedPlayer.position / 1000);
                    }
                    if (updatedPlayer.isPlaying) {
                        await TrackPlayer.play();
                    }
                }
            }
        } catch (e) {
            console.error('[reorderQueue] Native move failed:', e);
            // Attempt full rebuild as fallback
            try {
                const updatedPlayer = get().player;
                await TrackPlayer.reset();
                const tracks = (await Promise.all(
                    updatedPlayer.queue.map((s) => resolveTrackForQueue(s, s.id === updatedPlayer.currentSong?.id))
                )).filter(isValidTrack);
                if (tracks.length > 0) {
                    await TrackPlayer.add(tracks);
                    const targetIndex = updatedPlayer.currentIndex >= 0
                        ? Math.min(updatedPlayer.currentIndex, tracks.length - 1)
                        : 0;
                    await TrackPlayer.skip(targetIndex);
                    if (updatedPlayer.position > 0) {
                        await TrackPlayer.seekTo(updatedPlayer.position / 1000);
                    }
                    if (updatedPlayer.isPlaying) {
                        await TrackPlayer.play();
                    }
                }
            } catch (rebuildErr) {
                console.error('[reorderQueue] Rebuild also failed:', rebuildErr);
                notifyError('No se pudo reordenar la cola de reproducción.');
            }
        }
        get().persistPlaybackSession().catch(console.warn);
    },

    playNext: async () => {
        const { player } = get();
        const { queue, currentIndex, repeatMode } = player;

        if (queue.length === 0) return;

        let nextIndex = currentIndex + 1;

        if (nextIndex >= queue.length) {
            if (repeatMode === 'all') {
                nextIndex = 0;
                await TrackPlayer.skip(nextIndex);
                get().cancelBackgroundStop();
            } else {
                await TrackPlayer.pause();
                get().scheduleBackgroundStop();
                set((state) => ({
                    player: { ...state.player, isPlaying: false },
                }));
                return;
            }
        } else {
            await TrackPlayer.skipToNext();
            get().cancelBackgroundStop();
        }

        const nextSong = queue[nextIndex];
        set((state) => ({
            player: { ...state.player, currentSong: nextSong, currentIndex: nextIndex },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    playPrevious: async () => {
        const { player } = get();
        const { queue, currentIndex, position } = player;

        if (queue.length === 0) return;

        // Nueva lógica para el botón de regresar en el reproductor de notificaciones:
        // - Primera pulsación: reinicia la canción actual desde el inicio.
        // - Segunda pulsación consecutiva (en menos de 1 segundo): va a la canción anterior.
        // - Si la canción está dentro de los primeros 10 segundos: va a la canción anterior.

        const now = Date.now();
        const TEN_SECONDS_MS = 10_000;
        const isConsecutivePress = (now - lastSkipBackTimestamp) < SKIP_BACK_DOUBLE_PRESS_WINDOW_MS;
        lastSkipBackTimestamp = now;

        // Si estamos dentro de los primeros 10s, ir directamente a la pista anterior.
        if (position <= TEN_SECONDS_MS) {
            let prevIndex = currentIndex - 1;

            if (prevIndex < 0) {
                prevIndex = queue.length - 1;
                await TrackPlayer.skip(prevIndex);
            } else {
                await TrackPlayer.skipToPrevious();
            }

            const prevSong = queue[prevIndex];
            set((state) => ({
                player: { ...state.player, currentSong: prevSong, currentIndex: prevIndex, position: 0 },
            }));
            get().persistPlaybackSession().catch(console.warn);
            return;
        }

        // Si es una segunda pulsación consecutiva, ir a la pista anterior.
        if (isConsecutivePress) {
            let prevIndex = currentIndex - 1;

            if (prevIndex < 0) {
                prevIndex = queue.length - 1;
                await TrackPlayer.skip(prevIndex);
            } else {
                await TrackPlayer.skipToPrevious();
            }

            const prevSong = queue[prevIndex];
            set((state) => ({
                player: { ...state.player, currentSong: prevSong, currentIndex: prevIndex, position: 0 },
            }));
            get().persistPlaybackSession().catch(console.warn);
            return;
        }

        // Primera pulsación: reiniciar la canción actual desde el inicio.
        await TrackPlayer.seekTo(0);
        set((state) => ({
            player: { ...state.player, position: 0 },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    togglePlay: async () => {
        // Guard against concurrent calls (e.g. rapid button presses)
        if (isTogglePlayRunning) return;
        isTogglePlayRunning = true;

        try {
            const { player } = get();

            // Defensive: if native queue got cleared (service reclaim), restore it
            // BEFORE toggling so play/pause operates on a valid queue.
            try {
                await get().ensureNativeQueueSynced();
            } catch (err) {
                console.warn('[togglePlay] ensureNativeQueueSynced failed:', err);
            }

            // Re-read state after async operation (it may have changed)
            const currentState = get().player;

            if (currentState.isPlaying) {
                await TrackPlayer.pause();
                get().scheduleBackgroundStop();
            } else {
                await TrackPlayer.play();
                get().cancelBackgroundStop();
            }

            // Let the PlaybackState event listener handle the isPlaying state update
            // to avoid conflicts between optimistic updates and native state events.
            get().persistPlaybackSession().catch(console.warn);
        } catch (err) {
            console.warn('[togglePlay] Error:', err);
        } finally {
            isTogglePlayRunning = false;
        }
    },

    setIsPlaying: (playing: boolean) => {
        set((state) => ({
            player: { ...state.player, isPlaying: playing },
        }));
    },

    setPosition: (position: number) => {
        set((state) => ({
            player: { ...state.player, position },
        }));
        if (persistSessionTimeout) clearTimeout(persistSessionTimeout);
        persistSessionTimeout = setTimeout(() => {
            get().persistPlaybackSession().catch(console.warn);
        }, 8000);
    },

    setDuration: (duration: number) => {
        set((state) => ({
            player: { ...state.player, duration },
        }));
    },

    setRepeatMode: (mode: 'none' | 'all' | 'one') => {
        const tpMode = mode === 'one' ? RepeatMode.Track : mode === 'all' ? RepeatMode.Queue : RepeatMode.Off;
        TrackPlayer.setRepeatMode(tpMode).catch(console.error);

        set((state) => ({
            player: { ...state.player, repeatMode: mode },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    toggleShuffle: () => {
        const { player } = get();
        const isNowShuffling = !player.shuffleMode;
        const { currentSong, queue, originalQueue } = player;

        if (queue.length === 0 || !currentSong) {
            set((state) => ({
                player: { ...state.player, shuffleMode: isNowShuffling },
            }));
            return;
        }

        const ensureWindowLoaded = async (orderedIds: string[], pointer: number) => {
            const start = Math.max(0, pointer - 5);
            const end = Math.min(orderedIds.length, pointer + 20 + 1);
            const sliceIds = orderedIds.slice(start, end);

            const tpQueue = await TrackPlayer.getQueue();
            const existingIds = new Set(tpQueue.map((t) => t.id as string));

            for (const id of sliceIds) {
                if (!existingIds.has(id)) {
                    const song = player.originalQueue.find((s) => s.id === id);
                    if (!song) continue;
                    try {
                        const track = await resolveTrackForQueue(song, song.id === currentSong.id);
                        if (!track) continue;
                        await TrackPlayer.add(track);
                    } catch (err) {
                        console.warn('[Shuffle] no se pudo añadir a ventana', id, err);
                    }
                }
            }
        };

        const trimWindow = async (orderedIds: string[], pointer: number) => {
            const tpQueue = await TrackPlayer.getQueue();
            const keepIds = new Set(
                orderedIds.slice(
                    Math.max(0, pointer - 5),
                    Math.min(orderedIds.length, pointer + 20 + 1)
                ).map((id) => id)
            );
            const removeIndexes: number[] = [];
            tpQueue.forEach((t, idx) => {
                const id = t.id as string;
                if (!keepIds.has(id)) removeIndexes.push(idx);
            });
            if (removeIndexes.length > 0) {
                await TrackPlayer.remove(removeIndexes);
            }
        };

        const maybeRefillForward = async (orderedIds: string[], pointer: number) => {
            const tpQueue = await TrackPlayer.getQueue();
            const aheadIds = orderedIds.slice(pointer, Math.min(orderedIds.length, pointer + 20 + 1));
            const tpAhead = tpQueue.filter((t) => aheadIds.includes(t.id as string)).length;
            if (tpAhead <= 4) {
                await ensureWindowLoaded(orderedIds, pointer);
            }
        };

        if (isNowShuffling) {
            const unplayed = originalQueue.filter(s => s.id !== currentSong.id);
            for (let i = unplayed.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [unplayed[i], unplayed[j]] = [unplayed[j], unplayed[i]];
            }
            const orderIds = [currentSong.id, ...unplayed.map(s => s.id)];
            const pointer = 0;

            TrackPlayer.reset()
                .then(async () => {
                    await ensureWindowLoaded(orderIds, pointer);
                    await TrackPlayer.skip(0);
                    if (player.isPlaying) await TrackPlayer.play();
                })
                .catch((err) => {
                    console.error('[Shuffle] init window', err);
                    set((state) => ({ player: { ...state.player, lastError: 'No se pudo activar aleatorio.' } }));
                    notifyError('No se pudo activar aleatorio.');
                });

            set((state) => ({
                player: {
                    ...state.player,
                    shuffleMode: true,
                    shuffleOrder: orderIds,
                    shufflePointer: pointer,
                    queue: state.player.queue,
                    currentIndex: 0
                },
            }));
            get().persistPlaybackSession().catch(console.warn);
        } else {
            const restoredQueue = [...originalQueue];
            let newIndex = restoredQueue.findIndex(s => s.id === currentSong.id);
            if (newIndex === -1) {
                restoredQueue.unshift(currentSong);
                newIndex = 0;
            }

            TrackPlayer.reset()
                .then(async () => {
                    const tracks = (await Promise.all(
                        restoredQueue.map((s) => resolveTrackForQueue(s, s.id === currentSong.id))
                    )).filter(isValidTrack);
                    if (tracks.length === 0) {
                        throw new Error('No valid tracks found while restoring shuffle queue');
                    }
                    await TrackPlayer.add(tracks);
                    await TrackPlayer.skip(newIndex);
                    if (player.isPlaying) await TrackPlayer.play();
                })
                .catch((err) => {
                    console.error('[Shuffle] restore', err);
                    set((state) => ({ player: { ...state.player, lastError: 'No se pudo desactivar aleatorio.' } }));
                    notifyError('No se pudo desactivar aleatorio.');
                });

            set((state) => ({
                player: {
                    ...state.player,
                    shuffleMode: false,
                    shuffleOrder: [],
                    shufflePointer: newIndex,
                    queue: restoredQueue,
                    currentIndex: newIndex
                },
            }));
            get().persistPlaybackSession().catch(console.warn);
        }
    },

    setVolume: (volume: number) => {
        TrackPlayer.setVolume(volume).catch(console.error);

        set((state) => ({
            player: { ...state.player, volume },
        }));
    },

    seekTo: async (positionMs: number) => {
        await TrackPlayer.seekTo(positionMs / 1000);
        set((state) => ({
            player: { ...state.player, position: positionMs },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    loadAndPlaySong: async (song: Song) => {
        try {
            const { player } = get();
            const isQueueLoaded = player.queue.length > 0;

            if (!isQueueLoaded) {
                await TrackPlayer.reset();
                const track = await resolveTrackForQueue(song, true);
                if (!track) {
                    set((state) => ({
                        player: { ...state.player, lastError: 'No se pudo reproducir esta canción.' },
                    }));
                    notifyError('No se pudo reproducir esta canción.');
                    return;
                }
                await TrackPlayer.add(track);
            } else {
                // Defensive: ensure native queue exists before trying to skip
                await get().ensureNativeQueueSynced();

                const trackIndex = player.queue.findIndex(s => s.id === song.id);
                if (trackIndex >= 0) {
                    await TrackPlayer.skip(trackIndex);
                    // Ensure the song is cached for future plays
                    await getResolvedUri(song, true);
                }
            }

            await TrackPlayer.play();
            useListeningStatsStore.getState().recordPlay(song);
            get().pushPlaybackHistory(song).catch(console.warn);
            get().persistPlaybackSession().catch(console.warn);

            setTimeout(() => {
                subsonicApi.scrobble(song.id);
            }, Math.min(30000, (song.duration * 1000) / 2));

        } catch (error) {
            console.error('Error loading song:', error);
        }
    },

    playSong: async (song: Song, queue?: Song[]) => {
        // Increment session ID to cancel any previous background loading
        const sessionId = ++queueLoadSessionId;

        if (queue) {
            await TrackPlayer.reset();

            const songIndex = queue.findIndex((s) => s.id === song.id);
            const startIndex = songIndex >= 0 ? songIndex : 0;

            // Store the full queue in Zustand state immediately so the UI is correct
            set((state) => ({
                player: {
                    ...state.player,
                    queue,
                    originalQueue: queue,
                    currentIndex: startIndex,
                    currentSong: song,
                    shuffleMode: false,
                },
            }));
            get().persistPlaybackSession().catch(console.warn);

            // ── Progressive loading strategy ──
            // Slice the initial batch starting from the selected song
            const initialEnd = Math.min(startIndex + INITIAL_BATCH_SIZE, queue.length);
            const initialBatch = queue.slice(startIndex, initialEnd);

            // Resolve URIs and add initial batch
            const initialTracks = (await Promise.all(
                initialBatch.map((s) => resolveTrackForQueue(s, s.id === song.id))
            )).filter(isValidTrack);

            // Check cancellation before adding
            if (queueLoadSessionId !== sessionId) return;

            if (initialTracks.length === 0) {
                set((state) => ({
                    player: { ...state.player, lastError: 'No se pudo cargar la cola inicial.' },
                }));
                notifyError('No se pudo cargar la cola inicial.');
                return;
            }

            await TrackPlayer.add(initialTracks);
            // The song is at index 0 of the native queue since we sliced from startIndex
            await TrackPlayer.skip(0);
            await TrackPlayer.play();
            get().cancelBackgroundStop();
            useListeningStatsStore.getState().recordPlay(song);

            // Start prefetching next songs in parallel with playback.
            prefetchUpcomingQueueSongs(queue, startIndex, sessionId)
                .catch((err) => console.warn('[QueuePrefetch] failed:', err));

            setTimeout(() => {
                subsonicApi.scrobble(song.id);
            }, Math.min(30000, (song.duration * 1000) / 2));

            // ── Background loading of remaining songs ──
            // Two segments to load: songs AFTER the initial batch, then songs BEFORE startIndex
            const remainingAfter = queue.slice(initialEnd);
            const remainingBefore = queue.slice(0, startIndex);
            const remaining = [...remainingAfter, ...remainingBefore];

            if (remaining.length > 0) {
                console.log(`[ProgressiveLoad] Initial batch: ${initialBatch.length} songs. Remaining: ${remaining.length} songs. Loading in background...`);

                // Fire-and-forget background loading
                (async () => {
                    for (let i = 0; i < remaining.length; i += BACKGROUND_BATCH_SIZE) {
                        // Check cancellation
                        if (queueLoadSessionId !== sessionId) {
                            console.log('[ProgressiveLoad] Cancelled — new session started.');
                            return;
                        }

                        const batch = remaining.slice(i, i + BACKGROUND_BATCH_SIZE);
                        try {
                            const batchTracks = (await Promise.all(
                                batch.map((s) => resolveTrackForQueue(s, false))
                            )).filter(isValidTrack);

                            // Check cancellation again after resolving URIs
                            if (queueLoadSessionId !== sessionId) {
                                console.log('[ProgressiveLoad] Cancelled after URI resolution.');
                                return;
                            }

                            if (batchTracks.length > 0) {
                                await TrackPlayer.add(batchTracks);
                            }
                            console.log(`[ProgressiveLoad] Added batch ${Math.floor(i / BACKGROUND_BATCH_SIZE) + 1}: ${batchTracks.length} songs`);
                        } catch (err) {
                            console.warn('[ProgressiveLoad] Batch error:', err);
                            // Continue with next batch on error
                        }

                        // Small delay between batches to avoid overwhelming the system
                        if (i + BACKGROUND_BATCH_SIZE < remaining.length) {
                            await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
                        }
                    }

                    if (queueLoadSessionId === sessionId) {
                        console.log(`[ProgressiveLoad] Complete. Total songs in queue: ${queue.length}`);

                        // Now the native queue order is:
                        // [startIndex..end, end+1..last, 0..startIndex-1]
                        // We need to update currentIndex in Zustand to match the native order:
                        // The song is at native index 0.
                        // Note: currentIndex in Zustand refers to the JS queue (original order),
                        // but the native queue order is now different.
                        // To keep everything consistent, rebuild the native queue in the correct order
                        // now that all tracks are loaded.
                        try {
                            if (queueLoadSessionId !== sessionId) return;
                            if (subsonicApi.appMode === 'tidal') {
                                // In Tidal this reset/rebuild can cause a brief pause right after play starts.
                                // Keep current native order to prioritize uninterrupted playback.
                                console.log('[ProgressiveLoad] Skip final reorder in Tidal mode.');
                                return;
                            }

                            const currentPlayer = get().player;
                            const currentPos = currentPlayer.position;
                            // Prefer native state: Zustand isPlaying can lag around buffering / focus.
                            const nativeBefore = await TrackPlayer.getPlaybackState();
                            const wasPlayingNative = nativeBefore.state === State.Playing;
                            const wasPlaying = wasPlayingNative || currentPlayer.isPlaying;

                            await TrackPlayer.reset();

                            const allTracks = (await Promise.all(
                                queue.map((s) => resolveTrackForQueue(s, false))
                            )).filter(isValidTrack);

                            if (allTracks.length === 0) {
                                return;
                            }

                            if (queueLoadSessionId !== sessionId) return;

                            await TrackPlayer.add(allTracks);
                            await TrackPlayer.skip(startIndex);
                            if (currentPos > 0) {
                                await TrackPlayer.seekTo(currentPos / 1000);
                            }
                            if (wasPlaying) {
                                await TrackPlayer.play();
                            }
                            console.log('[ProgressiveLoad] Native queue reordered to match JS queue.');
                        } catch (rebuildErr) {
                            console.warn('[ProgressiveLoad] Final reorder failed:', rebuildErr);
                        }
                    }
                })();
            }

            // ── Pre-fetch n+1 ──
            if (initialBatch.length > 1) {
                const nextSong = initialBatch[1];
                const nextLocal = CacheManager.getLocalUri(nextSong.id, nextSong.suffix);
                if (!nextLocal) {
                    CacheManager.isCached(nextSong.id).then((alreadyCached) => {
                        if (!alreadyCached) {
                            console.log(`[Pre-fetch] Descargando en background: ${nextSong.title}`);
                            getResolvedUri(nextSong, true)
                                .catch((err) => console.warn('[Pre-fetch] Error:', err));
                        }
                    }).catch((err) => console.warn('[Pre-fetch] Check error:', err));
                }
            }
        } else {
            set((state) => ({
                player: {
                    ...state.player,
                    currentSong: song,
                    originalQueue: state.player.originalQueue.find(s => s.id === song.id) ? state.player.originalQueue : [...state.player.originalQueue, song]
                },
            }));

            // Defensive: if native queue was reclaimed, rebuild it before playing
            await get().ensureNativeQueueSynced();

            await get().loadAndPlaySong(song);
            get().cancelBackgroundStop();
            get().persistPlaybackSession().catch(console.warn);

            // ── Pre-fetch n+1 on manual play ──
            const currentQueue = get().player.queue;
            const idx = currentQueue.findIndex((s) => s.id === song.id);
            const nextIdx = idx + 1;
            if (nextIdx < currentQueue.length) {
                const nextSong = currentQueue[nextIdx];
                const nextLocal = CacheManager.getLocalUri(nextSong.id, nextSong.suffix);
                if (!nextLocal) {
                    CacheManager.isCached(nextSong.id).then((alreadyCached) => {
                        if (!alreadyCached) {
                            console.log(`[Pre-fetch] Descargando en background: ${nextSong.title}`);
                            getResolvedUri(nextSong, true)
                                .catch((err) => console.warn('[Pre-fetch] Error:', err));
                        } else {
                            console.log(`[Pre-fetch] Ya en caché: ${nextSong.title}`);
                        }
                    }).catch((err) => console.warn('[Pre-fetch] Check error:', err));
                } else {
                    console.log(`[Pre-fetch] Ya en local: ${nextSong.title}`);
                }
            }
        }
    },

    toggleStar: async (id: string, type: 'song' | 'album' | 'artist', currentlyStarred: boolean) => {
        const { appMode } = useConfigStore.getState();

        // Optimistic UI update
        const { player } = get();
        if (type === 'song') {
            if (player.currentSong?.id === id) {
                set((state) => ({
                    player: {
                        ...state.player,
                        currentSong: {
                            ...state.player.currentSong!,
                            starred: currentlyStarred ? undefined : new Date().toISOString()
                        }
                    }
                }));
            }

            const queueIndex = player.queue.findIndex(s => s.id === id);
            if (queueIndex >= 0) {
                const newQueue = [...player.queue];
                newQueue[queueIndex] = {
                    ...newQueue[queueIndex],
                    starred: currentlyStarred ? undefined : new Date().toISOString()
                };
                set((state) => ({
                    player: { ...state.player, queue: newQueue }
                }));
            }
        }

        // If local mode, we don't sync to server
        if (appMode === 'local') {
            return;
        }

        try {
            if (currentlyStarred) {
                await subsonicApi.unstar(id, type);
            } else {
                await subsonicApi.star(id, type);
            }
        } catch (error) {
            console.error(`Error toggling star for ${type}:`, error);
            // We could revert the state here, but for now we just notify
            set((state) => ({ player: { ...state.player, lastError: 'No se pudo actualizar favoritos en el servidor.' } }));
            notifyError('No se pudo actualizar favoritos en el servidor.');
        }
    },

    clearError: () => {
        set((state) => ({ player: { ...state.player, lastError: null } }));
    },

    resetForModeSwitch: async () => {
        // Cancel in-flight queue work and idle timers before hard reset.
        queueLoadSessionId += 1;
        get().cancelBackgroundStop();
        try {
            await TrackPlayer.pause().catch(() => { });
            await TrackPlayer.reset().catch(() => { });
        } finally {
            set((state) => ({
                ...state,
                player: {
                    ...state.player,
                    currentSong: null,
                    queue: [],
                    originalQueue: [],
                    currentIndex: -1,
                    isPlaying: false,
                    position: 0,
                    duration: 0,
                    shuffleMode: false,
                    shuffleOrder: [],
                    shufflePointer: 0,
                    lastError: null,
                },
            }));
            get().clearPlaybackSession().catch(console.warn);
        }
    },
}));

export default usePlayerStore;
