const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const load = createLoader();
const { ListeningTracker } = load('src/features/listening/ListeningTracker.ts');
const model = load('src/features/listening/model.ts');
const song = { id: 'one', title: 'Una canción', artist: 'Artista', album: 'Álbum', duration: 180, parent: '', isDir: false };

function trackerFixture(duration = 180, startAt = new Date(2026, 8, 15, 12).getTime()) {
  const recorded = [];
  const tracker = new ListeningTracker((...event) => recorded.push(event));
  tracker.start({ ...song, duration }, startAt);
  tracker.setPlaying(true, startAt);
  return { tracker, recorded, at: seconds => startAt + seconds * 1000,
    total: () => recorded.reduce((sum, [, seconds]) => sum + seconds, 0),
    plays: () => recorded.reduce((sum, [, , plays]) => sum + plays, 0) };
}

test('cuenta segundos reales y una reproducción al superar el umbral', () => {
  const f = trackerFixture();
  for (let n = 1; n <= 65; n++) f.tracker.progress(n, f.at(n));
  f.tracker.flush();
  assert.equal(f.total(), 65);
  assert.equal(f.plays(), 1);
});

test('saltar a la mitad no suma el tramo saltado ni otra reproducción', () => {
  const f = trackerFixture();
  f.tracker.progress(1, f.at(1));
  f.tracker.progress(90, f.at(2));
  f.tracker.progress(91, f.at(3));
  f.tracker.progress(10, f.at(4));
  f.tracker.progress(11, f.at(5));
  f.tracker.flush();
  assert.equal(f.total(), 3);
  assert.equal(f.plays(), 0);
});

test('las pausas, cargas y huecos del proceso no inflan los minutos', () => {
  const f = trackerFixture();
  f.tracker.progress(1, f.at(1));
  f.tracker.setPlaying(false, f.at(1));
  f.tracker.progress(1, f.at(61));
  f.tracker.setPlaying(true, f.at(61));
  f.tracker.progress(2, f.at(62));
  f.tracker.progress(80, f.at(140));
  f.tracker.progress(81, f.at(141));
  f.tracker.flush();
  assert.equal(f.total(), 3);
});

test('canciones cortas cuentan al escuchar la mitad; saltos rápidos sólo suman tiempo', () => {
  const f = trackerFixture(20);
  for (let n = 1; n <= 10; n++) f.tracker.progress(n, f.at(n));
  assert.equal(f.plays(), 1);
  f.tracker.start({ ...song, id: 'two' }, f.at(10));
  f.tracker.progress(2, f.at(12));
  f.tracker.reset();
  assert.equal(f.total(), 12);
  assert.equal(f.plays(), 1);
});

test('repetir una canción desde el final inicia otra escucha', () => {
  const f = trackerFixture(10);
  for (let n = 1; n <= 10; n++) f.tracker.progress(n, f.at(n));
  f.tracker.progress(0, f.at(11));
  for (let n = 1; n <= 10; n++) f.tracker.progress(n, f.at(11 + n));
  f.tracker.flush();
  assert.equal(f.total(), 20);
  assert.equal(f.plays(), 2);
});

test('el cambio de año reparte la escucha entre los días correctos', () => {
  const f = trackerFixture(180, new Date(2026, 11, 31, 23, 59, 58).getTime());
  for (let n = 1; n <= 5; n++) f.tracker.progress(n, f.at(n));
  f.tracker.flush();
  const byDay = {};
  for (const [, seconds, , at] of f.recorded) byDay[model.localDay(at)] = (byDay[model.localDay(at)] || 0) + seconds;
  assert.equal(byDay['2026-12-31'], 2);
  assert.equal(byDay['2027-01-01'], 3);
});

test('descarta progresos repetidos, negativos, inválidos y relojes atrasados', () => {
  const f = trackerFixture();
  f.tracker.progress(1, f.at(1));
  f.tracker.progress(1, f.at(1));
  f.tracker.progress(NaN, f.at(2));
  f.tracker.progress(2, f.at(0));
  f.tracker.flush();
  assert.equal(f.total(), 1);
});

test('el resumen combina dispositivos y pendientes sin duplicar canciones o días', () => {
  const bucket = { id: 'a', day: '2026-09-15', trackKey: 'server:one', song, seconds: 80, plays: 2, firstAt: 100, lastAt: 200, syncedSeconds: 50, syncedPlays: 1 };
  const cloud = model.addListening(model.emptyYear(), bucket, 50, 1);
  const summary = model.summarizeYear(model.combinePending(cloud, [bucket]));
  assert.equal(summary.totalSeconds, 80);
  assert.equal(summary.totalPlays, 2);
  assert.equal(summary.uniqueSongs, 1);
  assert.equal(summary.activeDays, 1);
  assert.equal(summary.months[8], 80);
  assert.equal(summary.topSongs[0].song.title, song.title);
});

