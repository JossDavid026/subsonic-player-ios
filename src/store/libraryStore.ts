import { create } from 'zustand/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import type { Artist, Album, Playlist, Song, SearchResult } from '../types';
import { subsonicApi } from '../api/subsonic';
import { useConfigStore } from './configStore';
import { useLocalMetadataStore } from './localMetadataStore';

// ---- Types ----

interface LibraryStore {
    // Data
    artists: Artist[];
    albums: Album[];
    playlists: Playlist[];
    customPlaylistImages: Record<string, string>;
    localSongs: Song[]; // Added to store scanned local songs

    // Loading states
    isLoadingArtists: boolean;
    isLoadingAlbums: boolean;
    isLoadingPlaylists: boolean;

    // Setters
    setArtists: (artists: Artist[]) => void;
    setAlbums: (albums: Album[]) => void;
    setPlaylists: (playlists: Playlist[]) => void;

    // Fetch actions
    fetchArtists: () => Promise<void>;
    fetchAlbums: () => Promise<void>;
    fetchPlaylists: () => Promise<void>;
    fetchAlbumSongs: (albumId: string) => Promise<Song[]>;
    fetchArtistAlbums: (artistId: string) => Promise<Album[]>;
    search: (query: string) => Promise<SearchResult>;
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
    removeSongFromPlaylist: (playlistId: string, songIndex: number) => Promise<void>;
    setCustomPlaylistImage: (playlistId: string, uri: string | null) => Promise<void>;
    loadCustomPlaylistImages: () => Promise<void>;
}

// ---- Store ----

export const useLibraryStore = create<LibraryStore>((set, get) => ({
    artists: [],
    albums: [],
    playlists: [],
    customPlaylistImages: {},
    localSongs: [],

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
            const albums = await subsonicApi.getAlbums('newest', 50);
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
            const playlists = await subsonicApi.getPlaylists();
            set({ playlists });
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
        } catch (error) {
            console.error('Error removing song from playlist:', error);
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
            await AsyncStorage.setItem('customPlaylistImages', JSON.stringify(newImages));
        } catch (error) {
            console.error('Error saving custom playlist image:', error);
        }
    },

    loadCustomPlaylistImages: async () => {
        try {
            const stored = await AsyncStorage.getItem('customPlaylistImages');
            if (stored) {
                set({ customPlaylistImages: JSON.parse(stored) });
            }
        } catch (error) {
            console.error('Error loading custom playlist images:', error);
        }
    },
}));

export default useLibraryStore;
