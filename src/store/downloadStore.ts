import { onIOSPlaylistStemDownload } from '../features/automix/stemsNative';
import { autoMix, offlineStems, onPreparationResume, onStemTransferPaused } from '../features/automix/native';
import { create } from 'zustand/react';
import { accountStorage as AsyncStorage, tvAccountKey } from '../services/tvAccountStorage';
import { CacheManager, type CacheStorageStats } from '../services/CacheManager';
import { readDocument, removeDocument, writeDocument } from '../services/documentStorage';
import { subsonicApi } from '../api/subsonic';
import { qualityLabel, type DownloadQuality, type OpusDownloadQuality } from '../services/downloadQuality';
import type { Playlist, Song } from '../types';
import { useNetworkStore } from './networkStore';
import { useConfigStore } from './configStore';
import { LyricsService } from '../services/LyricsService';
import { isTelevision } from '../services/television';
import {
    hideDownloadNotification,
    onDownloadNotificationCancel,
    onDownloadNotificationInterrupted,
    showDownloadNotification,
} from '../services/downloadNotifications';

const DOWNLOADS_KEY = '@downloaded_songs';
const PLAYLISTS_KEY = '@downloaded_playlists';
const PENDING_KEY = '@download_pending';
const PENDING_SONG_KEY = '@download_pending_song';
const AUTH_USER_KEY = 'auth_user';
const LYRICS_CACHE_PREFIX = '@lyrics_cache:';
const MAX_COVER_ART_BACKFILL_AT_STARTUP = 40;
const MAX_FAILURES = 25;

/** Los registros se guardan agrupados: una playlist de 500 canciones no son 500 escrituras. */
const SAVE_DELAY_MS = 1500;
/** Refresco de la interfaz y de la notificación con el avance por bytes. */
const PROGRESS_INTERVAL_MS = 500;
const NOTIFICATION_INTERVAL_MS = 1000;
/** Margen tras el arranque antes de retomar lo que quedó pendiente. */
const RESUME_DELAY_MS = 4000;

export interface DownloadedSong {
    song: Song;
    downloadedAt: number; // timestamp
    fileSize: number; // bytes
    quality?: DownloadQuality;
    format?: string;
    /**
     * Cómo llegó: pedida suelta o como parte de una playlist. Al quitar una
     * playlist solo se libera el audio que entró con ella. Los registros
     * anteriores no lo tienen y se tratan como pedidos sueltos.
     */
    via?: 'song' | 'playlist';
}

interface DownloadProgress {
    songId: string;
    songTitle: string;
    bytesWritten?: number;
    /** Ausente o 0 cuando el servidor no anuncia el tamaño. */
    bytesTotal?: number;
}

interface PlaylistDownloadProgress {
    playlistId: string;
    playlistName: string;
    total: number;
    completed: number;
    currentSongTitle: string;
    bytesWritten?: number;
    bytesTotal?: number;
    /** Playlists esperando turno detrás de esta. */
    queued?: number;
}

interface PlaylistConversionProgress {
    playlistId: string;
    playlistName: string;
    quality: OpusDownloadQuality;
    total: number;
    completed: number;
    currentSongTitle: string;
}

interface PlaylistConversionResult {
    converted: number;
    skipped: number;
    failed: string[];
}

export interface DownloadedPlaylist {
    playlist: Playlist;
    songs: Song[];
    downloadedAt: number;
    quality?: DownloadQuality;
}

export interface DownloadFailure {
    id: string;
    type: 'song' | 'playlist';
    title: string;
    reason: string;
    song?: Song;
    playlist?: Playlist;
    songs?: Song[];
    createdAt: number;
    quality?: DownloadQuality;
    replace?: boolean;
}

/** Por qué una descarga de playlist quedó en pausa. */
export type DownloadPauseReason = 'wifi' | 'offline' | 'mobile';

export interface DownloadStorageBreakdown extends CacheStorageStats {
    /** Letras guardadas para leer sin conexión. */
    lyricsCount: number;
}

interface DownloadStore {
    // State
    downloadedSongs: Record<string, DownloadedSong>;
    downloadedPlaylists: Record<string, DownloadedPlaylist>;
    offlineLyricsSongIds: Record<string, true>;
    failures: DownloadFailure[];
    currentDownload: DownloadProgress | null;
    playlistDownloadProgress: PlaylistDownloadProgress | null;
    playlistConversionProgress: PlaylistConversionProgress | null;
    /** Playlists cuya descarga no terminó (app cerrada, sin red, esperando Wi-Fi). */
    pendingPlaylistIds: string[];
    pausedReason: DownloadPauseReason | null;

    // Actions
    loadDownloads: () => Promise<void>;
    downloadSong: (song: Song, quality?: DownloadQuality, options?: { replace?: boolean }) => Promise<void>;
    convertSong: (id: string, quality: DownloadQuality) => Promise<void>;
    convertPlaylist: (playlist: Pick<Playlist, 'id' | 'name'>, songs: Song[], quality: OpusDownloadQuality) => Promise<PlaylistConversionResult | null>;
    downloadPlaylist: (playlist: Playlist, songs: Song[], options?: { auto?: boolean; quality?: DownloadQuality }) => Promise<void>;
    removeDownload: (songId: string) => Promise<void>;
    removePlaylistDownload: (playlistId: string, options?: { removeSongs?: boolean }) => Promise<void>;
    removeAllDownloads: () => Promise<void>;
    isDownloaded: (songId: string) => boolean;
    hasOfflineLyrics: (songId: string) => boolean;
    markOfflineLyrics: (songId: string, available: boolean) => void;
    getDownloadedCountForPlaylist: (playlistId: string, songs?: Song[]) => number;
    isPlaylistFullyDownloaded: (playlistId: string, songs?: Song[]) => boolean;
    isPlaylistPartiallyDownloaded: (playlistId: string, songs?: Song[]) => boolean;
    validateDownload: (songId: string) => boolean;
    getTotalSize: () => number;
    cancelPlaylistDownload: () => void;
    retryFailure: (failureId: string) => Promise<void>;
    clearFailure: (failureId: string) => void;
    clearFailures: () => void;
    /** Si esta playlist está en caché offline, vuelve a pedirla al servidor y actualiza AsyncStorage. */
    refreshCachedPlaylistIfAny: (playlistId: string) => Promise<void>;
    /** Re-sincroniza playlists marcadas para descarga (solo Wi-Fi/estable) y baja canciones faltantes. */
    syncAutoDownloadPlaylists: () => Promise<void>;
    /** Retoma las descargas pendientes. `manual` = lo pide el usuario, vale también con datos móviles. */
    resumePendingDownloads: (options?: { manual?: boolean }) => Promise<void>;
    /** Cuánto ocupa cada cosa en el teléfono. */
    getStorageBreakdown: () => Promise<DownloadStorageBreakdown>;
    /** Borra lo guardado al reproducir; las descargas no se tocan. Devuelve los bytes liberados. */
    clearAutoCache: () => Promise<number>;
    clearCoverArtCache: () => Promise<void>;
    clearOfflineLyrics: () => Promise<void>;
}

interface StorageScope {
    downloadsKey: string;
    playlistsKey: string;
    pendingKey: string;
}

interface PlaylistJob {
    playlistId: string;
    cancelled: boolean;
    interrupted?: boolean;
    /** Sincronización automática: no usa datos móviles ni conexiones malas. */
    auto: boolean;
    quality?: DownloadQuality;
    currentSongId: string | null;
    promise: Promise<void>;
}

/** Las playlists se descargan de una en una; el resto espera turno. */
let playlistChain: Promise<void> = Promise.resolve();
const playlistJobs = new Map<string, PlaylistJob>();
let activePlaylistJob: PlaylistJob | null = null;

interface PendingSong {
    song: Song;
    quality?: DownloadQuality;
    replaceAt?: number;
}

interface SingleDownloadJob {
    songId: string;
    title: string;
    interrupted: boolean;
    visible?: boolean;
    promise: Promise<boolean>;
}

const singleDownloads = new Map<string, SingleDownloadJob>();
let displayedSingleDownload: SingleDownloadJob | undefined;

function pendingSongPrefix(scope: StorageScope) {
    return `${PENDING_SONG_KEY}:${encodeURIComponent(scope.downloadsKey)}:`;
}

