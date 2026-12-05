import { preparedIOSAudio } from '../services/downloadAudioNative';
import { create } from 'zustand/react';
import TrackPlayer, {
    IOSCategory, IOSCategoryMode,
    State,
    Capability,
    RepeatMode,
    Event,
    AppKilledPlaybackBehavior,
    type Track,
} from 'react-native-track-player';
import type { Song } from '../types';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';
import { isTelevision, isTVStreamUrl } from '../services/television';
import { offlineStems } from '../features/automix/stemsNative';
import { handleSleepTimerTrackChange, useSleepTimerStore } from './sleepTimerStore';
import { useThemeStore } from './themeStore';
import { useWidgetStore } from './widgetStore';
import { useNetworkStore } from './networkStore';
import { useConfigStore } from './configStore';
import { useAudioFxStore, registerNormalizationListener } from './audioFxStore';
import { accountStorage as AsyncStorage } from '../services/tvAccountStorage';
import { DeviceEventEmitter } from 'react-native';
import { hasLyricWidgetConsumer, hasWidgetConsumers, observeWidgetConsumers, syncWidgetPlayback } from '../services/WidgetPlayback';
import { resetWidgetLyrics, syncWidgetLyrics } from '../services/WidgetLyrics';
import { useLyricsStore } from './lyricsStore';
import { LyricsService } from '../services/LyricsService';
import { syncEqAudioSession } from '../services/equalizerNative';
import { playbackPitchKey } from '../features/player/playbackPitch';
import { RadioPlayback, isPrivateRadioPlayback, isRadioTrack, subscribeRadioPlaybackPrivacy } from '../features/radio/playback';
import type { ToastAndroidStatic } from 'react-native';
import { Alert, Platform, ToastAndroid } from 'react-native';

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
    radioPrivate?: boolean;
    radioTrack?: boolean;
}

type AppMode = 'local' | 'cloud' | null;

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
    shuffleOrder?: string[];
    shufflePointer?: number;
    wasPlaying?: boolean;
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
    playQueueIndex: (index: number) => Promise<void>;
    playNext: () => Promise<void>;
    playPrevious: () => Promise<void>;
    playFromPlaybackService: () => Promise<void>;
    pauseFromPlaybackService: () => Promise<void>;
    stopFromPlaybackService: () => Promise<void>;
    togglePlay: () => Promise<void>;
    setIsPlaying: (playing: boolean) => void;
    setPosition: (position: number) => void;
    setDuration: (duration: number) => void;
    setRepeatMode: (mode: 'none' | 'all' | 'one') => void;
    toggleShuffle: () => void;
    setVolume: (volume: number) => void;
    applyEffectiveVolume: () => void;
    loadAndPlaySong: (song: Song) => Promise<void>;
    playSong: (song: Song, queue?: Song[]) => Promise<void>;
    playSongPreview: (song: Song, startPositionSeconds: number) => Promise<void>;
    seekTo: (positionMs: number) => Promise<void>;

    // Star (modifies queue state)
    toggleStar: (id: string, type: 'song' | 'album' | 'artist', currentlyStarred: boolean) => Promise<void>;
    clearError: () => void;
    resetForModeSwitch: () => Promise<void>;
    prepareForTVAccountSwitch: () => Promise<void>;
    cancelTVAccountSwitch: () => void;
}

// ---- Helpers ----

/**
 * Build a Track object for react-native-track-player from a Song and its resolved URI.
 */
