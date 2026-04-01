/**
 * API Facade that dispatches to either SubsonicClient or TidalAPI
 * based on the current app mode. All stores import `subsonicApi` from
 * this module — switching mode here switches the entire app's backend.
 */
import { subsonicClient } from './subsonicClient';
import { tidalApi } from './tidal';
import type { ServerConfig, Artist, Album, Song, Playlist, SearchResult } from '../types';

type AppMode = 'cloud' | 'local' | 'tidal' | null;

class ApiFacade {
  private _appMode: AppMode = null;

  get appMode(): AppMode {
    return this._appMode;
  }

  setAppMode(mode: AppMode) {
    this._appMode = mode;
  }

  setTidalCloudCredentials(username: string, password: string) {
    tidalApi.setCloudCredentials(username, password);
  }

  private get isTidal(): boolean {
    return this._appMode === 'tidal';
  }

  // ── Subsonic-specific (no-op for Tidal) ──

  setConfig(config: ServerConfig) {
    subsonicClient.setConfig(config);
  }

  getConfig(): ServerConfig | null {
    return subsonicClient.getConfig();
  }

  // ── Shared API surface ──

  async ping(): Promise<boolean> {
    if (this.isTidal) return tidalApi.ping();
    return subsonicClient.ping();
  }

  getStreamUrl(songId: string): string {
    if (this.isTidal) return tidalApi.getStreamUrl(songId);
    return subsonicClient.getStreamUrl(songId);
  }

  /**
   * Resolve a real playback URL for Tidal songs (the tidal:// scheme
   * is just a placeholder). For Subsonic this is a no-op — getStreamUrl
   * already returns a valid URL.
   */
  async resolveStreamUrl(songId: string): Promise<string> {
    if (this.isTidal) return tidalApi.resolveStreamUrl(songId);
    return subsonicClient.getStreamUrl(songId);
  }

  /**
   * Get a playback-ready stream URL for a song.
   * For Subsonic, this returns the stream URL directly (synchronous-equivalent).
   * For Tidal, this resolves the tidal:// placeholder to a real URL.
   */
  async getPlaybackUrl(songId: string, options?: { purpose?: 'stream' | 'offline' }): Promise<string> {
    if (this.isTidal) {
      if (options?.purpose === 'offline') {
        return tidalApi.resolveDownloadUrl(songId);
      }
      return tidalApi.resolveStreamUrl(songId);
    }
    return subsonicClient.getStreamUrl(songId);
  }

  getCoverArtUrl(coverArtId: string | undefined, size: number = 300): string | null {
    if (this.isTidal) return tidalApi.getCoverArtUrl(coverArtId, size);
    return subsonicClient.getCoverArtUrl(coverArtId, size);
  }

  // ── Library ──

  async getArtists(): Promise<Artist[]> {
    if (this.isTidal) return tidalApi.getArtists();
    return subsonicClient.getArtists();
  }

  async getAlbums(type: 'random' | 'newest' | 'highest' | 'frequent' | 'recent' | string = 'newest', size: number = 50): Promise<Album[]> {
    if (this.isTidal) return tidalApi.getAlbums(type, size);
    return subsonicClient.getAlbums(type as any, size);
  }

  async getAlbum(albumId: string): Promise<{ album: Album; songs: Song[] }> {
    if (this.isTidal) return tidalApi.getAlbum(albumId);
    return subsonicClient.getAlbum(albumId);
  }

  async getArtist(artistId: string): Promise<{ artist: Artist; albums: Album[] }> {
    if (this.isTidal) return tidalApi.getArtist(artistId);
    return subsonicClient.getArtist(artistId);
  }

  async getSong(songId: string): Promise<Song | null> {
    if (this.isTidal) return tidalApi.getSong(songId);
    return subsonicClient.getSong(songId);
  }

  async search(query: string, count?: number): Promise<SearchResult> {
    if (this.isTidal) return tidalApi.search(query, count);
    return subsonicClient.search(query, count);
  }

  async getRandomSongs(size?: number): Promise<Song[]> {
    if (this.isTidal) return tidalApi.getRandomSongs(size);
    return subsonicClient.getRandomSongs(size);
  }

  // ── Playlists ──

  async getPlaylists(): Promise<Playlist[]> {
    if (this.isTidal) return tidalApi.getPlaylists();
    return subsonicClient.getPlaylists();
  }

  async getPlaylist(playlistId: string): Promise<{ playlist: Playlist; songs: Song[] }> {
    if (this.isTidal) return tidalApi.getPlaylist(playlistId);
    return subsonicClient.getPlaylist(playlistId);
  }

  async createPlaylist(name: string): Promise<void> {
    if (this.isTidal) return tidalApi.createPlaylist(name);
    return subsonicClient.createPlaylist(name);
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    if (this.isTidal) return tidalApi.deletePlaylist(playlistId);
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
    if (this.isTidal) {
      return tidalApi.updatePlaylist(
        playlistId,
        songIdToAdd,
        name,
        comment,
        songIndexToRemove,
        coverArtUri
      );
    }
    return subsonicClient.updatePlaylist(playlistId, songIdToAdd, name, comment, songIndexToRemove);
  }

  async uploadPlaylistCover(
    playlistId: string,
    ownerKey: string,
    cover: { uri: string; type?: string; name?: string }
  ): Promise<void> {
    if (this.isTidal) return tidalApi.uploadPlaylistCover(playlistId, ownerKey, cover);
  }

  // ── Cloud library (Tidal + playlist API on completa): favoritos y seguir ──

  async getCloudFavoriteAlbums(): Promise<Album[]> {
    if (this.isTidal) return tidalApi.getCloudFavoriteAlbums();
    return [];
  }

  async addCloudFavoriteAlbum(album: Album): Promise<void> {
    if (this.isTidal) return tidalApi.addCloudFavoriteAlbum(album);
  }

  async removeCloudFavoriteAlbum(albumId: string): Promise<void> {
    if (this.isTidal) return tidalApi.removeCloudFavoriteAlbum(albumId);
  }

  async getCloudFollowedArtists(): Promise<Artist[]> {
    if (this.isTidal) return tidalApi.getCloudFollowedArtists();
    return [];
  }

  async addCloudFollowArtist(artist: Artist): Promise<void> {
    if (this.isTidal) return tidalApi.addCloudFollowArtist(artist);
  }

  async removeCloudFollowArtist(artistId: string): Promise<void> {
    if (this.isTidal) return tidalApi.removeCloudFollowArtist(artistId);
  }

  // ── Social / Scrobbling ──

  async star(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    if (this.isTidal) return tidalApi.star();
    return subsonicClient.star(id, type);
  }

  async unstar(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    if (this.isTidal) return tidalApi.unstar();
    return subsonicClient.unstar(id, type);
  }

  async scrobble(id: string, time?: number, submission?: boolean): Promise<void> {
    if (this.isTidal) return tidalApi.scrobble();
    return subsonicClient.scrobble(id, time, submission);
  }
}

export const subsonicApi = new ApiFacade();
export default subsonicApi;
