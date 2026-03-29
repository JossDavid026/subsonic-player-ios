import { Song } from '../types';

export interface LyricLine {
  time: number; // in seconds
  text: string;
}

export interface LyricsResponse {
  syncedLyrics: LyricLine[] | null;
  plainLyrics: string | null;
  provider: string;
}

export class LyricsService {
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
        };
      }
      return null;
    } catch (error) {
      console.warn('LRCLIB fetch failed:', error);
      return null;
    }
  }
}