function buildTrack(song: Song, uri: string, allowRemoteArtwork = true) {
    const isLocal = song.id.startsWith('local-');
    const remoteArtworkUrl = isLocal || !allowRemoteArtwork ? null : subsonicApi.getCoverArtUrl(song.coverArt, 600);
    // Use cached cover art for offline support (lock screen, notifications)
    const artworkUrl = isLocal
        ? Platform.OS === 'ios' && song.coverArt?.startsWith('file://') ? song.coverArt : null
        : CacheManager.getCoverArtUri(song.coverArt, remoteArtworkUrl);
    const track = {
        id: song.id,
        url: uri,
        title: song.title,
        artist: song.artist,
        album: song.album,
        duration: song.duration,
        artwork: artworkUrl || undefined,
        listeningSong: song,
        listeningSource: isLocal ? 'local' : useConfigStore.getState().getCloudFingerprint() || 'local',
        ...(Platform.OS === 'ios' && uri.startsWith('file://') ? {
            iosAnalysisSource: isLocal ? song.path : CacheManager.getLocalUri(song.id, song.suffix),
        } : {}),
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

type TPTrack = ReturnType<typeof buildTrack> & { playbackPitchKey?: string };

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
 * TV resolves media to a server stream. Other clients prefer a valid local
 * file and may cache audio while streaming.
 */
async function getResolvedUri(song: Song, startDownload: boolean = true): Promise<string> {
    if (isTelevision) {
        if (song.id.startsWith('local-') && song.path) return '';
        const streamUrl = subsonicApi.getStreamUrl(song.id);
        return isTVStreamUrl(streamUrl) ? streamUrl : '';
    }

    // 0. Check if this is a strictly local scanned file
    if (song.id.startsWith('local-') && song.path) {
        return Platform.OS === 'ios' ? preparedIOSAudio(song.path) : song.path;
    }

    // 1. Check for a valid cached/downloaded file first — zero network cost
    const localUri = CacheManager.getLocalUri(song.id, song.suffix);
    if (localUri) {
        console.log(`[Resolve] Using local file: ${song.title}`);
        CacheManager._touchEntry(song.id).catch(() => { });
        // The iOS tap applies saved remixes to the original PCM at playback time.
        if (Platform.OS === 'ios') return preparedIOSAudio(localUri);
        return (await offlineStems?.resolve(localUri).catch(() => null)) ?? localUri;
    }

    // 2. Not cached locally — get remote URL
    const remoteUrl = subsonicApi.getStreamUrl(song.id);

    // 4. Subsonic: use cache manager for streaming + optional background download.
    // On cellular/poor links we avoid implicit background download to reduce data usage.
    const net = useNetworkStore.getState();
    const shouldBackgroundDownload =
        startDownload && !net.isCellular && !net.isConnectionExpensive && !net.isPoorConnection;
    const uri = await CacheManager.getPlaybackUri(song, remoteUrl, shouldBackgroundDownload);
    return Platform.OS === 'ios' && uri.startsWith('file://') ? preparedIOSAudio(uri) : uri;
}

async function resolveTrackForQueue(song: Song, startDownload: boolean = true): Promise<TPTrack | null> {
    try {
        const uri = await getResolvedUri(song, startDownload);
        if (!uri || !uri.trim()) {
            console.warn(`[Resolve] URL vacia, se omite: ${song.title}`);
            return null;
        }
        return {
            ...buildTrack(song, uri),
            playbackPitchKey: playbackPitchKey(song, useConfigStore.getState().getCloudFingerprint()),
        };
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
// Precarga: las siguientes canciones, no la lista entera. Se repone con cada
// cambio de pista, así que siempre hay unas cuantas por delante sin descargar
// decenas que quizá nunca se escuchen.
const QUEUE_PREFETCH_COUNT = 3;   // Next songs to pre-cache
const QUEUE_PREFETCH_CONCURRENCY = 2;
let queueLoadSessionId = 0;       // Incremented on every playSong call; background loader checks this to cancel

// Background idle shutdown timer to avoid keeping the service alive forever
const BACKGROUND_IDLE_STOP_MS = 120_000; // 2 min of inactivity in background
let backgroundStopTimeout: ReturnType<typeof setTimeout> | null = null;
let trackPlayerListenersAttached = false;
let persistSessionTimeout: ReturnType<typeof setTimeout> | null = null;
let pendingScrobbleTimeout: ReturnType<typeof setTimeout> | null = null;
const PLAYBACK_SESSION_KEY = 'playback_session_v1';
const PLAYBACK_SESSION_DOCUMENT = 'document:v1';
const MAX_INLINE_SESSION_LENGTH = 500_000;
const RADIO_PLAYBACK_KEY = 'radio_playback_v1';
const RADIO_MANUAL_SNAPSHOT_KEY = 'radio_manual_snapshot_v1';
const PLAYBACK_HISTORY_KEY = 'playback_history_v1';
const MAX_PLAYBACK_HISTORY = 40;
const SESSION_PERSIST_MIN_INTERVAL_MS = 20_000;
// Punto de control de la posición durante la reproducción continua. Es una
// clave pequeña aparte: guardar la sesión entera serializa toda la cola.
const PLAYBACK_POSITION_KEY = 'playback_position_v1';
const POSITION_CHECKPOINT_INTERVAL_MS = 15_000;
let positionCheckpointTimeout: ReturnType<typeof setTimeout> | null = null;
let lastPersistedSessionSignature: string | null = null;
let lastPersistedSessionAt = 0;
let lastPersistedSessionQueues: Pick<PlaybackSession, 'queue' | 'originalQueue' | 'shuffleOrder'> | null = null;
let switchingTVAccount = false;

function buildPlaybackSessionSnapshot(player: PlayerState, includeEmpty = false): PlaybackSession | null {
    if (!includeEmpty && (!player.currentSong || player.queue.length === 0 || player.currentIndex < 0)) return null;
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
        shuffleOrder: player.shuffleOrder,
        shufflePointer: player.shufflePointer,
        wasPlaying: player.isPlaying,
    };
}

function queueRepeatMode(mode: PlayerState['repeatMode']) {
    return mode === 'one' ? RepeatMode.Track : mode === 'all' ? RepeatMode.Queue : RepeatMode.Off;
}

function cancelPendingScrobble() {
    if (pendingScrobbleTimeout) clearTimeout(pendingScrobbleTimeout);
    pendingScrobbleTimeout = null;
}

function scheduleScrobble(song: Song) {
    cancelPendingScrobble();
    const sessionId = queueLoadSessionId;
    pendingScrobbleTimeout = setTimeout(() => {
        pendingScrobbleTimeout = null;
        if (queueLoadSessionId !== sessionId || isPrivateRadioPlayback()) return;
        subsonicApi.scrobble(song.id).catch(console.warn);
    }, Math.min(30000, (song.duration * 1000) / 2));
}

async function writePlaybackSessionToStorage(session: PlaybackSession | null) {
    if (!session) {
        const usesDocument = await AsyncStorage.getItem(PLAYBACK_SESSION_KEY).catch(() => null) === PLAYBACK_SESSION_DOCUMENT;
        await AsyncStorage.removeItem(PLAYBACK_SESSION_KEY);
        if (usesDocument) await radioPlaybackStorage().removeDocument(PLAYBACK_SESSION_KEY).catch(console.warn);
        return;
    }
    const raw = JSON.stringify(session);
    if (raw.length > MAX_INLINE_SESSION_LENGTH) {
        await radioPlaybackStorage().writeDocument(PLAYBACK_SESSION_KEY, raw);
        await AsyncStorage.setItem(PLAYBACK_SESSION_KEY, PLAYBACK_SESSION_DOCUMENT);
    } else {
        await AsyncStorage.setItem(PLAYBACK_SESSION_KEY, raw);
    }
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
        const stored = await AsyncStorage.getItem(PLAYBACK_SESSION_KEY);
        const raw = stored === PLAYBACK_SESSION_DOCUMENT ? await radioPlaybackStorage().readDocument(PLAYBACK_SESSION_KEY) : stored;
        const session = raw ? JSON.parse(raw) as PlaybackSession : null;
        if (!session) return null;
        return applyPositionCheckpoint(session, await AsyncStorage.getItem(PLAYBACK_POSITION_KEY).catch(() => null));
    } catch {
        return null;
    }
}

/**
 * Si hay un punto de control más reciente de la misma canción, la sesión se
 * recupera desde ahí: tras un cierre abrupto se vuelve a donde iba la música y
 * no a donde estaba la última vez que se guardó la cola.
 */
function applyPositionCheckpoint(session: PlaybackSession, rawCheckpoint: string | null): PlaybackSession {
    if (!rawCheckpoint) return session;
    try {
        const checkpoint = JSON.parse(rawCheckpoint) as { songId?: string; position?: number; savedAt?: number };
        if (
            checkpoint.songId === session.currentSong?.id &&
            typeof checkpoint.position === 'number' &&
            (checkpoint.savedAt || 0) > (session.savedAt || 0)
        ) {
            return { ...session, position: checkpoint.position };
        }
    } catch { }
    return session;
}

async function writePlaybackPositionCheckpoint(player: PlayerState): Promise<void> {
    if (switchingTVAccount || player.radioPrivate || !player.currentSong) return;
    await AsyncStorage.setItem(PLAYBACK_POSITION_KEY, JSON.stringify({
        songId: player.currentSong.id,
        position: player.position,
        savedAt: Date.now(),
    }));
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
    if (net.isCellular || net.isConnectionExpensive || net.isPoorConnection) return;

    // Skip strictly local files.
    if (song.id.startsWith('local-') && song.path) return;

    const alreadyLocal = CacheManager.getLocalUri(song.id, song.suffix);
    if (alreadyLocal) return;

    try {
        const remote = subsonicApi.getStreamUrl(song.id);
        // Se espera a que la descarga termine (no solo a que empiece): así el
        // límite de concurrencia de la precarga es real.
        await CacheManager.downloadSong(song, remote, { priority: 'auto' });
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
    if (isTelevision) return;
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

async function migrateTVNativeQueue(tracks: Track[], activeIndex: number, playing: boolean) {
    const replacements = await Promise.all(tracks.map(async track => {
        if (isTVStreamUrl(track.url)) return track;
        const song: Song = track.listeningSong ?? mapNativeTrackToSong(track);
        if (!song.id) return null;
        const replacement = await resolveTrackForQueue(song, false);
        return replacement ? { ...track, url: replacement.url } : null;
    }));
    const queue = replacements.filter((track): track is Track => track !== null);
    const restoredActiveTrack = Boolean(replacements[activeIndex]);
    const progress = restoredActiveTrack ? await TrackPlayer.getProgress().catch(() => undefined) : undefined;
    const position = progress?.position ?? 0;
    const index = restoredActiveTrack ? replacements.slice(0, activeIndex).filter(Boolean).length : 0;
    await TrackPlayer.pause();
    await TrackPlayer.setQueue(queue);
    if (queue.length) {
        await TrackPlayer.skip(index, position);
        if (playing) await TrackPlayer.play();
    }
    return { queue, index, position };
}

let trackPlayerInitialization: Promise<void> | undefined;

function initTrackPlayerOnce(initialize: () => Promise<void>): Promise<void> {
    if (!trackPlayerInitialization) {
        trackPlayerInitialization = initialize().finally(() => { trackPlayerInitialization = undefined; });
    }
    return trackPlayerInitialization;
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
        if (switchingTVAccount || radioPlayback.active) return;
        const session = buildPlaybackSessionSnapshot(get().player);
        // TrackPlayer can report an empty queue before restorePlaybackSession has read disk.
        if (!session && !get().lastPlaybackSession) return;
        set({ lastPlaybackSession: session });
        const signature = buildSessionSignature(session);
        const now = Date.now();
        if (
            signature === lastPersistedSessionSignature &&
            session?.queue === lastPersistedSessionQueues?.queue &&
            session?.originalQueue === lastPersistedSessionQueues?.originalQueue &&
            session?.shuffleOrder === lastPersistedSessionQueues?.shuffleOrder &&
            now - lastPersistedSessionAt < SESSION_PERSIST_MIN_INTERVAL_MS
        ) {
            return;
        }
        await writePlaybackSessionToStorage(session);
        lastPersistedSessionSignature = signature;
        lastPersistedSessionAt = now;
        lastPersistedSessionQueues = session && { queue: session.queue, originalQueue: session.originalQueue, shuffleOrder: session.shuffleOrder };
    },

    restorePlaybackSession: async () => {
        if (await radioPlayback.hasSavedSession()) return false;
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
        if (player.isPlaying || !player.idleStopEnabled || radioPlayback.active) return;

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

    initTrackPlayer: () => initTrackPlayerOnce(async () => {
        const { isTrackPlayerReady } = get();
        if (isTrackPlayerReady) {
            console.log('[TrackPlayer] Already initialized, skipping setup.');
            return;
        }

        try {
            try {
                await TrackPlayer.setupPlayer({
                    autoHandleInterruptions: true,
                    ...(Platform.OS === 'ios' ? { iosCategory: IOSCategory.Playback, iosCategoryMode: IOSCategoryMode.Default } : {}),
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
                    ...(Platform.OS === 'android' && !isTelevision ? { systemMediaControls: true } : {}),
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
                if (isPlaying) void syncEqAudioSession();
                const isPaused = event.state === State.Paused || event.state === State.Stopped || event.state === State.None || event.state === State.Ended || event.state === State.Error;

                if (isPlaying || isPaused) {
                    if (event.state !== State.Ended) radioPlayback.updatePlaying(isPlaying);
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

                });

                // Listen for track changes
                TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, async (event) => {
                if (event.track) {
                    void syncEqAudioSession();
                    const { player } = get();
                    if (radioPlayback.restoring) return;
                    if (radioPlayback.active && radioPlayback.isPrivate(event.track)) {
                        const waitingForSleepTimer = useSleepTimerStore.getState().waitingForSongEnd;
                        if (radioPlayback.transition(event.track, event.lastTrack, event.lastPosition, !waitingForSleepTimer)) {
                            const song = get().player.currentSong;
                            if (song) useAudioFxStore.getState().applyNormalization(song);
                            if (waitingForSleepTimer) radioPlayback.pauseRequested();
                            handleSleepTimerTrackChange();
                        }
                        return;
                    }
                    if (isRadioTrack(event.track)) return;
                    const eventIndex = event.index ?? -1;
                    const songIndex = !player.shuffleMode && player.queue[eventIndex]?.id === event.track.id
                        ? eventIndex : player.queue.findIndex((s) => s.id === event.track?.id);

                    // Re-normalizar volumen para la pista recién activa (ReplayGain).
                    if (songIndex >= 0) {
                        useAudioFxStore.getState().applyNormalization(player.queue[songIndex]);
                    }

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
                                position: 0,
                                duration: newSong.duration * 1000,
                                shufflePointer: player.shuffleMode
                                    ? Math.max(0, player.shuffleOrder.findIndex((id) => id === newSong.id))
                                    : state.player.shufflePointer,
                            },
                        }));

                        const transitionSessionId = queueLoadSessionId;
                        await getResolvedUri(newSong, true);
                        if (transitionSessionId !== queueLoadSessionId || radioPlayback.active) return;

                        const nextIndex = songIndex + 1;
                        if (!isTelevision && nextIndex < player.queue.length) {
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

                        if (transitionSessionId !== queueLoadSessionId || radioPlayback.active) return;
                        get().pushPlaybackHistory(newSong).catch(console.warn);

                        scheduleScrobble(newSong);

                        handleSleepTimerTrackChange();

                        // Keep the next N songs cached to avoid playback interruptions.
                        prefetchUpcomingQueueSongs(player.queue, songIndex, queueLoadSessionId)
                            .catch((err) => console.warn('[QueuePrefetch] failed:', err));

                        get().persistPlaybackSession().catch(console.warn);
                    }
                }
                });

                // Listen for track ending to handle repeat/shuffle
                TrackPlayer.addEventListener(Event.PlaybackQueueEnded, async (event) => {
                const { player } = get();
                if (radioPlayback.active) {
                    const waitingForSleepTimer = useSleepTimerStore.getState().waitingForSongEnd;
                    if (waitingForSleepTimer) {
                        radioPlayback.pauseRequested();
                        handleSleepTimerTrackChange();
                    }
                    await radioPlayback.ended(!waitingForSleepTimer, event.track).catch(console.warn);
                    return;
                }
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
                radioPlayback.progress((event.position || 0) * 1000, true);
                set((state) => ({
                    player: {
                        ...state.player,
                        position: (event.position || 0) * 1000,
                        duration: (event.duration || 0) * 1000,
                    },
                }));
                // Punto de control periódico. No se reinicia con cada evento:
                // llega uno por segundo y un temporizador que se rearma así no
                // dispara nunca mientras suena la música.
                if (!radioPlayback.active && !positionCheckpointTimeout) {
                    positionCheckpointTimeout = setTimeout(() => {
                        positionCheckpointTimeout = null;
                        writePlaybackPositionCheckpoint(get().player).catch(console.warn);
                    }, POSITION_CHECKPOINT_INTERVAL_MS);
                }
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
                let tpQueue = await TrackPlayer.getQueue();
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
                    let restoredPosition: number | undefined;
                    if (isTelevision && tpQueue.some(track => !isTVStreamUrl(track.url))) {
                        const restored = await migrateTVNativeQueue(tpQueue, activeIndex, nativeState.state === State.Playing);
                        tpQueue = restored.queue;
                        activeIndex = restored.index;
                        restoredPosition = restored.position * 1000;
                    }
                    if (await radioPlayback.adopt(tpQueue, activeIndex, nativeState.state === State.Playing)) {
                        const progress = await TrackPlayer.getProgress();
                        radioPlayback.progress(progress.position * 1000);
                        set(state => ({ player: {
                            ...state.player, isPlaying: nativeState.state === State.Playing,
                            position: progress.position * 1000, duration: progress.duration * 1000,
                        } }));
                        set({ playbackHistory: await readPlaybackHistoryFromStorage() });
                    } else if (await radioPlayback.hasOrphanedTracks(tpQueue, activeIndex)) {
                        await TrackPlayer.pause();
                        await TrackPlayer.reset();
                    } else {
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
                                isPlaying: nativeState.state === State.Playing && (!isTelevision || Boolean(currentSong)),
                                position: restoredPosition ?? state.player.position,
                                radioPrivate: isRadioTrack(tpQueue[activeIndex]),
                            },
                        }));
                        const history = await readPlaybackHistoryFromStorage();
                        set({ playbackHistory: history });
                    }
                }
            } catch (rehydrateErr) {
                console.warn('[TrackPlayer] Native rehydrate warning:', rehydrateErr);
            }

            set({ isTrackPlayerReady: true });
            void syncEqAudioSession();
            console.log('[TrackPlayer] Initialized successfully');
        } catch (error) {
            console.error('[TrackPlayer] Setup error:', error);
        }
    }),

    // ---- Player actions ----

    setCurrentSong: (song: Song | null) => {
        if (afterRadio(() => get().setCurrentSong(song))) return;
        set((state) => ({
            player: { ...state.player, currentSong: song },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    setQueue: (songs: Song[]) => {
        if (afterRadio(() => get().setQueue(songs))) return;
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
        if (afterRadio(() => get().addToQueue(song))) return;
        const sessionId = queueLoadSessionId;
        const addTrackToQueue = async () => {
            const track = await resolveTrackForQueue(song);
            if (!track || sessionId !== queueLoadSessionId || radioPlayback.active) return;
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
        if (afterRadio(() => get().addNext(song))) return;
        const sessionId = queueLoadSessionId;
        const { player } = get();
        const insertIndex = player.currentIndex >= 0 ? player.currentIndex + 1 : 0;

        const addTrackToQueue = async () => {
            const track = await resolveTrackForQueue(song);
            if (!track || sessionId !== queueLoadSessionId || radioPlayback.active) return;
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
        if (afterRadio(() => get().removeFromQueue(index))) return;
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
        await radioPlayback.endForManualAction();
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

    playQueueIndex: async index => {
        const wanted = get().player.queue[index]?.id;
        if (!wanted) throw new Error('La canción ya no está en la cola.');
        await radioPlayback.endForManualAction(false);
        await get().ensureNativeQueueSynced();
        const nativeQueue = await TrackPlayer.getQueue();
        const nativeIndex = nativeQueue[index]?.id === wanted
            ? index : nativeQueue.findIndex(track => track.id === wanted);
        if (nativeIndex < 0) throw new Error('La canción aún no está en la cola nativa.');
        await TrackPlayer.skip(nativeIndex);
        await TrackPlayer.play();
    },

    playNext: async () => {
        if (radioPlayback.active) return radioPlayback.next();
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
        if (radioPlayback.active) return radioPlayback.previous();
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
                if (!radioPlayback.active) await get().ensureNativeQueueSynced();
            } catch (err) {
                console.warn('[togglePlay] ensureNativeQueueSynced failed:', err);
            }

            // Re-read state after async operation (it may have changed)
            const currentState = get().player;

            if (currentState.isPlaying) {
                await get().pauseFromPlaybackService();
            } else {
                await get().playFromPlaybackService();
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

    playFromPlaybackService: async () => {
        if (!radioPlayback.playRequested()) return;
        await TrackPlayer.play();
        get().cancelBackgroundStop();
    },

    pauseFromPlaybackService: async () => {
        radioPlayback.pauseRequested();
        await TrackPlayer.pause();
        get().scheduleBackgroundStop();
    },

    stopFromPlaybackService: async () => {
        radioPlayback.pauseRequested();
        await radioPlayback.endForManualAction(false);
        await TrackPlayer.stop();
        get().scheduleBackgroundStop();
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
        if (afterRadio(() => get().setRepeatMode(mode))) return;
        TrackPlayer.setRepeatMode(queueRepeatMode(mode)).catch(console.error);

        set((state) => ({
            player: { ...state.player, repeatMode: mode },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    toggleShuffle: () => {
        if (afterRadio(() => get().toggleShuffle())) return;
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
        set((state) => ({
            player: { ...state.player, volume },
        }));
        // Apply manual volume combined with the ReplayGain normalization factor.
        get().applyEffectiveVolume();
    },

    applyEffectiveVolume: () => {
        const factor = useAudioFxStore.getState().normalizationFactor ?? 1;
        const volume = get().player.volume ?? 1;
        TrackPlayer.setVolume(Math.max(0, Math.min(1, volume * factor))).catch(console.error);
    },

    seekTo: async (positionMs: number) => {
        await TrackPlayer.seekTo(positionMs / 1000);
        radioPlayback.seek(positionMs);
        set((state) => ({
            player: { ...state.player, position: positionMs },
        }));
        get().persistPlaybackSession().catch(console.warn);
    },

    loadAndPlaySong: async (song: Song) => {
        try {
            await radioPlayback.endForManualAction(false);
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
            get().pushPlaybackHistory(song).catch(console.warn);
            get().persistPlaybackSession().catch(console.warn);

            scheduleScrobble(song);

        } catch (error) {
            console.error('Error loading song:', error);
        }
    },

    playSongPreview: async (song, startPositionSeconds) => {
        await radioPlayback.endForManualAction(false);
        const sessionId = ++queueLoadSessionId;
        CacheManager.cancelQueuedAutoDownloads();
        if (!get().isTrackPlayerReady) await get().initTrackPlayer();
        const track = await resolveTrackForQueue(song, false);
        if (sessionId !== queueLoadSessionId) return;
        if (!track) throw new Error('No se pudo preparar la canción.');
        const lastPosition = Number.isFinite(song.duration) ? Math.max(0, song.duration - 0.25) : 0;
        const position = Number.isFinite(startPositionSeconds)
            ? Math.max(0, Math.min(startPositionSeconds, lastPosition)) : 0;
        cancelPendingScrobble();
        // reset() introduce una espera nativa de 300 ms. Una cola de una pista
        // permite cambiar rápido y evita que suenen portadas aún no comidas.
        await TrackPlayer.pause();
        if (sessionId !== queueLoadSessionId) return;
        set(state => ({ player: {
            ...state.player, currentSong: song, queue: [song], originalQueue: [song],
            currentIndex: 0, position: position * 1000, duration: song.duration * 1000,
            isPlaying: false, shuffleMode: false, shuffleOrder: [], shufflePointer: 0,
            repeatMode: 'none', lastError: null,
        } }));
        await TrackPlayer.setQueue([track]);
        if (sessionId !== queueLoadSessionId) return;
        await TrackPlayer.setRepeatMode(RepeatMode.Off);
        await TrackPlayer.skip(0, position);
        if (sessionId !== queueLoadSessionId) return;
        await TrackPlayer.play();
        get().cancelBackgroundStop();
        get().pushPlaybackHistory(song).catch(console.warn);
        get().persistPlaybackSession().catch(console.warn);
        scheduleScrobble(song);
    },

    playSong: async (song: Song, queue?: Song[]) => {
        await radioPlayback.endForManualAction(false);
        // Increment session ID to cancel any previous background loading
        const sessionId = ++queueLoadSessionId;
        // La precarga de la cola anterior que aún no empezó ya no interesa.
        CacheManager.cancelQueuedAutoDownloads();

        if (queue) {
            await TrackPlayer.reset();

            const songIndex = queue.findIndex((s) => s.id === song.id);
            const requestedIndex = songIndex >= 0 ? songIndex : 0;
            // Keep the native and JS queues in the same (rotated) order from the
            // beginning. This lets us append progressively without resetting the
            // active track later just to restore the original array indexes.
            const playbackQueue = [
                ...queue.slice(requestedIndex),
                ...queue.slice(0, requestedIndex),
            ];
            const startIndex = 0;

            // The visible queue starts at the selected song, matching TrackPlayer.
            // originalQueue retains the library order for shuffle restoration.
            set((state) => ({
                player: {
                    ...state.player,
                    queue: playbackQueue,
                    originalQueue: queue,
                    currentIndex: startIndex,
                    currentSong: song,
                    position: 0,
                    duration: song.duration * 1000,
                    shuffleMode: false,
                },
            }));
            get().persistPlaybackSession().catch(console.warn);

            // ── Progressive loading strategy ──
            // Slice the initial batch starting from the selected song
            const initialEnd = Math.min(INITIAL_BATCH_SIZE, playbackQueue.length);
            const initialBatch = playbackQueue.slice(0, initialEnd);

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
            if (queueLoadSessionId !== sessionId) return;
            // The song is at index 0 of the native queue since we sliced from startIndex
            await TrackPlayer.skip(0);
            await TrackPlayer.play();
            get().cancelBackgroundStop();

            // Start prefetching next songs in parallel with playback.
            prefetchUpcomingQueueSongs(playbackQueue, startIndex, sessionId)
                .catch((err) => console.warn('[QueuePrefetch] failed:', err));

            scheduleScrobble(song);

            // ── Background loading of remaining songs ──
            const remaining = playbackQueue.slice(initialEnd);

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
                        // No reset/rebuild here: it interrupted the active song as soon
                        // as URI resolution finished (typically after 8–10 seconds).
                        console.log(`[ProgressiveLoad] Complete without playback interruption. Total songs: ${playbackQueue.length}`);
                    }
                })();
            }

            // ── Pre-fetch n+1 ──
            if (!isTelevision && initialBatch.length > 1) {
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
                    position: 0,
                    duration: song.duration * 1000,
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
            if (!isTelevision && nextIdx < currentQueue.length) {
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
        const { player } = get();
        if (player.radioPrivate && type === 'song' && player.currentSong?.id === id) return;
        const { appMode } = useConfigStore.getState();

        // Optimistic UI update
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

    prepareForTVAccountSwitch: async () => {
        const mode = subsonicApi.appMode;
        switchingTVAccount = true;
        queueLoadSessionId++;
        get().cancelBackgroundStop();
        CacheManager.cancelAllDownloads();
        if (pendingScrobbleTimeout) clearTimeout(pendingScrobbleTimeout);
        pendingScrobbleTimeout = null;
        try {
            if (!get().isTrackPlayerReady) await get().initTrackPlayer();
            if (!get().isTrackPlayerReady) throw new Error('No se pudo guardar la reproducción anterior.');
            if (!(await TrackPlayer.getQueue()).length) return;

            await TrackPlayer.pause();
            const progress = await TrackPlayer.getProgress().catch(() => null);
            const player = get().player;
            const position = progress ? progress.position * 1000 : player.position;
            if (radioPlayback.active) await radioPlayback.savePosition(position);
            else {
                const snapshot = buildPlaybackSessionSnapshot({ ...player, position });
                if (mode && snapshot) await writePlaybackSessionToStorage(snapshot);
            }
            await TrackPlayer.reset();
        } finally {
            if (persistSessionTimeout) clearTimeout(persistSessionTimeout);
            if (positionCheckpointTimeout) clearTimeout(positionCheckpointTimeout);
            persistSessionTimeout = null;
            positionCheckpointTimeout = null;
        }
    },

    cancelTVAccountSwitch: () => { switchingTVAccount = false; },

    resetForModeSwitch: async () => {
        const radioSessionId = radioPlayback.sessionId;
        if (radioSessionId) await radioPlayback.abandon(radioSessionId).catch(console.warn);
        // Cancel in-flight queue work and idle timers before hard reset.
        queueLoadSessionId += 1;
        CacheManager.cancelQueuedAutoDownloads();
        get().cancelBackgroundStop();
        if (pendingScrobbleTimeout) {
            clearTimeout(pendingScrobbleTimeout);
            pendingScrobbleTimeout = null;
        }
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

async function restoreManualPlayback(session: PlaybackSession | null, resume: boolean, isCurrent: () => boolean) {
    queueLoadSessionId++;
    cancelPendingScrobble();
    const player = usePlayerStore.getState().player;
    const queue = session?.queue ?? [];
    const originalQueue = session?.originalQueue ?? [];
    const currentIndex = session?.currentIndex ?? -1;
    const currentSong = session?.currentSong ?? null;
    const shuffleMode = session?.shuffleMode ?? false;
    const shuffleOrder = session?.shuffleOrder ?? [];
    const shufflePointer = session?.shufflePointer ?? 0;
    const repeatMode = session?.repeatMode ?? 'none';
    const position = session?.position ?? 0;

    // Keep the complete logical playlist. Only the native shuffle window is loaded.
    const nativeSongs = shuffleMode && shuffleOrder.length
        ? shuffleOrder.slice(Math.max(0, shufflePointer - 5), shufflePointer + 21)
            .map(id => queue.find(song => song.id === id)).filter((song): song is Song => !!song)
        : queue;
    const nativeCurrent = shuffleMode && shuffleOrder.length ? nativeSongs.findIndex(song => song.id === currentSong?.id) : currentIndex;
    const resolved = await Promise.all(nativeSongs.map(song => resolveTrackForQueue(song, false)));
    const tracks = resolved.filter(isValidTrack);
    const nativeIndex = resolved[nativeCurrent] ? resolved.slice(0, nativeCurrent).filter(isValidTrack).length : -1;
    const canResume = Boolean(resume && session?.wasPlaying && nativeIndex >= 0);

    if (!isCurrent()) return;
    await TrackPlayer.pause();
    await TrackPlayer.setQueue(tracks);
    await TrackPlayer.setRepeatMode(queueRepeatMode(repeatMode));
    if (nativeIndex >= 0) await TrackPlayer.skip(nativeIndex, position / 1000);

    usePlayerStore.setState({
        lastPlaybackSession: currentSong ? session : null,
        player: {
            ...player, queue, originalQueue, currentIndex, currentSong, position,
            duration: session?.duration ?? 0, shuffleMode, shuffleOrder, shufflePointer,
            repeatMode, isPlaying: false, radioPrivate: false, radioTrack: false,
            lastError: currentSong && nativeIndex < 0 ? 'No se pudo preparar la canción guardada.' : null,
        },
    });
    if (currentSong) useAudioFxStore.getState().applyNormalization(currentSong);
    await writePlaybackSessionToStorage(currentSong ? session : null);
    if (canResume && isCurrent()) await TrackPlayer.play();
}

async function resolveLocalRadioTrack(song: Song, uri: string) {
    if (!/^(file|content):\/\//.test(uri)) return null;
    try {
        const { getInfoAsync } = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
        const { bridge } = require('../features/mashup/native') as typeof import('../features/mashup/native');
        const readable = await (uri.startsWith('content://') && bridge?.readableAudio
            ? bridge.readableAudio(uri)
            : getInfoAsync(uri).then(info => info.exists && !info.isDirectory));
        if (!readable) return null;
        const staged = await offlineStems?.resolve(uri).catch(() => null);
        return buildTrack(song, Platform.OS === 'ios' ? await preparedIOSAudio(staged ?? uri) : staged ?? uri, false);
    } catch {
        return null;
    }
}

function radioPlaybackStorage() {
    return require('../services/documentStorage') as typeof import('../services/documentStorage');
}

const radioPlayback: RadioPlayback<PlaybackSession> = new RadioPlayback({
    native: TrackPlayer,
    async initialize() {
        const store = usePlayerStore.getState();
        if (!store.isTrackPlayerReady) await store.initTrackPlayer();
        if (!usePlayerStore.getState().isTrackPlayerReady) {
            throw new Error('No se pudo inicializar la reproducción de Radio.');
        }
    },
    scope: () => (require('../features/mashup/catalog') as typeof import('../features/mashup/catalog')).catalogScope(),
    async capture() {
        const store = usePlayerStore.getState();
        store.cancelBackgroundStop();
        queueLoadSessionId++;
        cancelPendingScrobble();
        CacheManager.cancelQueuedAutoDownloads();
        await store.ensureNativeQueueSynced();
        const [track, index, progress, playback] = await Promise.all([
            TrackPlayer.getActiveTrack(), TrackPlayer.getActiveTrackIndex(),
            TrackPlayer.getProgress(), TrackPlayer.getPlaybackState(),
        ]);
        if (track?.alarmSessionId) throw new Error('La alarma tiene el control del reproductor.');
        if (isTelevision && !isTVStreamUrl(track?.url)) throw new Error('Elige una canción del servidor para iniciar Radio.');
        const player = usePlayerStore.getState().player;
        const queue = player.queue.length || !track ? player.queue : [track.listeningSong ?? mapNativeTrackToSong(track)];
        const queueIndex = track && index !== undefined && queue[index]?.id === track.id
            ? index : queue.findIndex(song => song.id === track?.id);
        const currentIndex = track && queueIndex >= 0 ? queueIndex : player.currentIndex;
        const playing = playback.state === State.Playing || player.isPlaying;
        const previous = buildPlaybackSessionSnapshot({
            ...player, queue, currentIndex, currentSong: queue[currentIndex] ?? player.currentSong,
            originalQueue: player.originalQueue.length ? player.originalQueue : queue,
            position: track ? progress.position * 1000 : player.position,
            duration: track && progress.duration ? progress.duration * 1000 : player.duration,
            isPlaying: playing,
        }, true);
        return { previous, playing };
    },
    restore: restoreManualPlayback,
    isolateManual: () => writePlaybackSessionToStorage(null),
    async discard() {
        queueLoadSessionId++;
        cancelPendingScrobble();
        await TrackPlayer.pause().catch(() => {});
        await TrackPlayer.reset().catch(() => {});
        usePlayerStore.setState(state => ({
            lastPlaybackSession: null,
            player: {
                ...state.player, queue: [], originalQueue: [], currentSong: null,
                currentIndex: -1, position: 0, duration: 0, isPlaying: false,
                shuffleMode: false, shuffleOrder: [], shufflePointer: 0, repeatMode: 'none',
                radioPrivate: false, radioTrack: false,
            },
        }));
        await writePlaybackSessionToStorage(null);
    },
    repeatOff: () => TrackPlayer.setRepeatMode(RepeatMode.Off),
    resolve: (song, localUri) => {
        if (isTelevision) {
            return localUri || song.id.startsWith('local-') ? Promise.resolve(null) : resolveTrackForQueue(song, false);
        }
        if (localUri) return resolveLocalRadioTrack(song, localUri);
        if (useNetworkStore.getState().isOffline) {
            const path = song.id.startsWith('local-') ? song.path : CacheManager.getLocalUri(song.id, song.suffix);
            const uri = path?.startsWith('/') ? `file://${path}` : path;
            return uri ? resolveLocalRadioTrack(song, uri) : Promise.resolve(null);
        }
        return resolveTrackForQueue(song, false);
    },
    read: () => AsyncStorage.getItem(RADIO_PLAYBACK_KEY),
    write: raw => raw === null ? AsyncStorage.removeItem(RADIO_PLAYBACK_KEY)
        : AsyncStorage.setItem(RADIO_PLAYBACK_KEY, raw),
    readManual: () => radioPlaybackStorage().readDocument(RADIO_MANUAL_SNAPSHOT_KEY),
    writeManual: raw => raw === null ? radioPlaybackStorage().removeDocument(RADIO_MANUAL_SNAPSHOT_KEY)
        : radioPlaybackStorage().writeDocument(RADIO_MANUAL_SNAPSHOT_KEY, raw),
    show: radio => usePlayerStore.setState(state => {
        const { player } = state;
        if (!radio) return { player: { ...player, radioPrivate: false, radioTrack: false } };
        return {
            player: {
                ...player, queue: radio.previous?.queue ?? [], originalQueue: radio.previous?.originalQueue ?? [],
                currentSong: radio.current, currentIndex: radio.previous?.currentIndex ?? -1,
                position: radio.position, duration: (radio.current?.duration ?? 0) * 1000,
                radioPrivate: true, radioTrack: radio.recommendation,
                repeatMode: 'none', shuffleMode: false, shuffleOrder: [], shufflePointer: 0,
            },
        };
    }),
});

export function endRadioForAlarm(): Promise<void> {
    return radioPlayback.endForManualAction(false);
}

function afterRadio(action: () => void): boolean {
    if (!radioPlayback.active) return false;
    void radioPlayback.endForManualAction().then(action).catch(error => {
        console.warn('[Radio] No se pudo recuperar la cola manual:', error);
        notifyError('No se pudo recuperar la cola anterior.');
    });
    return true;
}

subscribeRadioPlaybackPrivacy(() => {
    const radioPrivate = isPrivateRadioPlayback();
    const { player } = usePlayerStore.getState();
    if (player.radioPrivate !== radioPrivate) {
        usePlayerStore.setState({ player: { ...player, radioPrivate } });
    }
});

// Re-apply the effective output volume whenever the normalization factor changes
// (track change or a settings tweak). One-directional: audioFxStore never imports
// this store; it only fires the registered callback.
registerNormalizationListener(() => usePlayerStore.getState().applyEffectiveVolume());

const loadCurrentLyrics = () => {
    if (!hasLyricWidgetConsumer()) return;
    void useLyricsStore.getState().loadSong(usePlayerStore.getState().player.currentSong, !useNetworkStore.getState().isOffline);
};
usePlayerStore.subscribe((state, previous) => {
    if (state.player.currentSong !== previous.player.currentSong) loadCurrentLyrics();
});
useNetworkStore.subscribe((state, previous) => {
    if (state.isOffline !== previous.isOffline) loadCurrentLyrics();
});

if (Platform.OS === 'android') {
    const syncWidget = () => {
        if (!hasWidgetConsumers()) return;
        const player = usePlayerStore.getState().player;
        const lyrics = useLyricsStore.getState();
        const matches = !!player.currentSong && lyrics.songKey === LyricsService.songKey(player.currentSong);
        syncWidgetLyrics(matches ? lyrics.response : null, player.position,
            !!player.currentSong && (!matches || lyrics.isLoading), matches ? lyrics.error : null);
        syncWidgetPlayback(player, useThemeStore.getState().currentTheme.colors.primary, useWidgetStore.getState().widgetStyle);
    };
    observeWidgetConsumers(() => { resetWidgetLyrics(); loadCurrentLyrics(); syncWidget(); });
    usePlayerStore.subscribe(syncWidget);
    useThemeStore.subscribe(syncWidget);
    useWidgetStore.subscribe(syncWidget);
    useLyricsStore.subscribe(syncWidget);
    DeviceEventEmitter.addListener('WidgetControl', async (action: string) => {
        const store = usePlayerStore.getState();
        try {
            switch (action) {
                case 'ACTION_WIDGET_PLAY_PAUSE': await store.togglePlay(); break;
                case 'ACTION_WIDGET_NEXT': await store.playNext(); break;
                case 'ACTION_WIDGET_PREV': await store.playPrevious(); break;
                case 'ACTION_WIDGET_REPEAT':
                    await store.setRepeatMode(store.player.repeatMode === 'none' ? 'all' : store.player.repeatMode === 'all' ? 'one' : 'none');
                    break;
                case 'ACTION_WIDGET_SHUFFLE': await store.toggleShuffle(); break;
            }
        } catch (error) {
            console.warn('[Widget] No se pudo aplicar el control:', error);
        }
    });
}

export default usePlayerStore;
