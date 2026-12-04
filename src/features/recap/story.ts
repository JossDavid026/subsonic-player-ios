import { recapDay, recapHours, recapMonth, recapNumber, recapPlays, recapTime, type RecapArtwork, type RecapRank, type RecapStats } from './recapData';

export const recapTitle = 'El año en surcos';
export const recapInk = '#130E23';
export const recapPaper = '#FFF4E0';

const palettes = {
  time: { ground: '#271A50', shadow: '#100D26', accent: '#E3B5FF' },
  artist: { ground: '#523021', shadow: '#1C1218', accent: '#FFD595' },
  artists: { ground: '#55263E', shadow: '#231124', accent: '#FFB5D2' },
  albums: { ground: '#194847', shadow: '#0C222C', accent: '#B5F4D9' },
  songs: { ground: '#312461', shadow: '#140F2C', accent: '#D7CAFF' },
  discoveries: { ground: '#413023', shadow: '#211722', accent: '#FFE4A1' },
  summary: { ground: '#243454', shadow: '#14172C', accent: '#BCDCFF' },
};

export type RecapCardId = keyof typeof palettes;
export type RecapPalette = typeof palettes[RecapCardId];
export type RecapRow = { key: string; title: string; detail: string; artwork?: RecapArtwork };
export type RecapCard = {
  id: RecapCardId;
  title: string;
  description: string;
  palette: RecapPalette;
  headline?: string;
  caption?: string;
  artwork?: RecapArtwork;
  rows?: RecapRow[];
  ranked?: boolean;
  months?: number[];
};
export type RecapStep = 'intro' | RecapCardId | 'cards';

const rowsFor = (ranks: RecapRank[], measure: (rank: RecapRank) => string): RecapRow[] => ranks.map(rank => ({
  key: rank.key, title: rank.name, artwork: rank.artwork,
  detail: [measure(rank), rank.detail].filter(Boolean).join(' · '),
}));

export function createRecapCards(stats: RecapStats): RecapCard[] {
  if (stats.totalSeconds <= 0 && stats.totalPlays <= 0) return [];
  const cards: RecapCard[] = [];
  const add = (id: RecapCardId, content: Omit<RecapCard, 'id' | 'palette'>) => cards.push({ id, palette: palettes[id], ...content });
  const duration = (rank: RecapRank) => recapTime(rank.seconds);
  const highlight = stats.topArtists[0];
  const perArtist = highlight && stats.totalSeconds > 0 ? highlight.seconds / stats.totalSeconds : 0;

  add('time', {
    title: 'El tiempo que sonó',
    description: 'Cada segundo que registró Subsonic, incluidas las escuchas breves.',
    headline: stats.totalSeconds >= 60 ? recapNumber(Math.floor(stats.totalSeconds / 60)) : recapTime(stats.totalSeconds),
    caption: stats.totalSeconds >= 60 ? 'minutos de escucha' : 'de escucha registrada',
    months: stats.months,
    rows: [{ key: 'hours', title: `${recapHours(stats.totalSeconds)} h`, detail: 'Tiempo equivalente en horas' }],
  });
  if (highlight) add('artist', {
    title: 'En el centro del disco',
    description: perArtist >= 0.01
      ? `El ${Math.round(perArtist * 100)} % de tu tiempo de escucha llevó este nombre.`
      : 'Tu artista con más tiempo de escucha registrado.',
    headline: highlight.name, caption: `Tu artista #1 · ${recapTime(highlight.seconds)}`, artwork: highlight.artwork,
  });
  if (stats.topArtists.length) add('artists', {
    title: 'Tus artistas en cartel',
    description: 'Hasta cuatro artistas, ordenados por tiempo de escucha.',
    ranked: true, rows: rowsFor(stats.topArtists, duration),
  });
  if (stats.topAlbums.length) add('albums', {
    title: 'Los álbumes que giraron',
    description: 'Hasta tres álbumes, ordenados por el tiempo sumado de sus canciones.',
    ranked: true, rows: rowsFor(stats.topAlbums, duration),
  });
  if (stats.topSongs.length) add('songs', {
    title: 'Vueltas y más vueltas',
    description: 'Hasta cinco canciones, ordenadas por reproducciones que alcanzaron el mínimo de escucha.',
    ranked: true, rows: rowsFor(stats.topSongs, rank => recapPlays(rank.plays)),
  });

  const discoveries: RecapRow[] = [];
  if (stats.peakMonth !== null) discoveries.push({
    key: 'month', title: recapMonth(stats.peakMonth),
    detail: `Tu mes más musical · ${recapTime(stats.months[stats.peakMonth])}`,
  });
  if (stats.busiestDay) discoveries.push({
    key: 'day', title: recapDay(stats.busiestDay.day),
    detail: `Tu día de mayor escucha · ${recapTime(stats.busiestDay.seconds)}`,
  });
  if (stats.longestStreak >= 2) discoveries.push({
    key: 'streak', title: `${recapNumber(stats.longestStreak)} días seguidos`, detail: 'Tu racha más larga con música',
  });
  if (stats.topGenre) discoveries.push({
    key: 'genre', title: stats.topGenre.name, detail: `Género con más tiempo · ${recapTime(stats.topGenre.seconds)}`,
  });
  if (discoveries.length) add('discoveries', {
    title: 'La cara B de tu año',
    description: 'Lo que revelan las fechas y los géneros de tus escuchas.',
    months: stats.months, rows: discoveries,
  });

  add('summary', {
    title: 'El año, de un vistazo',
    description: 'El registro musical de tu 2026 en Subsonic.',
    rows: [
      { key: 'plays', title: recapNumber(stats.totalPlays), detail: 'Reproducciones registradas' },
      { key: 'songs', title: recapNumber(stats.qualifiedTracks + stats.shortOnlyTracks), detail: 'Canciones distintas escuchadas' },
      { key: 'artists', title: recapNumber(stats.uniqueArtists), detail: 'Artistas identificados' },
      { key: 'albums', title: recapNumber(stats.uniqueAlbums), detail: 'Álbumes identificados' },
      { key: 'days', title: recapNumber(stats.activeDays), detail: 'Días con música' },
    ],
  });
  return cards;
}

export function recapSteps(cards: RecapCard[]): RecapStep[] {
  return cards.length ? ['intro', ...cards.map(card => card.id), 'cards'] : ['intro'];
}
