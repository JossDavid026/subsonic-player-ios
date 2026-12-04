function detectDelimiter(text) {
  const counts = new Map([[',', 0], [';', 0], ['\t', 0], ['|', 0]]);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (char === '\n' || char === '\r') break;
      if (counts.has(char)) counts.set(char, counts.get(char) + 1);
    }
  }
  return [...counts.keys()].reduce((best, char) => counts.get(char) > counts.get(best) ? char : best, ',');
}

/** Lector de CSV que respeta el separador, comillas y saltos de línea dentro de campos. */
export function parseCsv(text, { maxRows = 1000 } = {}) {
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      if (rows.length > maxRows + 1) throw Object.assign(new Error('El CSV supera el límite de filas'), { code: 'csv_row_limit', limit: maxRows });
    }
    else if (char !== '\r') field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  if (rows.length > maxRows + 1) throw Object.assign(new Error('El CSV supera el límite de filas'), { code: 'csv_row_limit', limit: maxRows });
  if (!rows.length) return [];

  // El BOM de Excel/Exportify se pega al nombre de la primera columna.
  const header = rows.shift().map((name) => name.replace(/^﻿/, '').trim());
  return rows
    .filter(cells => header.length > 1 ? cells.length > 1 : Boolean(cells[0]?.trim()))
    .map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
}

function normalizeColumn(name) {
  return String(name || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
}

/** Los alias exactos evitan confundir Album Title/Artist con los de la pista. */
export function detectColumns(header) {
  const names = new Map(header.map(name => [normalizeColumn(name), name]));
  const find = (...candidates) => candidates.map(name => names.get(name)).find(Boolean) || null;
  return {
    title: find('trackname', 'tracktitle', 'title', 'songname', 'song', 'track', 'name', 'nombredelapista', 'titulo', 'nombre'),
    artist: find('artistnames', 'artistname', 'trackartists', 'trackartist', 'artists', 'artist', 'artistas', 'artista'),
    album: find('albumname', 'albumtitle', 'album', 'release'),
    duration: find('durationms', 'durationmilliseconds', 'trackdurationms', 'lengthms',
      'durationseconds', 'durationsec', 'durations', 'duration', 'trackduration',
      'length', 'tracklength', 'time', 'duracionms', 'duracionsegundos', 'duracions', 'duracion'),
    isrc: find('isrc', 'trackisrc'),
    uri: find('trackuri', 'trackurl', 'trackid', 'uri', 'url', 'tidalurl'),
  };
}

const PLACEHOLDERS = new Set(['undefined', 'null', 'nan', '-']);

function cell(row, column) {
  const raw = String(column ? row[column] ?? '' : '').trim();
  return PLACEHOLDERS.has(raw.toLowerCase()) ? '' : raw;
}

function parseDurationMs(value, column) {
  const text = value.toLowerCase().replace(',', '.');
  if (/^\d+(?::[0-5]\d){1,2}(?:\.\d+)?$/.test(text)) {
    return Math.round(text.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000);
  }
  // Soundiiz añade "s" a los segundos; Exportify expresa la unidad en la cabecera.
  const match = text.match(/^(\d+(?:\.\d+)?)\s*(ms|s)?$/);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = match[2] || normalizeColumn(column);
  const milliseconds = /(?:ms|milliseconds?|milisegundos?)$/.test(unit);
  const seconds = /(?:seconds?|secs?|segundos?|s)$/.test(unit);
  // Algunos CSV antiguos usaban "duration" para ms sin declarar la unidad.
  const result = amount * (milliseconds || (!seconds && amount >= 10000) ? 1 : 1000);
  return Number.isFinite(result) && result > 0 ? Math.round(result) : 0;
}

/** Convierte una fila del CSV en los datos que necesita el emparejado. */
export function readRow(row, columns) {
  return {
    title: cell(row, columns.title),
    artists: cell(row, columns.artist)
      .split(/[;,]/)
      .map((name) => name.trim())
      .filter(Boolean),
    album: cell(row, columns.album),
    durationMs: parseDurationMs(cell(row, columns.duration), columns.duration),
    isrc: cell(row, columns.isrc).toUpperCase() || null,
  };
}

function metadata(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(en vivo|en directo|live)\b/g, 'live')
    .replace(/\b(remasterizado|remasterizada|remastered|remaster)\b/g, 'remaster')
    .trim();
}

export function recordingCode(value) {
  return typeof value === 'string' ? value.replace(/[^a-z0-9]/gi, '').toUpperCase() : '';
}