async function pendingSongKeys(scope: StorageScope) {
    const prefix = pendingSongPrefix(scope);
    return (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
}

/** Cuenta cuyos registros están cargados; todo lo que se guarda va a sus claves. */
let currentScope: StorageScope | null = null;
/** Carga en curso, para que dos llamadas simultáneas compartan una sola lectura. */
let loadingDownloads: { key: string; promise: Promise<void> } | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
const removingDownloads = new Map<string, Promise<void>>();
let clearingDownloads = 0;
let clearDownloadsGeneration = 0;

/**
 * Refleja el estado de descarga en la notificación del sistema.
 *
 * Se llama después de cada cambio de `currentDownload`/`playlistDownloadProgress`
 * en lugar de mostrar/ocultar desde cada sitio: así una descarga suelta que
 * termina no borra la notificación de una playlist que sigue en curso.
 * La descarga de playlist manda porque tiene progreso real que enseñar.
 */
let downloadNotificationVisible = false;
let lastProgressNotificationAt = 0;

const formatMegabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function describeBytes(written?: number, total?: number): string {
    if (!written || written <= 0) return '';
    if (total && total > 0) return ` · ${Math.min(100, Math.round((written / total) * 100))} %`;
    return ` · ${formatMegabytes(written)}`;
}

function syncDownloadNotification(summary?: string | null, options: { progressOnly?: boolean } = {}): void {
    const { currentDownload, playlistDownloadProgress, playlistConversionProgress } = useDownloadStore.getState();

    if (options.progressOnly) {
        // El avance por bytes llega varias veces por segundo; la notificación no.
        const now = Date.now();
        if (now - lastProgressNotificationAt < NOTIFICATION_INTERVAL_MS) return;
        lastProgressNotificationAt = now;
    }

    if (playlistDownloadProgress) {
        showDownloadNotification({
            title: `Descargando ${playlistDownloadProgress.playlistName}`,
            text: `${playlistDownloadProgress.currentSongTitle}${describeBytes(playlistDownloadProgress.bytesWritten, playlistDownloadProgress.bytesTotal)}`,
            total: playlistDownloadProgress.total,
            completed: playlistDownloadProgress.completed,
            cancelable: true,
        });
        downloadNotificationVisible = true;
        return;
    }

    if (currentDownload) {
        const { bytesWritten, bytesTotal } = currentDownload;
        const knownTotal = Boolean(bytesWritten && bytesTotal && bytesTotal > 0);
        showDownloadNotification({
            title: 'Descargando canción',
            text: knownTotal
                ? `${currentDownload.songTitle} · ${formatMegabytes(bytesWritten!)} de ${formatMegabytes(bytesTotal!)}`
                : `${currentDownload.songTitle}${describeBytes(bytesWritten)}`,
            // Sin tamaño anunciado no hay porcentaje honesto que mostrar.
            indeterminate: !knownTotal,
            total: knownTotal ? 100 : undefined,
            completed: knownTotal ? Math.min(100, Math.round((bytesWritten! / bytesTotal!) * 100)) : undefined,
        });
        downloadNotificationVisible = true;
        return;
    }

    if (playlistConversionProgress) {
        const { playlistName, quality, total, completed, currentSongTitle } = playlistConversionProgress;
        showDownloadNotification({
            title: `Convirtiendo ${playlistName} a ${qualityLabel(quality)}`,
            text: currentSongTitle || 'Guardando cambios',
            total,
            completed,
        });
        downloadNotificationVisible = true;
        return;
    }

    if (downloadNotificationVisible) {
        hideDownloadNotification(summary ?? null);
        downloadNotificationVisible = false;
    }
}

function createFailure(input: Omit<DownloadFailure, 'id' | 'createdAt'>): DownloadFailure {
    return {
        ...input,
        id: `${input.type}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt: Date.now(),
    };
}

function addFailure(input: Omit<DownloadFailure, 'id' | 'createdAt'>): void {
    useDownloadStore.setState((state) => ({
        failures: [createFailure(input), ...state.failures].slice(0, MAX_FAILURES),
    }));
}

async function getScopedStorageKeys(): Promise<StorageScope> {
    let scope = 'guest';
    try {
        const raw = await AsyncStorage.getItem(AUTH_USER_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as { email?: string };
            scope = String(parsed?.email || 'guest').trim().toLowerCase() || 'guest';
        }
    } catch {
        scope = 'guest';
    }
    return {
        downloadsKey: `${DOWNLOADS_KEY}:${scope}`,
        playlistsKey: `${PLAYLISTS_KEY}:${scope}`,
        pendingKey: `${PENDING_KEY}:${scope}`,
    };
}

async function activeScope(): Promise<StorageScope> {
    return currentScope ?? getScopedStorageKeys();
}

/**
 * Lee un registro. Los de versiones anteriores estaban en AsyncStorage como un
 * único valor: se pasan a documento la primera vez y se retira la clave vieja
 * solo cuando el documento ya está escrito.
 */
async function readRecords<T>(key: string): Promise<Record<string, T>> {
    try {
        const document = await readDocument(key);
        if (document) return JSON.parse(document) as Record<string, T>;
    } catch (error) {
        console.warn(`[Downloads] No se pudo leer el documento ${key}:`, error);
    }

    const legacy = await AsyncStorage.getItem(key);
    if (!legacy) return {};
    const parsed = JSON.parse(legacy) as Record<string, T>;
    try {
        await writeDocument(key, legacy);
        await AsyncStorage.removeItem(key);
    } catch (error) {
        console.warn(`[Downloads] No se pudo migrar ${key}; se conserva en AsyncStorage:`, error);
    }
    return parsed;
}

/** Escritor agrupado y en serie: nunca hay dos escrituras del mismo documento a la vez. */
function createSaver(read: () => Promise<{ key: string; value: unknown }>) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    let writing: Promise<void> | null = null;

    const flush = async (): Promise<void> => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        while (writing) await writing.catch(() => { });
        if (!dirty) return;
        dirty = false;
        writing = (async () => {
            const { key, value } = await read();
            await writeDocument(key, JSON.stringify(value));
        })()
            .catch((error) => {
                dirty = true; // se reintenta en el siguiente guardado
                throw error;
            })
            .finally(() => {
                writing = null;
            });
        await writing;
    };

    const schedule = () => {
        dirty = true;
        if (timer) return;
        timer = setTimeout(() => {
            timer = null;
            flush().catch((error) => console.error('[Downloads] No se pudo guardar el registro:', error));
        }, SAVE_DELAY_MS);
        (timer as any)?.unref?.();
    };

    return { schedule, flush };
}

const songsSaver = createSaver(async () => ({
    key: (await activeScope()).downloadsKey,
    value: useDownloadStore.getState().downloadedSongs,
}));

const playlistsSaver = createSaver(async () => ({
    key: (await activeScope()).playlistsKey,
    value: useDownloadStore.getState().downloadedPlaylists,
}));

async function flushPendingWrites(): Promise<void> {
    await Promise.all([songsSaver.flush(), playlistsSaver.flush()]);
}

function conversionScopeIsCurrent(scope: StorageScope, generation: number): boolean {
    return currentScope === scope && (!loadingDownloads || loadingDownloads.key === scope.downloadsKey)
        && !clearingDownloads && generation === clearDownloadsGeneration;
}

async function convertDownloadedSong(id: string, quality: DownloadQuality, scopeIsCurrent: () => boolean, smallerOnly = false): Promise<boolean> {
    const { getState: get, setState: set } = useDownloadStore;
    const record = get().downloadedSongs[id];
    if (!record || removingDownloads.has(id) || !scopeIsCurrent() || !CacheManager.validateDownload(id, record.song.suffix)) {
        if (smallerOnly) return false;
        throw new Error('La descarga ya no está disponible.');
    }
    if (quality === 'flac' ? record.format === 'flac' : record.quality === quality) return false;
    if (smallerOnly && record.quality === 'opus128') return false;

    const current = () => {
        const latest = get().downloadedSongs[id];
        return scopeIsCurrent() && !removingDownloads.has(id) && latest?.song === record.song
            && latest.downloadedAt === record.downloadedAt && latest.fileSize === record.fileSize
            && latest.quality === record.quality && latest.format === record.format;
    };
    const fileSize = await CacheManager.convertDownload(record.song, quality, current, { smallerOnly });
    if (!fileSize || !current()) return false;

    const updated = { ...get().downloadedSongs[id], fileSize, quality, format: quality === 'flac' ? 'flac' : 'opus' };
    set(state => ({ downloadedSongs: { ...state.downloadedSongs, [id]: updated } }));
    songsSaver.schedule();
    if (!smallerOnly) await songsSaver.flush();
    if (scopeIsCurrent() && !removingDownloads.has(id) && get().downloadedSongs[id] === updated) {
        const uri = CacheManager.getLocalUri(id, record.song.suffix);
        if (uri) offlineStems?.onAutoMixDownload?.(uri, id, record.song.title).catch(() => {});
    }
    return true;
}

async function setPlaylistPending(playlistId: string, pending: boolean): Promise<void> {
    const current = useDownloadStore.getState().pendingPlaylistIds;
    const has = current.includes(playlistId);
    if (has === pending) return;
    const next = pending ? [...current, playlistId] : current.filter((id) => id !== playlistId);
    useDownloadStore.setState({ pendingPlaylistIds: next });
    try {
        const { pendingKey } = await activeScope();
        if (next.length > 0) await AsyncStorage.setItem(pendingKey, JSON.stringify(next));
        else await AsyncStorage.removeItem(pendingKey);
    } catch (error) {
        console.warn('[Downloads] No se pudo guardar la lista de pendientes:', error);
    }
}

/**
 * ¿Hay algo que impida descargar ahora?
 *
 * No se bloquea por «sin internet» de antemano: un servidor en la red local
 * funciona aunque el teléfono no tenga salida a internet. Eso se decide
 * después, si la descarga falla.
 */
function downloadBlockReason(auto: boolean): DownloadPauseReason | null {
    const net = useNetworkStore.getState();
    if (useConfigStore.getState().downloadWifiOnly && !net.isWifi) return 'wifi';
    if (auto) {
        if (net.isOffline) return 'offline';
        if (net.isCellular || net.isConnectionExpensive || net.isPoorConnection) return 'mobile';
    }
    return null;
}

const PAUSE_TEXT: Record<DownloadPauseReason, string> = {
    wifi: 'esperando Wi-Fi',
    offline: 'sin conexión',
    mobile: 'esperando una red sin límite de datos',
};

interface AudioResult {
    size: number;
    reason: string | null;
    /** El servidor solo ofrece streaming por manifiesto: no hay archivo que guardar. */
    unsupported?: boolean;
}

async function fetchSongAudio(song: Song, quality?: DownloadQuality, isInterrupted?: () => boolean): Promise<AudioResult> {
    let remoteUrl = '';
    try {
        remoteUrl = quality ? subsonicApi.getStreamUrl(song.id, { original: true }) : subsonicApi.getStreamUrl(song.id);
    } catch {
        remoteUrl = '';
    }
    if (!remoteUrl) {
        console.error(`[Downloads] Could not resolve stream URL for: ${song.title}`);
        return { size: 0, reason: 'No se pudo resolver una URL de descarga valida.' };
    }
    if (!CacheManager.isOfflineDownloadSupportedUrl(remoteUrl)) {
        console.warn(`[Downloads] Skipping unsupported offline stream (manifest): ${song.title}`);
        return {
            size: 0,
            reason: 'El proveedor entrego un manifiesto de streaming y no una descarga offline.',
            unsupported: true,
        };
    }
    const size = await CacheManager.downloadSong(song, remoteUrl, { priority: 'user', quality, isInterrupted });
    if (size > 0) return { size, reason: null };
    return {
        size: 0,
        reason: CacheManager.getLastDownloadError(song.id) || 'La descarga fallo o devolvio un archivo invalido.',
    };
}

function registerDownloadedSong(song: Song, fileSize: number, via: 'song' | 'playlist', quality?: DownloadQuality): void {
    const previous = useDownloadStore.getState().downloadedSongs[song.id];
    const record: DownloadedSong = {
        song,
        downloadedAt: Date.now(),
        fileSize,
        ...(quality ? { quality } : {}),
        ...CacheManager.getEncodedAudio?.(song),
        // Una canción pedida suelta lo sigue siendo aunque luego llegue una playlist que la incluye.
        via: previous?.via === 'song' ? 'song' : via,
    };
    useDownloadStore.setState((state) => ({
        downloadedSongs: { ...state.downloadedSongs, [song.id]: record },
    }));
    songsSaver.schedule();
    const uri = CacheManager.getLocalUri(song.id, song.suffix);
    if (uri) offlineStems?.onAutoMixDownload?.(uri, song.id, song.title).catch(() => { });

    // Cache cover art for offline use
    if (song.coverArt) {
        const coverUrl = subsonicApi.getCoverArtUrl(song.coverArt, 600);
        if (coverUrl) {
            CacheManager.downloadCoverArt(song.coverArt, coverUrl).catch(() => { });
        }
    }
}

/** Guarda la letra para leerla sin conexión y la marca solo si de verdad quedó guardada. */
async function ensureOfflineLyrics(song: Song, isCurrent = () => true): Promise<void> {
    if (useDownloadStore.getState().offlineLyricsSongIds[song.id]) return;
    const lyrics = await LyricsService.fetchLyricsForSong(song, {
        allowNetwork: true,
        preferCache: true,
    }).catch((error) => {
        console.warn(`[Downloads] Lyrics cache failed for "${song.title}":`, error);
        return null;
    });
    if (!lyrics) return;
    const stored = await LyricsService.hasCachedLyrics(song).catch(() => false);
    if (!stored || !isCurrent()) return;
    useDownloadStore.setState((state) => ({
        offlineLyricsSongIds: { ...state.offlineLyricsSongIds, [song.id]: true },
    }));
}

function scheduleResume(): void {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
        resumeTimer = null;
        useDownloadStore.getState().resumePendingDownloads().catch(console.warn);
    }, RESUME_DELAY_MS);
    (resumeTimer as any)?.unref?.();
}

async function runSingleDownload(
    scope: StorageScope, key: string, job: SingleDownloadJob, song: Song, quality?: DownloadQuality, replace?: boolean,
): Promise<boolean> {
    const { getState: get, setState: set } = useDownloadStore;
    const existing = get().downloadedSongs[song.id];
    const valid = existing && CacheManager.validateDownload(song.id, song.suffix);
    const sameAccount = () => !currentScope || currentScope.downloadsKey === scope.downloadsKey;
    try {
        if (valid && !replace) {
            if (existing.via !== 'song') {
                set({ downloadedSongs: { ...get().downloadedSongs, [song.id]: { ...existing, via: 'song' } } });
                songsSaver.schedule();
                await songsSaver.flush();
            }
            await AsyncStorage.removeItem(key);
            return true;
        }
        if (existing && !valid) {
            const downloads = { ...get().downloadedSongs };
            delete downloads[song.id];
            set({ downloadedSongs: downloads });
            songsSaver.schedule();
        }

        const pending: PendingSong = { song, quality, ...(replace ? { replaceAt: Date.now() } : {}) };
        await AsyncStorage.setItem(key, JSON.stringify(pending));
        if (job.interrupted || !sameAccount()) return false;
        if (downloadBlockReason(false)) {
            addFailure({
                type: 'song', title: song.title, song, quality, replace,
                reason: 'Las descargas están limitadas a Wi-Fi. Conéctate a una red Wi-Fi o cambia el ajuste en Descargas.',
            });
            return false;
        }

        job.visible = true;
        displayedSingleDownload = job;
        set({ currentDownload: { songId: song.id, songTitle: song.title } });
        syncDownloadNotification();
        CacheManager.addProtectedId(song.id);
        const result = await fetchSongAudio(song, quality, () => job.interrupted || !sameAccount());
        if (!sameAccount()) return false;
        if (result.size === 0) {
            if (!valid && !get().downloadedSongs[song.id]) CacheManager.removeProtectedId(song.id);
            if (job.interrupted || useNetworkStore.getState().isOffline) return false;
            await AsyncStorage.removeItem(key);
            addFailure({ type: 'song', title: song.title, reason: result.reason || 'La descarga falló.', song, quality, replace });
            return false;
        }

        registerDownloadedSong(song, result.size, 'song', quality);
        await songsSaver.flush();
        await AsyncStorage.removeItem(key);
        return true;
    } catch (error) {
        console.error('[Downloads] Error downloading song:', error);
        if (!sameAccount() || job.interrupted) return false;
        if (job.visible && !valid && !get().downloadedSongs[song.id]) CacheManager.removeProtectedId(song.id);
        addFailure({ type: 'song', title: song.title, reason: 'Ocurrió un error durante la descarga.', song, quality, replace });
        return false;
    }
}

function interruptSingleDownload(job: SingleDownloadJob) {
    job.interrupted = true;
    if (job.visible) CacheManager.cancelDownload(job.songId, { force: true });
}

async function removePendingSong(scope: StorageScope, songId: string) {
    const key = pendingSongPrefix(scope) + encodeURIComponent(songId);
    const job = singleDownloads.get(key);
    if (job) {
        interruptSingleDownload(job);
        await job.promise.catch(() => {});
    }
    await AsyncStorage.removeItem(key);
}

async function runPlaylistJob(job: PlaylistJob, playlist: Playlist, songs: Song[]): Promise<void> {
    const { getState: get, setState: set } = useDownloadStore;
    const shouldDownloadLyrics = useConfigStore.getState().downloadLyricsForOffline;
    let unsupportedManifestCount = 0;
    let failedDownloadCount = 0;
    let savedCount = 0;

    // Filter out already downloaded songs (but validate them first)
    const songsToDownload = songs.filter((s) => {
        if (!get().downloadedSongs[s.id]) return true;
        // Verify the existing download is still valid
        if (!CacheManager.validateDownload(s.id, s.suffix)) {
            console.warn(`[Downloads] Playlist: stale download for "${s.title}", will re-download`);
            return true;
        }
        return false;
    });

    const queuedBehind = () => Math.max(0, playlistJobs.size - 1);
    const pause = (reason: DownloadPauseReason) => {
        // Queda pendiente: se retoma sola cuando cambie la red o al reabrir la app.
        set({ playlistDownloadProgress: null, pausedReason: reason });
        syncDownloadNotification(`${playlist.name}: en pausa, ${PAUSE_TEXT[reason]} (${savedCount} de ${songsToDownload.length})`);
    };

    if (songsToDownload.length > 0) {
        set({
            pausedReason: null,
            playlistDownloadProgress: {
                playlistId: playlist.id,
                playlistName: playlist.name,
                total: songsToDownload.length,
                completed: 0,
                currentSongTitle: songsToDownload[0].title,
                queued: queuedBehind(),
            },
        });
        syncDownloadNotification();
    }

    for (let i = 0; i < songsToDownload.length; i++) {
        if (job.interrupted) {
            set({ playlistDownloadProgress: null });
            syncDownloadNotification();
            return;
        }
        if (job.cancelled) {
            set({ playlistDownloadProgress: null });
            syncDownloadNotification(
                savedCount > 0
                    ? `${playlist.name}: descarga cancelada (${savedCount} de ${songsToDownload.length})`
                    : null
            );
            await setPlaylistPending(playlist.id, false);
            return;
        }

        const blocked = downloadBlockReason(job.auto);
        if (blocked) {
            pause(blocked);
            return;
        }

        const song = songsToDownload[i];

        set({
            playlistDownloadProgress: {
                playlistId: playlist.id,
                playlistName: playlist.name,
                total: songsToDownload.length,
                completed: i,
                currentSongTitle: song.title,
                queued: queuedBehind(),
            },
        });
        syncDownloadNotification();

        try {
            // Protect BEFORE downloading so LRU never evicts this song
            CacheManager.addProtectedId(song.id);
            job.currentSongId = song.id;
            const result = await fetchSongAudio(song, job.quality);
            job.currentSongId = null;

            if (result.size === 0) {
                CacheManager.removeProtectedId(song.id); // Unprotect on failure
                if (job.interrupted || job.cancelled) continue;
                if (result.unsupported) {
                    unsupportedManifestCount++;
                    continue;
                }
                if (useNetworkStore.getState().isOffline) {
                    // No es que la canción falle: se fue la red. Se retoma después.
                    pause('offline');
                    return;
                }
                failedDownloadCount++;
                continue;
            }

            savedCount++;
            registerDownloadedSong(song, result.size, 'playlist', job.quality);

            if (shouldDownloadLyrics) await ensureOfflineLyrics(song);
        } catch (error) {
            job.currentSongId = null;
            console.error(`[Downloads] Error downloading ${song.title}:`, error);
            CacheManager.removeProtectedId(song.id); // Unprotect on failure
            failedDownloadCount++;
        }
    }

    if (job.interrupted) {
        set({ playlistDownloadProgress: null });
        syncDownloadNotification();
        return;
    }
    if (job.cancelled) {
        // Se canceló durante la última canción.
        set({ playlistDownloadProgress: null });
        syncDownloadNotification(
            savedCount > 0 ? `${playlist.name}: descarga cancelada (${savedCount} de ${songsToDownload.length})` : null
        );
        await flushPendingWrites().catch(() => { });
        await setPlaylistPending(playlist.id, false);
        return;
    }

    // Letras de canciones que ya estaban descargadas antes de activar la opción.
    if (shouldDownloadLyrics) {
        for (const song of songs) {
            if (job.interrupted || job.cancelled || downloadBlockReason(job.auto) || useNetworkStore.getState().isOffline) break;
            if (!get().downloadedSongs[song.id] || get().offlineLyricsSongIds[song.id]) continue;
            await ensureOfflineLyrics(song);
        }
    }

    await flushPendingWrites().catch(() => { });
    await setPlaylistPending(playlist.id, false);

    if (unsupportedManifestCount > 0) {
        console.warn(
            `[Downloads] Playlist "${playlist.name}": ${unsupportedManifestCount} canciones no se pudieron guardar offline porque el proveedor entrego URL de manifiesto (stream-only).`
        );
        addFailure({
            type: 'playlist',
            title: playlist.name,
            reason: `${unsupportedManifestCount} canciones no se pudieron guardar offline porque el proveedor entrego streaming solamente.`,
            playlist,
            songs,
            quality: job.quality,
        });
    }
    if (failedDownloadCount > 0) {
        console.warn(
            `[Downloads] Playlist "${playlist.name}": ${failedDownloadCount} canciones fallaron al descargar (respuesta no valida o bloqueada por origen).`
        );
        addFailure({
            type: 'playlist',
            title: playlist.name,
            reason: `${failedDownloadCount} canciones fallaron al descargar correctamente.`,
            playlist,
            songs,
            quality: job.quality,
        });
    }

    if (songsToDownload.length === 0) return;

    const skipped = unsupportedManifestCount + failedDownloadCount;
    const summary = skipped > 0
        ? `${playlist.name}: ${savedCount} de ${songsToDownload.length} canciones (${skipped} con errores)`
        : `${playlist.name}: ${savedCount} canciones listas sin conexión`;

    set({ playlistDownloadProgress: null });
    syncDownloadNotification(summary);
}

async function loadDownloadsForScope(scope: StorageScope): Promise<void> {
    const { getState: get, setState: set } = useDownloadStore;
    // Si el proceso murió con una descarga a medias, la notificación puede
    // haber sobrevivido: al arrancar no hay nada descargando todavía. Si sí
    // hay algo en curso (cambio de cuenta), la notificación es la que mantiene
    // vivo el proceso y no se toca.
    if (!get().currentDownload && !get().playlistDownloadProgress && !get().playlistConversionProgress) hideDownloadNotification();
    try {
        // Lo que quedara por guardar es de la cuenta anterior: va a sus claves.
        await flushPendingWrites().catch(() => { });
        await CacheManager.init();

        const parsed = await readRecords<DownloadedSong>(scope.downloadsKey);
        const downloadedPlaylists = await readRecords<DownloadedPlaylist>(scope.playlistsKey);

        // Validate all downloads on load — remove entries whose files are missing.
        const downloadedSongs: Record<string, DownloadedSong> = {};
        const invalid: DownloadedSong[] = [];
        let repaired = false;
        let inspected = 0;
        for (const [id, entry] of Object.entries(parsed)) {
            const actualSize = CacheManager.getFileSize(id, entry.song?.suffix);
            if (actualSize > 0) {
                const changed = actualSize !== entry.fileSize;
                let detected;
                if (entry.song && (changed || !entry.format)) {
                    if (++inspected % 100 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
                    detected = CacheManager.getEncodedAudio?.(entry.song);
                }
                downloadedSongs[id] = { ...entry, ...(changed ? { quality: undefined } : {}),
                    ...detected, fileSize: actualSize };
                repaired ||= changed || Boolean(detected?.format);
            } else {
                invalid.push(entry);
                console.warn(`[Downloads] Removing invalid download: ${entry.song?.title || id} (file missing or corrupt)`);
            }
        }

        let pendingPlaylistIds: string[] = [];
        try {
            const rawPending = await AsyncStorage.getItem(scope.pendingKey);
            const list = rawPending ? JSON.parse(rawPending) : [];
            if (Array.isArray(list)) pendingPlaylistIds = list.filter((id) => Boolean(downloadedPlaylists[id]));
        } catch {
            pendingPlaylistIds = [];
        }

        currentScope = scope;
        set({ downloadedSongs, downloadedPlaylists, offlineLyricsSongIds: {}, pendingPlaylistIds, pausedReason: null });

        // Register all valid downloaded songs as protected from LRU eviction
        CacheManager.setProtectedIds(Object.keys(downloadedSongs));
        CacheManager._enforceLimit().catch(() => { });

        if (repaired) songsSaver.schedule();
        if (invalid.length > 0) {
            console.log(`[Downloads] Cleaned up ${invalid.length} invalid download(s)`);
            songsSaver.schedule();
            // Que el usuario sepa cuáles faltan y pueda volver a pedirlas.
            for (const entry of invalid.slice(0, MAX_FAILURES)) {
                if (!entry.song) continue;
                addFailure({
                    type: 'song',
                    title: entry.song.title,
                    reason: 'El archivo estaba incompleto o ya no existe. Vuelve a descargarla.',
                    song: entry.song,
                });
            }
        }

        // Qué letras hay guardadas: por tandas y sin retrasar el arranque.
        const lyricCandidates = new Map<string, Song>();
        Object.values(downloadedSongs).forEach((entry) => {
            lyricCandidates.set(entry.song.id, entry.song);
        });
        Object.values(downloadedPlaylists).forEach((entry) => {
            entry.songs.forEach((song) => {
                if (!lyricCandidates.has(song.id)) {
                    lyricCandidates.set(song.id, song);
                }
            });
        });
        (async () => {
            const candidates = Array.from(lyricCandidates.values());
            const found: Record<string, true> = {};
            for (let i = 0; i < candidates.length; i += 20) {
                if (currentScope !== scope) return; // cambió la cuenta mientras tanto
                await Promise.all(
                    candidates.slice(i, i + 20).map(async (song) => {
                        if (await LyricsService.hasCachedLyrics(song).catch(() => false)) found[song.id] = true;
                    })
                );
            }
            if (currentScope !== scope || Object.keys(found).length === 0) return;
            set((state) => ({ offlineLyricsSongIds: { ...found, ...state.offlineLyricsSongIds } }));
        })().catch(() => { });

        // Backfill cover art for existing downloads (in background)
        // This ensures songs downloaded before the cover art cache feature
        // also have their artwork available offline.
        const songsNeedingArt = Object.values(downloadedSongs).filter(
            (d) => d.song?.coverArt
        ).slice(0, MAX_COVER_ART_BACKFILL_AT_STARTUP);
        if (songsNeedingArt.length > 0) {
            (async () => {
                const net = useNetworkStore.getState();
                if (net.isOffline || net.isCellular || net.isPoorConnection) return;
                for (const d of songsNeedingArt) {
                    const coverUrl = subsonicApi.getCoverArtUrl(d.song.coverArt, 600);
                    if (coverUrl) {
                        // downloadCoverArt skips if already cached
                        await CacheManager.downloadCoverArt(d.song.coverArt!, coverUrl).catch(() => { });
                    }
                }
            })();
        }

        const pendingSongs = await pendingSongKeys(scope).catch(() => []);
        if (pendingPlaylistIds.length > 0 || pendingSongs.length > 0) scheduleResume();
    } catch (error) {
        console.error('[Downloads] Error loading downloads:', error);
    }
}

export const useDownloadStore = create<DownloadStore>((set, get) => ({
    downloadedSongs: {},
    downloadedPlaylists: {},
    offlineLyricsSongIds: {},
    failures: [],
    currentDownload: null,
    playlistDownloadProgress: null,
    playlistConversionProgress: null,
    pendingPlaylistIds: [],
    pausedReason: null,

    loadDownloads: async () => {
        if (isTelevision) return;
        const scope = await getScopedStorageKeys();
        void offlineStems?.setAutoMixScope?.(tvAccountKey(scope.downloadsKey)).catch(() => {});
        // Esta cuenta ya está cargada: el estado en memoria es el vigente. Varias
        // rutas (arranque, sesión, alarmas) piden la carga y solo la primera lee.
        if (currentScope?.downloadsKey === scope.downloadsKey) return configurePlaylistStemDownloads();
        if (loadingDownloads?.key === scope.downloadsKey) return loadingDownloads.promise;

        const promise = loadDownloadsForScope(scope).then(configurePlaylistStemDownloads).finally(() => {
            if (loadingDownloads?.promise === promise) loadingDownloads = null;
        });
        loadingDownloads = { key: scope.downloadsKey, promise };
        void promise.then(resumeStemDownload).catch(() => {});
        return promise;
    },

    downloadSong: async (song, quality, options = {}) => {
        if (isTelevision || clearingDownloads || removingDownloads.has(song.id)) return;
        const scope = await activeScope();
        if (clearingDownloads || removingDownloads.has(song.id)) return;
        const key = pendingSongPrefix(scope) + encodeURIComponent(song.id);
        const running = singleDownloads.get(key);
        if (running) {
            await running.promise;
            return;
        }
        const job = { songId: song.id, title: song.title, interrupted: false } as SingleDownloadJob;
        job.promise = runSingleDownload(scope, key, job, song, quality, options.replace).finally(() => {
            singleDownloads.delete(key);
            if (displayedSingleDownload === job) {
                displayedSingleDownload = Array.from(singleDownloads.values()).find(candidate => candidate.visible);
                const next = displayedSingleDownload;
                set({ currentDownload: next ? { songId: next.songId, songTitle: next.title } : null });
            }
            syncDownloadNotification();
        });
        singleDownloads.set(key, job);
        const downloaded = await job.promise;
        const lyricsStillNeeded = () => !job.interrupted && (!currentScope || currentScope.downloadsKey === scope.downloadsKey)
            && Boolean(get().downloadedSongs[song.id]) && !removingDownloads.has(song.id) && !clearingDownloads;
        if (downloaded && useConfigStore.getState().downloadLyricsForOffline && lyricsStillNeeded()) {
            await ensureOfflineLyrics(song, lyricsStillNeeded);
        }
    },

    convertSong: async (id, quality) => {
        const scope = currentScope;
        if (!scope || !get().downloadedSongs[id]) throw new Error('Primero descarga la canción.');
        const generation = clearDownloadsGeneration;
        await convertDownloadedSong(id, quality, () => conversionScopeIsCurrent(scope, generation));
    },

    convertPlaylist: async (playlist, songs, quality) => {
        if (isTelevision) throw new Error('La conversión local no está disponible.');
        if (get().playlistConversionProgress) throw new Error('Ya se está convirtiendo una playlist.');
        const scope = currentScope;
        const generation = clearDownloadsGeneration;
        const current = () => Boolean(scope && conversionScopeIsCurrent(scope, generation));
        if (!current()) throw new Error('Las descargas ya no están disponibles.');

        const records = get().downloadedSongs;
        const localSongs = [...new Set(songs.map(song => song.id))].flatMap(id => records[id] ? [records[id].song] : []);
        if (localSongs.length === 0) throw new Error('Primero descarga las canciones de la playlist.');

        const result: PlaylistConversionResult = { converted: 0, skipped: 0, failed: [] };
        let summary: string | undefined;
        let completed = 0;
        const reportProgress = (currentSongTitle: string) => {
            set({ playlistConversionProgress: {
                playlistId: playlist.id, playlistName: playlist.name, quality, total: localSongs.length, completed, currentSongTitle,
            } });
            syncDownloadNotification(undefined, { progressOnly: completed > 0 });
        };
        try {
            for (const song of localSongs) {
                if (!current()) break;
                reportProgress(song.title);
                try {
                    if (await convertDownloadedSong(song.id, quality, current, true)) result.converted++;
                    else result.skipped++;
                } catch (error) {
                    if (!current()) break;
                    if (removingDownloads.has(song.id) || !get().downloadedSongs[song.id]) result.skipped++;
                    else {
                        result.failed.push(song.title);
                        console.warn('[Downloads] No se pudo convertir:', song.title, error);
                    }
                }
                completed++;
            }
            if (current()) reportProgress('');
            await songsSaver.flush();
            if (!current()) return null;
            summary = `${playlist.name} · ${result.converted} de ${localSongs.length} convertidas a ${qualityLabel(quality)}`;
            return result;
        } finally {
            set({ playlistConversionProgress: null });
            syncDownloadNotification(summary);
        }
    },

    downloadPlaylist: (playlist: Playlist, songs: Song[], options: { auto?: boolean; quality?: DownloadQuality } = {}) => {
        if (isTelevision) return Promise.resolve();
        // La misma playlist ya está en curso o en cola: se comparte ese trabajo.
        const queued = playlistJobs.get(playlist.id);
        if (queued) return queued.promise;

        const quality = options.quality ?? get().downloadedPlaylists[playlist.id]?.quality;
        // Always try to cache the playlist info itself when 'download' is issued
        set({
            downloadedPlaylists: {
                ...get().downloadedPlaylists,
                [playlist.id]: { playlist, songs, downloadedAt: Date.now(), ...(quality ? { quality } : {}) },
            },
        });
        playlistsSaver.schedule();

        const job = { playlistId: playlist.id, cancelled: false, auto: Boolean(options.auto), quality, currentSongId: null } as PlaylistJob;
        const turn = playlistChain;
        job.promise = (async () => {
            await playlistsSaver.flush().catch(() => { });
            await setPlaylistPending(playlist.id, true);
            await turn;
            if (job.cancelled) {
                await setPlaylistPending(playlist.id, false);
                return;
            }
            if (job.interrupted) return;
            activePlaylistJob = job;
            try {
                await runPlaylistJob(job, playlist, songs);
            } finally {
                activePlaylistJob = null;
            }
        })()
            .catch((error) => {
                console.error(`[Downloads] Playlist download failed: ${playlist.name}`, error);
                set({ playlistDownloadProgress: null });
                syncDownloadNotification();
            })
            .finally(() => {
                if (playlistJobs.get(playlist.id) === job) playlistJobs.delete(playlist.id);
            });
        playlistChain = job.promise;
        playlistJobs.set(playlist.id, job);
        return job.promise;
    },

    removeDownload: (songId: string) => {
        const pending = removingDownloads.get(songId);
        if (pending) return pending;
        const removal = (async () => {
            try {
                await removePendingSong(await activeScope(), songId);
                // Unprotect before removing so LRU can reclaim if needed
                CacheManager.removeProtectedId(songId);
                await CacheManager.removeSong(songId);

                const newDownloads = { ...get().downloadedSongs };
                delete newDownloads[songId];
                set({ downloadedSongs: newDownloads });
                songsSaver.schedule();
            } catch (error) {
                console.error('[Downloads] Error removing download:', error);
            }
        })().finally(() => removingDownloads.delete(songId));
        removingDownloads.set(songId, removal);
        return removal;
    },

    removePlaylistDownload: async (playlistId: string, options: { removeSongs?: boolean } = {}) => {
        try {
            const entry = get().downloadedPlaylists[playlistId];

            // Si se estaba descargando, deja de hacerlo.
            const job = playlistJobs.get(playlistId);
            if (job) {
                job.cancelled = true;
                if (job.currentSongId) CacheManager.cancelDownload(job.currentSongId, { force: true });
            }

            const newPlaylists = { ...get().downloadedPlaylists };
            delete newPlaylists[playlistId];
            set({ downloadedPlaylists: newPlaylists });
            playlistsSaver.schedule();
            await setPlaylistPending(playlistId, false);

            if (options.removeSongs && entry) {
                // Solo se libera el audio que entró con esta playlist y que no
                // necesita otra playlist descargada.
                const stillNeeded = new Set<string>();
                for (const other of Object.values(newPlaylists)) {
                    for (const song of other.songs) stillNeeded.add(song.id);
                }
                for (const song of entry.songs) {
                    const record = get().downloadedSongs[song.id];
                    if (record && record.via === 'playlist' && !stillNeeded.has(song.id)) {
                        await get().removeDownload(song.id);
                    }
                }
            }
            await flushPendingWrites().catch(() => { });
        } catch (error) {
            console.error('[Downloads] Error removing playlist info:', error);
        }
    },

    removeAllDownloads: async () => {
        clearingDownloads++;
        clearDownloadsGeneration++;
        try {
            get().cancelPlaylistDownload();
            const scope = await activeScope();
            const active = Array.from(singleDownloads.entries()).filter(([key]) => key.startsWith(pendingSongPrefix(scope)));
            for (const [, job] of active) interruptSingleDownload(job);
            await Promise.allSettled(active.map(([, job]) => job.promise));
            await AsyncStorage.multiRemove(await pendingSongKeys(scope));
            CacheManager.clearProtectedIds();
            await CacheManager.clearAll();
            set({
                downloadedSongs: {},
                downloadedPlaylists: {},
                offlineLyricsSongIds: {},
                failures: [],
                pendingPlaylistIds: [],
                pausedReason: null,
            });
            await flushPendingWrites().catch(() => { });
            const { downloadsKey, playlistsKey, pendingKey } = await activeScope();
            await removeDocument(downloadsKey);
            await removeDocument(playlistsKey);
            await AsyncStorage.multiRemove([downloadsKey, playlistsKey, pendingKey]);
        } catch (error) {
            console.error('[Downloads] Error removing all downloads:', error);
        } finally {
            clearingDownloads--;
        }
    },

    isDownloaded: (songId: string) => {
        return !!get().downloadedSongs[songId];
    },

    hasOfflineLyrics: (songId: string) => {
        return Boolean(get().offlineLyricsSongIds[songId]);
    },

    markOfflineLyrics: (songId: string, available: boolean) => {
        const next = { ...get().offlineLyricsSongIds };
        if (available) next[songId] = true;
        else delete next[songId];
        set({ offlineLyricsSongIds: next });
    },

    getDownloadedCountForPlaylist: (playlistId: string, songs?: Song[]) => {
        const playlistSongs = songs || get().downloadedPlaylists[playlistId]?.songs || [];
        if (playlistSongs.length === 0) return 0;
        const downloadedSongs = get().downloadedSongs;
        return playlistSongs.filter((song) => Boolean(downloadedSongs[song.id])).length;
    },

    isPlaylistFullyDownloaded: (playlistId: string, songs?: Song[]) => {
        const playlistSongs = songs || get().downloadedPlaylists[playlistId]?.songs || [];
        if (playlistSongs.length === 0) return false;
        return get().getDownloadedCountForPlaylist(playlistId, playlistSongs) === playlistSongs.length;
    },

    isPlaylistPartiallyDownloaded: (playlistId: string, songs?: Song[]) => {
        const playlistSongs = songs || get().downloadedPlaylists[playlistId]?.songs || [];
        if (playlistSongs.length === 0) return false;
        const count = get().getDownloadedCountForPlaylist(playlistId, playlistSongs);
        return count > 0 && count < playlistSongs.length;
    },

    /**
     * Validate that a downloaded song is still valid on disk.
     * If not, removes the stale entry from the store.
     */
    validateDownload: (songId: string) => {
        const { downloadedSongs } = get();
        if (!downloadedSongs[songId]) return false;

        const suffix = downloadedSongs[songId].song?.suffix;
        const isValid = CacheManager.validateDownload(songId, suffix);
        if (!isValid) {
            // Clean up stale entry
            console.warn(`[Downloads] validateDownload: removing stale entry for ${songId}`);
            const newDownloads = { ...downloadedSongs };
            delete newDownloads[songId];
            set({ downloadedSongs: newDownloads });
            songsSaver.schedule();
        }
        return isValid;
    },

    getTotalSize: () => {
        const { downloadedSongs } = get();
        return Object.values(downloadedSongs).reduce((total, d) => total + d.fileSize, 0);
    },

    cancelPlaylistDownload: () => {
        // Cancela la playlist en curso y las que esperan turno.
        for (const job of playlistJobs.values()) job.cancelled = true;
        // La canción a medias se corta ya: no hay que esperar a que termine.
        if (activePlaylistJob?.currentSongId) {
            CacheManager.cancelDownload(activePlaylistJob.currentSongId, { force: true });
        }
        if (downloadNotificationVisible && get().playlistDownloadProgress) {
            showDownloadNotification({
                title: 'Cancelando descarga…',
                text: get().playlistDownloadProgress?.playlistName ?? '',
                indeterminate: true,
            });
        }
    },

    retryFailure: async (failureId: string) => {
        const failure = get().failures.find((entry) => entry.id === failureId);
        if (!failure) return;
        if (failure.type === 'song' && failure.song) {
            get().clearFailure(failureId);
            await get().downloadSong(failure.song, failure.quality, { replace: failure.replace });
            return;
        }
        if (failure.type === 'playlist' && failure.playlist && failure.songs) {
            get().clearFailure(failureId);
            await get().downloadPlaylist(failure.playlist, failure.songs, { quality: failure.quality });
        }
    },

    clearFailure: (failureId: string) => {
        set({ failures: get().failures.filter((entry) => entry.id !== failureId) });
    },

    clearFailures: () => {
        set({ failures: [] });
    },

    refreshCachedPlaylistIfAny: async (playlistId: string) => {
        const cached = get().downloadedPlaylists[playlistId];
        if (!cached) return;
        try {
            const { playlist, songs } = await subsonicApi.getPlaylist(playlistId);
            const next = {
                ...get().downloadedPlaylists,
                [playlistId]: {
                    ...cached,
                    playlist,
                    songs,
                    downloadedAt: Date.now(),
                },
            };
            set({ downloadedPlaylists: next });
            playlistsSaver.schedule();
        } catch (e) {
            console.warn('[Downloads] refreshCachedPlaylistIfAny failed:', e);
        }
    },

    syncAutoDownloadPlaylists: async () => {
        if (isTelevision) return;
        const config = useConfigStore.getState();
        // Mitigate mobile data usage: avoid auto-download on cellular or poor links.
        if (downloadBlockReason(true)) return;
        if (config.appMode === 'cloud' && !config.isConfigured) return;

        const entries = Object.values(get().downloadedPlaylists);
        if (entries.length === 0) return;

        for (const cached of entries) {
            try {
                const remote = await subsonicApi.getPlaylist(cached.playlist.id);
                await get().downloadPlaylist(remote.playlist, remote.songs, { auto: true });
            } catch (e) {
                console.warn(`[Downloads] auto-sync playlist failed: ${cached.playlist.name}`, e);
            }
        }
    },

    resumePendingDownloads: async (options: { manual?: boolean } = {}) => {
        if (isTelevision || clearingDownloads || !currentScope) return;
        const scope = currentScope;
        const auto = !options.manual;
        if (downloadBlockReason(auto)) return;

        for (const playlistId of [...get().pendingPlaylistIds]) {
            const snapshot = get().downloadedPlaylists[playlistId];
            if (!snapshot) {
                await setPlaylistPending(playlistId, false);
                continue;
            }
            // No se espera a cada una: `downloadPlaylist` ya las pone en fila.
            get().downloadPlaylist(snapshot.playlist, snapshot.songs, { auto }).catch(console.warn);
        }

        for (const key of await pendingSongKeys(scope)) {
            if (currentScope !== scope || clearingDownloads) return;
            if (singleDownloads.has(key)) continue;
            const encoded = await AsyncStorage.getItem(key);
            if (!encoded || currentScope !== scope) continue;
            const pending = JSON.parse(encoded) as PendingSong;
            if (!pending.song?.id) continue;
            const previous = get().downloadedSongs[pending.song.id];
            const replace = pending.replaceAt !== undefined && (previous?.downloadedAt ?? 0) < pending.replaceAt;
            void get().downloadSong(pending.song, pending.quality, { replace }).catch(console.warn);
        }
    },

    getStorageBreakdown: async () => {
        const stats = await CacheManager.getStorageStats();
        let lyricsCount = 0;
        try {
            lyricsCount = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(LYRICS_CACHE_PREFIX)).length;
        } catch {
            lyricsCount = 0;
        }
        return { ...stats, lyricsCount };
    },

    clearAutoCache: async () => CacheManager.clearAutoCache(),

    clearCoverArtCache: async () => {
        await CacheManager.clearCoverArtCache();
    },

    clearOfflineLyrics: async () => {
        try {
            const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(LYRICS_CACHE_PREFIX));
            if (keys.length > 0) await AsyncStorage.multiRemove(keys);
            set({ offlineLyricsSongIds: {} });
        } catch (error) {
            console.error('[Downloads] Error clearing lyrics:', error);
        }
    },
}));

// Avance por bytes de la canción que se está descargando.
let lastProgressAt = 0;
CacheManager.addDownloadProgressListener((songId, bytesWritten, bytesExpected) => {
    const now = Date.now();
    if (now - lastProgressAt < PROGRESS_INTERVAL_MS) return;

    const state = useDownloadStore.getState();
    const bytesTotal = bytesExpected > 0 ? bytesExpected : undefined;
    let changed = false;
    if (state.currentDownload?.songId === songId) {
        useDownloadStore.setState({ currentDownload: { ...state.currentDownload, bytesWritten, bytesTotal } });
        changed = true;
    }
    if (activePlaylistJob?.currentSongId === songId && state.playlistDownloadProgress) {
        useDownloadStore.setState({
            playlistDownloadProgress: { ...state.playlistDownloadProgress, bytesWritten, bytesTotal },
        });
        changed = true;
    }
    if (!changed) return;
    lastProgressAt = now;
    syncDownloadNotification(null, { progressOnly: true });
});

// Cuando vuelve una red válida, lo que estaba en pausa se retoma solo.
useNetworkStore.subscribe((state, previous) => {
    const gainedWifi = state.isWifi && !previous.isWifi;
    const backOnline = previous.isOffline && !state.isOffline;
    if (!gainedWifi && !backOnline) return;
    if (currentScope) scheduleResume();
    resumeStemDownload();
});

// Botón "Cancelar" de la notificación → misma ruta que el botón de la app.
onDownloadNotificationCancel(() => {
    useDownloadStore.getState().cancelPlaylistDownload();
});

if (!isTelevision) onDownloadNotificationInterrupted?.(() => {
    for (const job of playlistJobs.values()) job.interrupted = true;
    if (activePlaylistJob) {
        if (activePlaylistJob.currentSongId) CacheManager.cancelDownload(activePlaylistJob.currentSongId, { force: true });
    }
    for (const job of singleDownloads.values()) interruptSingleDownload(job);
});

/** Mantiene los temporizadores de React Native activos mientras dure el trabajo visible. */
export async function keepOfflineDownloads(): Promise<void> {
    const active = ({ currentDownload, playlistDownloadProgress, playlistConversionProgress }: DownloadStore) =>
        Boolean(currentDownload || playlistDownloadProgress || playlistConversionProgress);
    if (!active(useDownloadStore.getState())) return;
    await new Promise<void>(resolve => {
        const unsubscribe = useDownloadStore.subscribe(state => {
            if (active(state)) return;
            unsubscribe();
            resolve();
        });
    });
}

/** Solo para pruebas. */
export { flushPendingWrites as flushPendingDownloadWrites };
export const __downloadStoreInternals = { flushPendingWrites };

/** AutoMix refreshes the existing audio in place and keeps its download ownership. */
export async function refreshDownloadForAutoMix(
    record: DownloadedSong,
    uri: string,
    identity: string,
    checking: () => void,
    publish = autoMix?.publishAutoMixDownload,
): Promise<number> {
    const native = autoMix;
    if (!native || !publish || downloadBlockReason(false)) return 0;
    const scope = await activeScope();
    const isCurrent = () => currentScope?.downloadsKey === scope.downloadsKey
        && useDownloadStore.getState().downloadedSongs[record.song.id] === record;
    if (!isCurrent()) return 0;
    const url = record.quality ? subsonicApi.getStreamUrl(record.song.id, { original: true }) : subsonicApi.getStreamUrl(record.song.id);
    const fileSize = await CacheManager.downloadSong(record.song, url, {
        priority: 'user',
        ...(record.quality ? { quality: record.quality } : {}),
        replacement: {
            uri,
            checking,
            publish: async (temporary, destination, bytes) => {
                if (!isCurrent()) throw new Error('La descarga cambió');
                await publish(temporary, destination, identity, bytes);
            },
        },
    });
    if (fileSize > 0 && fileSize !== record.fileSize && isCurrent()) {
        useDownloadStore.setState((state) => ({
            downloadedSongs: { ...state.downloadedSongs, [record.song.id]: { ...record, fileSize, ...CacheManager.getEncodedAudio?.(record.song) } },
        }));
        songsSaver.schedule();
    }
    return fileSize;
}

interface PendingStemDownload {
    song: Song;
    before: string | null;
    quality?: DownloadQuality;
}

let stemDownloadInProgress = false;

export async function downloadWithStems(song?: Song, selectedQuality?: DownloadQuality): Promise<void> {
    const bridge = offlineStems;
    const native = autoMix;
    if (!bridge?.beginStemTransfer || !native) {
        if (song) throw new Error('La preparación de stems no está disponible.');
        return;
    }
    if (stemDownloadInProgress) {
        if (song) throw new Error('Ya hay una descarga de stems en curso.');
        return;
    }
    stemDownloadInProgress = true;
    try {
        const scope = await activeScope();
        const key = `stems:downloads:${scope.downloadsKey}`;
        const current = () => currentScope?.downloadsKey === scope.downloadsKey;
        const raw = await AsyncStorage.getItem(key);
        const queue = (raw ? JSON.parse(raw) : []) as PendingStemDownload[];
        const request = song ? queue.find(item => item.song.id === song.id) : queue[0];
        const track = request?.song ?? song;
        if (!track || !current()) return;

        const prior = useDownloadStore.getState().downloadedSongs[track.id];
        const local = CacheManager.getLocalUri(track.id, track.suffix);
        const identity = local ? await native.getAutoMixFileIdentity(local) : null;
        const quality = selectedQuality ?? request?.quality;
        const finish = async (uri: string, ticket: string | null) => {
            if (!current()) return;
            const queued = quality && bridge.enqueueQuality
                ? await bridge.enqueueQuality(uri, track.title, quality, ticket)
                : await bridge.enqueueDownloaded(uri, track.title, ticket);
            if (!queued) return;
            const pending = queue.filter(item => item.song.id !== track.id);
            if (pending.length > 0) await AsyncStorage.setItem(key, JSON.stringify(pending));
            else await AsyncStorage.removeItem(key);
        };

        if (quality && local && prior) {
            await finish(local, null);
            return;
        }

        if (request && local && identity !== request.before) {
            // A previous run published the complete file before the task could be queued.
            if (!prior) {
                CacheManager.addProtectedId(track.id);
                registerDownloadedSong(track, CacheManager.getFileSize(track.id, track.suffix), 'song');
                await flushPendingWrites();
            }
            await finish(local, null);
            return;
        }
        const blocked = downloadBlockReason(false);
        if (blocked) {
            if (song) throw new Error('La descarga espera una conexión compatible con tus ajustes.');
            return;
        }
        if (!request || request.quality !== quality) {
            const next = { song: track, before: request?.before ?? (local && prior ? identity : null), quality };
            if (request) queue[queue.indexOf(request)] = next;
            else queue.push(next);
            await AsyncStorage.setItem(key, JSON.stringify(queue));
        }

        const ticket = await bridge.beginStemTransfer(track.title);
        let paused = false;
        let percent = -2;
        const cancel = onStemTransferPaused(stopped => {
            if (ticket !== stopped) return;
            paused = true;
            CacheManager.cancelDownload(track.id, { force: true });
        });
        const removeProgress = CacheManager.addDownloadProgressListener((id, received, total) => {
            if (id !== track.id) return;
            const next = total > 0 ? Math.min(100, Math.floor(100 * received / total)) : -1;
            if (next === percent) return;
            percent = next;
            void bridge.stemTransferProgress(ticket, next).catch(() => {});
        });
        try {
            if (local && prior && identity) {
                const bytes = await refreshDownloadForAutoMix(prior, local, identity, () => {},
                    (temporary, destination, expected, size) =>
                        bridge.publishStemDownload(ticket, temporary, destination, expected, size));
                if (!bytes && !paused) throw new Error('No se pudo verificar la re-descarga. Revisa la conexión.');
            } else {
                await useDownloadStore.getState().downloadSong(track, quality ? 'flac' : undefined);
                await flushPendingWrites();
            }
            if (paused || !current()) return;
            const published = useDownloadStore.getState().downloadedSongs[track.id]
                && CacheManager.getLocalUri(track.id, track.suffix);
            if (!published) throw new Error('La descarga quedó pendiente. Consulta su estado en Descargas.');
            await finish(published, ticket);
        } finally {
            removeProgress();
            cancel();
            await bridge.endStemTransfer(ticket);
        }
    } finally {
        stemDownloadInProgress = false;
    }
}

function resumeStemDownload(): void {
    if (currentScope) void downloadWithStems().catch(() => {});
}

if (!isTelevision) onPreparationResume?.(() => {
    if (currentScope) scheduleResume();
    resumeStemDownload();
});

function playlistStemScope(scope: StorageScope) {
    const { appMode, localLibraryPath, serverConfig } = useConfigStore.getState();
    if (appMode === 'local') return JSON.stringify([tvAccountKey(scope.downloadsKey), appMode, localLibraryPath]);
    if (!serverConfig) return JSON.stringify([tvAccountKey(scope.downloadsKey), appMode]);
    const server = new URL(serverConfig.url);
    return JSON.stringify([tvAccountKey(scope.downloadsKey), appMode, server.origin, server.pathname.replace(/\/+$/, ''), serverConfig.username]);
}

function playlistStemDownloadWaiting() {
    const network = useNetworkStore.getState();
    if (downloadBlockReason(false) === 'wifi') return 'En espera de Wi-Fi';
    if (network.isOffline) return 'Sin conexión';
    if (!useConfigStore.getState().serverConfig) return 'Servidor sin configurar';
    return null;
}

async function configurePlaylistStemDownloads(): Promise<void> {
    const scope = currentScope;
    if (!scope || !offlineStems?.configurePlaylistStems) return;
    await offlineStems.configurePlaylistStems(playlistStemScope(scope), playlistStemDownloadWaiting());
}

export async function downloadPlaylistStemTrack({ ticket, scope, song: encoded }: { ticket: string; scope: string; song: string }) {
    const bridge = offlineStems;
    if (!bridge || !currentScope || playlistStemScope(currentScope) !== scope) return;
    const { originalForStems, ...song } = JSON.parse(encoded) as Song & { originalForStems?: boolean };
    const localUri = () => CacheManager.getVerifiedLocalUri(song.id, song.suffix);
    const current = () => Boolean(currentScope && playlistStemScope(currentScope) === scope);
    let stopped = false;
    let borrowed = false;
    let lastProgress = -2;
    const cancel = onStemTransferPaused(stoppedTicket => {
        if (stoppedTicket !== ticket) return;
        stopped = true;
        if (!borrowed && useDownloadStore.getState().currentDownload?.songId !== song.id &&
            activePlaylistJob?.currentSongId !== song.id) CacheManager.cancelDownload(song.id, { force: true });
    });
    const unlisten = CacheManager.addDownloadProgressListener((songId, bytes, total) => {
        if (songId !== song.id || stopped) return;
        const percent = total > 0 ? Math.min(100, Math.floor(100 * bytes / total)) : -1;
        if (percent === lastProgress) return;
        lastProgress = percent;
        void bridge.stemTransferProgress(ticket, percent).catch(() => {});
    });
    try {
        if (playlistStemDownloadWaiting()) {
            await configurePlaylistStemDownloads();
            return;
        }
        const recorded = useDownloadStore.getState().downloadedSongs[song.id];
        const existing = recorded ? localUri() : null;
        if (existing) {
            await bridge.finishPlaylistStemDownload(ticket, existing, null);
            return;
        }
        borrowed = useDownloadStore.getState().currentDownload?.songId === song.id || activePlaylistJob?.currentSongId === song.id;
        CacheManager.addProtectedId(song.id);
        const result = await fetchSongAudio(song, originalForStems ? 'flac' : undefined);
        if (!current()) return;
        const uri = result.size > 0 ? localUri() : null;
        if (uri) {
            registerDownloadedSong(song, result.size, 'song', originalForStems ? 'flac' : undefined);
            await songsSaver.flush();
        } else if (!recorded && !borrowed && !useDownloadStore.getState().downloadedSongs[song.id]) {
            CacheManager.removeProtectedId(song.id);
        }
        if (stopped || !current()) return;
        const waiting = !uri && playlistStemDownloadWaiting();
        if (waiting) await configurePlaylistStemDownloads();
        else await bridge.finishPlaylistStemDownload(ticket, uri, uri ? null : result.reason ?? 'Falló la descarga.');
    } catch {
        if (stopped || !current()) return;
        if (playlistStemDownloadWaiting()) await configurePlaylistStemDownloads();
        else await bridge.finishPlaylistStemDownload(ticket, null, 'No se pudo completar la descarga.');
    } finally {
        cancel();
        unlisten();
        await bridge.finishPlaylistStemDownload(ticket, null, null).catch(() => {});
    }
}

if (offlineStems?.configurePlaylistStems) {
    onIOSPlaylistStemDownload?.(request => { void downloadPlaylistStemTrack(request).catch(() => {}); });
    useNetworkStore.subscribe((state, previous) => {
        if (state.isOffline !== previous.isOffline || state.isWifi !== previous.isWifi) {
            void configurePlaylistStemDownloads().catch(() => {});
        }
    });
    useConfigStore.subscribe((state, previous) => {
        if (state.appMode !== previous.appMode || state.serverConfig !== previous.serverConfig ||
            state.localLibraryPath !== previous.localLibraryPath || state.downloadWifiOnly !== previous.downloadWifiOnly) {
            void configurePlaylistStemDownloads().catch(() => {});
        }
    });
}