test('los días con escuchas breves suman minutos pero no crean favoritas', () => {
  const bucket = { id: 'a', day: '2026-09-15', trackKey: 'one', song, seconds: 8, plays: 0, firstAt: 100, lastAt: 200 };
  const summary = model.summarizeYear(model.addListening(model.emptyYear(), bucket));
  assert.equal(summary.totalSeconds, 8);
  assert.equal(summary.uniqueSongs, 0);
  assert.equal(summary.topSongs.length, 0);
});

test('el resumen se presenta en diciembre y conserva el año cerrado en enero', () => {
  assert.equal(model.recapAvailable(2026, new Date(2026, 10, 30)), false);
  assert.equal(model.recapAvailable(2026, new Date(2026, 11, 1)), true);
  assert.equal(model.featuredRecapYear(new Date(2027, 0, 15)), 2026);
  assert.equal(model.featuredRecapYear(new Date(2027, 1, 1)), 2027);
});

function storeFixture() {
  let user = { email: 'a@example.test' };
  const saved = new Map();
  const writes = [];
  const server = new Map();
  let rejectAfterUpload = false;
  let beforeUpload = null;
  const api = {
    upload: async (_token, buckets) => {
      if (beforeUpload) await beforeUpload();
      for (const bucket of buckets) {
        const old = server.get(bucket.id);
        server.set(bucket.id, { ...bucket, seconds: Math.max(bucket.seconds, old?.seconds || 0), plays: Math.max(bucket.plays, old?.plays || 0) });
      }
      if (rejectAfterUpload) throw new Error('Respuesta perdida');
      const years = {};
      for (const bucket of server.values()) {
        const year = bucket.day.slice(0, 4);
        years[year] = model.addListening(years[year] || model.emptyYear(), bucket);
      }
      return { accepted: buckets.map(bucket => server.get(bucket.id)), years };
    },
    year: async (_token, year) => {
      let stats = model.emptyYear();
      for (const bucket of server.values()) if (bucket.day.startsWith(`${year}-`)) stats = model.addListening(stats, bucket);
      return { stats, availableYears: [year] };
    },
  };
  const mockedLoad = createLoader({
    'react-native': { Platform: { isTV: false } },
    'expo-secure-store': {},
    '@react-native-async-storage/async-storage': { getItem: async key => key === 'auth_user' ? JSON.stringify(user) : null },
    'expo-crypto': { randomUUID: require('node:crypto').randomUUID },
    '../features/listening/storage': { readJournal: async scope => saved.has(scope) ? JSON.parse(saved.get(scope)) : null, writeJournal: async (scope, serialized) => { writes.push([scope, serialized]); saved.set(scope, serialized); } },
    '../api/listening': { listeningApi: api },
  });
  const store = mockedLoad('src/store/listeningStatsStore.ts').useListeningStatsStore;
  const at = new Date(2026, 8, 15, 12).getTime();
  return { store, saved, server, api, at, writes,
    record: (seconds = 10, plays = 0, metadata = song) => store.getState().recordListening(metadata, seconds, plays, at, 'server', store.getState().scope),
    user: email => { user = { email }; },
    reject: value => { rejectAfterUpload = value; },
    beforeUpload: callback => { beforeUpload = callback; },
  };
}

test('las escuchas pendientes sobreviven a reiniciar y se sincronizan una sola vez', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  f.record(10, 1);
  await f.store.getState().flush();
  await f.store.getState().load();
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 10);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 10);
  assert.equal(f.server.size, 1);
});

test('reintenta una respuesta perdida sin duplicar segundos ni reproducciones', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  f.record(10, 1);
  f.reject(true);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.ok(f.store.getState().syncError);
  f.reject(false);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  const stats = model.summarizeYear(f.store.getState().getYear(2026));
  assert.equal(stats.totalSeconds, 10);
  assert.equal(stats.totalPlays, 1);
});

test('un fallo en el segundo lote conserva todos los pendientes para reintentar', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  for (let index = 0; index < 101; index++) f.record(1, 1, { ...song, id: `batch-${index}` });
  let uploads = 0;
  f.beforeUpload(() => { if (++uploads === 2) throw new Error('Sin conexión'); });
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.equal(f.server.size, 100);
  assert.ok(f.store.getState().syncError);
  assert.ok(Object.values(f.store.getState().buckets).every(bucket => bucket.syncedSeconds === 0));
  assert.deepEqual(f.store.getState().cloudYears, {});
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 101);
  f.beforeUpload(null);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  const stats = model.summarizeYear(f.store.getState().getYear(2026));
  assert.equal(stats.totalSeconds, 101);
  assert.equal(stats.totalPlays, 101);
  assert.equal(f.server.size, 101);
});

