/**
 * API Facade that dispatches to SubsonicClient
 * based on the current app mode. All stores import `subsonicApi` from
 * this module — switching mode here switches the entire app's backend.
 */
import { subsonicClient } from './subsonicClient';
import type { ServerConfig, Artist, Album, Song, Playlist, SearchResult } from '../types';

import { LibraryRequestError, type LibraryPlaylist, type LibraryPlaylists } from './personalLibrary';

async function accountPlaylistRequest<T>(path: string, method = 'GET', body?: object) {
  const { getLibraryConnection } = await import('../store/personalLibraryStore');
  const connection = getLibraryConnection();
  if (!connection) return null;
  const { requestPersonalLibrary, LibraryUnavailable } = await import('./personalLibrary');
  try {
    const result = await requestPersonalLibrary<T>(connection, `/playlists${path}`, method, body);
    if (getLibraryConnection()?.key !== connection.key) throw new Error('library_connection_changed');
    return { result };
  } catch (error) {
    if (getLibraryConnection()?.key === connection.key && error instanceof LibraryUnavailable) return null;
    throw error;
  }
}

async function getNavidromePlaylistAccess() {
  const [{ getLibraryConnection }, { useAuthStore }] = await Promise.all([
    import('../store/personalLibraryStore'),
    import('../store/authStore'),
  ]);
  const connection = getLibraryConnection();
  const config = subsonicClient.getConfig();
  // This catalog is also managed directly by David. Other linked accounts can share credentials.
  if (!connection || !config || !useAuthStore.getState().isAdmin() ||
    connection.server !== 'https://musica.dvguzman.com' || connection.username !== 'david' ||
    config.url.trim().replace(/\/+$/, '') !== connection.server || config.username !== connection.username) {
    return null;
  }
  return {
    isCurrent: () => subsonicClient.getConfig() === config &&
      getLibraryConnection()?.key === connection.key && useAuthStore.getState().isAdmin(),
  };
}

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

  getStreamUrl(songId: string, options?: { original?: boolean }): string {
    return subsonicClient.getStreamUrl(songId, options);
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

  getLyricsBySongId(songId: string) {
    return subsonicClient.getLyricsBySongId(songId);
  }

  async getArtists(): Promise<Artist[]> {
    return subsonicClient.getArtists();
  }

  async getAlbums(type: 'random' | 'newest' | 'highest' | 'frequent' | 'recent' | string = 'newest', size: number = 50, offset?: number): Promise<Album[]> {
    return subsonicClient.getAlbums(type as any, size, offset);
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

  async getPlaylists(previous: LibraryPlaylist[] = []): Promise<LibraryPlaylist[]> {
    const catalogAccess = await getNavidromePlaylistAccess();
    const personalRequest = accountPlaylistRequest<LibraryPlaylists>('');
    if (!catalogAccess) {
      const personal = await personalRequest;
      return personal ? personal.result.playlists : subsonicClient.getPlaylists();
    }

    const [personal, navidrome] = await Promise.allSettled([personalRequest, subsonicClient.getPlaylists()]);
    if (!catalogAccess.isCurrent()) throw new Error('library_connection_changed');
    if (personal.status === 'rejected') throw personal.reason;
    if (!personal.value) {
      if (navidrome.status === 'rejected') throw navidrome.reason;
      return navidrome.value;
    }

    const { playlists, shared } = personal.value.result;
    const catalogPlaylists: LibraryPlaylist[] = navidrome.status === 'fulfilled'
      ? navidrome.value.map(playlist => ({ ...playlist, ownedByAccount: false, catalogOnly: true }))
      : previous.filter(playlist => playlist.catalogOnly);
    const byId = new Map(playlists.map(playlist => [playlist.id, playlist]));
    for (const playlist of [...shared, ...catalogPlaylists]) {
      if (!byId.has(playlist.id)) byId.set(playlist.id, playlist);
    }
    return [...byId.values()];
  }

  async getSharedPlaylists(): Promise<Playlist[]> {
    const personal = await accountPlaylistRequest<LibraryPlaylists>('');
    return personal ? personal.result.shared : (await subsonicClient.getPlaylists()).filter(playlist => playlist.public);
  }

  async getPlaylist(playlistId: string): Promise<{ playlist: LibraryPlaylist; songs: Song[] }> {
    const catalogAccess = await getNavidromePlaylistAccess();
    try {
      const personal = await accountPlaylistRequest<{ playlist: LibraryPlaylist; songs: Song[] }>(`/${encodeURIComponent(playlistId)}`);
      return personal ? personal.result : subsonicClient.getPlaylist(playlistId);
    } catch (error) {
      if (!(error instanceof LibraryRequestError) || error.code !== 'not_found' || !catalogAccess?.isCurrent()) {
        throw error;
      }
      const { playlist, songs } = await subsonicClient.getPlaylist(playlistId);
      if (!catalogAccess.isCurrent()) throw new Error('library_connection_changed');
      return { playlist: { ...playlist, ownedByAccount: false, catalogOnly: true }, songs };
    }
  }

  async createPlaylist(name: string): Promise<void> {
    if (!await accountPlaylistRequest('', 'POST', { name })) await subsonicClient.createPlaylist(name);
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    if (!await accountPlaylistRequest(`/${encodeURIComponent(playlistId)}`, 'DELETE')) {
      await subsonicClient.deletePlaylist(playlistId);
    }
  }

  async updatePlaylist(
    playlistId: string,
    songIdToAdd?: string | string[],
    name?: string,
    comment?: string,
    songIndexToRemove?: number | number[],
    coverArtUri?: string | null
  ): Promise<void> {
    const personal = await accountPlaylistRequest(`/${encodeURIComponent(playlistId)}`, 'PATCH',
      { songIdToAdd, name, comment, songIndexToRemove });
    if (!personal) await subsonicClient.updatePlaylist(playlistId, songIdToAdd, name, comment, songIndexToRemove);
  }

  async setPlaylistShared(playlistId: string, shared: boolean): Promise<void> {
    if (!await accountPlaylistRequest(`/${encodeURIComponent(playlistId)}`, 'PATCH', { public: shared })) {
      throw new Error('library_unavailable');
    }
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
