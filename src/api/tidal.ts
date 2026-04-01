import { HiFiClient } from '../services/TidalClient';
import type { Artist, Album, Song, SearchResult, Playlist } from '../types';
import * as SecureStore from 'expo-secure-store';

const STREAMING_INSTANCES = [
  'https://hifi.geeked.wtf',
  'https://maus.qqdl.site',
  'https://vogel.qqdl.site',
  'https://katze.qqdl.site',
  'https://hund.qqdl.site',
  'https://wolf.qqdl.site',
];
const PLAYLIST_API_BASE = 'https://playlists.dvguzman.com';
const AUTH_TOKEN_KEY = 'auth_token';
const PLAYLIST_API_TIMEOUT_MS = 9000;

class TidalAPI {
  private isInitialized = false;
  private playlistUsername = 'david';
  private playlistPassword = '';

  setCloudCredentials(username: string, password: string) {
    this.playlistUsername = (username || '').trim() || 'david';
    this.playlistPassword = password || '';
  }

  private async getPlaylistAuthHeader(): Promise<Record<string, string>> {
    const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
    if (token) return { Authorization: `Bearer ${token}` };
    if (this.playlistPassword === 'bearer-session') return {};
    if (this.playlistUsername && this.playlistPassword) {
      const auth = this.encodeBase64Flexible(`${this.playlistUsername}:${this.playlistPassword}`);
      return { Authorization: `Basic ${auth}` };
    }
    return {};
  }

