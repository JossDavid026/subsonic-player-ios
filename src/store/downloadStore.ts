import { create } from 'zustand/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CacheManager } from '../services/CacheManager';
import { subsonicApi } from '../api/subsonic';
import type { Playlist, Song } from '../types';
import { useNetworkStore } from './networkStore';
import { useConfigStore } from './configStore';
import { useAuthStore } from './authStore';
import { LyricsService } from '../services/LyricsService';
import {
    hideDownloadNotification,
    onDownloadNotificationCancel,
    showDownloadNotification,
} from '../services/downloadNotifications';

const DOWNLOADS_KEY = '@downloaded_songs';
const AUTH_USER_KEY = 'auth_user';
const MAX_COVER_ART_BACKFILL_AT_STARTUP = 40;

export interface DownloadedSong {
    song: Song;
    downloadedAt: number; // timestamp
    fileSize: number; // bytes
}

interface DownloadProgress {
    songId: string;
    songTitle: string;
}

interface PlaylistDownloadProgress {
    playlistId: string;
    playlistName: string;
    total: number;
    completed: number;
    currentSongTitle: string;
}

export interface DownloadedPlaylist {
    playlist: Playlist;
    songs: Song[];
    downloadedAt: number;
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
}

interface DownloadStore {
    // State
    downloadedSongs: Record<string, DownloadedSong>;
    downloadedPlaylists: Record<string, DownloadedPlaylist>;
    offlineLyricsSongIds: Record<string, true>;
    failures: DownloadFailure[];
    currentDownload: DownloadProgress | null;
    playlistDownloadProgress: PlaylistDownloadProgress | null;

    // Actions
    loadDownloads: () => Promise<void>;
    downloadSong: (song: Song) => Promise<void>;
    downloadPlaylist: (playlist: Playlist, songs: Song[]) => Promise<void>;
    removeDownload: (songId: string) => Promise<void>;
    removePlaylistDownload: (playlistId: string) => Promise<void>;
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
}

let playlistDownloadCancelled = false;
const PLAYLISTS_KEY = '@downloaded_playlists';

/**
 * Refleja el estado de descarga en la notificación del sistema.
 *
 * Se llama después de cada cambio de `currentDownload`/`playlistDownloadProgress`
 * en lugar de mostrar/ocultar desde cada sitio: así una descarga suelta que
 * termina no borra la notificación de una playlist que sigue en curso.
 * La descarga de playlist manda porque tiene progreso real que enseñar.
 */
let downloadNotificationVisible = false;

