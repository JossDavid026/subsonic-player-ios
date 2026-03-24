/**
 * localMetadataStore.ts
 *
 * Persists user-edited metadata overrides for local songs, albums, and artists.
 * All data is stored in AsyncStorage so it survives app restarts.
 *
 * Override layers:
 *  - songOverrides:   keyed by song.id   → partial Song fields + optional coverArtUri
 *  - albumOverrides:  keyed by album.id  → partial Album fields + optional coverArtUri
 *  - artistOverrides: keyed by artist.id → partial Artist fields + optional coverArtUri
 */

import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ---- Types ----

export interface SongMetadataOverride {
    title?: string;
    artist?: string;
    album?: string;
    track?: number;
    year?: number;
    genre?: string;
    /** Local file URI for custom artwork (e.g. content:// or file://) */
    coverArtUri?: string | null;
}

export interface AlbumMetadataOverride {
    name?: string;
    artist?: string;
    year?: number;
    genre?: string;
    /** Local file URI for custom artwork */
    coverArtUri?: string | null;
}

export interface ArtistMetadataOverride {
    name?: string;
    /** Local file URI for custom artist image */
    coverArtUri?: string | null;
}

interface LocalMetadataStore {
    songOverrides: Record<string, SongMetadataOverride>;
    albumOverrides: Record<string, AlbumMetadataOverride>;
    artistOverrides: Record<string, ArtistMetadataOverride>;

    /** Load all overrides from AsyncStorage (call once at app startup) */
    loadOverrides: () => Promise<void>;

    /** Save/merge a song metadata override */
    setSongOverride: (songId: string, override: SongMetadataOverride) => Promise<void>;

    /** Save/merge an album metadata override */
    setAlbumOverride: (albumId: string, override: AlbumMetadataOverride) => Promise<void>;

    /** Save/merge an artist metadata override */
    setArtistOverride: (artistId: string, override: ArtistMetadataOverride) => Promise<void>;

    /** Remove all overrides for a song */
    clearSongOverride: (songId: string) => Promise<void>;

    /** Remove all overrides for an album */
    clearAlbumOverride: (albumId: string) => Promise<void>;

    /** Remove all overrides for an artist */
    clearArtistOverride: (artistId: string) => Promise<void>;

    /** Get the effective cover art URI for a song (override takes priority) */
    getSongCoverArtUri: (songId: string) => string | null | undefined;

    /** Get the effective cover art URI for an album */
    getAlbumCoverArtUri: (albumId: string) => string | null | undefined;

    /** Get the effective cover art URI for an artist */
    getArtistCoverArtUri: (artistId: string) => string | null | undefined;
}

// ---- AsyncStorage keys ----
const SONG_OVERRIDES_KEY = '@local_metadata_songs_v1';
const ALBUM_OVERRIDES_KEY = '@local_metadata_albums_v1';
const ARTIST_OVERRIDES_KEY = '@local_metadata_artists_v1';

// ---- Store ----

export const useLocalMetadataStore = create<LocalMetadataStore>((set, get) => ({
    songOverrides: {},
    albumOverrides: {},
    artistOverrides: {},

    loadOverrides: async () => {
        try {
            const [songsRaw, albumsRaw, artistsRaw] = await AsyncStorage.multiGet([
                SONG_OVERRIDES_KEY,
                ALBUM_OVERRIDES_KEY,
                ARTIST_OVERRIDES_KEY,
            ]);
            set({
                songOverrides: songsRaw[1] ? JSON.parse(songsRaw[1]) : {},
                albumOverrides: albumsRaw[1] ? JSON.parse(albumsRaw[1]) : {},
                artistOverrides: artistsRaw[1] ? JSON.parse(artistsRaw[1]) : {},
            });
        } catch (error) {
            console.error('[LocalMetadata] Error loading overrides:', error);
        }
    },

    setSongOverride: async (songId, override) => {
        const current = get().songOverrides;
        const updated = {
            ...current,
            [songId]: { ...(current[songId] || {}), ...override },
        };
        set({ songOverrides: updated });
        try {
            await AsyncStorage.setItem(SONG_OVERRIDES_KEY, JSON.stringify(updated));
        } catch (error) {
            console.error('[LocalMetadata] Error saving song override:', error);
        }
    },

    setAlbumOverride: async (albumId, override) => {
        const current = get().albumOverrides;
        const updated = {
            ...current,
            [albumId]: { ...(current[albumId] || {}), ...override },
        };
        set({ albumOverrides: updated });
        try {
            await AsyncStorage.setItem(ALBUM_OVERRIDES_KEY, JSON.stringify(updated));
        } catch (error) {
            console.error('[LocalMetadata] Error saving album override:', error);
        }
    },

    setArtistOverride: async (artistId, override) => {
        const current = get().artistOverrides;
        const updated = {
            ...current,
            [artistId]: { ...(current[artistId] || {}), ...override },
        };
        set({ artistOverrides: updated });
        try {
            await AsyncStorage.setItem(ARTIST_OVERRIDES_KEY, JSON.stringify(updated));
        } catch (error) {
            console.error('[LocalMetadata] Error saving artist override:', error);
        }
    },

    clearSongOverride: async (songId) => {
        const current = { ...get().songOverrides };
        delete current[songId];
        set({ songOverrides: current });
        try {
            await AsyncStorage.setItem(SONG_OVERRIDES_KEY, JSON.stringify(current));
        } catch (error) {
            console.error('[LocalMetadata] Error clearing song override:', error);
        }
    },

    clearAlbumOverride: async (albumId) => {
        const current = { ...get().albumOverrides };
        delete current[albumId];
        set({ albumOverrides: current });
        try {
            await AsyncStorage.setItem(ALBUM_OVERRIDES_KEY, JSON.stringify(current));
        } catch (error) {
            console.error('[LocalMetadata] Error clearing album override:', error);
        }
    },

    clearArtistOverride: async (artistId) => {
        const current = { ...get().artistOverrides };
        delete current[artistId];
        set({ artistOverrides: current });
        try {
            await AsyncStorage.setItem(ARTIST_OVERRIDES_KEY, JSON.stringify(current));
        } catch (error) {
            console.error('[LocalMetadata] Error clearing artist override:', error);
        }
    },

    getSongCoverArtUri: (songId) => {
        return get().songOverrides[songId]?.coverArtUri;
    },

    getAlbumCoverArtUri: (albumId) => {
        return get().albumOverrides[albumId]?.coverArtUri;
    },

    getArtistCoverArtUri: (artistId) => {
        return get().artistOverrides[artistId]?.coverArtUri;
    },
}));

export default useLocalMetadataStore;