test('escuchar durante un envío conserva lo nuevo pendiente sin sumarlo dos veces', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  f.record(10, 1);
  f.beforeUpload(() => { f.record(5); f.beforeUpload(null); });
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 15);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 15);
});

test('cambiar de cuenta no mezcla archivos ni acepta un envío con otra identidad', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  f.record(10, 1);
  f.user('b@example.test');
  await f.store.getState().load();
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 0);
  await f.store.getState().sync('token-a', 'a@example.test', 2026);
  assert.equal(f.server.size, 0);
  f.record(4);
  await f.store.getState().flush();
  assert.equal(JSON.parse(f.saved.get('a@example.test')).totalSecondsListened, 10);
  assert.equal(JSON.parse(f.saved.get('b@example.test')).totalSecondsListened, 4);
});

test('una respuesta de la cuenta anterior no reemplaza el resumen de la nueva', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  f.record(10, 1);
  let release;
  f.beforeUpload(() => new Promise(resolve => { release = resolve; }));
  const sending = f.store.getState().sync('token-a', 'a@example.test', 2026);
  await new Promise(resolve => setImmediate(resolve));
  f.user('b@example.test');
  await f.store.getState().load();
  release();
  await sending;
  assert.equal(f.store.getState().scope, 'b@example.test');
  assert.deepEqual(f.store.getState().cloudYears, {});
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 0);
});

test('el resumen anual no pierde canciones cuando supera el límite histórico de Inicio', async () => {
  const f = storeFixture();
  await f.store.getState().load();
  for (let index = 0; index < 510; index++) f.record(1, 1, { ...song, id: `song-${index}` });
  await f.store.getState().flush();
  assert.equal(f.store.getState().getTopSongs(1000).length, 500);
  const stats = model.summarizeYear(f.store.getState().getYear(2026));
  assert.equal(stats.uniqueSongs, 510);
  assert.equal(stats.totalSeconds, 510);
});


test('una hora sin pendientes no consulta ni reescribe; subir reutiliza los años devueltos', async () => {
  const f = storeFixture(); await f.store.getState().load();
  let reads = 0, uploads = 0;
  const read = f.api.year, upload = f.api.upload;
  f.api.year = (...args) => { reads++; return read(...args); };
  f.api.upload = (...args) => { uploads++; return upload(...args); };
  for (let minute = 0; minute < 60; minute++) {
    await f.store.getState().sync('token', 'a@example.test', 2026, false);
    await f.store.getState().flush();
  }
  assert.equal(reads, 0); assert.equal(uploads, 0); assert.equal(f.writes.length, 0);
  f.record(10, 1); await f.store.getState().flush();
  assert.equal(f.writes.length, 1);
  await f.store.getState().sync('token', 'a@example.test', 2026, false);
  assert.equal(uploads, 1); assert.equal(reads, 0);
  assert.deepEqual(f.store.getState().availableYears, [2026]);
  assert.equal(model.summarizeYear(f.store.getState().getYear(2026)).totalSeconds, 10);
  const count = f.writes.length;
  for (let minute = 0; minute < 60; minute++) await f.store.getState().flush();
  assert.equal(f.writes.length, count);
  await f.store.getState().sync('token', 'a@example.test', 2026);
  assert.equal(reads, 1, 'abrir/refrescar el resumen sí consulta');
});

test('se conserva el lote local de diez segundos', () => {
  const f = trackerFixture();
  for (let second = 1; second < 10; second++) f.tracker.progress(second, f.at(second));
  assert.equal(f.recorded.length, 0);
  f.tracker.progress(10, f.at(10));
  assert.equal(f.total(), 10);
  for (let second = 11; second <= 20; second++) f.tracker.progress(second, f.at(second));
  assert.equal(f.total(), 20);
});


test('un guardado fallido no queda deduplicado como si hubiera persistido', async () => {
  const f = storeFixture(); await f.store.getState().load();
  const save = f.saved.set.bind(f.saved); let fail = true;
  f.saved.set = (...args) => { if (fail) throw new Error('Disco lleno'); return save(...args); };
  f.record(10); await f.store.getState().flush();
  assert.ok(f.store.getState().storageError); assert.equal(f.saved.size, 0);
  fail = false; await f.store.getState().flush();
  assert.equal(f.store.getState().storageError, null);
  assert.equal(JSON.parse(f.saved.get('a@example.test')).totalSecondsListened, 10);
  assert.equal(f.writes.length, 2);
});
