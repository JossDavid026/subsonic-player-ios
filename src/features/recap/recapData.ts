import type { ListeningYear, YearTrack } from '../listening/model';

export type RecapArtwork = { source: string; cover: string };

export type RecapRank = {
  key: string;
  name: string;
  detail?: string;
  seconds: number;
  plays: number;
  artwork?: RecapArtwork;
};

const monthNames = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const recapMonth = (index: number) => monthNames[index];
export const recapNumber = (value: number) => value.toLocaleString('es-MX');
export const recapPlays = (plays: number) => `${recapNumber(plays)} ${plays === 1 ? 'reproducción' : 'reproducciones'}`;
export const recapHours = (seconds: number) => seconds > 0 && seconds < 36 ? '<0.01'
  : (seconds / 3600).toLocaleString('es-MX', { maximumFractionDigits: 2 });

export function recapTime(seconds: number) {
  if (seconds >= 60) return `${recapNumber(Math.floor(seconds / 60))} min`;
  if (seconds > 0 && seconds < 1) return '<1 s';
  return `${recapNumber(Math.floor(seconds))} s`;
}

export function recapDay(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

const normalize = (name: string) => name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('es-MX');
const compareTime = (a: RecapRank, b: RecapRank) => b.seconds - a.seconds || b.plays - a.plays || a.key.localeCompare(b.key, 'es-MX');
const comparePlays = (a: RecapRank, b: RecapRank) => b.plays - a.plays || compareTime(a, b);

function rankSong(ranking: RecapRank[], candidate: RecapRank) {
  const position = ranking.findIndex(rank => comparePlays(candidate, rank) < 0);
  if (position >= 0) ranking.splice(position, 0, candidate);
  else if (ranking.length < 5) ranking.push(candidate);
  if (ranking.length > 5) ranking.pop();
}

type RankGroup = RecapRank & { artworkSeconds: number };

function addToGroup(groups: Map<string, RankGroup>, track: RecapRank, key: string, name: string, detail?: string) {
  const group = groups.get(key) ?? { key, name, detail, seconds: 0, plays: 0, artworkSeconds: -1 };
  group.seconds += track.seconds;
  group.plays += track.plays;
  if (track.artwork && (track.seconds > group.artworkSeconds ||
    (track.seconds === group.artworkSeconds && track.artwork.cover < (group.artwork?.cover ?? '')))) {
    group.artwork = track.artwork;
    group.artworkSeconds = track.seconds;
  }
  groups.set(key, group);
}

function longestRun(sortedDays: string[]) {
  let longest = 0;
  let run = 0;
  let previous = -Infinity;
  for (const day of sortedDays) {
    const ordinal = Date.parse(`${day}T00:00:00Z`) / 86_400_000;
    run = ordinal === previous + 1 ? run + 1 : 1;
    previous = ordinal;
    longest = Math.max(run, longest);
  }
  return longest;
}

function trackRank(key: string, track: YearTrack): RecapRank {
  const artist = track.song.artist?.trim();
  const cover = track.song.coverArt?.trim();
  // The prefix identifies the catalog that issued the cover ID.
  const source = key.split(':', 1)[0];
  return {
    key, name: track.song.title?.trim() || 'Canción sin título', detail: artist || undefined,
    seconds: track.seconds, plays: track.plays,
    artwork: source && cover ? { source, cover } : undefined,
  };
}

export function buildRecap(year: ListeningYear) {
  const topSongs: RecapRank[] = [];
  const artists = new Map<string, RankGroup>();
  const albums = new Map<string, RankGroup>();
  const genres = new Map<string, RankGroup>();
  let totalSeconds = 0;
  let totalPlays = 0;
  let shortOnlyTracks = 0;
  let qualifiedTracks = 0;

  for (const [key, track] of Object.entries(year.tracks)) {
    if (track.seconds <= 0 && track.plays <= 0) continue;
    const rank = trackRank(key, track);
    totalSeconds += track.seconds;
    totalPlays += track.plays;
    if (rank.plays > 0) {
      qualifiedTracks++;
      rankSong(topSongs, rank);
    } else {
      shortOnlyTracks++;
    }

    const source = key.split(':', 1)[0];
    const album = track.song.album?.trim();
    const artistKey = rank.detail ? normalize(rank.detail) : '';
    const albumId = track.song.albumId?.trim();
    // A compilation can have several credited track artists but one album ID.
    const albumKey = albumId ? JSON.stringify([source, albumId]) : JSON.stringify([normalize(album ?? ''), artistKey]);
    if (rank.detail) addToGroup(artists, rank, artistKey, rank.detail);
    if (album) addToGroup(albums, rank, albumKey, album, albumId ? undefined : rank.detail);
    const genre = track.song.genre?.trim();
    if (genre && rank.seconds > 0) addToGroup(genres, rank, normalize(genre), genre);
  }

  const months = Array.from({ length: 12 }, () => 0);
  const activeDays: string[] = [];
  let busiestDay: { day: string; seconds: number } | undefined;
  for (const [day, seconds] of Object.entries(year.days)) {
    if (seconds <= 0) continue;
    const month = Number(day.slice(5, 7)) - 1;
    if (month < 0 || month >= months.length || !Number.isInteger(month)) continue;
    months[month] += seconds;
    activeDays.push(day);
    if (!busiestDay || seconds > busiestDay.seconds || (seconds === busiestDay.seconds && day < busiestDay.day)) {
      busiestDay = { day, seconds };
    }
  }
  const peakMonth = months.indexOf(Math.max(...months));
  return {
    totalSeconds, totalPlays, qualifiedTracks, shortOnlyTracks,
    uniqueArtists: artists.size, uniqueAlbums: albums.size, activeDays: activeDays.length,
    months, busiestDay, peakMonth: months[peakMonth] > 0 ? peakMonth : null,
    longestStreak: longestRun(activeDays.sort()),
    topArtists: [...artists.values()].filter(rank => rank.seconds > 0).sort(compareTime).slice(0, 4),
    topAlbums: [...albums.values()].filter(rank => rank.seconds > 0).sort(compareTime).slice(0, 3),
    topSongs,
    topGenre: [...genres.values()].sort(compareTime)[0],
  };
}

export type RecapStats = ReturnType<typeof buildRecap>;
