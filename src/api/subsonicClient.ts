import md5 from 'md5';
import type {
  ServerConfig,
  SubsonicResponse,
  Artist,
  Album,
  Song,
  Playlist,
  Directory,
  SearchResult,
} from '../types';
import { randomHex } from '../utils/secureRandom';
import type { StructuredLyrics } from '../services/lyrics';

const DEFAULT_API_VERSION = '1.16.1';
const SUBSONIC_API_TIMEOUT_MS = 12000;
const SUBSONIC_READ_RETRIES = 1;
// 16 bytes / 32 hex chars. The Subsonic spec asks for at least 6 characters.
const SALT_BYTES = 16;

export class SubsonicAPI {
  private config: ServerConfig | null = null;

  /**
   * Salt reserved for URL builders (stream, cover art).
   * Those URLs are cache keys for expo-image and TrackPlayer, so they must stay
   * stable for the life of a session; API calls get a fresh salt instead.
   */
  private urlSalt: string = '';

  private get apiVersion(): string {
    return this.config?.apiVersion || DEFAULT_API_VERSION;
  }

  setConfig(config: ServerConfig) {
    this.config = config;
    this.urlSalt = this.generateSalt();
  }

  getConfig(): ServerConfig | null {
    return this.config;
  }

  /**
   * The Subsonic token is `md5(password + salt)`, so the salt is the only thing
   * standing between a captured request and an offline password attack.
   * `Math.random()` is not a CSPRNG and its output was previously truncated to
   * a handful of base36 characters, which makes precomputing that hash against
   * a guessable salt realistic. This delegates to the app's random source.
   */
  private generateSalt(): string {
    return randomHex(SALT_BYTES);
  }

  private buildAuthParams(salt: string): Record<string, string> {
    if (!this.config) {
      throw new Error('Server not configured');
    }

    const { username, password, useLegacyAuth } = this.config;

    if (useLegacyAuth) {
      // Legacy authentication (hex encoded password)
      // Convert password to hex without using Buffer (not available in React Native)
      const hexPassword = password
        .split('')
        .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
        .join('');
      return {
        u: username,
        p: 'enc:' + hexPassword,
      };
    }

    // Token authentication
    return {
      u: username,
      t: md5(password + salt),
      s: salt,
    };
  }

  /** Auth for a one-shot API call: nothing caches it, so the salt rotates. */
  private getAuthParams(): Record<string, string> {
    return this.buildAuthParams(this.generateSalt());
  }

  /** Auth for a long-lived URL: the salt is fixed so the URL stays cacheable. */
  private getUrlAuthParams(): Record<string, string> {
    if (!this.urlSalt) {
      this.urlSalt = this.generateSalt();
    }
    return this.buildAuthParams(this.urlSalt);
  }

  private shouldRetryEndpoint(endpoint: string): boolean {
    return endpoint.startsWith('get') || endpoint.startsWith('search') || endpoint === 'ping';
  }

