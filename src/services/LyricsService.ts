import AsyncStorage from '@react-native-async-storage/async-storage';
import { Song } from '../types';

export interface LyricLine {
  time: number; // in seconds
  text: string;
}

export interface LyricsResponse {
  syncedLyrics: LyricLine[] | null;
  plainLyrics: string | null;
  provider: string;
  source?: 'cache' | 'network';
  cachedAt?: number;
  format?: 'synced' | 'plain' | 'none';
}

export class LyricsService {
  private static CACHE_PREFIX = '@lyrics_cache:';
  private static REQUEST_TIMEOUT_MS = 8_000;
  private static inflightRequests = new Map<string, Promise<LyricsResponse | null>>();

  private static normalizePart(value?: string): string {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  private static getCacheKey(song: Pick<Song, 'id' | 'title' | 'artist' | 'album'>): string {
    const identity = [
      this.normalizePart(song.id),
      this.normalizePart(song.title),
      this.normalizePart(song.artist),
      this.normalizePart(song.album),
    ].join('|');
    return `${this.CACHE_PREFIX}${identity}`;
  }

  private static parseSyncedLyrics(subtitles: string): LyricLine[] {
    if (!subtitles) return [];
    const lines = subtitles.split('\n').filter((line) => line.trim());
    return lines
      .map((line) => {
        // Updated regex to handle formats like [02:30.40] or [02:30.400] and optional space after ]
        const match = line.match(/\[(\d+):(\d+)\.(\d+)\]\s*(.*)/);
        if (match) {
          const [, minutes, seconds, centiseconds, text] = match;
          // centiseconds can be 2 or 3 digits (e.g. .40 or .400).
          // Parsing strategy: append enough zeroes or divide accordingly. 
          // For simplicity, we can do decimal parsing:
          const decimalStr = `0.${centiseconds}`;
          const timeInSeconds =
            parseInt(minutes, 10) * 60 +
            parseInt(seconds, 10) +
            parseFloat(decimalStr);
          return { time: timeInSeconds, text: text.trim() };
        }
        return null;
      })
      .filter(Boolean) as LyricLine[];
  }

  private static cleanSearchPart(value: string): string {
    return value
      .replace(/\s*[\(\[].*?(?:feat\.?|ft\.?|remaster(?:ed)?|version|edit|mix).*?[\)\]]/gi, '')
      .replace(/\s+(?:feat\.?|ft\.).*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private static lyricsFromData(data: any): LyricsResponse | null {
    if (!data) return null;
    const synced = data.syncedLyrics ? this.parseSyncedLyrics(data.syncedLyrics) : null;
    const plain = typeof data.plainLyrics === 'string' && data.plainLyrics.trim()
      ? data.plainLyrics
      : null;
    if (!synced?.length && !plain) return null;
    return {
      syncedLyrics: synced?.length ? synced : null,
      plainLyrics: plain,
      provider: 'LRCLIB',
      source: 'network',
    };
  }

  private static async requestJson(url: string, retries = 1): Promise<any | null> {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (response.ok) return await response.json();

        // Un resultado exacto inexistente no mejorará con un reintento.
        if (response.status === 404) return null;
        if (response.status < 500 && response.status !== 429) return null;
      } catch (error) {
        if (attempt === retries) {
          console.warn('LRCLIB request failed:', error);
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    return null;
  }

  private static candidateScore(
    candidate: any,
    trackName: string,
    artistName: string,
    albumName?: string,
    durationInSeconds?: number
  ): number {
    const title = this.normalizePart(candidate?.trackName);
    const artist = this.normalizePart(candidate?.artistName);
    const album = this.normalizePart(candidate?.albumName);
    const wantedTitle = this.normalizePart(trackName);
    const wantedArtist = this.normalizePart(artistName);
    const wantedAlbum = this.normalizePart(albumName);
    let score = 0;
    if (title === wantedTitle) score += 8;
    else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 3;
    if (artist === wantedArtist) score += 8;
    else if (artist.includes(wantedArtist) || wantedArtist.includes(artist)) score += 3;
    if (wantedAlbum && album === wantedAlbum) score += 2;
    if (durationInSeconds && candidate?.duration) {
      const difference = Math.abs(Number(candidate.duration) - durationInSeconds);
      if (difference <= 2) score += 5;
      else if (difference <= 5) score += 2;
      else if (difference > 15) score -= 4;
    }
    if (candidate?.syncedLyrics) score += 1;
    return score;
  }

  private static async fetchLyricsUncached(
    trackName: string,
    artistName: string,
    albumName?: string,
    durationInSeconds?: number
  ): Promise<LyricsResponse | null> {
    const exactParams = new URLSearchParams({
      track_name: trackName.trim(),
      artist_name: artistName.trim(),
    });
    if (albumName?.trim()) exactParams.append('album_name', albumName.trim());
    if (durationInSeconds && durationInSeconds > 0) {
      exactParams.append('duration', Math.round(durationInSeconds).toString());
    }

    const exactData = await this.requestJson(`https://lrclib.net/api/get?${exactParams.toString()}`);
    const exactLyrics = this.lyricsFromData(exactData);
    if (exactLyrics) return exactLyrics;

    // Los tags de archivos suelen incluir “feat.”, “remastered”, etc. LRCLIB puede
    // rechazar la consulta exacta, así que buscamos y elegimos el mejor candidato.
    const cleanTrack = this.cleanSearchPart(trackName) || trackName.trim();
    const cleanArtist = this.cleanSearchPart(artistName) || artistName.trim();
    const searchParams = new URLSearchParams({
      track_name: cleanTrack,
      artist_name: cleanArtist,
    });
    const searchData = await this.requestJson(
      `https://lrclib.net/api/search?${searchParams.toString()}`
    );
    if (!Array.isArray(searchData) || searchData.length === 0) return null;

    const ranked = searchData
      .filter((candidate) => candidate?.syncedLyrics || candidate?.plainLyrics)
      .map((candidate) => ({
        candidate,
        score: this.candidateScore(candidate, cleanTrack, cleanArtist, albumName, durationInSeconds),
      }))
      .sort((a, b) => b.score - a.score);

    // Evita mostrar una canción distinta cuando la búsqueda es demasiado ambigua.
    if (!ranked[0] || ranked[0].score < 8) return null;
    return this.lyricsFromData(ranked[0].candidate);
  }

  static async fetchLyrics(
    trackName: string,
    artistName: string,
    albumName?: string,
    durationInSeconds?: number
  ): Promise<LyricsResponse | null> {
    if (!trackName?.trim() || !artistName?.trim()) return null;

    const requestKey = [
      this.normalizePart(trackName),
      this.normalizePart(artistName),
      this.normalizePart(albumName),
      Math.round(durationInSeconds || 0),
    ].join('|');
    const existing = this.inflightRequests.get(requestKey);
    if (existing) return existing;

    const request = this.fetchLyricsUncached(
      trackName,
      artistName,
      albumName,
      durationInSeconds
    ).finally(() => {
      if (this.inflightRequests.get(requestKey) === request) {
        this.inflightRequests.delete(requestKey);
      }
    });
    this.inflightRequests.set(requestKey, request);
    return request;
  }

  static async getCachedLyrics(song: Pick<Song, 'id' | 'title' | 'artist' | 'album'>): Promise<LyricsResponse | null> {
    try {
      const raw = await AsyncStorage.getItem(this.getCacheKey(song));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as LyricsResponse;
      return {
        ...parsed,
        source: 'cache',
        format:
          parsed.syncedLyrics && parsed.syncedLyrics.length > 0
            ? 'synced'
            : parsed.plainLyrics
              ? 'plain'
              : 'none',
      };
    } catch (error) {
      console.warn('Lyrics cache read failed:', error);
      return null;
    }
  }

  static async cacheLyrics(song: Pick<Song, 'id' | 'title' | 'artist' | 'album'>, lyrics: LyricsResponse): Promise<void> {
    try {
      await AsyncStorage.setItem(this.getCacheKey(song), JSON.stringify({
        syncedLyrics: lyrics.syncedLyrics,
        plainLyrics: lyrics.plainLyrics,
        provider: lyrics.provider,
        cachedAt: Date.now(),
        format:
          lyrics.syncedLyrics && lyrics.syncedLyrics.length > 0
            ? 'synced'
            : lyrics.plainLyrics
              ? 'plain'
              : 'none',
      }));
    } catch (error) {
      console.warn('Lyrics cache write failed:', error);
    }
  }

  static async hasCachedLyrics(song: Pick<Song, 'id' | 'title' | 'artist' | 'album'>): Promise<boolean> {
    try {
      const raw = await AsyncStorage.getItem(this.getCacheKey(song));
      return Boolean(raw);
    } catch {
      return false;
    }
  }

  static async fetchLyricsForSong(
    song: Pick<Song, 'id' | 'title' | 'artist' | 'album' | 'duration'>,
    options?: { allowNetwork?: boolean; preferCache?: boolean; forceRefresh?: boolean }
  ): Promise<LyricsResponse | null> {
    const allowNetwork = options?.allowNetwork ?? true;
    const preferCache = options?.preferCache ?? true;
    const forceRefresh = options?.forceRefresh ?? false;

    if (preferCache && !forceRefresh) {
      const cached = await this.getCachedLyrics(song);
      if (cached) return cached;
    }

    if (!allowNetwork) return null;

    const response = await this.fetchLyrics(
      song.title,
      song.artist,
      song.album,
      song.duration
    );

    if (response && (response.syncedLyrics?.length || response.plainLyrics)) {
      await this.cacheLyrics(song, response);
      return {
        ...response,
        cachedAt: Date.now(),
        format: response.syncedLyrics?.length ? 'synced' : response.plainLyrics ? 'plain' : 'none',
      };
    }

    return response;
  }

  static async forceRefreshLyricsForSong(
    song: Pick<Song, 'id' | 'title' | 'artist' | 'album' | 'duration'>
  ): Promise<LyricsResponse | null> {
    return this.fetchLyricsForSong(song, {
      allowNetwork: true,
      preferCache: false,
      forceRefresh: true,
    });
  }
}
