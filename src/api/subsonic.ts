/**
 * API Facade that dispatches to SubsonicClient
 * based on the current app mode. All stores import `subsonicApi` from
 * this module — switching mode here switches the entire app's backend.
 */
import { subsonicClient } from './subsonicClient';
import type { ServerConfig, Artist, Album, Song, Playlist, SearchResult } from '../types';

type AppMode = 'cloud' | 'local' | null;

class ApiFacade {
  private _appMode: AppMode = null;

  get appMode(): AppMode {
    return this._appMode;
  }

  setAppMode(mode: AppMode) {
    this._appMode = mode;
  }

  // ── Subsonic-specific ──

  setConfig(config: ServerConfig) {
    subsonicClient.setConfig(config);
  }

  getConfig(): ServerConfig | null {
    return subsonicClient.getConfig();
  }

  // ── Shared API surface ──

  async ping(): Promise<boolean> {
    return subsonicClient.ping();
  }

  getStreamUrl(songId: string): string {
    return subsonicClient.getStreamUrl(songId);
  }

  async resolveStreamUrl(songId: string): Promise<string> {
    return subsonicClient.getStreamUrl(songId);
  }

  async getPlaybackUrl(songId: string, options?: { purpose?: 'stream' | 'offline' }): Promise<string> {
    return subsonicClient.getStreamUrl(songId);
  }

  getCoverArtUrl(coverArtId: string | undefined, size: number = 300): string | null {
    return subsonicClient.getCoverArtUrl(coverArtId, size);
  }

  // ── Library ──

  async getArtists(): Promise<Artist[]> {
    return subsonicClient.getArtists();
  }

  async getAlbums(type: 'random' | 'newest' | 'highest' | 'frequent' | 'recent' | string = 'newest', size: number = 50): Promise<Album[]> {
    return subsonicClient.getAlbums(type as any, size);
  }

  async getAlbum(albumId: string): Promise<{ album: Album; songs: Song[] }> {
    return subsonicClient.getAlbum(albumId);
  }

  async getArtist(artistId: string): Promise<{ artist: Artist; albums: Album[] }> {
    return subsonicClient.getArtist(artistId);
  }

  async getSong(songId: string): Promise<Song | null> {
    return subsonicClient.getSong(songId);
  }

  async search(query: string, count?: number): Promise<SearchResult> {
    return subsonicClient.search(query, count);
  }

  async getRandomSongs(size?: number): Promise<Song[]> {
    return subsonicClient.getRandomSongs(size);
  }

  // ── Playlists ──

  async getPlaylists(): Promise<Playlist[]> {
    return subsonicClient.getPlaylists();
  }

  async getPlaylist(playlistId: string): Promise<{ playlist: Playlist; songs: Song[] }> {
    return subsonicClient.getPlaylist(playlistId);
  }

  async createPlaylist(name: string): Promise<void> {
    return subsonicClient.createPlaylist(name);
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    return subsonicClient.deletePlaylist(playlistId);
  }

  async updatePlaylist(
    playlistId: string,
    songIdToAdd?: string | string[],
    name?: string,
    comment?: string,
    songIndexToRemove?: number | number[],
    coverArtUri?: string | null
  ): Promise<void> {
    return subsonicClient.updatePlaylist(playlistId, songIdToAdd, name, comment, songIndexToRemove);
  }

  // ── Social / Scrobbling ──

  async star(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    return subsonicClient.star(id, type);
  }

  async unstar(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    return subsonicClient.unstar(id, type);
  }

  async scrobble(id: string, time?: number, submission?: boolean): Promise<void> {
    return subsonicClient.scrobble(id, time, submission);
  }
}

export const subsonicApi = new ApiFacade();
export default subsonicApi;
