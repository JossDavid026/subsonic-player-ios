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

  static async fetchLyrics(
    trackName: string,
    artistName: string,
    albumName?: string,
    durationInSeconds?: number
  ): Promise<LyricsResponse | null> {
    try {
      if (!trackName || !artistName) return null;

      const params = new URLSearchParams({
        track_name: trackName,
        artist_name: artistName,
      });

      if (albumName) params.append('album_name', albumName);
      if (durationInSeconds && durationInSeconds > 0) {
        params.append('duration', durationInSeconds.toString());
      }

      const response = await fetch(`https://lrclib.net/api/get?${params.toString()}`);

      if (response.ok) {
        const data = await response.json();
        const synced = data.syncedLyrics ? this.parseSyncedLyrics(data.syncedLyrics) : null;
        
        return {
          syncedLyrics: synced,
          plainLyrics: data.plainLyrics || null,
          provider: 'LRCLIB',
          source: 'network',
        };
      }
      return null;
    } catch (error) {
      console.warn('LRCLIB fetch failed:', error);
      return null;
    }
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
