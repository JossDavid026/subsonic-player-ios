const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const load = createLoader({
  'react-native': { Platform: { OS: 'android', Version: 35 }, PixelRatio: { get: () => 2.75 } },
  'expo-file-system/legacy': {}, 'expo-media-library': {}, 'expo-crypto': {},
});
const { recapRelease, nextRecapCheck, recapTimeLeft } = load('src/features/recap/availability.ts');
const { buildRecap } = load('src/features/recap/recapData.ts');
const { combinePending, emptyYear } = load('src/features/listening/model.ts');
const { createRecapCards, recapSteps } = load('src/features/recap/story.ts');
const { cardFormats, cardTextLines } = load('src/features/recap/cardLayout.ts');
const { decodeBase64, pngSize, renderCardPng } = load('src/features/recap/cardExport.ts');

function entry(id, seconds, plays, tags = {}) {
  return { song: { id, title: id, artist: 'Artista', album: 'Álbum', coverArt: 'cover', duration: 180, ...tags }, seconds, plays, lastAt: 1200 };
}

test('la experiencia se habilita el sábado 5 a las 09:00 de CDMX y continúa disponible', () => {
  const before = new Date('2026-12-05T08:59:59.999-06:00');
  const release = new Date('2026-12-05T09:00:00-06:00');
  assert.equal(recapRelease(new Date('2026-12-05T09:00:00-04:00')), false);
  assert.equal(recapRelease(before), false);
  assert.equal(nextRecapCheck(before), 1);
  assert.equal(recapRelease(release), true);
  assert.equal(recapRelease(new Date('2026-12-05T07:00:00-08:00')), true);
  assert.equal(recapRelease(new Date(2027, 7, 21)), true);
  assert.equal(recapRelease(new Date(NaN)), false);
});

test('la cuenta regresiva conserva el último segundo y nunca muestra valores negativos', () => {
  assert.deepEqual(recapTimeLeft(new Date('2026-12-03T06:55:54-06:00')),
    { days: 2, hours: 2, minutes: 4, seconds: 6 });
  assert.deepEqual(recapTimeLeft(new Date('2026-12-05T14:59:59.999Z')),
    { days: 0, hours: 0, minutes: 0, seconds: 1 });
  assert.deepEqual(recapTimeLeft(new Date('2026-12-05T15:00:01Z')),
    { days: 0, hours: 0, minutes: 0, seconds: 0 });
});

test('conserva escuchas breves y agrupa compilaciones mediante el ID de catálogo', () => {
  const year = {
    tracks: {
      'server:a': entry('A', 180, 2, { artist: 'Banda A', albumId: 'shared' }),
      'server:b': entry('B', 70, 3, { artist: 'Banda B', albumId: 'shared' }),
      'server:c': entry('C', 5, 0, { artist: ' banda a ', albumId: 'shared' }),
      'another:d': entry('D', 40, 1, { artist: '', albumId: 'shared' }),
      'local:e': entry('E', 8, 0, { artist: '', album: '', genre: 'Ambient' }),
      'local:f': entry('F', 0, 0, { artist: 'Nadie', album: 'Nada' }),
    },
    days: { '2026-12-24': 180, '2026-12-25': 123 }, firstAt: 900, lastAt: 1300,
  };
  const stats = buildRecap(year);
  assert.equal(stats.totalSeconds, 303);
  assert.equal(stats.totalPlays, 6);
  assert.equal(stats.qualifiedTracks, 3);
  assert.equal(stats.shortOnlyTracks, 2);
  assert.equal(stats.uniqueArtists, 2);
  assert.equal(stats.uniqueAlbums, 2);
  assert.deepEqual(stats.topSongs.map(song => song.name), ['B', 'A', 'D']);
  assert.deepEqual(stats.topArtists.map(artist => artist.seconds), [185, 70]);
  assert.deepEqual(stats.topAlbums.map(album => album.seconds), [255, 40]);
  assert.deepEqual(stats.topAlbums.map(album => album.artwork.source), ['server', 'another']);
  assert.equal(stats.topGenre.name, 'Ambient');
  assert.equal(stats.longestStreak, 2);
  assert.equal(stats.activeDays, 2);
  assert.equal(stats.peakMonth, 11);
  assert.equal(stats.busiestDay.day, '2026-12-24');
});

test('una cuenta vacía o con solo segundos breves no fabrica resultados', () => {
  assert.deepEqual(recapSteps(createRecapCards(buildRecap(emptyYear()))), ['intro']);
  const year = { ...emptyYear(), tracks: { 'local:a': entry('A', 9, 0, { artist: '', album: '' }) }, days: { '2026-12-25': 9 } };
  const stats = buildRecap(year);
  const cards = createRecapCards(stats);
  assert.equal(cards[0].headline, '9 s');
  assert.deepEqual(cards.map(card => card.id), ['time', 'discoveries', 'summary']);
  assert.deepEqual(stats.topSongs, []);
});

test('el registro amplio limita los rankings y suma pendientes sin duplicar ni perder metadatos recientes', () => {
  const tracks = Object.fromEntries(Array.from({ length: 12_000 }, (_, index) => [
    `srv:${index}`, entry(`Song ${index}`, 25, 1, { artist: `Artist ${index % 17}`, album: `LP ${index % 75}` }),
  ]));
  const cloud = { tracks, days: { '2026-10-29': 300_000 }, firstAt: 500, lastAt: 1200 };
  const pending = Array.from({ length: 3_000 }, (_, index) => ({
    trackKey: `srv:${index}`, day: '2026-10-29', firstAt: 500, lastAt: 1100 + index,
    seconds: 32, syncedSeconds: 25, plays: 1, syncedPlays: 1, song: entry('Pending', 0, 0).song,
  }));
  const stats = buildRecap(combinePending(cloud, pending));
  assert.equal(cloud.tracks['srv:0'].seconds, 25);
  assert.equal(cloud.days['2026-10-29'], 300_000);
  assert.equal(stats.totalSeconds, 321_000);
  assert.equal(stats.totalPlays, 12_000);
  assert.equal(stats.topArtists.length, 4);
  assert.equal(stats.topAlbums.length, 3);
  assert.equal(stats.topSongs.length, 5);
  assert.equal(stats.months[9], 321_000);
  assert.equal(combinePending(cloud, pending.slice(0, 1)).tracks['srv:0'].song.title, 'Song 0');
});

test('las líneas de exportación cortan los nombres extremos y admiten Unicode', () => {
  assert.deepEqual(cardTextLines('Niña 東京', 16, 200, 1), ['Niña 東京']);
  const extreme = cardTextLines('長'.repeat(200), 19, 120, 2);
  assert.equal(extreme.length, 2);
  assert.ok(extreme[1].endsWith('…'));
  assert.ok(extreme.every(line => line.length <= 6));
});

test('ambos formatos verifican el encabezado y las dimensiones de salida PNG', async () => {
  const data = Buffer.alloc(24);
  data.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  data.write('IHDR', 12);
  for (const [format, { width, height }] of Object.entries(cardFormats)) {
    data.writeUInt32BE(width, 16);
    data.writeUInt32BE(height, 20);
    const base64 = data.toString('base64');
    assert.deepEqual(decodeBase64(base64), Uint8Array.from(data));
    assert.deepEqual(pngSize(base64), { width, height });
    assert.equal(await renderCardPng({ toDataURL(callback, size) {
      assert.deepEqual(size, { width, height });
      callback(base64);
    } }, format), base64);
  }
  await assert.rejects(renderCardPng({ toDataURL: callback => callback('not-valid') }, 'story'));
});