  private async delay(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async request<T>(
    endpoint: string,
    params: Record<string, string | number | string[] | number[] | undefined> = {},
    options?: { timeoutMs?: number; retries?: number; quiet?: boolean }
  ): Promise<T> {
    if (!this.config) {
      throw new Error('Server not configured');
    }

    const authParams = this.getAuthParams();
    const queryParams = new URLSearchParams({
      ...authParams,
      v: this.apiVersion,
      c: 'subsonic-player',
      f: 'json',
      ...Object.fromEntries(
        Object.entries(params)
          .filter(([_, v]) => v !== undefined && !Array.isArray(v))
          .map(([k, v]) => [k, String(v)])
      ),
    });

    // Add array parameters (like songIdToAdd or songIndexToRemove)
    Object.entries(params).forEach(([k, v]) => {
      if (Array.isArray(v)) {
        v.forEach(val => queryParams.append(k, String(val)));
      }
    });

    const url = `${this.config.url}/rest/${endpoint}?${queryParams.toString()}`;

    const maxAttempts = (options?.retries ?? (this.shouldRetryEndpoint(endpoint) ? SUBSONIC_READ_RETRIES : 0)) + 1;
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), options?.timeoutMs ?? SUBSONIC_API_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch(url, { signal: controller.signal });
          const data = await response.json();
          if (!response.ok || data['subsonic-response']?.status !== 'ok') {
            throw new Error(data['subsonic-response']?.error?.message || 'API request failed');
          }
          return data['subsonic-response'];
        } catch (error: any) {
          if (error?.name === 'AbortError') {
            throw new Error(`Subsonic API timeout (${endpoint}) after ${options?.timeoutMs ?? SUBSONIC_API_TIMEOUT_MS}ms`);
          }
          throw error;
        } finally {
          clearTimeout(timeoutId);
        }
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts) {
          await this.delay(250 * attempt);
          continue;
        }
      }
    }

    if (!options?.quiet) console.error(`API Error (${endpoint}):`, lastError);
    throw lastError;
  }

  // OpenSubsonic: etiquetas incrustadas y archivos .lrc de esta grabación.
  async getLyricsBySongId(id: string): Promise<StructuredLyrics[]> {
    if (!this.config) return [];
    const response = await this.request<{ lyricsList?: { structuredLyrics?: StructuredLyrics[] } }>(
      'getLyricsBySongId', { id }, { timeoutMs: 4000, retries: 0, quiet: true }
    );
    return response.lyricsList?.structuredLyrics || [];
  }

  // Ping server to test connection
  async ping(): Promise<boolean> {
    try {
      const response = await this.request<SubsonicResponse>('ping');
      return response.status === 'ok';
    } catch {
      return false;
    }
  }

  // Get streaming URL for a song
  getStreamUrl(songId: string, options?: { original?: boolean }): string {
    if (!this.config) {
      throw new Error('Server not configured');
    }

    const authParams = this.getUrlAuthParams();
    const queryParams = new URLSearchParams({
      ...authParams,
      v: this.apiVersion,
      c: 'subsonic-player',
      id: songId,
      ...(options?.original ? { format: 'raw' } : {}),
    });

    return `${this.config.url}/rest/stream?${queryParams.toString()}`;
  }

  // Get cover art URL
  getCoverArtUrl(coverArtId: string | undefined, size: number = 300): string | null {
    if (!coverArtId || !this.config) {
      return null;
    }

    const authParams = this.getUrlAuthParams();
    const queryParams = new URLSearchParams({
      ...authParams,
      v: this.apiVersion,
      c: 'subsonic-player',
      id: coverArtId,
      size: String(size),
    });

    return `${this.config.url}/rest/getCoverArt?${queryParams.toString()}`;
  }

  // Get all artists
  async getArtists(): Promise<Artist[]> {
    const response = await this.request<{ artists: { index: Array<{ artist: Artist[] }> } }>('getArtists');
    const rawArtists: Artist[] = [];

    response.artists?.index?.forEach((index) => {
      if (Array.isArray(index.artist)) {
        rawArtists.push(...index.artist);
      }
    });

    // Split multi-artist entries into individual artists
    // Common separators: ", ", " / ", " & ", " feat. ", " ft. ", " x ", " y "
    const splitRegex = /\s*[,\/&]\s*|\s+feat\.?\s+|\s+ft\.?\s+|\s+x\s+|\s+y\s+/i;
    const artistMap = new Map<string, Artist>();

    for (const artist of rawArtists) {
      const parts = artist.name.split(splitRegex).map(s => s.trim()).filter(s => s.length > 0);

      if (parts.length <= 1) {
        // Single artist, keep as-is
        if (!artistMap.has(artist.name.toLowerCase())) {
          artistMap.set(artist.name.toLowerCase(), artist);
        }
      } else {
        // Multi-artist: create an entry for individual name
        for (const part of parts) {
          const key = part.toLowerCase();
          if (!artistMap.has(key)) {
            artistMap.set(key, {
              id: artist.id, // Keep original combined ID for fetching albums
              name: part,
              coverArt: artist.coverArt,
              albumCount: artist.albumCount,
            });
          }
        }
      }
    }

    return Array.from(artistMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  // Get all albums
  async getAlbums(type: 'random' | 'newest' | 'highest' | 'frequent' | 'recent' = 'newest', size: number = 50, offset?: number): Promise<Album[]> {
    const response = await this.request<{ albumList: { album: Album[] } }>('getAlbumList', {
      type,
      size, offset,
    });
    return response.albumList?.album || [];
  }

  // Get album details
  async getAlbum(albumId: string): Promise<{ album: Album; songs: Song[] }> {
    const response = await this.request<{ album: Album & { song: Song[] } }>('getAlbum', {
      id: albumId,
    });
    return {
      album: response.album,
      songs: response.album?.song || [],
    };
  }

  // Get artist details
  async getArtist(artistId: string): Promise<{ artist: Artist; albums: Album[] }> {
    const response = await this.request<{ artist: Artist & { album: Album[] } }>('getArtist', {
      id: artistId,
    });
    return {
      artist: response.artist,
      albums: response.artist?.album || [],
    };
  }

  // Get single song details
  async getSong(songId: string): Promise<Song | null> {
    try {
      const response = await this.request<{ song: Song }>('getSong', {
        id: songId,
      });
      return response.song || null;
    } catch (e) {
      console.error('Error fetching song:', e);
      return null;
    }
  }

  // Get directory contents
  async getDirectory(directoryId: string): Promise<Directory> {
    const response = await this.request<{ directory: Directory }>('getMusicDirectory', {
      id: directoryId,
    });
    return response.directory;
  }

  // Get all playlists
  async getPlaylists(): Promise<Playlist[]> {
    const response = await this.request<{ playlists: { playlist: Playlist[] } }>('getPlaylists');
    return response.playlists?.playlist || [];
  }

  // Get playlist details
  async getPlaylist(playlistId: string): Promise<{ playlist: Playlist; songs: Song[] }> {
    const response = await this.request<{ playlist: Playlist & { entry: Song[] } }>('getPlaylist', {
      id: playlistId,
    });
    return {
      playlist: response.playlist,
      songs: response.playlist?.entry || [],
    };
  }

  // Create playlist
  async createPlaylist(name: string): Promise<void> {
    await this.request('createPlaylist', { name });
  }

  // Delete playlist
  async deletePlaylist(playlistId: string): Promise<void> {
    await this.request('deletePlaylist', { id: playlistId });
  }

  // Update playlist
  async updatePlaylist(
    playlistId: string,
    songIdToAdd?: string | string[],
    name?: string,
    comment?: string,
    songIndexToRemove?: number | number[],
    _coverArtUri?: string | null
  ): Promise<void> {
    const params: Record<string, string | string[] | number | number[]> = { playlistId };

    if (songIdToAdd !== undefined) params.songIdToAdd = songIdToAdd;
    if (name) params.name = name;
    if (comment) params.comment = comment;
    if (songIndexToRemove !== undefined) params.songIndexToRemove = songIndexToRemove;

    await this.request('updatePlaylist', params);
  }

  // Search
  async search(query: string, count: number = 20): Promise<SearchResult> {
    const response = await this.request<{ searchResult2: SearchResult }>('search2', {
      query,
      artistCount: count,
      albumCount: count,
      songCount: count,
    });
    return response.searchResult2 || {};
  }

  // Get random songs
  async getRandomSongs(size: number = 50): Promise<Song[]> {
    const response = await this.request<{ randomSongs: { song: Song[] } }>('getRandomSongs', {
      size,
    });
    return response.randomSongs?.song || [];
  }

  // Star/unstar
  async star(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    const params: Record<string, string> = {};
    if (type === 'song') params.id = id;
    else if (type === 'album') params.albumId = id;
    else if (type === 'artist') params.artistId = id;

    await this.request('star', params);
  }

  async unstar(id: string, type: 'song' | 'album' | 'artist'): Promise<void> {
    const params: Record<string, string> = {};
    if (type === 'song') params.id = id;
    else if (type === 'album') params.albumId = id;
    else if (type === 'artist') params.artistId = id;

    await this.request('unstar', params);
  }

  // Scrobble (for Last.fm)
  async scrobble(id: string, time?: number, submission: boolean = true): Promise<void> {
    await this.request('scrobble', {
      id,
      time: time ? String(time) : undefined,
      submission: String(submission),
    });
  }
}

export const subsonicClient = new SubsonicAPI();
export default subsonicClient;
