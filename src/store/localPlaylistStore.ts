/**
 * localPlaylistStore.ts
 *
 * Manages playlists that are stored entirely on the device (AsyncStorage).
 * Used in local mode (appMode === 'local') where there is no Subsonic server.
 *
 * Each playlist stores the full Song objects so songs can be played without
 * any network access.
 */

import { create } from 'zustand';
import { accountStorage as AsyncStorage } from '../services/tvAccountStorage';
import type { Song, Playlist } from '../types';
import { getPlaylistDuplicateIndices } from '../utils/playlistDedupe';

// ---- Types ----

export interface LocalPlaylist {
    /** Unique ID, prefixed with 'local-playlist-' */
    id: string;
    name: string;
    songs: Song[];
    createdAt: number;
    updatedAt: number;
    /** Optional custom cover image URI */
    coverArtUri?: string | null;
}

interface LocalPlaylistStore {
    playlists: LocalPlaylist[];

    /** Load all local playlists from AsyncStorage */
    loadPlaylists: () => Promise<void>;

    /** Create a new empty local playlist */
    createPlaylist: (name: string) => Promise<LocalPlaylist>;

    /** Delete a local playlist by id */
    deletePlaylist: (playlistId: string) => Promise<void>;

    /** Rename a local playlist */
    renamePlaylist: (playlistId: string, newName: string) => Promise<void>;

    /** Add a single song to a local playlist (no-op if already present) */
    addSong: (playlistId: string, song: Song) => Promise<void>;

    /** Add multiple songs to a local playlist */
    addSongs: (playlistId: string, songs: Song[]) => Promise<void>;

    /** Remove a song at a specific index from a local playlist */
    removeSongAtIndex: (playlistId: string, index: number) => Promise<void>;
    /** Reorder songs inside a local playlist */
    reorderSongs: (playlistId: string, fromIndex: number, toIndex: number) => Promise<void>;

    /** Remove duplicate entries (same id or same title+artist+duration). Returns how many were removed. */
    dedupePlaylist: (playlistId: string) => Promise<number>;

    /** Get a single playlist by id */
    getPlaylist: (playlistId: string) => LocalPlaylist | undefined;

    /** Convert a LocalPlaylist to the shared Playlist type for UI compatibility */
    toPlaylist: (lp: LocalPlaylist) => Playlist;
}

// ---- AsyncStorage key ----
const LOCAL_PLAYLISTS_KEY = '@local_playlists_v1';

// ---- Helpers ----

function generateId(): string {
    return `local-playlist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function persist(playlists: LocalPlaylist[]): Promise<void> {
    await AsyncStorage.setItem(LOCAL_PLAYLISTS_KEY, JSON.stringify(playlists));
}

// ---- Store ----

export const useLocalPlaylistStore = create<LocalPlaylistStore>((set, get) => ({
    playlists: [],

    loadPlaylists: async () => {
        try {
            const raw = await AsyncStorage.getItem(LOCAL_PLAYLISTS_KEY);
            if (raw) {
                set({ playlists: JSON.parse(raw) });
            }
        } catch (error) {
            console.error('[LocalPlaylist] Error loading playlists:', error);
        }
    },

    createPlaylist: async (name: string) => {
        const newPlaylist: LocalPlaylist = {
            id: generateId(),
            name: name.trim(),
            songs: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        const updated = [...get().playlists, newPlaylist];
        set({ playlists: updated });
        await persist(updated);
        return newPlaylist;
    },

    deletePlaylist: async (playlistId: string) => {
        const updated = get().playlists.filter(p => p.id !== playlistId);
        set({ playlists: updated });
        await persist(updated);
    },

    renamePlaylist: async (playlistId: string, newName: string) => {
        const updated = get().playlists.map(p =>
            p.id === playlistId
                ? { ...p, name: newName.trim(), updatedAt: Date.now() }
                : p
        );
        set({ playlists: updated });
        await persist(updated);
    },

    addSong: async (playlistId: string, song: Song) => {
        const updated = get().playlists.map(p => {
            if (p.id !== playlistId) return p;
            // Avoid duplicates
            if (p.songs.some(s => s.id === song.id)) return p;
            return { ...p, songs: [...p.songs, song], updatedAt: Date.now() };
        });
        set({ playlists: updated });
        await persist(updated);
    },

    addSongs: async (playlistId: string, songs: Song[]) => {
        const updated = get().playlists.map(p => {
            if (p.id !== playlistId) return p;
            const existingIds = new Set(p.songs.map(s => s.id));
            const newSongs = songs.filter(s => !existingIds.has(s.id));
            if (newSongs.length === 0) return p;
            return { ...p, songs: [...p.songs, ...newSongs], updatedAt: Date.now() };
        });
        set({ playlists: updated });
        await persist(updated);
    },

    removeSongAtIndex: async (playlistId: string, index: number) => {
        const updated = get().playlists.map(p => {
            if (p.id !== playlistId) return p;
            const newSongs = [...p.songs];
            newSongs.splice(index, 1);
            return { ...p, songs: newSongs, updatedAt: Date.now() };
        });
        set({ playlists: updated });
        await persist(updated);
    },

    reorderSongs: async (playlistId: string, fromIndex: number, toIndex: number) => {
        if (fromIndex === toIndex) return;
        const updated = get().playlists.map(p => {
            if (p.id !== playlistId) return p;
            const nextSongs = [...p.songs];
            if (
                fromIndex < 0 ||
                toIndex < 0 ||
                fromIndex >= nextSongs.length ||
                toIndex >= nextSongs.length
            ) {
                return p;
            }
            const [moved] = nextSongs.splice(fromIndex, 1);
            nextSongs.splice(toIndex, 0, moved);
            return { ...p, songs: nextSongs, updatedAt: Date.now() };
        });
        set({ playlists: updated });
        await persist(updated);
    },

    dedupePlaylist: async (playlistId: string) => {
        const p = get().playlists.find((x) => x.id === playlistId);
        if (!p || p.songs.length === 0) return 0;
        const removeIdx = new Set(getPlaylistDuplicateIndices(p.songs));
        if (removeIdx.size === 0) return 0;
        const nextSongs = p.songs.filter((_, i) => !removeIdx.has(i));
        const updated = get().playlists.map((pl) =>
            pl.id === playlistId ? { ...pl, songs: nextSongs, updatedAt: Date.now() } : pl
        );
        set({ playlists: updated });
        await persist(updated);
        return removeIdx.size;
    },

    getPlaylist: (playlistId: string) => {
        return get().playlists.find(p => p.id === playlistId);
    },

    toPlaylist: (lp: LocalPlaylist): Playlist => ({
        id: lp.id,
        name: lp.name,
        songCount: lp.songs.length,
        duration: lp.songs.reduce((sum, s) => sum + (s.duration || 0), 0),
        created: new Date(lp.createdAt).toISOString(),
        changed: new Date(lp.updatedAt).toISOString(),
        coverArt: lp.coverArtUri ?? undefined,
    }),
}));

export default useLocalPlaylistStore;
