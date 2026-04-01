import { create } from 'zustand/react';
import type { Album, Artist } from '../types';
import { subsonicApi } from '../api/subsonic';
import { useConfigStore } from './configStore';

function canUseCloudFavorites(): boolean {
  const { appMode, hasTidalCloudCredentials } = useConfigStore.getState();
  return appMode === 'tidal' && hasTidalCloudCredentials;
}

interface FavoritesState {
  favoriteAlbums: Album[];
  followedArtists: Artist[];
  isLoading: boolean;
  pendingAlbumIds: string[];
  pendingArtistIds: string[];
  loadCloudFavorites: () => Promise<void>;
  toggleFavoriteAlbum: (album: Album) => Promise<boolean>;
  toggleFollowArtist: (artist: Artist) => Promise<boolean>;
  isAlbumFavorite: (id: string) => boolean;
  isArtistFollowed: (id: string) => boolean;
  isAlbumPending: (id: string) => boolean;
  isArtistPending: (id: string) => boolean;
  clear: () => void;
}

export const useFavoritesStore = create<FavoritesState>((set, get) => ({
  favoriteAlbums: [],
  followedArtists: [],
  isLoading: false,
  pendingAlbumIds: [],
  pendingArtistIds: [],

  clear: () => set({ favoriteAlbums: [], followedArtists: [], pendingAlbumIds: [], pendingArtistIds: [] }),

  loadCloudFavorites: async () => {
    if (!canUseCloudFavorites()) {
      set({ favoriteAlbums: [], followedArtists: [], isLoading: false });
      return;
    }
    set({ isLoading: true });
    try {
      const [favoriteAlbums, followedArtists] = await Promise.all([
        subsonicApi.getCloudFavoriteAlbums(),
        subsonicApi.getCloudFollowedArtists(),
      ]);
      set({ favoriteAlbums, followedArtists, isLoading: false });
    } catch {
      set({ isLoading: false });
    }
  },

  toggleFavoriteAlbum: async (album: Album) => {
    if (!canUseCloudFavorites() || !album?.id) return false;
    const { favoriteAlbums } = get();
    const exists = favoriteAlbums.some((a) => a.id === album.id);
    set((state) => ({ pendingAlbumIds: [...state.pendingAlbumIds.filter((id) => id !== album.id), album.id] }));
    try {
      if (exists) {
        await subsonicApi.removeCloudFavoriteAlbum(album.id);
        set({ favoriteAlbums: favoriteAlbums.filter((a) => a.id !== album.id) });
      } else {
        await subsonicApi.addCloudFavoriteAlbum(album);
        set({ favoriteAlbums: [album, ...favoriteAlbums.filter((a) => a.id !== album.id)] });
      }
      return true;
    } catch {
      return false;
    } finally {
      set((state) => ({ pendingAlbumIds: state.pendingAlbumIds.filter((id) => id !== album.id) }));
    }
  },

  toggleFollowArtist: async (artist: Artist) => {
    if (!canUseCloudFavorites() || !artist?.id) return false;
    const { followedArtists } = get();
    const exists = followedArtists.some((a) => a.id === artist.id);
    set((state) => ({ pendingArtistIds: [...state.pendingArtistIds.filter((id) => id !== artist.id), artist.id] }));
    try {
      if (exists) {
        await subsonicApi.removeCloudFollowArtist(artist.id);
        set({ followedArtists: followedArtists.filter((a) => a.id !== artist.id) });
      } else {
        await subsonicApi.addCloudFollowArtist(artist);
        set({ followedArtists: [artist, ...followedArtists.filter((a) => a.id !== artist.id)] });
      }
      return true;
    } catch {
      return false;
    } finally {
      set((state) => ({ pendingArtistIds: state.pendingArtistIds.filter((id) => id !== artist.id) }));
    }
  },

  isAlbumFavorite: (id: string) => get().favoriteAlbums.some((a) => a.id === id),
  isArtistFollowed: (id: string) => get().followedArtists.some((a) => a.id === id),
  isAlbumPending: (id: string) => get().pendingAlbumIds.includes(id),
  isArtistPending: (id: string) => get().pendingArtistIds.includes(id),
}));