function syncDownloadNotification(summary?: string | null): void {
    const { currentDownload, playlistDownloadProgress } = useDownloadStore.getState();

    if (playlistDownloadProgress) {
        showDownloadNotification({
            title: `Descargando ${playlistDownloadProgress.playlistName}`,
            text: playlistDownloadProgress.currentSongTitle,
            total: playlistDownloadProgress.total,
            completed: playlistDownloadProgress.completed,
            cancelable: true,
        });
        downloadNotificationVisible = true;
        return;
    }

    if (currentDownload) {
        showDownloadNotification({
            title: 'Descargando canción',
            text: currentDownload.songTitle,
            // expo-file-system descarga el archivo de una pieza y no reporta bytes,
            // así que aquí no hay porcentaje que mostrar.
            indeterminate: true,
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

async function getScopedStorageKeys(): Promise<{ downloadsKey: string; playlistsKey: string }> {
    try {
        const raw = await AsyncStorage.getItem(AUTH_USER_KEY);
        if (!raw) {
            return { downloadsKey: `${DOWNLOADS_KEY}:guest`, playlistsKey: `${PLAYLISTS_KEY}:guest` };
        }
        const parsed = JSON.parse(raw) as { email?: string };
        const scope = String(parsed?.email || 'guest').trim().toLowerCase() || 'guest';
        return { downloadsKey: `${DOWNLOADS_KEY}:${scope}`, playlistsKey: `${PLAYLISTS_KEY}:${scope}` };
    } catch {
        return { downloadsKey: `${DOWNLOADS_KEY}:guest`, playlistsKey: `${PLAYLISTS_KEY}:guest` };
    }
}

export const useDownloadStore = create<DownloadStore>((set, get) => ({
    downloadedSongs: {},
    downloadedPlaylists: {},
    offlineLyricsSongIds: {},
    failures: [],
    currentDownload: null,
    playlistDownloadProgress: null,

    loadDownloads: async () => {
        // Si el proceso murió con una descarga a medias, la notificación puede
        // haber sobrevivido: al arrancar no hay nada descargando todavía.
        hideDownloadNotification();
        try {
            const { downloadsKey, playlistsKey } = await getScopedStorageKeys();
            const stored = await AsyncStorage.getItem(downloadsKey);
            const storedPlaylists = await AsyncStorage.getItem(playlistsKey);

            let downloadedSongs: Record<string, DownloadedSong> = {};
            let downloadedPlaylists: Record<string, DownloadedPlaylist> = {};
            let offlineLyricsSongIds: Record<string, true> = {};

            if (stored) {
                const parsed = JSON.parse(stored) as Record<string, DownloadedSong>;

                // Validate all downloads on load — remove entries whose files are
                // missing or corrupt (0 bytes, too small, etc.)
                const validEntries: Record<string, DownloadedSong> = {};
                const invalidIds: string[] = [];

                for (const [id, entry] of Object.entries(parsed)) {
                    const suffix = entry.song?.suffix;
                    if (CacheManager.validateDownload(id, suffix)) {
                        // Re-read actual file size from disk (in case it differs from stored)
                        const actualSize = CacheManager.getFileSize(id, suffix);
                        validEntries[id] = {
                            ...entry,
                            fileSize: actualSize > 0 ? actualSize : entry.fileSize,
                        };
                    } else {
                        invalidIds.push(id);
                        console.warn(`[Downloads] Removing invalid download: ${entry.song?.title || id} (file missing or corrupt)`);
                    }
                }

                if (invalidIds.length > 0) {
                    console.log(`[Downloads] Cleaned up ${invalidIds.length} invalid download(s)`);
                    // Persist the cleaned-up list
                    await AsyncStorage.setItem(downloadsKey, JSON.stringify(validEntries));
                }

                downloadedSongs = validEntries;
            }

            if (storedPlaylists) {
                downloadedPlaylists = JSON.parse(storedPlaylists) as Record<string, DownloadedPlaylist>;
            }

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

            await Promise.all(
                Array.from(lyricCandidates.values()).map(async (song) => {
                    if (await LyricsService.hasCachedLyrics(song)) {
                        offlineLyricsSongIds[song.id] = true;
                    }
                })
            );

            set({ downloadedSongs, downloadedPlaylists, offlineLyricsSongIds });

            // Register all valid downloaded songs as protected from LRU eviction
            CacheManager.setProtectedIds(Object.keys(downloadedSongs));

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
        } catch (error) {
            console.error('[Downloads] Error loading downloads:', error);
        }
    },

    downloadSong: async (song: Song) => {
        const { downloadedSongs } = get();

        // Already downloaded — but verify the file is actually valid
        if (downloadedSongs[song.id]) {
            if (CacheManager.validateDownload(song.id, song.suffix)) {
                console.log(`[Downloads] Already downloaded and valid: ${song.title}`);
                return;
            } else {
                // File is corrupt or missing — remove the stale entry and re-download
                console.warn(`[Downloads] Stale download entry for "${song.title}", re-downloading...`);
                const newDownloads = { ...get().downloadedSongs };
                delete newDownloads[song.id];
                set({ downloadedSongs: newDownloads });
                const { downloadsKey } = await getScopedStorageKeys();
                await AsyncStorage.setItem(downloadsKey, JSON.stringify(newDownloads));
            }
        }

        set({ currentDownload: { songId: song.id, songTitle: song.title } });
        syncDownloadNotification();

        // Protect BEFORE downloading so LRU eviction never touches this song
        CacheManager.addProtectedId(song.id);

        try {
            const streamUrl = subsonicApi.getStreamUrl(song.id);
            const remoteUrl = streamUrl;
            if (!remoteUrl) {
                console.error(`[Downloads] Could not resolve stream URL for: ${song.title}`);
                CacheManager.removeProtectedId(song.id);
                set({
                    currentDownload: null,
                    failures: [
                        createFailure({
                            type: 'song',
                            title: song.title,
                            reason: 'No se pudo resolver una URL de descarga valida.',
                            song,
                        }),
                        ...get().failures,
                    ].slice(0, 25),
                });
                return;
            }
            if (!CacheManager.isOfflineDownloadSupportedUrl(remoteUrl)) {
                console.warn(`[Downloads] Skipping unsupported offline stream (manifest): ${song.title}`);
                CacheManager.removeProtectedId(song.id);
                set({
                    currentDownload: null,
                    failures: [
                        createFailure({
                            type: 'song',
                            title: song.title,
                            reason: 'El proveedor entrego un manifiesto de streaming y no una descarga offline.',
                            song,
                        }),
                        ...get().failures,
                    ].slice(0, 25),
                });
                return;
            }
            // downloadSong returns the validated file size directly (0 on failure)
            const fileSize = await CacheManager.downloadSong(song, remoteUrl);

            if (fileSize === 0) {
                console.error(`[Downloads] Download failed for: ${song.title}`);
                CacheManager.removeProtectedId(song.id); // Unprotect on failure
                set({
                    currentDownload: null,
                    failures: [
                        createFailure({
                            type: 'song',
                            title: song.title,
                            reason: 'La descarga fallo o devolvio un archivo invalido.',
                            song,
                        }),
                        ...get().failures,
                    ].slice(0, 25),
                });
                return;
            }

            const downloadedSong: DownloadedSong = {
                song,
                downloadedAt: Date.now(),
                fileSize,
            };

            const newDownloads = { ...get().downloadedSongs, [song.id]: downloadedSong };
            set({ downloadedSongs: newDownloads, currentDownload: null });
            const { downloadsKey } = await getScopedStorageKeys();
            await AsyncStorage.setItem(downloadsKey, JSON.stringify(newDownloads));

            // Cache cover art for offline use
            if (song.coverArt) {
                const coverUrl = subsonicApi.getCoverArtUrl(song.coverArt, 600);
                if (coverUrl) {
                    CacheManager.downloadCoverArt(song.coverArt, coverUrl).catch(() => { });
                }
            }

            console.log(`[Downloads] Saved: ${song.title} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
        } catch (error) {
            console.error('[Downloads] Error downloading song:', error);
            CacheManager.removeProtectedId(song.id); // Unprotect on failure
            set({
                currentDownload: null,
                failures: [
                    createFailure({
                        type: 'song',
                        title: song.title,
                        reason: 'Ocurrio un error durante la descarga.',
                        song,
                    }),
                    ...get().failures,
                ].slice(0, 25),
            });
        } finally {
            // Todas las salidas de arriba dejan `currentDownload` en null, así que
            // esto retira la notificación salvo que siga corriendo una playlist.
            syncDownloadNotification();
        }
    },

    downloadPlaylist: async (playlist: Playlist, songs: Song[]) => {
        const { downloadedSongs } = get();
        const shouldDownloadLyrics = useConfigStore.getState().downloadLyricsForOffline;
        playlistDownloadCancelled = false;
        let unsupportedManifestCount = 0;
        let failedDownloadCount = 0;

        // Always try to cache the playlist info itself when 'download' is issued
        const downloadedPlaylist: DownloadedPlaylist = {
            playlist,
            songs,
            downloadedAt: Date.now()
        };

        const newPlaylists = { ...get().downloadedPlaylists, [playlist.id]: downloadedPlaylist };
        set({ downloadedPlaylists: newPlaylists });
        const { playlistsKey } = await getScopedStorageKeys();
        await AsyncStorage.setItem(playlistsKey, JSON.stringify(newPlaylists));

        // Filter out already downloaded songs (but validate them first)
        const songsToDownload = songs.filter((s) => {
            if (!downloadedSongs[s.id]) return true;
            // Verify the existing download is still valid
            if (!CacheManager.validateDownload(s.id, s.suffix)) {
                console.warn(`[Downloads] Playlist: stale download for "${s.title}", will re-download`);
                return true;
            }
            return false;
        });

        if (songsToDownload.length === 0) return;

        set({
            playlistDownloadProgress: {
                playlistId: playlist.id,
                playlistName: playlist.name,
                total: songsToDownload.length,
                completed: 0,
                currentSongTitle: songsToDownload[0].title,
            },
        });
        syncDownloadNotification();

        let savedCount = 0;

        for (let i = 0; i < songsToDownload.length; i++) {
            if (playlistDownloadCancelled) {
                set({ playlistDownloadProgress: null });
                syncDownloadNotification(
                    savedCount > 0
                        ? `${playlist.name}: descarga cancelada (${savedCount} de ${songsToDownload.length})`
                        : null
                );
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
                },
            });
            syncDownloadNotification();

            try {
                // Protect BEFORE downloading so LRU never evicts this song
                CacheManager.addProtectedId(song.id);

                const streamUrl = subsonicApi.getStreamUrl(song.id);
                const remoteUrl = streamUrl;
                if (!remoteUrl) {
                    console.error(`[Downloads] Could not resolve stream URL for: ${song.title}, skipping`);
                    CacheManager.removeProtectedId(song.id);
                    continue;
                }
                if (!CacheManager.isOfflineDownloadSupportedUrl(remoteUrl)) {
                    unsupportedManifestCount++;
                    CacheManager.removeProtectedId(song.id);
                    continue;
                }
                // downloadSong returns validated file size directly (0 on failure)
                const fileSize = await CacheManager.downloadSong(song, remoteUrl);

                if (fileSize === 0) {
                    failedDownloadCount++;
                    CacheManager.removeProtectedId(song.id); // Unprotect on failure
                    continue;
                }

                const downloadedSong: DownloadedSong = {
                    song,
                    downloadedAt: Date.now(),
                    fileSize,
                };

                savedCount++;

                const newDownloads = { ...get().downloadedSongs, [song.id]: downloadedSong };
                set({ downloadedSongs: newDownloads });
                const { downloadsKey } = await getScopedStorageKeys();
                await AsyncStorage.setItem(downloadsKey, JSON.stringify(newDownloads));

                // Cache cover art for offline use
                if (song.coverArt) {
                    const coverUrl = subsonicApi.getCoverArtUrl(song.coverArt, 600);
                    if (coverUrl) {
                        CacheManager.downloadCoverArt(song.coverArt, coverUrl).catch(() => { });
                    }
                }

                if (shouldDownloadLyrics) {
                    const lyrics = await LyricsService.fetchLyricsForSong(song, {
                        allowNetwork: true,
                        preferCache: true,
                    }).catch((error) => {
                        console.warn(`[Downloads] Lyrics cache failed for "${song.title}":`, error);
                        return null;
                    });
                    if (lyrics) {
                        set({
                            offlineLyricsSongIds: {
                                ...get().offlineLyricsSongIds,
                                [song.id]: true,
                            },
                        });
                    }
                }
            } catch (error) {
                console.error(`[Downloads] Error downloading ${song.title}:`, error);
                CacheManager.removeProtectedId(song.id); // Unprotect on failure
            }
        }

        if (unsupportedManifestCount > 0) {
            console.warn(
                `[Downloads] Playlist "${playlist.name}": ${unsupportedManifestCount} canciones no se pudieron guardar offline porque el proveedor entrego URL de manifiesto (stream-only).`
            );
            set({
                failures: [
                    createFailure({
                        type: 'playlist',
                        title: playlist.name,
                        reason: `${unsupportedManifestCount} canciones no se pudieron guardar offline porque el proveedor entrego streaming solamente.`,
                        playlist,
                        songs,
                    }),
                    ...get().failures,
                ].slice(0, 25),
            });
        }
        if (failedDownloadCount > 0) {
            console.warn(
                `[Downloads] Playlist "${playlist.name}": ${failedDownloadCount} canciones fallaron al descargar (respuesta no valida o bloqueada por origen).`
            );
            set({
                failures: [
                    createFailure({
                        type: 'playlist',
                        title: playlist.name,
                        reason: `${failedDownloadCount} canciones fallaron al descargar correctamente.`,
                        playlist,
                        songs,
                    }),
                    ...get().failures,
                ].slice(0, 25),
            });
        }

        const skipped = unsupportedManifestCount + failedDownloadCount;
        const summary = skipped > 0
            ? `${playlist.name}: ${savedCount} de ${songsToDownload.length} canciones (${skipped} con errores)`
            : `${playlist.name}: ${savedCount} canciones listas sin conexión`;

        set({ playlistDownloadProgress: null });
        syncDownloadNotification(summary);
    },

    removeDownload: async (songId: string) => {
        try {
            // Unprotect before removing so LRU can reclaim if needed
            CacheManager.removeProtectedId(songId);
            await CacheManager.removeSong(songId);

            const newDownloads = { ...get().downloadedSongs };
            delete newDownloads[songId];
            set({ downloadedSongs: newDownloads });
            const { downloadsKey } = await getScopedStorageKeys();
            await AsyncStorage.setItem(downloadsKey, JSON.stringify(newDownloads));
        } catch (error) {
            console.error('[Downloads] Error removing download:', error);
        }
    },

    removePlaylistDownload: async (playlistId: string) => {
        try {
            const newPlaylists = { ...get().downloadedPlaylists };
            delete newPlaylists[playlistId];
            set({ downloadedPlaylists: newPlaylists });
            const { playlistsKey } = await getScopedStorageKeys();
            await AsyncStorage.setItem(playlistsKey, JSON.stringify(newPlaylists));
        } catch (error) {
            console.error('[Downloads] Error removing playlist info:', error);
        }
    },

    removeAllDownloads: async () => {
        try {
            CacheManager.clearProtectedIds();
            await CacheManager.clearAll();
            set({ downloadedSongs: {}, downloadedPlaylists: {}, offlineLyricsSongIds: {}, failures: [] });
            const { downloadsKey, playlistsKey } = await getScopedStorageKeys();
            await AsyncStorage.removeItem(downloadsKey);
            await AsyncStorage.removeItem(playlistsKey);
        } catch (error) {
            console.error('[Downloads] Error removing all downloads:', error);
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
            getScopedStorageKeys()
                .then(({ downloadsKey }) => AsyncStorage.setItem(downloadsKey, JSON.stringify(newDownloads)))
                .catch(() => { });
        }
        return isValid;
    },

    getTotalSize: () => {
        const { downloadedSongs } = get();
        return Object.values(downloadedSongs).reduce((total, d) => total + d.fileSize, 0);
    },

    cancelPlaylistDownload: () => {
        playlistDownloadCancelled = true;
        // La cancelación no es inmediata: hay que esperar a que termine la canción
        // en curso, así que damos señal en la notificación mientras tanto.
        if (downloadNotificationVisible) {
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
            await get().downloadSong(failure.song);
            return;
        }
        if (failure.type === 'playlist' && failure.playlist && failure.songs) {
            await get().downloadPlaylist(failure.playlist, failure.songs);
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
            const { playlistsKey } = await getScopedStorageKeys();
            await AsyncStorage.setItem(playlistsKey, JSON.stringify(next));
        } catch (e) {
            console.warn('[Downloads] refreshCachedPlaylistIfAny failed:', e);
        }
    },

    syncAutoDownloadPlaylists: async () => {
        const net = useNetworkStore.getState();
        const config = useConfigStore.getState();
        const auth = useAuthStore.getState();
        // Mitigate mobile data usage: avoid auto-download on cellular or poor links.
        if (net.isOffline || net.isCellular || net.isPoorConnection) return;
        if (config.appMode === 'cloud' && !config.isConfigured) return;

        const entries = Object.values(get().downloadedPlaylists);
        if (entries.length === 0) return;

        for (const cached of entries) {
            try {
                const remote = await subsonicApi.getPlaylist(cached.playlist.id);
                await get().downloadPlaylist(remote.playlist, remote.songs);
            } catch (e) {
                console.warn(`[Downloads] auto-sync playlist failed: ${cached.playlist.name}`, e);
            }
        }
    },
}));

// Botón "Cancelar" de la notificación → misma ruta que el botón de la app.
onDownloadNotificationCancel(() => {
    useDownloadStore.getState().cancelPlaylistDownload();
});
