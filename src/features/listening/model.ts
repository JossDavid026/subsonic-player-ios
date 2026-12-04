import type { Song } from '../../types';

export interface ListeningBucket {
  id: string;
  day: string;
  trackKey: string;
  song: Song;
  seconds: number;
  plays: number;
  firstAt: number;
  lastAt: number;
  syncedSeconds: number;
  syncedPlays: number;
}
export interface YearTrack {
  song: Song;
  seconds: number;
  plays: number;
  lastAt: number;
}
export interface ListeningYear {
  tracks: Record<string, YearTrack>;
  days: Record<string, number>;
  firstAt: number | null;
  lastAt: number | null;
}
export const emptyYear = (): ListeningYear => ({ tracks: {}, days: {}, firstAt: null, lastAt: null });

export function localDay(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function mergeListening(year: ListeningYear, bucket: ListeningBucket, seconds: number, plays: number) {
  const previous = year.tracks[bucket.trackKey];
  year.tracks[bucket.trackKey] = {
    song: previous && previous.lastAt > bucket.lastAt ? previous.song : bucket.song,
    seconds: (previous?.seconds ?? 0) + seconds,
    plays: (previous?.plays ?? 0) + plays,
    lastAt: Math.max(previous?.lastAt ?? 0, bucket.lastAt),
  };
  year.days[bucket.day] = (year.days[bucket.day] ?? 0) + seconds;
  year.firstAt = Math.min(year.firstAt ?? bucket.firstAt, bucket.firstAt);
  year.lastAt = Math.max(year.lastAt ?? bucket.lastAt, bucket.lastAt);
}

function copyYear(year: ListeningYear): ListeningYear {
  return { ...year, tracks: { ...year.tracks }, days: { ...year.days } };
}

export function addListening(year: ListeningYear, bucket: ListeningBucket, seconds = bucket.seconds, plays = bucket.plays): ListeningYear {
  const result = copyYear(year);
  mergeListening(result, bucket, seconds, plays);
  return result;
}

export function combinePending(cloud: ListeningYear, buckets: ListeningBucket[]): ListeningYear {
  let year = cloud;
  for (const bucket of buckets) {
    const seconds = Math.max(0, bucket.seconds - bucket.syncedSeconds);
    const plays = Math.max(0, bucket.plays - bucket.syncedPlays);
    if (!seconds && !plays) continue;
    if (year === cloud) year = copyYear(cloud);
    mergeListening(year, bucket, seconds, plays);
  }
  return year;
}

export function summarizeYear(year: ListeningYear) {
  const tracks = Object.entries(year.tracks);
  const totalSeconds = tracks.reduce((sum, [, track]) => sum + track.seconds, 0);
  const totalPlays = tracks.reduce((sum, [, track]) => sum + track.plays, 0);
  const artists = new Map<string, { name: string; seconds: number; plays: number }>();
  const genres = new Map<string, number>();
  for (const [, track] of tracks) {
    const name = track.song.artist?.trim() || 'Artista desconocido';
    const key = name.toLocaleLowerCase();
    const artist = artists.get(key) || { name, seconds: 0, plays: 0 };
    artists.set(key, { name: artist.name, seconds: artist.seconds + track.seconds, plays: artist.plays + track.plays });
    if (track.song.genre?.trim()) {
      const genre = track.song.genre.trim();
      genres.set(genre, (genres.get(genre) || 0) + track.seconds);
    }
  }
  const months = Array.from({ length: 12 }, () => 0);
  for (const [day, seconds] of Object.entries(year.days)) months[Number(day.slice(5, 7)) - 1] += seconds;
  const days = Object.entries(year.days).filter(([, seconds]) => seconds > 0);
  const topSongs = tracks.filter(([, track]) => track.plays > 0)
    .sort((a, b) => b[1].plays - a[1].plays || b[1].seconds - a[1].seconds || a[0].localeCompare(b[0]))
    .slice(0, 20).map(([key, track]) => ({ key, ...track }));
  return {
    totalSeconds, totalMinutes: Math.floor(totalSeconds / 60), totalPlays,
    uniqueSongs: tracks.filter(([, track]) => track.plays > 0).length,
    uniqueArtists: [...artists.values()].filter(artist => artist.plays > 0).length,
    activeDays: days.length, months, topSongs,
    topArtists: [...artists.values()].filter(artist => artist.plays > 0).sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)).slice(0, 5),
    topGenres: [...genres].sort((a, b) => b[1] - a[1]).slice(0, 3),
    busiestDay: days.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null,
    firstAt: year.firstAt,
  };
}

/** Diciembre presenta el año actual; enero mantiene accesible el ya completo. */
export function featuredRecapYear(now = new Date()): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}
export function recapAvailable(year: number, now = new Date()): boolean {
  return now.getFullYear() > year || (now.getFullYear() === year && now.getMonth() === 11);
}
