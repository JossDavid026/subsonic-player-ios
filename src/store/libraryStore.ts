import { create } from 'zustand/react';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { readAsStringAsync, StorageAccessFramework } from 'expo-file-system/legacy';
import type { Artist, Album, Playlist, Song, SearchResult, GlobalSearchSnapshot, GlobalSearchResults, GlobalSearchPlaylist } from '../types';
import { getPlaylistDuplicateIndices } from '../utils/playlistDedupe';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';
import { useConfigStore } from './configStore';
import { useAuthStore } from './authStore';
import { useLocalMetadataStore } from './localMetadataStore';
import { useLocalPlaylistStore } from './localPlaylistStore';
import { useNetworkStore } from './networkStore';
import { usePlayerStore } from './playerStore';

/** Encode local gallery URIs as data URLs so playlist-cloud can store a portable cover (Postgres TEXT). */
async function playlistCoverUriForCloud(uri: string | null): Promise<string | null> {
    if (uri === null) return null;
    const u = uri.trim();
    if (!u) return null;
    if (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:')) return u;
    try {
        const base64 = await readAsStringAsync(u, { encoding: 'base64' });
        const lower = u.toLowerCase();
        const mime = lower.endsWith('.png') ? 'image/png' : 'image/jpeg';
        return `data:${mime};base64,${base64}`;
    } catch {
        return u;
    }
}

function guessMimeFromUri(uri: string): string {
    const lower = uri.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
}

const AUTH_TOKEN_KEY = 'auth_token';
const AUTH_USER_KEY = 'auth_user';
const CUSTOM_PLAYLIST_IMAGES_KEY = 'customPlaylistImages';
const PLAYLIST_FETCH_TIMEOUT_MS = 7000;
const MAX_PLAYLIST_COVER_WARMUP = 12;

async function isTidalPlaylistSessionReady(): Promise<boolean> {
    const config = useConfigStore.getState();
    if (config.appMode !== 'tidal') return true;
    const tokenFromState = useAuthStore.getState().token;
    if (tokenFromState) return true;
    const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
    return Boolean(token);
}

async function waitForTidalPlaylistSessionReady(timeoutMs: number = 1200): Promise<boolean> {
    const startedAt = Date.now();
    let firstAttempt = true;
    while (Date.now() - startedAt < timeoutMs) {
        if (await isTidalPlaylistSessionReady()) return true;
        if (!firstAttempt) {
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
        firstAttempt = false;
    }
    return isTidalPlaylistSessionReady();
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label}_timeout`)), timeoutMs);
    });
    try {
        return await Promise.race([promise, timeoutPromise]);
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

async function getCustomPlaylistImagesScopedKey(): Promise<string> {
    const cfg = useConfigStore.getState();
    let userScope = 'guest';
    try {
        const raw = await AsyncStorage.getItem(AUTH_USER_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        const email = String(parsed?.email || '').trim().toLowerCase();
        if (email) userScope = email;
    } catch {
        // Ignore parse/storage issues and keep guest scope.
    }

    if (cfg.appMode === 'tidal') return `${CUSTOM_PLAYLIST_IMAGES_KEY}:tidal:${userScope}`;
    if (cfg.appMode === 'cloud') {
        const server = String(cfg.serverConfig?.url || 'no-server')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_');
        return `${CUSTOM_PLAYLIST_IMAGES_KEY}:cloud:${userScope}:${server}`;
    }
    if (cfg.appMode === 'local') {
        const local = String(cfg.localLibraryPath || 'no-local-path')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_');
        return `${CUSTOM_PLAYLIST_IMAGES_KEY}:local:${userScope}:${local}`;
    }
    return `${CUSTOM_PLAYLIST_IMAGES_KEY}:generic:${userScope}`;
}

// ---- Types ----

interface LibraryStore {
    // Data
    artists: Artist[];
    albums: Album[];
    playlists: Playlist[];
    customPlaylistImages: Record<string, string>;
    localSongs: Song[]; // Added to store scanned local songs
    frequentAlbums: Album[];

    // Loading states
    isLoadingArtists: boolean;
    isLoadingAlbums: boolean;
    isLoadingPlaylists: boolean;

    // Setters
    setArtists: (artists: Artist[]) => void;
    setAlbums: (albums: Album[]) => void;
    setPlaylists: (playlists: Playlist[]) => void;
    setFrequentAlbums: (albums: Album[]) => void;

    // Fetch actions
    fetchArtists: () => Promise<void>;
    fetchAlbums: () => Promise<void>;
    fetchPlaylists: () => Promise<void>;
    fetchAlbumSongs: (albumId: string) => Promise<Song[]>;
    fetchArtistAlbums: (artistId: string) => Promise<Album[]>;
    search: (query: string) => Promise<SearchResult>;
    searchGlobal: (
        query: string,
        options?: { onUpdate?: (snapshot: GlobalSearchSnapshot) => void }
    ) => Promise<GlobalSearchSnapshot>;
    scanLocalLibrary: (path?: string | null) => Promise<void>;
    /** Instantly re-apply stored metadata overrides to the current in-memory library
     *  without re-scanning the filesystem. Much faster than a full scanLocalLibrary. */
    applyLocalMetadataOverrides: () => void;

    // Playlist actions
    createPlaylist: (name: string) => Promise<void>;
    deletePlaylist: (playlistId: string) => Promise<void>;
    updatePlaylistName: (playlistId: string, newName: string) => Promise<void>;
    addSongToPlaylist: (playlistId: string, songId: string) => Promise<void>;
    addSongsToPlaylist: (playlistId: string, songIds: string[]) => Promise<void>;
    removeSongFromPlaylist: (playlistId: string, songIndex: number) => Promise<boolean>;
    reorderPlaylistSongs: (playlistId: string, songs: Song[], fromIndex: number, toIndex: number) => Promise<boolean>;
    /** Quita duplicados (mismo id o mismo título+artista+duración). Devuelve cuántos se quitaron. */
    removeDuplicateSongsFromPlaylist: (playlistId: string, songs: Song[]) => Promise<number>;
    setCustomPlaylistImage: (playlistId: string, uri: string | null) => Promise<void>;
    loadCustomPlaylistImages: () => Promise<void>;
}

// ---- Store ----

function normalizeSearchTerm(value: string): string {
    return value.trim().toLowerCase();
}

function includesSearchValue(fields: Array<string | undefined | null>, query: string): boolean {
    return fields.some((field) => String(field || '').toLowerCase().includes(query));
}

function buildEmptyGlobalResults(): GlobalSearchResults {
    return {
        recentSongs: [],
        localSongs: [],
        localAlbums: [],
        localArtists: [],
        localPlaylists: [],
        remoteSongs: [],
        remoteAlbums: [],
        remoteArtists: [],
        remotePlaylists: [],
    };
}

function uniqueSongs(items: Song[]): Song[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}

function uniqueAlbums(items: Album[]): Album[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}

function uniqueArtists(items: Artist[]): Artist[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}

function uniquePlaylists(items: Playlist[]): Playlist[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}

export const useLibraryStore = create<LibraryStore>()(
    persist(
        (set, get) => ({
    artists: [],
    albums: [],
    playlists: [],
    customPlaylistImages: {},
    localSongs: [],
    frequentAlbums: [],

    isLoadingArtists: false,
    isLoadingAlbums: false,
    isLoadingPlaylists: false,

    setArtists: (artists: Artist[]) => {
        set({ artists });
    },

    setAlbums: (albums: Album[]) => {
        set({ albums });
    },

    setPlaylists: (playlists: Playlist[]) => {
        set({ playlists });
    },

    setFrequentAlbums: (frequentAlbums: Album[]) => {
        set({ frequentAlbums });
    },

    // ---- Fetch actions ----

    fetchArtists: async () => {
        set({ isLoadingArtists: true });
        try {
            const artists = await subsonicApi.getArtists();
            set({ artists });
        } catch (error) {
            console.error('Error fetching artists:', error);
        } finally {
            set({ isLoadingArtists: false });
        }
    },

    fetchAlbums: async () => {
        set({ isLoadingAlbums: true });
        try {
            const size = useConfigStore.getState().appMode === 'tidal' ? 18 : 50;
            const albums = await subsonicApi.getAlbums('newest', size);
            set({ albums });
        } catch (error) {
            console.error('Error fetching albums:', error);
        } finally {
            set({ isLoadingAlbums: false });
        }
    },

    fetchPlaylists: async () => {
        set({ isLoadingPlaylists: true });
        try {
            if (!(await waitForTidalPlaylistSessionReady())) {
                set({ playlists: [] });
                return;
            }
            const playlists = await withTimeout(
                subsonicApi.getPlaylists(),
                PLAYLIST_FETCH_TIMEOUT_MS,
                'playlists_fetch'
            );
            const safePlaylists = Array.isArray(playlists) ? playlists : [];
            set({ playlists: safePlaylists });

            const net = useNetworkStore.getState();
            if (!net.isOffline && !net.isPoorConnection) {
                const candidates = safePlaylists
                    .filter((playlist) => typeof playlist?.coverArt === 'string' && /^https?:\/\//i.test(playlist.coverArt))
                    .slice(0, MAX_PLAYLIST_COVER_WARMUP);
                if (candidates.length > 0) {
                    setTimeout(() => {
                        candidates.forEach((playlist) => {
                            CacheManager.cachePlaylistCover(playlist.id, String(playlist.coverArt)).catch(() => { });
                        });
                    }, 250);
                }
            }
        } catch (error) {
            console.error('Error fetching playlists:', error);
        } finally {
            set({ isLoadingPlaylists: false });
        }
    },

    fetchAlbumSongs: async (albumId: string): Promise<Song[]> => {
        try {
            const { songs } = await subsonicApi.getAlbum(albumId);
            return songs;
        } catch (error) {
            console.error('Error fetching album songs:', error);
            return [];
        }
    },

    fetchArtistAlbums: async (artistId: string): Promise<Album[]> => {
        try {
            const { albums } = await subsonicApi.getArtist(artistId);
            return albums;
        } catch (error) {
            console.error('Error fetching artist albums:', error);
            return [];
        }
    },

    search: async (query: string): Promise<SearchResult> => {
        try {
            return await subsonicApi.search(query);
        } catch (error) {
            console.error('Error searching:', error);
            return {};
        }
    },

    searchGlobal: async (query: string, options) => {
        const normalizedQuery = normalizeSearchTerm(query);
        const { appMode } = useConfigStore.getState();
        const { isOffline, isPoorConnection } = useNetworkStore.getState();
        const localPlaylists = useLocalPlaylistStore.getState().playlists;
        const playbackHistory = usePlayerStore.getState().playbackHistory;
        const current = get();

        const recentSongs = uniqueSongs(
            playbackHistory
                .map((entry) => entry.song)
                .filter((song) => includesSearchValue([song.title, song.artist, song.album], normalizedQuery))
        ).slice(0, 8);

        const localSongs = current.localSongs.filter((song) =>
            includesSearchValue([song.title, song.artist, song.album], normalizedQuery)
        );
        const localAlbums = current.albums.filter((album) =>
            album.id.startsWith('local-') &&
            includesSearchValue([album.name, album.artist, album.genre], normalizedQuery)
        );
        const localArtists = current.artists.filter((artist) =>
            artist.id.startsWith('local-') &&
            includesSearchValue([artist.name], normalizedQuery)
        );
        const matchedLocalPlaylists = localPlaylists
            .filter((playlist) => includesSearchValue([playlist.name], normalizedQuery))
            .map((playlist) => useLocalPlaylistStore.getState().toPlaylist(playlist));

        const includeLocalCatalog = appMode === 'local';
        const includeRemoteCatalog = appMode === 'cloud' || appMode === 'tidal';

        const baseResults: GlobalSearchResults = {
            ...buildEmptyGlobalResults(),
            recentSongs,
            localSongs: includeLocalCatalog ? uniqueSongs(localSongs) : [],
            localAlbums: includeLocalCatalog ? uniqueAlbums(localAlbums) : [],
            localArtists: includeLocalCatalog ? uniqueArtists(localArtists) : [],
            localPlaylists: includeLocalCatalog ? uniquePlaylists(matchedLocalPlaylists) : [],
        };

        const remotePlaylistSource: GlobalSearchPlaylist['source'] = appMode === 'tidal' ? 'tidal' : 'navidrome';
        const remotePlaylists = current.playlists
            .filter((playlist) => includesSearchValue([playlist.name, playlist.comment, playlist.owner], normalizedQuery))
            .map((playlist) => ({ playlist, source: remotePlaylistSource }));

        const initialSnapshot: GlobalSearchSnapshot = {
            results: {
                ...baseResults,
                remotePlaylists: includeRemoteCatalog && !isOffline ? remotePlaylists : [],
            },
            meta: {
                query,
                appMode,
                isOffline,
                isPoorConnection,
                completedSources: ['recent', includeLocalCatalog ? 'local' : 'mode-current', 'playlists'],
                pendingSources: includeRemoteCatalog && !isOffline ? ['remote-search'] : [],
            },
        };
        options?.onUpdate?.(initialSnapshot);

        if (!includeRemoteCatalog || isOffline) {
            return initialSnapshot;
        }

        const shouldDeferRemote = isPoorConnection && (
            baseResults.localSongs.length +
            baseResults.localAlbums.length +
            baseResults.localArtists.length +
            baseResults.localPlaylists.length +
            baseResults.recentSongs.length
        ) >= 6;

        if (shouldDeferRemote) {
            return {
                ...initialSnapshot,
                meta: {
                    ...initialSnapshot.meta,
                    completedSources: [...initialSnapshot.meta.completedSources, 'priority-local'],
                    pendingSources: ['remote-search'],
                },
            };
        }

        try {
            const remote = await subsonicApi.search(query.trim(), 20);
            return {
                results: {
                    ...initialSnapshot.results,
                    remoteSongs: uniqueSongs(remote.song || []),
                    remoteAlbums: uniqueAlbums(remote.album || []),
                    remoteArtists: uniqueArtists(remote.artist || []),
                    remotePlaylists,
                },
                meta: {
                    ...initialSnapshot.meta,
                    completedSources: [...initialSnapshot.meta.completedSources, 'remote-search'],
                    pendingSources: [],
                },
            };
        } catch (error) {
            console.error('Error in global search:', error);
            return {
                ...initialSnapshot,
                meta: {
                    ...initialSnapshot.meta,
                    completedSources: [...initialSnapshot.meta.completedSources, 'remote-search-error'],
                    pendingSources: [],
                },
            };
        }
    },

    scanLocalLibrary: async (pathInput?: string | null) => {
        const path = pathInput !== undefined ? pathInput : useConfigStore.getState().localLibraryPath;
        if (!path) {
            set({ localSongs: [] });
            return;
        }

        set({ isLoadingAlbums: true, isLoadingArtists: true });

        const audioExtensions = ['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.m4b'];
        const isAudioFile = (uri: string) => {
            const lower = uri.toLowerCase();
            return audioExtensions.some(ext => lower.endsWith(ext));
        };

        // Helper to extract a fallback title from SAF URI
        const fallbackTitleFromUri = (fileUri: string) => {
            const decoded = decodeURIComponent(fileUri);
            const parts = decoded.split('/');
            const rawName = parts[parts.length - 1] || 'Unknown';
            return rawName.substring(0, rawName.lastIndexOf('.')) || rawName;
        };

        // Phase 1: Discover all audio file URIs via SAF
        const audioFileUris: string[] = [];
        const dirsToScan = [path];

        try {
            while (dirsToScan.length > 0) {
                const currentDir = dirsToScan.pop()!;
                const files = await StorageAccessFramework.readDirectoryAsync(currentDir);

                for (const fileUri of files) {
                    if (isAudioFile(fileUri)) {
                        audioFileUris.push(fileUri);
                    } else if (!fileUri.toLowerCase().includes('.')) {
                        dirsToScan.push(fileUri);
                    }
                }
            }
        } catch (error) {
            console.error('Error scanning directories:', error);
            set({ isLoadingAlbums: false, isLoadingArtists: false });
            return;
        }

        console.log(`[LocalScan] Found ${audioFileUris.length} audio files. Extracting metadata...`);

        // Phase 2: Extract metadata in batches using native module
        const { NativeModules } = require('react-native');
        const MusicMetadata = NativeModules.MusicMetadataModule;

        const BATCH_SIZE = 50;
        const localSongs: Song[] = [];
        const artistMap: Record<string, Artist> = {};
        const albumMap: Record<string, Album> = {};
        let idCounter = 1;

        for (let i = 0; i < audioFileUris.length; i += BATCH_SIZE) {
            const batch = audioFileUris.slice(i, i + BATCH_SIZE);

            try {
                const results = await MusicMetadata.getMetadataBatch(batch);

                for (let j = 0; j < results.length; j++) {
                    const meta = results[j];
                    const fileUri = batch[j];

                    const title = meta.title || fallbackTitleFromUri(fileUri);
                    const artist = meta.artist || meta.albumArtist || 'Unknown Artist';
                    const album = meta.album || 'Unknown Album';
                    const durationSec = Math.round((meta.durationMs || 0) / 1000);
                    const year = meta.year ? parseInt(meta.year, 10) : undefined;
                    const track = meta.track ? parseInt(meta.track, 10) : undefined;
                    const genre = meta.genre || undefined;

                    const artistId = `local-artist-${artist}`;
                    const albumId = `local-album-${artist}-${album}`;
                    const songId = `local-${idCounter++}`;

                    // Track unique artists
                    if (!artistMap[artistId]) {
                        artistMap[artistId] = { id: artistId, name: artist, albumCount: 0 };
                    }

                    // Track unique albums
                    if (!albumMap[albumId]) {
                        albumMap[albumId] = {
                            id: albumId,
                            name: album,
                            artist: artist,
                            artistId: artistId,
                            songCount: 0,
                            duration: 0,
                            year: year,
                            genre: genre,
                        };
                        artistMap[artistId].albumCount! += 1;
                    }

                    albumMap[albumId].songCount! += 1;
                    albumMap[albumId].duration! += durationSec;

                    localSongs.push({
                        id: songId,
                        parent: albumId,
                        isDir: false,
                        title: title,
                        album: album,
                        albumId: albumId,
                        artist: artist,
                        artistId: artistId,
                        duration: durationSec,
                        track: track,
                        year: year,
                        genre: genre,
                        path: fileUri,
                    });
                }
            } catch (batchError) {
                console.error(`[LocalScan] Error processing batch at index ${i}:`, batchError);
            }
        }

        console.log(`[LocalScan] Complete: ${localSongs.length} songs, ${Object.keys(artistMap).length} artists, ${Object.keys(albumMap).length} albums`);

        // Apply stored metadata overrides
        const { songOverrides, albumOverrides, artistOverrides } = useLocalMetadataStore.getState();

        // Apply song overrides
        const finalSongs = localSongs.map(song => {
            const override = songOverrides[song.id];
            if (!override) return song;
            return {
                ...song,
                title: override.title ?? song.title,
                artist: override.artist ?? song.artist,
                album: override.album ?? song.album,
                track: override.track ?? song.track,
                year: override.year ?? song.year,
                genre: override.genre ?? song.genre,
                // coverArtUri stored in override; expose via coverArt field for AlbumArt component
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : song.coverArt,
            };
        });

        // Apply album overrides
        const finalAlbums = Object.values(albumMap).map(alb => {
            const override = albumOverrides[alb.id];
            if (!override) return alb;
            return {
                ...alb,
                name: override.name ?? alb.name,
                artist: override.artist ?? alb.artist,
                year: override.year ?? alb.year,
                genre: override.genre ?? alb.genre,
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : alb.coverArt,
            };
        });

        // Apply artist overrides
        const finalArtists = Object.values(artistMap).map(art => {
            const override = artistOverrides[art.id];
            if (!override) return art;
            return {
                ...art,
                name: override.name ?? art.name,
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : art.coverArt,
            };
        });

        set({
            localSongs: finalSongs,
            artists: finalArtists.sort((a, b) => a.name.localeCompare(b.name)),
            albums: finalAlbums.sort((a, b) => a.name.localeCompare(b.name)),
        });

        set({ isLoadingAlbums: false, isLoadingArtists: false });
    },

    applyLocalMetadataOverrides: () => {
        const { localSongs, artists, albums } = get();
        const { songOverrides, albumOverrides, artistOverrides } = useLocalMetadataStore.getState();

        const finalSongs = localSongs.map(song => {
            const override = songOverrides[song.id];
            if (!override) return song;
            return {
                ...song,
                title: override.title ?? song.title,
                artist: override.artist ?? song.artist,
                album: override.album ?? song.album,
                track: override.track ?? song.track,
                year: override.year ?? song.year,
                genre: override.genre ?? song.genre,
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : song.coverArt,
            };
        });

        const finalAlbums = albums.map(alb => {
            const override = albumOverrides[alb.id];
            if (!override) return alb;
            return {
                ...alb,
                name: override.name ?? alb.name,
                artist: override.artist ?? alb.artist,
                year: override.year ?? alb.year,
                genre: override.genre ?? alb.genre,
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : alb.coverArt,
            };
        });

        const finalArtists = artists.map(art => {
            const override = artistOverrides[art.id];
            if (!override) return art;
            return {
                ...art,
                name: override.name ?? art.name,
                coverArt: override.coverArtUri !== undefined ? (override.coverArtUri ?? undefined) : art.coverArt,
            };
        });

        set({
            localSongs: finalSongs,
            artists: finalArtists.sort((a, b) => a.name.localeCompare(b.name)),
            albums: finalAlbums.sort((a, b) => a.name.localeCompare(b.name)),
        });
    },

    // ---- Playlist actions ----

    createPlaylist: async (name: string) => {
        try {
            if (!(await waitForTidalPlaylistSessionReady())) {
                return;
            }
            await subsonicApi.createPlaylist(name);
            await get().fetchPlaylists();
        } catch (error) {
            console.error('Error creating playlist:', error);
        }
    },

    deletePlaylist: async (playlistId: string) => {
        try {
            await subsonicApi.deletePlaylist(playlistId);
            await get().fetchPlaylists();
        } catch (error) {
            console.error('Error deleting playlist:', error);
        }
    },

    updatePlaylistName: async (playlistId: string, newName: string) => {
        try {
            await subsonicApi.updatePlaylist(playlistId, undefined, newName);
            await get().fetchPlaylists();
        } catch (error) {
            console.error('Error updating playlist name:', error);
        }
    },

    addSongToPlaylist: async (playlistId: string, songId: string) => {
        try {
            await subsonicApi.updatePlaylist(playlistId, songId);
            await get().fetchPlaylists();
        } catch (error) {
            console.error('Error adding song to playlist:', error);
        }
    },

    addSongsToPlaylist: async (playlistId: string, songIds: string[]) => {
        try {
            await subsonicApi.updatePlaylist(playlistId, songIds);
            await get().fetchPlaylists();
        } catch (error) {
            console.error('Error adding songs to playlist:', error);
        }
    },

    removeSongFromPlaylist: async (playlistId: string, songIndex: number) => {
        try {
            await subsonicApi.updatePlaylist(playlistId, undefined, undefined, undefined, songIndex);
            await get().fetchPlaylists();
            return true;
        } catch (error) {
            console.error('Error removing song from playlist:', error);
            return false;
        }
    },

    reorderPlaylistSongs: async (playlistId: string, songs: Song[], fromIndex: number, toIndex: number) => {
        if (fromIndex === toIndex) return true;
        if (
            fromIndex < 0 ||
            toIndex < 0 ||
            fromIndex >= songs.length ||
            toIndex >= songs.length
        ) {
            return false;
        }
        const reordered = [...songs];
        const [moved] = reordered.splice(fromIndex, 1);
        reordered.splice(toIndex, 0, moved);

        try {
            const removeIndexes = songs.map((_, idx) => idx).sort((a, b) => b - a);
            await subsonicApi.updatePlaylist(playlistId, undefined, undefined, undefined, removeIndexes);
            await subsonicApi.updatePlaylist(playlistId, reordered.map((song) => song.id));
            await get().fetchPlaylists();
            return true;
        } catch (error) {
            console.error('Error reordering playlist songs:', error);
            return false;
        }
    },

    removeDuplicateSongsFromPlaylist: async (playlistId: string, songs: Song[]) => {
        const indices = getPlaylistDuplicateIndices(songs);
        if (indices.length === 0) return 0;
        const descending = [...indices].sort((a, b) => b - a);
        try {
            for (const idx of descending) {
                await subsonicApi.updatePlaylist(playlistId, undefined, undefined, undefined, idx);
            }
            await get().fetchPlaylists();
            return indices.length;
        } catch (error) {
            console.error('Error removing duplicate songs from playlist:', error);
            return 0;
        }
    },

    setCustomPlaylistImage: async (playlistId: string, uri: string | null) => {
        try {
            const currentImages = get().customPlaylistImages;
            const newImages = { ...currentImages };
            if (uri) {
                newImages[playlistId] = uri;
            } else {
                delete newImages[playlistId];
            }
            set({ customPlaylistImages: newImages });
            const scopedKey = await getCustomPlaylistImagesScopedKey();
            await AsyncStorage.setItem(scopedKey, JSON.stringify(newImages));

            if (useConfigStore.getState().appMode === 'tidal') {
                if (uri && !uri.startsWith('http://') && !uri.startsWith('https://') && !uri.startsWith('data:')) {
                    await subsonicApi.uploadPlaylistCover(playlistId, useConfigStore.getState().tidalCloudUsername || 'david', {
                        uri,
                        type: guessMimeFromUri(uri),
                        name: 'playlist-cover',
                    });
                } else {
                    const forCloud = await playlistCoverUriForCloud(uri);
                    await subsonicApi.updatePlaylist(
                        playlistId,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        forCloud
                    );
                }
                await get().fetchPlaylists();
            }
        } catch (error) {
            console.error('Error saving custom playlist image:', error);
        }
    },

    loadCustomPlaylistImages: async () => {
        try {
            const scopedKey = await getCustomPlaylistImagesScopedKey();
            const stored = await AsyncStorage.getItem(scopedKey);
            if (stored) {
                set({ customPlaylistImages: JSON.parse(stored) });
                return;
            }
            // Fallback for previous versions that used a global key.
            const legacy = await AsyncStorage.getItem(CUSTOM_PLAYLIST_IMAGES_KEY);
            set({ customPlaylistImages: legacy ? JSON.parse(legacy) : {} });
        } catch (error) {
            console.error('Error loading custom playlist images:', error);
        }
    },
        }),
        {
            name: 'subsonic-library-cache',
            storage: createJSONStorage(() => AsyncStorage),
            partialize: (state) => ({
                artists: state.artists,
                albums: state.albums,
                playlists: state.playlists,
                frequentAlbums: state.frequentAlbums,
            }),
        }
    )
);

export default useLibraryStore;