export function selectRecording(track, candidates) {
  const title = metadata(track.title);
  const artists = new Set([track.artist, ...(track.artists || [])].map(metadata).filter(Boolean));
  const album = metadata(track.album);
  const wantedIsrc = recordingCode(track.isrc);
  const byIsrc = [];
  const byMetadata = [];

  for (const candidate of new Map(candidates.filter(item => item?.id).map(item => [item.id, item])).values()) {
    const codes = [candidate.isrc, candidate.isrcs].flat().map(recordingCode).filter(Boolean);
    const sameAlbum = Boolean(album && metadata(candidate.album) === album);
    const delta = track.duration && candidate.duration ? Math.abs(track.duration - candidate.duration) : Infinity;
    const evidence = { candidate, sameAlbum, delta };
    if (wantedIsrc && codes.length) {
      if (codes.includes(wantedIsrc)) byIsrc.push(evidence);
      continue;
    }
    if (!title || metadata(candidate.title) !== title) continue;
    const candidateArtists = [candidate.artist,
      ...(Array.isArray(candidate.artists) ? candidate.artists.map(artist => artist?.name || artist) : [])];
    if (artists.size ? !candidateArtists.some(artist => artists.has(metadata(artist))) : !sameAlbum || delta > 5) continue;
    if (Number.isFinite(delta) ? delta > 5 : album && !sameAlbum) continue;
    byMetadata.push(evidence);
  }

  const matches = byIsrc.length ? byIsrc : byMetadata;
  const albumMatches = matches.filter(match => match.sameAlbum);
  const preferred = (albumMatches.length ? albumMatches : matches).sort((a, b) => a.delta - b.delta);
  if (preferred.length === 1 ||
      (preferred.length > 1 && preferred[0].delta <= 2 && preferred[1].delta - preferred[0].delta >= 3)) {
    return { match: preferred[0].candidate };
  }
  return { reason: preferred.length ? 'ambiguous' : 'not_found' };
}

export const MAX_PLAYLIST_CSV_ROWS = 5000;
const COMPARISON_BATCH_SIZE = 128;

function* comparePlaylistCsvBatches(csv, songs) {
  const rows = parseCsv(csv, { maxRows: MAX_PLAYLIST_CSV_ROWS });
  if (!rows.length) throw Object.assign(new Error('CSV vacío'), { code: 'csv_empty_or_unreadable' });
  const columns = detectColumns(Object.keys(rows[0]));
  if (!columns.title) throw Object.assign(new Error('Falta el título'), { code: 'csv_missing_title_column' });
  const byTitle = new Map();
  const byIsrc = new Map();
  const index = (map, key, song) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Map());
    map.get(key).set(song.id, song);
  };
  for (const [position, song] of songs.entries()) {
    if (position && position % COMPARISON_BATCH_SIZE === 0) yield;
    if (!song?.id) continue;
    index(byTitle, metadata(song.title), song);
    for (const code of [song.isrc, song.isrcs].flat().map(recordingCode)) index(byIsrc, code, song);
  }
  const result = { matched: 0, ignored: 0, duplicates: 0, missing: [], ambiguous: [] };
  const seenRows = new Set();
  const matchedIds = new Set();
  for (const [position, row] of rows.entries()) {
    if (position && position % COMPARISON_BATCH_SIZE === 0) yield;
    const track = readRow(row, columns);
    const title = metadata(track.title);
    if (!title) {
      result.ignored++;
      continue;
    }
    const isrc = recordingCode(track.isrc);
    const key = JSON.stringify([isrc, title, track.artists.map(metadata).sort(), metadata(track.album), track.durationMs]);
    if (seenRows.has(key)) {
      result.duplicates++;
      continue;
    }
    seenRows.add(key);
    const details = { title: track.title, artist: track.artists.join(', '), album: track.album };
    const candidates = [...byTitle.get(title)?.values() || [], ...byIsrc.get(isrc)?.values() || []];
    const matches = new Map(candidates.map(song => [song.id, song]));
    const selection = track.artists.length || track.durationMs || isrc || track.album
      ? selectRecording({ ...track, duration: track.durationMs / 1000 }, [...matches.values()])
      : matches.size === 1 ? { match: matches.values().next().value }
        : { reason: matches.size > 1 ? 'ambiguous' : 'not_found' };
    if (selection.match) {
      if (matchedIds.has(selection.match.id)) result.duplicates++;
      else {
        matchedIds.add(selection.match.id);
        result.matched++;
      }
    } else {
      result[selection.reason === 'ambiguous' ? 'ambiguous' : 'missing'].push(details);
    }
  }
  if (result.ignored === rows.length) throw Object.assign(new Error('CSV sin pistas'), { code: 'csv_no_usable_rows' });
  return result;
}

export function comparePlaylistCsv(csv, songs) {
  const comparison = comparePlaylistCsvBatches(csv, songs);
  let step = comparison.next();
  while (!step.done) step = comparison.next();
  return step.value;
}

export async function comparePlaylistCsvAsync(csv, songs, signal) {
  const comparison = comparePlaylistCsvBatches(csv, songs);
  while (!signal.aborted) {
    // Let the UI handle a tap between batches.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (signal.aborted) return;
    const step = comparison.next();
    if (step.done) return step.value;
  }
}