  private async playlistRequest(
    path: string,
    init: RequestInit = {},
    allowNotFound: boolean = false
  ): Promise<any> {
    const url = `${PLAYLIST_API_BASE.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
      ...(await this.getPlaylistAuthHeader()),
    };
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), PLAYLIST_API_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers, signal: controller.signal });
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new Error(`Playlist API timeout after ${PLAYLIST_API_TIMEOUT_MS}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
    if (!res.ok) {
      if (allowNotFound && res.status === 404) return null;
      const txt = await res.text().catch(() => '');
      throw new Error(`Playlist API error ${res.status}: ${txt}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  private mapRemotePlaylist(item: any): Playlist {
    const parsedSongCount =
      item?.songCount != null && Number.isFinite(Number(item.songCount))
        ? Number(item.songCount)
        : -1;
    const parsedDuration =
      item?.duration != null && Number.isFinite(Number(item.duration))
        ? Number(item.duration)
        : -1;
    return {
      id: String(item?.id || ''),
      name: String(item?.name || ''),
      songCount: parsedSongCount,
      duration: parsedDuration,
      created: item?.created || new Date().toISOString(),
      changed: item?.changed || new Date().toISOString(),
      coverArt: item?.coverArtUri || undefined,
    };
  }

  private decodeBase64Flexible(value: string): string {
    // Supports both standard and URL-safe base64, with/without padding.
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padding = normalized.length % 4;
    const padded = padding ? normalized + '='.repeat(4 - padding) : normalized;
    return atob(padded);
  }

  private encodeBase64Flexible(value: string): string {
    const maybeBtoa = (globalThis as any)?.btoa;
    if (typeof maybeBtoa === 'function') {
      return maybeBtoa(value);
    }
    const maybeBuffer = (globalThis as any)?.Buffer;
    if (maybeBuffer?.from) {
      return maybeBuffer.from(value, 'utf-8').toString('base64');
    }
    throw new Error('No base64 encoder available');
  }

  private isManifestUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('.m3u8') ||
      lower.includes('.mpd') ||
      lower.includes('manifesttype=hls') ||
      lower.includes('manifesttype=mpeg_dash') ||
      lower.includes('format=m3u8') ||
      lower.includes('format=mpd')
    );
  }

  private isLikelyDirectMediaUrl(url: string): boolean {
    if (!url) return false;
    if (this.isManifestUrl(url)) return false;
    return /\.(m4a|mp3|aac|flac|wav|ogg|opus)(\?|$)/i.test(url);
  }

  private extractUrlFromManifestString(manifestContent: string, preferDirect: boolean = false): string {
    // 1) JSON manifest format: { urls: [...] }
    try {
      const manifestObj = JSON.parse(manifestContent);
      const urls = Array.isArray(manifestObj?.urls) ? manifestObj.urls.map((u: any) => String(u)) : [];
      if (urls.length > 0) {
        if (preferDirect) {
          const direct = urls.find((u) => this.isLikelyDirectMediaUrl(u)) || urls.find((u) => !this.isManifestUrl(u));
          if (direct) return direct;
        }
        const preferred =
          urls.find((u) => u.includes('.m3u8')) ||
          urls.find((u) => u.includes('.mpd')) ||
          urls.find((u) => /manifest/i.test(u)) ||
          urls[0];
        return preferred;
      }
    } catch {
      // Not JSON, continue with XML parsing.
    }

    // 2) Last resort: first manifest-like URL token in payload.
    // Do NOT use MPD BaseURL as final stream URL; it often points to segment roots.
    const urlCandidates = manifestContent.match(/https?:\/\/[\w\-._~:/?#[\]@!$&'()*+,;=%]+/gi) || [];
    if (urlCandidates.length > 0) {
      if (preferDirect) {
        const direct = urlCandidates.find((u) => this.isLikelyDirectMediaUrl(u)) || urlCandidates.find((u) => !this.isManifestUrl(u));
        if (direct) return direct;
      }
      const preferred =
        urlCandidates.find((u) => u.includes('.m3u8')) ||
        urlCandidates.find((u) => u.includes('.mpd')) ||
        urlCandidates.find((u) => /manifest/i.test(u));
      if (preferred) return preferred;
    }

    return '';
  }

  private getManifestAttributes(payload: any): any {
    return payload?.data?.data?.attributes || payload?.data?.attributes || payload?.attributes || null;
  }

  private async fetchWithStreamingInstances(relativePath: string): Promise<any | null> {
    for (const baseUrl of STREAMING_INSTANCES) {
      try {
        const url = `${baseUrl.replace(/\/+$/, '')}/${relativePath.replace(/^\/+/, '')}`;
        const res = await fetch(url);
        if (!res.ok) continue;
        const json = await res.json();
        return json;
      } catch {
        // Try next instance.
      }
    }
    return null;
  }

  private async resolveFromManifestAttributes(attrs: any, preferDirect: boolean = false): Promise<string> {
    if (!attrs) return '';
    if (attrs.uri) {
      const candidate = String(attrs.uri);
      if (!preferDirect || this.isLikelyDirectMediaUrl(candidate)) return candidate;
    }
    if (attrs.urls?.[0]) {
      const urls = Array.isArray(attrs.urls) ? attrs.urls.map((u: any) => String(u)) : [String(attrs.urls[0])];
      if (preferDirect) {
        const direct = urls.find((u) => this.isLikelyDirectMediaUrl(u)) || urls.find((u) => !this.isManifestUrl(u));
        if (direct) return direct;
      }
      return urls[0];
    }
    if (attrs.manifest) {
      try {
        const decoded = this.decodeBase64Flexible(attrs.manifest);
        const parsedUrl = this.extractUrlFromManifestString(decoded, preferDirect);
        if (parsedUrl) return parsedUrl;
      } catch {
        const parsedUrl = this.extractUrlFromManifestString(attrs.manifest, preferDirect);
        if (parsedUrl) return parsedUrl;
      }
    }
    return '';
  }

  private async ensureInitialized() {
    if (!this.isInitialized) {
      try {
        await HiFiClient.initialize();
      } catch (e: any) {
        // HiFiClient throws if already initialized — that's fine
        if (!e?.message?.includes('already initialized')) {
          throw e;
        }
      }
      this.isInitialized = true;
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.ensureInitialized();
      // Simple authenticated request to verify the token works
      await HiFiClient.instance.getWidevine();
      return true;
    } catch {
      return false;
    }
  }

  getStreamUrl(songId: string): string {
    // Return a placeholder scheme; playerStore should call resolveStreamUrl
    // for the real URL before playback.
    return `tidal://${songId}`;
  }

  async resolveStreamUrl(songId: string, options?: { preferOffline?: boolean }): Promise<string> {
    const preferOffline = Boolean(options?.preferOffline);
    try {
      await this.ensureInitialized();

      if (!preferOffline) {
        // Monochrome-style path: ask public streaming instances first.
        // These instances usually return a playback-ready attributes.uri.
        const instanceManifestRequests = [
          { manifestType: 'HLS', formats: ['HEAACV1', 'AACLC'] },
          { manifestType: 'MPEG_DASH', formats: ['HEAACV1', 'AACLC'] },
        ];
        for (const req of instanceManifestRequests) {
          const params = new URLSearchParams();
          params.append('id', String(songId));
          params.append('adaptive', 'true');
          params.append('manifestType', req.manifestType);
          params.append('uriScheme', 'HTTPS');
          params.append('usage', 'PLAYBACK');
          for (const fmt of req.formats) {
            params.append('formats', fmt);
          }

          const payload = await this.fetchWithStreamingInstances(`/trackManifests/?${params.toString()}`);
          const attrs = this.getManifestAttributes(payload);
          const urlFromInstance = await this.resolveFromManifestAttributes(attrs);
          if (urlFromInstance) {
            return urlFromInstance;
          }
        }
      }

      // Try the v1 playback info endpoint first (returns direct stream URLs for non-DRM content)
      try {
        const trackRes = await HiFiClient.instance.getTrack(Number(songId), 'HIGH', false);
        const trackJson = await trackRes.json();
        const trackData = trackJson?.data;
        // Prefer explicit manifest URL first when present.
        if (trackData?.manifestUrl) {
          const fromManifestUrl = String(trackData.manifestUrl);
          if (!preferOffline || this.isLikelyDirectMediaUrl(fromManifestUrl)) {
            return fromManifestUrl;
          }
        }
        if (trackData?.manifest) {
          // manifest is base64 encoded JSON with URLs
          try {
            const decoded = this.decodeBase64Flexible(trackData.manifest);
            const parsedUrl = this.extractUrlFromManifestString(decoded, preferOffline);
            if (parsedUrl) return parsedUrl;
          } catch {
            // Not valid base64 content; try using manifest as plain text.
            const parsedUrl = this.extractUrlFromManifestString(trackData.manifest, preferOffline);
            if (parsedUrl) return parsedUrl;
          }
        }
      } catch (e) {
        console.warn('[Tidal] v1 playback info failed, trying v2 manifest:', e);
      }

      // Fallback: v2 track manifests.
      // For playback: prefer adaptive HLS/AAC for mobile compatibility.
      // For offline: prefer non-adaptive direct media URLs.
      const manifestRequests = preferOffline
        ? [
            { adaptive: false, manifestType: 'MPEG_DASH', formats: ['AACLC', 'HEAACV1'] },
            { adaptive: false, manifestType: 'HLS', formats: ['AACLC', 'HEAACV1'] },
            { adaptive: true, manifestType: 'MPEG_DASH', formats: ['AACLC', 'HEAACV1'] },
            { adaptive: true, manifestType: 'HLS', formats: ['AACLC', 'HEAACV1'] },
          ]
        : [
            { adaptive: true, manifestType: 'HLS', formats: ['HEAACV1', 'AACLC'] },
            { adaptive: true, manifestType: 'MPEG_DASH', formats: ['HEAACV1', 'AACLC'] },
          ];

      for (const req of manifestRequests) {
        const manifest = await HiFiClient.instance.getTrackManifest(Number(songId), {
          adaptive: req.adaptive,
          manifestType: req.manifestType,
          formats: req.formats,
          usage: 'PLAYBACK',
        });
        const json = await manifest.json();
        const attrs = this.getManifestAttributes(json);
        const resolved = await this.resolveFromManifestAttributes(attrs, preferOffline);
        if (resolved) return resolved;
      }

      if (preferOffline) {
        // Last chance: ask streaming instances with non-adaptive mode and
        // accept only direct URLs to keep offline downloads valid.
        const instanceManifestRequests = [
          { manifestType: 'MPEG_DASH', formats: ['AACLC', 'HEAACV1'] },
          { manifestType: 'HLS', formats: ['AACLC', 'HEAACV1'] },
        ];
        for (const req of instanceManifestRequests) {
          const params = new URLSearchParams();
          params.append('id', String(songId));
          params.append('adaptive', 'false');
          params.append('manifestType', req.manifestType);
          params.append('uriScheme', 'HTTPS');
          params.append('usage', 'PLAYBACK');
          for (const fmt of req.formats) {
            params.append('formats', fmt);
          }

          const payload = await this.fetchWithStreamingInstances(`/trackManifests/?${params.toString()}`);
          const attrs = this.getManifestAttributes(payload);
          const urlFromInstance = await this.resolveFromManifestAttributes(attrs, true);
          if (urlFromInstance) {
            return urlFromInstance;
          }
        }
      }

      console.warn('[Tidal] Could not resolve stream URL for track', songId);
      return '';
    } catch (e) {
      console.warn('[Tidal] Error resolving stream URL:', e);
      return '';
    }
  }

  async resolveDownloadUrl(songId: string): Promise<string> {
    // Monochrome-style: for downloads, ask proxy `/track` first and extract
    // the direct media URL from the base64 manifest payload.
    // This is usually more stable for offline than adaptive HLS manifests.
    // Prefer HIGH before LOW: some proxies return a short/low tier first that
    // behaves like a preview or a worse progressive file than the full HIGH URL.
    const downloadQualities = ['HIGH', 'LOW'];
    for (const quality of downloadQualities) {
      try {
        const payload = await this.fetchWithStreamingInstances(
          `/track/?id=${encodeURIComponent(songId)}&quality=${encodeURIComponent(quality)}`
        );
        const data = payload?.data || payload;
        const originalTrackUrl = data?.OriginalTrackUrl || data?.originalTrackUrl || data?.url || data?.streamUrl;
        if (typeof originalTrackUrl === 'string' && originalTrackUrl && !this.isManifestUrl(originalTrackUrl)) {
          console.log(`[Tidal] resolveDownloadUrl track=${songId} quality=${quality} via=OriginalTrackUrl`);
          return originalTrackUrl;
        }

        const manifest = data?.manifest;
        if (manifest) {
          try {
            const decoded = this.decodeBase64Flexible(String(manifest));
            const parsed = this.extractUrlFromManifestString(decoded, true);
            if (parsed && !this.isManifestUrl(parsed)) {
              console.log(`[Tidal] resolveDownloadUrl track=${songId} quality=${quality} via=manifest`);
              return parsed;
            }
          } catch {
            const parsed = this.extractUrlFromManifestString(String(manifest), true);
            if (parsed && !this.isManifestUrl(parsed)) {
              console.log(`[Tidal] resolveDownloadUrl track=${songId} quality=${quality} via=manifest(raw)`);
              return parsed;
            }
          }
        }
      } catch {
        // Try next quality/fallback strategy.
      }
    }

    const resolved = await this.resolveStreamUrl(songId, { preferOffline: true });
    if (!resolved || this.isManifestUrl(resolved)) {
      console.warn(`[Tidal] resolveDownloadUrl track=${songId} fallback=preferOffline failed or manifest-only`);
      return '';
    }
    console.log(`[Tidal] resolveDownloadUrl track=${songId} via=preferOffline`);
    return resolved;
  }

  getCoverArtUrl(coverArtId: string | undefined, size: number = 300): string | null {
    if (!coverArtId) return null;
    const slug = coverArtId.replace(/-/g, '/');
    let res = 320;
    if (size > 320) res = 640;
    if (size > 640) res = 1280;
    return `https://resources.tidal.com/images/${slug}/${res}x${res}.jpg`;
  }

  private mapArtist(item: any): Artist {
    return {
      id: String(item.id),
      name: item.name || '',
      coverArt: item.picture || item.selectedAlbumCoverFallback || item.coverArt || '',
      albumCount: item.albumCount != null ? Number(item.albumCount) : 0,
    };
  }

  private mapAlbum(item: any): Album {
    const artistName =
      typeof item.artist === 'string'
        ? item.artist
        : item.artist?.name || item.artists?.[0]?.name || '';
    return {
      id: String(item.id),
      name: item.title || item.name || '',
      artist: artistName,
      artistId: String(item.artistId || item.artist?.id || item.artists?.[0]?.id || ''),
      coverArt: item.cover || item.coverArt || '',
      duration: item.duration || 0,
      songCount: item.songCount != null ? Number(item.songCount) : undefined,
      year:
        item.year != null
          ? Number(item.year)
          : item.releaseDate
            ? new Date(item.releaseDate).getFullYear()
            : undefined,
      genre: item.genre,
    };
  }

  private mapSong(item: any): Song {
    return {
      id: String(item.id),
      parent: String(item.album?.id || ''),
      isDir: false,
      title: item.title || '',
      album: item.album?.title || '',
      albumId: String(item.album?.id || ''),
      artist: item.artist?.name || item.artists?.[0]?.name || '',
      artistId: String(item.artist?.id || item.artists?.[0]?.id || ''),
      track: item.trackNumber,
      duration: item.duration || 0,
      coverArt: item.album?.cover || '',
    };
  }

  /**
   * Tidal doesn't have a "get all artists" endpoint.
   * We fetch popular/trending artists by searching common genres.
   */
  async getArtists(): Promise<Artist[]> {
    await this.ensureInitialized();
    try {
      // Search for popular terms to discover artists
      const searches = ['pop', 'rock', 'hip hop', 'latin', 'electronic'];
      const artistMap = new Map<string, Artist>();

      // Run searches in parallel for speed
      const results = await Promise.allSettled(
        searches.map(async (term) => {
          const res = await HiFiClient.instance.search({ a: term, limit: 25 });
          const json = await res.json();
          const data = json?.data || {};
          // When using 'a' param, Tidal returns top-hits with artists & tracks
          const topHit = data.topHit;
          const artists = data.artists?.items || [];
          const tracks = data.tracks?.items || [];

          // Map direct artist results
          for (const a of artists) {
            if (a?.id && a?.name) {
              artistMap.set(String(a.id), this.mapArtist(a));
            }
          }

          // Also extract unique artists from tracks
          for (const t of tracks) {
            const a = t?.artist || t?.artists?.[0];
            if (a?.id && a?.name && !artistMap.has(String(a.id))) {
              artistMap.set(String(a.id), {
                id: String(a.id),
                name: a.name,
                coverArt: a.picture || '',
                albumCount: 0,
              });
            }
          }

          // Include top hit if it's an artist
          if (topHit?.type === 'ARTISTS' && topHit?.value?.id) {
            artistMap.set(String(topHit.value.id), this.mapArtist(topHit.value));
          }
        })
      );

      return Array.from(artistMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.error('[Tidal] Error fetching artists:', e);
      return [];
    }
  }

  async getAlbums(type: string = 'newest', size: number = 50): Promise<Album[]> {
    await this.ensureInitialized();
    try {
      // Search for recent/popular music
      const searchTerm = type === 'random' ? ['pop', 'rock', 'hip hop', 'latin'][Math.floor(Math.random() * 4)] : 'new releases';
      const res = await HiFiClient.instance.search({ q: searchTerm, limit: size });
      const json = await res.json();
      const data = json?.data || {};
      const albumsData = data.albums?.items || [];
      return albumsData.map((a: any) => this.mapAlbum(a));
    } catch (e) {
      console.error('[Tidal] Error fetching albums:', e);
      return [];
    }
  }

  async getAlbum(albumId: string): Promise<{ album: Album; songs: Song[] }> {
    await this.ensureInitialized();
    const res = await HiFiClient.instance.getAlbum(Number(albumId));
    const json = await res.json();
    // Structure: { version, data: { id, title, artist, cover, ..., items: [{ item: track }, ...] } }
    const data = json?.data || {};

    const items = data.items || [];
    const songs = items.map((t: any) => {
      const track = t.item || t;
      return this.mapSong(track);
    });

    return {
      album: this.mapAlbum(data),
      songs,
    };
  }

  async getArtist(artistId: string): Promise<{ artist: Artist; albums: Album[] }> {
    await this.ensureInitialized();

    // Fetch artist profile (pass id as first arg)
    const profileRes = await HiFiClient.instance.getArtist(Number(artistId));
    const profileJson = await profileRes.json();
    // Structure: { version, artist: { id, name, picture, ... }, cover: { ... } }

    // Fetch artist albums (pass null as id, artistId as f)
    const albumsRes = await HiFiClient.instance.getArtist(null, Number(artistId));
    const albumsJson = await albumsRes.json();
    // Structure: { version, albums: { items: [...] }, tracks: [...] }

    let albums: Album[] = [];
    const albumItems = albumsJson?.albums?.items || [];
    if (Array.isArray(albumItems)) {
      albums = albumItems.map((a: any) => this.mapAlbum(a));
    }

    const artistData = profileJson?.artist || { id: artistId, name: 'Unknown' };

    return {
      artist: this.mapArtist(artistData),
      albums,
    };
  }

  async getSong(songId: string): Promise<Song | null> {
    await this.ensureInitialized();
    try {
      const res = await HiFiClient.instance.getInfo(Number(songId));
      const json = await res.json();
      // Structure: { version, data: { id, title, artist, album, ... } }
      if (json?.data) {
        return this.mapSong(json.data);
      }
    } catch (e) {
      console.error('[Tidal] Error fetching song:', e);
    }
    return null;
  }

  async search(query: string, count: number = 20): Promise<SearchResult> {
    await this.ensureInitialized();
    try {
      const res = await HiFiClient.instance.search({ q: query, limit: count });
      const json = await res.json();
      // Structure: { version, data: { artists: { items: [...] }, albums: { items: [...] }, tracks: { items: [...] } } }
      const data = json?.data || {};

      const artists = (data.artists?.items || []).map((i: any) => this.mapArtist(i));
      const albums = (data.albums?.items || []).map((i: any) => this.mapAlbum(i));
      const songs = (data.tracks?.items || []).map((i: any) => this.mapSong(i));

      return { artist: artists, album: albums, song: songs };
    } catch (e) {
      console.error('[Tidal] Search error:', e);
      return {};
    }
  }

  async getRandomSongs(size: number = 50): Promise<Song[]> {
    await this.ensureInitialized();
    try {
      const keywords = ['pop', 'rock', 'hits', 'classic', 'mix', 'latin', 'hip hop'];
      const query = keywords[Math.floor(Math.random() * keywords.length)];
      const res = await HiFiClient.instance.search({ q: query, limit: size });
      const json = await res.json();
      const data = json?.data || {};
      return (data.tracks?.items || []).map((i: any) => this.mapSong(i));
    } catch (e) {
      console.error('[Tidal] Error fetching random songs:', e);
      return [];
    }
  }

  // No-ops for Subsonic-specific features
  async star() {}
  async unstar() {}
  async scrobble() {}
  async getPlaylists(): Promise<Playlist[]> {
    // Playlist list now returns denormalized stats from DB (song_count/duration_seconds).
    const json = await this.playlistRequest(
      `/v1/playlists?ownerKey=${encodeURIComponent(this.playlistUsername)}`
    );
    const rows = Array.isArray(json?.playlists) ? json.playlists : [];
    return rows.map((r: any) => this.mapRemotePlaylist(r));
  }

  async getPlaylist(id: string): Promise<{ playlist: Playlist; songs: Song[] }> {
    const json = await this.playlistRequest(
      `/v1/playlists/${encodeURIComponent(id)}?ownerKey=${encodeURIComponent(this.playlistUsername)}`
    );
    const songs = Array.isArray(json?.songs) ? json.songs : [];
    const playlist = this.mapRemotePlaylist(json?.playlist || { id, name: 'Playlist' });
    return { playlist, songs };
  }

  async createPlaylist(name?: string): Promise<void> {
    if (!name?.trim()) return;
    await this.playlistRequest('/v1/playlists', {
      method: 'POST',
      body: JSON.stringify({
        ownerKey: this.playlistUsername,
        name: name.trim(),
      }),
    });
  }

  async deletePlaylist(playlistId?: string): Promise<void> {
    if (!playlistId) return;
    await this.playlistRequest(
      `/v1/playlists/${encodeURIComponent(playlistId)}?ownerKey=${encodeURIComponent(this.playlistUsername)}`,
      { method: 'DELETE' },
      true
    );
  }

  async updatePlaylist(
    playlistId?: string,
    songIdToAdd?: string | string[],
    name?: string,
    _comment?: string,
    songIndexToRemove?: number | number[],
    coverArtUri?: string | null
  ): Promise<void> {
    if (!playlistId) return;

    const patchName = typeof name === 'string' && name.trim() ? name.trim() : undefined;
    const patchCover =
      coverArtUri !== undefined ? (coverArtUri === null ? '' : String(coverArtUri)) : undefined;
    if (patchName !== undefined || patchCover !== undefined) {
      const body: Record<string, string> = { ownerKey: this.playlistUsername };
      if (patchName !== undefined) body.name = patchName;
      if (patchCover !== undefined) body.coverArtUri = patchCover;
      await this.playlistRequest(`/v1/playlists/${encodeURIComponent(playlistId)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
    }

    if (songIdToAdd !== undefined) {
      const ids = (Array.isArray(songIdToAdd) ? songIdToAdd : [songIdToAdd]).map(String);
      const songs = (await Promise.all(ids.map((id) => this.getSong(id)))).filter(Boolean) as Song[];
      if (songs.length > 0) {
        await this.playlistRequest(`/v1/playlists/${encodeURIComponent(playlistId)}/tracks`, {
          method: 'POST',
          body: JSON.stringify({
            ownerKey: this.playlistUsername,
            songs,
          }),
        });
      }
    }

    if (songIndexToRemove !== undefined) {
      const indexes = (Array.isArray(songIndexToRemove) ? songIndexToRemove : [songIndexToRemove])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => b - a);
      for (const idx of indexes) {
        // Do not use allowNotFound: a wrong index must surface as an error, not a silent no-op.
        await this.playlistRequest(
          `/v1/playlists/${encodeURIComponent(playlistId)}/tracks/${idx}?ownerKey=${encodeURIComponent(this.playlistUsername)}`,
          { method: 'DELETE' },
          false
        );
      }
    }
  }

  async uploadPlaylistCover(playlistId: string, ownerKey: string, cover: { uri: string; type?: string; name?: string }): Promise<void> {
    if (!playlistId || !cover?.uri) return;
    const url = `${PLAYLIST_API_BASE.replace(/\/+$/, '')}/v1/playlists/${encodeURIComponent(playlistId)}/cover`;
    const form = new FormData();
    form.append('ownerKey', ownerKey);
    form.append('cover', {
      uri: cover.uri,
      type: cover.type || 'image/jpeg',
      name: cover.name || 'playlist-cover.jpg',
    } as any);
    const res = await fetch(url, {
      method: 'POST',
      headers: await this.getPlaylistAuthHeader(),
      body: form,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Playlist API error ${res.status}: ${txt}`);
    }
  }

  async getCloudFavoriteAlbums(): Promise<Album[]> {
    const json = await this.playlistRequest(
      `/v1/favorites/albums?ownerKey=${encodeURIComponent(this.playlistUsername)}`
    );
    const raw = json?.albums;
    if (!Array.isArray(raw)) return [];
    return raw.map((a: any) => this.mapAlbum(a));
  }

  async addCloudFavoriteAlbum(album: Album): Promise<void> {
    if (!album?.id) return;
    await this.playlistRequest('/v1/favorites/albums', {
      method: 'POST',
      body: JSON.stringify({ ownerKey: this.playlistUsername, album }),
    });
  }

  async removeCloudFavoriteAlbum(albumId: string): Promise<void> {
    if (!albumId) return;
    await this.playlistRequest(
      `/v1/favorites/albums/${encodeURIComponent(albumId)}?ownerKey=${encodeURIComponent(this.playlistUsername)}`,
      { method: 'DELETE' },
      true
    );
  }

  async getCloudFollowedArtists(): Promise<Artist[]> {
    const json = await this.playlistRequest(
      `/v1/follows/artists?ownerKey=${encodeURIComponent(this.playlistUsername)}`
    );
    const raw = json?.artists;
    if (!Array.isArray(raw)) return [];
    return raw.map((a: any) => this.mapArtist(a));
  }

  async addCloudFollowArtist(artist: Artist): Promise<void> {
    if (!artist?.id) return;
    await this.playlistRequest('/v1/follows/artists', {
      method: 'POST',
      body: JSON.stringify({ ownerKey: this.playlistUsername, artist }),
    });
  }

  async removeCloudFollowArtist(artistId: string): Promise<void> {
    if (!artistId) return;
    await this.playlistRequest(
      `/v1/follows/artists/${encodeURIComponent(artistId)}?ownerKey=${encodeURIComponent(this.playlistUsername)}`,
      { method: 'DELETE' },
      true
    );
  }
}

export const tidalApi = new TidalAPI();
export default tidalApi;
