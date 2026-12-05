const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { parseSyncedLyrics, activeLyricIndex, rankLyricsCandidate, lyricsFromSubsonic, lyricsFromLrclib, lyricsFromOvh,
  createLyricsDraft, nextUntimedLyric, stampNextLyric, lyricsFromWhisper } = createLoader()('src/services/lyrics.ts');
const song = { id: 'one', title: 'Canción', artist: 'Artista', album: 'Álbum', duration: 180 };
const record = { trackName: song.title, artistName: song.artist, albumName: song.album, duration: 180, syncedLyrics: '[00:02]Verso uno\n[00:04.250]Verso dos', plainLyrics: 'Verso uno\nVerso dos' };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
const isLrclib = url => new URL(url).hostname === 'lrclib.net';
const backupRecord = { lyrics: 'Verso de respaldo\nSegunda línea' };
const providerCacheKey = '@lyrics_cache:v2:' + JSON.stringify([
  'https://music.test', 'user', song.id, song.title, song.artist, song.album, song.duration,
]);
const expectedUserAgent = `SubsonicPlayer/${require('../app.json').expo.version} (+https://github.com/DavidGC026/subsonic-player)`;
function fixture(fetcher = async () => json(null, 404), server = async () => [], globals = {}, account = {}) {
  const storage = new Map();
  const calls = [];
  const load = createLoader({
    '@react-native-async-storage/async-storage': { getItem: async key => storage.get(key) || null, setItem: async (key, value) => storage.set(key, value) },
    '../api/subsonic': { subsonicApi: { getConfig: () => ({ url: 'https://music.test', username: 'user' }), getLyricsBySongId: server } },
    '../store/authStore': { useAuthStore: { getState: () => account } },
  }, { ...globals, fetch: async (...args) => { calls.push(args[0]); return fetcher(...args); } });
  return { service: load('src/services/LyricsService.ts').LyricsService, load, storage, calls };
}

test('LRC admite marcas múltiples, sin decimales, milisegundos, offset y silencios', () => {
  const lines = parseSyncedLyrics('[ar:Artista]\n[offset:+500]\n[00:10][00:20.125]Estribillo\n[00:01.5]Inicio\n[00:12.00]\n[00:61]Inválida');
  assert.deepEqual(lines, [{ time: 1, text: 'Inicio' }, { time: 9.5, text: 'Estribillo' }, { time: 11.5, text: '' }, { time: 19.625, text: 'Estribillo' }]);
  assert.equal(activeLyricIndex(lines, 0), -1);
  assert.equal(activeLyricIndex(lines, 9.5), 1);
  assert.equal(activeLyricIndex(lines, 1), 0); // retroceder también recalcula
});

test('el editor admite texto, marcas tomadas del reproductor y LRC con marcas múltiples', () => {
  const plain = 'Verso uno\n\nVerso dos';
  assert.equal(createLyricsDraft(plain, 'manual').format, 'plain');
  const partial = stampNextLyric(plain, 2.125);
  assert.equal(nextUntimedLyric(partial), 'Verso dos');
  assert.throws(() => createLyricsDraft(partial, 'manual'), /cada verso/);
  const draft = createLyricsDraft(stampNextLyric(partial, 63.01), 'manual');
  assert.equal(draft.format, 'lrc');
  assert.deepEqual(parseSyncedLyrics(draft.content), [{ time: 2.125, text: 'Verso uno' }, { time: 63.01, text: 'Verso dos' }]);
  assert.deepEqual(parseSyncedLyrics('[00:04][01:04]Repite [00:10]'), [
    { time: 4, text: 'Repite [00:10]' }, { time: 64, text: 'Repite [00:10]' },
  ]);
});

test('Whisper convierte segmentos completos en versos LRC con sus tiempos', () => {
  const evidence = { source: 'whisper', state: 'ready', observations: [
    { kind: 'segment', startSeconds: 7.2, text: ' Estribillo\n' },
    { kind: 'word', startSeconds: 3, text: 'Primer' },
    { kind: 'segment', startSeconds: 3, text: 'Primer verso' },
    { kind: 'segment', startSeconds: -1, text: 'Inválido' },
  ] };
  assert.equal(lyricsFromWhisper(evidence), '[00:03.000]Primer verso\n[00:07.200]Estribillo');
  assert.equal(lyricsFromWhisper({ ...evidence, state: 'partial' }), '');
});

test('la búsqueda exige título y artista, respeta la grabación y admite acentos/créditos', () => {
  assert.ok(rankLyricsCandidate(record, 'Cancion (Remastered Version)', 'Artista • Invitado', 'Album', 180) > 0);
  for (const change of [{ artistName: 'Artista distinto' }, { artistName: '' }, { trackName: 'Otra canción' }, { duration: 230 }, { trackName: 'Canción (Live)' }]) {
    assert.equal(rankLyricsCandidate({ ...record, ...change }, song.title, song.artist, song.album, 180), -1);
  }
});

test('OpenSubsonic usa milisegundos y offset positivo adelanta las líneas', () => {
  const result = lyricsFromSubsonic([{ synced: false, line: [{ value: 'Texto' }] }, { synced: true, offset: 500, line: [{ start: 2000, value: 'Verso' }] }]);
  assert.deepEqual(result.syncedLyrics, [{ time: 1.5, text: 'Verso' }]);
});

test('una duración distinta permite texto pero evita tiempos desfasados', () => {
  const result = lyricsFromLrclib({ ...record, duration: 190 }, 180);
  assert.equal(result.format, 'plain');
  assert.equal(result.syncedLyrics, null);
  assert.equal(result.plainLyrics, record.plainLyrics);
});

test('el respaldo conserva texto y saltos de línea sin inventar marcas de tiempo', () => {
  const result = lyricsFromOvh({ lyrics: '  Verso uno\r\nVerso dos  ' });
  assert.equal(result.provider, 'lyrics.ovh');
  assert.equal(result.format, 'plain');
  assert.equal(result.syncedLyrics, null);
  assert.equal(result.plainLyrics, 'Verso uno\nVerso dos');
  for (const invalid of [null, {}, { error: 'No lyrics found' }, { lyrics: 42 }, { lyrics: ' \n ' }]) {
    assert.equal(lyricsFromOvh(invalid), null);
  }
});

test('las letras del servidor evitan consultar LRCLIB', async () => {
  const { service, calls } = fixture(undefined, async () => [{ synced: true, line: [{ start: 2000, value: 'Verso local' }] }]);
  const result = await service.fetchLyricsForSong(song);
  assert.equal(result.provider, 'Navidrome / Subsonic');
  assert.equal(calls.length, 0);
  assert.equal(await service.hasCachedLyrics(song), true);
});

test('la letra propia viaja por la cuenta, precede a los proveedores y queda disponible sin red', async () => {
  const rows = new Map();
  const cloud = async (url, init) => {
    const key = init.headers.Authorization + new URL(url).pathname;
    if (init.method === 'PUT') {
      const { expectedRevision, ...draft } = JSON.parse(init.body);
      const previous = rows.get(key);
      if (expectedRevision !== (previous?.revision ?? 0)) return json({ revision: previous.revision }, 409);
      rows.set(key, { ...draft, revision: expectedRevision + 1 });
    }
    return json({ lyrics: rows.get(key) ?? null });
  };
  const account = { user: { id: 'a' }, token: 'session-a' };
  const mobile = fixture(cloud, undefined, {}, account);
  const television = fixture(cloud, async () => { assert.fail('Playlist-cloud debe ganar a los proveedores'); }, {}, account);
  const draft = createLyricsDraft('[00:03.200]Verso de prueba', 'whisper');
  assert.equal((await mobile.service.saveLyrics(song, draft, 0, true)).savedLyric.revision, 1);
  assert.equal((await television.service.fetchLyricsForSong(song)).provider, 'Whisper');
  assert.equal((await television.service.fetchLyricsForSong(song, { allowNetwork: false })).syncedLyrics[0].time, 3.2);
  const changed = createLyricsDraft('Letra corregida', 'manual');
  await mobile.service.saveLyrics(song, changed, 1, true);
  assert.equal((await television.service.fetchSavedLyrics(song)).plainLyrics, changed.content);
  await assert.rejects(television.service.saveLyrics(song, draft, 1, true), { revision: 2 });
  await assert.rejects(television.service.saveLyrics(song, draft, 2, false), /Conéctate/);
  assert.equal((await television.service.getCachedLyrics(song)).savedLyric.revision, 2);
  account.user = { id: 'b' };
  account.token = 'session-b';
  assert.equal(await television.service.getCachedLyrics(song), null);
  assert.equal(await television.service.fetchSavedLyrics(song), null);
});

test('una letra de un archivo local se guarda offline y sobrevive al cambio de ID del escáner', async () => {
  const { service, calls } = fixture();
  const local = { ...song, id: 'local-72', path: 'file:///music/shared.mp3' };
  const draft = createLyricsDraft('Verso local', 'manual');
  assert.equal((await service.saveLyrics(local, draft, 0, false)).plainLyrics, draft.content);
  assert.equal((await service.getCachedLyrics({ ...local, id: 'local-19' })).plainLyrics, draft.content);
  assert.equal(await service.getCachedLyrics({ ...local, path: 'file:///music/other.mp3' }), null);
  assert.deepEqual(calls, []);
});

test('identifica la app para obtener letra sincronizada cuando LRCLIB rechaza el cliente genérico de Android', async () => {
  const { service, calls } = fixture(async (url, { headers }) => {
    if (!isLrclib(url)) return json(backupRecord);
    const userAgent = headers['User-Agent'] || 'okhttp/4.9.2';
    return userAgent === expectedUserAgent ? json(record) : json({}, 520, { 'Retry-After': '60' });
  });
  const result = await service.fetchLyricsForSong(song);
  assert.equal(result.provider, 'LRCLIB');
  assert.equal(result.format, 'synced');
  assert.equal(calls.length, 1);
  assert.equal((await service.getCachedLyrics(song)).format, 'synced');
});

test('mantiene la identificación al buscar por metadatos, palabras y en el respaldo', async () => {
  const identities = [];
  const { service, calls } = fixture(async (url, { headers }) => {
    identities.push(headers['User-Agent']);
    return isLrclib(url) ? json(null, 404) : json(backupRecord);
  });
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal(calls.length, 4);
  assert.deepEqual(identities, Array(4).fill(expectedUserAgent));
});

test('revalida el respaldo plano de versiones anteriores para recuperar sincronización al actualizar la app', async () => {
  const { service, calls, storage } = fixture(async () => json(record));
  storage.set(providerCacheKey, JSON.stringify({ syncedLyrics: null, plainLyrics: backupRecord.lyrics, provider: 'lyrics.ovh', cachedAt: Date.now() }));
  const offline = await service.fetchLyricsForSong(song, { allowNetwork: false });
  assert.equal(offline.plainLyrics, backupRecord.lyrics);
  assert.equal(calls.length, 0);
  const result = await service.fetchLyricsForSong(song);
  assert.equal(result.provider, 'LRCLIB');
  assert.equal(result.format, 'synced');
  assert.equal(calls.length, 1);
  assert.equal((await service.getCachedLyrics(song)).format, 'synced');
});

test('un respaldo reciente obtenido con el cliente identificado mantiene su caché', async () => {
  const { service, calls } = fixture(async url => isLrclib(url) ? json({}, 503) : json(backupRecord));
  const first = await service.fetchLyricsForSong(song);
  const cached = await service.fetchLyricsForSong(song);
  assert.equal(first.provider, 'lyrics.ovh');
  assert.equal(cached.source, 'cache');
  assert.equal(cached.plainLyrics, first.plainLyrics);
  assert.equal(calls.length, 2);
});

test('404 exacto busca por el artista principal y guarda la letra', async () => {
  const { service, calls } = fixture(async url => url.includes('/get?') ? json(null, 404) : json([record]));
  const result = await service.fetchLyricsForSong({ ...song, artist: 'Artista • Invitado' });
  assert.equal(result.format, 'synced');
  assert.equal(new URL(calls[1]).searchParams.get('artist_name'), 'Artista');
  assert.equal(calls.length, 2);
});

test('una coincidencia plana puede mejorarse a sincronizada', async () => {
  const { service } = fixture(async url => json(url.includes('/get?') ? { ...record, syncedLyrics: null } : [record]));
  assert.equal((await service.fetchLyricsForSong(song)).format, 'synced');
});

test('una letra válida de LRCLIB se conserva si falla la búsqueda de una sincronizada', async () => {
  const { service, calls } = fixture(async url => url.includes('/get?') ? json({ ...record, syncedLyrics: null }) : json({}, 520));
  const result = await service.fetchLyricsForSong(song);
  assert.equal(result.provider, 'LRCLIB');
  assert.equal(result.format, 'plain');
  assert.equal(result.plainLyrics, record.plainLyrics);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(isLrclib));
});

test('sin conexión usa caché incluso al solicitar refresco y no consulta proveedores', async () => {
  const { service, calls } = fixture();
  await service.cacheLyrics(song, { syncedLyrics: [{ time: 0, text: 'Guardada' }], plainLyrics: null, provider: 'LRCLIB' });
  const result = await service.fetchLyricsForSong(song, { allowNetwork: false, preferCache: false, forceRefresh: true });
  assert.equal(result.source, 'cache');
  assert.equal(result.format, 'synced'); // una sola línea a cero sigue siendo sincronizada
  assert.equal(calls.length, 0);
});

test('un error de red se informa como error y nunca como letra inexistente', async () => {
  const { service } = fixture(async () => { throw new TypeError('Network request failed'); });
  await assert.rejects(service.fetchLyricsForSong(song), /conectar con LRCLIB/);
});

test('actualizar con error conserva la letra anterior y muestra un aviso', async () => {
  const { service } = fixture(async () => json({}, 503));
  await service.cacheLyrics(song, { syncedLyrics: null, plainLyrics: 'Guardada', provider: 'LRCLIB' });
  const result = await service.forceRefreshLyricsForSong(song);
  assert.equal(result.plainLyrics, 'Guardada');
  assert.match(result.warning, /conserva/);
});

test('Retry-After de LRCLIB no bloquea el respaldo en la canción actual ni en la siguiente', async () => {
  const { service, calls } = fixture(async url => isLrclib(url) ? json({}, 429, { 'Retry-After': '120' }) : json(backupRecord));
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal((await service.fetchLyricsForSong({ ...song, id: 'two' })).provider, 'lyrics.ovh');
  assert.equal(calls.filter(isLrclib).length, 1);
  assert.equal(calls.filter(url => !isLrclib(url)).length, 2);
});

test('11 Besos cambia al servidor de respaldo tras el primer 520 y guarda la letra', async () => {
  const morat = { ...song, title: '11 Besos', artist: 'Morat', album: 'Balas Perdidas', duration: 118.78 };
  const { service, calls } = fixture(async url => isLrclib(url) ? json({}, 520) : json(backupRecord));
  const result = await service.fetchLyricsForSong(morat);
  assert.equal(result.provider, 'lyrics.ovh');
  assert.equal(result.format, 'plain');
  assert.equal(result.syncedLyrics, null);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'https://api.lyrics.ovh/v1/Morat/11%20Besos');
  assert.equal(new URL(calls[0]).searchParams.get('duration'), '119');
  const offline = await service.fetchLyricsForSong(morat, { allowNetwork: false, forceRefresh: true });
  assert.equal(offline.provider, 'lyrics.ovh');
  assert.equal(offline.source, 'cache');
  assert.equal(offline.plainLyrics, result.plainLyrics);
  assert.equal(calls.length, 2);
});

test('si falla una búsqueda se cambia de proveedor sin insistir en otras rutas de LRCLIB', async () => {
  const { service, calls } = fixture(async url => {
    if (!isLrclib(url)) return json(backupRecord);
    return url.includes('/get?') ? json(null, 404) : json({}, 520);
  });
  const result = await service.fetchLyricsForSong(song);
  assert.equal(result.provider, 'lyrics.ovh');
  assert.equal(calls.length, 3);
  assert.equal(calls.some(url => new URL(url).searchParams.has('q')), false);
});

test('cuando LRCLIB responde sin coincidencias se mantiene la búsqueda por palabras', async () => {
  const { service, calls } = fixture(async url => json(new URL(url).searchParams.has('q') ? [record] : []));
  assert.equal((await service.fetchLyricsForSong(song)).format, 'synced');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(isLrclib));
});

test('un corte de conexión permite consultar el proveedor independiente', async () => {
  const { service, calls } = fixture(async url => {
    if (isLrclib(url)) throw new TypeError('Network request failed');
    return json(backupRecord);
  });
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal(calls.length, 2);
});

test('si ambos servidores fallan se informa el error sin bucles ni caché vacía', async () => {
  const { service, calls, storage } = fixture(async () => json({}, 520));
  await assert.rejects(service.fetchLyricsForSong(song), error => /LRCLIB.*HTTP 520/.test(error.message) && /lyrics.ovh.*HTTP 520/.test(error.message));
  await assert.rejects(service.fetchLyricsForSong({ ...song, id: 'two' }), /pausa/);
  assert.equal(calls.length, 2);
  assert.equal(storage.size, 0);
});

test('503 respeta la fecha Retry-After, usa el respaldo y vuelve a LRCLIB al recuperarse', async () => {
  let now = Date.now();
  let primaryAttempts = 0;
  const { service, calls } = fixture(async url => {
    if (!isLrclib(url)) return json(backupRecord);
    return ++primaryAttempts === 1 ? json({}, 503, { 'Retry-After': new Date(now + 120_000).toUTCString() }) : json(record);
  }, undefined, { Date: class extends Date { static now() { return now; } } });
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal((await service.fetchLyricsForSong({ ...song, id: 'two' })).provider, 'lyrics.ovh');
  assert.equal(primaryAttempts, 1);
  now += 121_000;
  assert.equal((await service.forceRefreshLyricsForSong(song)).provider, 'LRCLIB');
  assert.equal(primaryAttempts, 2);
  assert.equal(calls.length, 4);
  assert.equal((await service.getCachedLyrics(song)).format, 'synced');
});

test('un 403 de LRCLIB tampoco impide obtener la letra del respaldo', async () => {
  const { service, calls } = fixture(async url => isLrclib(url) ? json({}, 403) : json(backupRecord));
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal(calls.filter(isLrclib).length, 1);
});

test('el tiempo límite aborta LRCLIB y permite terminar con el respaldo', async () => {
  let aborted = false;
  const { service } = fixture(async (url, { signal }) => {
    if (!isLrclib(url)) return json(backupRecord);
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new Error('Aborted')); }, { once: true }));
  }, undefined, { setTimeout: (callback, delay) => setTimeout(callback, delay === 6_000 ? 1 : delay) });
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
  assert.equal(aborted, true);
});

test('la pausa del respaldo no bloquea una respuesta posterior de LRCLIB', async () => {
  let now = Date.now();
  let recovered = false;
  const { service, calls } = fixture(async url => {
    if (!isLrclib(url)) return json({}, 429, { 'Retry-After': '120' });
    return recovered ? json(record) : json(null, 404);
  }, undefined, { Date: class extends Date { static now() { return now; } } });
  await assert.rejects(service.fetchLyricsForSong(song), /lyrics.ovh está ocupado/);
  recovered = true;
  now += 1000;
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'LRCLIB');
  assert.equal(calls.filter(url => !isLrclib(url)).length, 1);
});

test('una página HTML de error con HTTP 200 no impide probar el respaldo', async () => {
  const { service } = fixture(async url => isLrclib(url) ? new Response('<html>Error</html>') : json(backupRecord));
  assert.equal((await service.fetchLyricsForSong(song)).provider, 'lyrics.ovh');
});

test('el respaldo se busca también cuando LRCLIB no tiene la canción y codifica los metadatos', async () => {
  const { service, calls } = fixture(async url => isLrclib(url) ? json(null, 404) : json(backupRecord));
  const result = await service.fetchLyricsForSong({ ...song, title: 'Canción / #2 (Remastered)', artist: 'Artista • Invitado' });
  assert.equal(result.provider, 'lyrics.ovh');
  assert.equal(calls.at(-1), 'https://api.lyrics.ovh/v1/Artista/Canci%C3%B3n%20%2F%20%232');
  assert.equal(calls.length, 4);
});

test('sin resultados en ambos proveedores no se guarda una letra vacía', async () => {
  const { service, calls, storage } = fixture();
  assert.equal(await service.fetchLyricsForSong(song), null);
  assert.equal(calls.length, 4);
  assert.equal(storage.size, 0);
});

test('el respaldo plano nunca reemplaza una copia sincronizada guardada', async () => {
  const { service, storage } = fixture(async url => isLrclib(url) ? json({}, 520) : json(backupRecord));
  await service.cacheLyrics(song, { syncedLyrics: [{ time: 2, text: 'Sincronizada guardada' }], plainLyrics: null, provider: 'LRCLIB' });
  const before = [...storage.values()];
  const result = await service.forceRefreshLyricsForSong(song);
  assert.equal(result.source, 'cache');
  assert.equal(result.provider, 'LRCLIB');
  assert.equal(result.format, 'synced');
  assert.match(result.warning, /conserva.*sincronizada/);
  assert.deepEqual([...storage.values()], before);
});

test('pantalla y widget comparten también la consulta al respaldo', async () => {
  const { service, calls } = fixture(async url => isLrclib(url) ? json({}, 520) : json(backupRecord));
  const results = await Promise.all([service.fetchLyricsForSong(song), service.fetchLyricsForSong(song)]);
  assert.equal(calls.length, 2);
  assert.equal(results[0].provider, 'lyrics.ovh');
  assert.deepEqual(results[0], results[1]);
});

test('caché corrupta o vacía no bloquea búsquedas futuras', async () => {
  const { service, storage } = fixture(async () => json(record));
  storage.set(providerCacheKey, JSON.stringify({ syncedLyrics: [{ time: 'bad', text: 'Wrong' }] }));
  assert.equal(await service.getCachedLyrics(song), null);
  assert.equal((await service.fetchLyricsForSong(song)).format, 'synced');
});

test('consultas simultáneas de pantalla y widget comparten la descarga', async () => {
  const { service, calls } = fixture(async () => json(record));
  const results = await Promise.all([service.fetchLyricsForSong(song), service.fetchLyricsForSong(song)]);
  assert.equal(calls.length, 1);
  assert.deepEqual(results[0], results[1]);
});

test('una respuesta tardía no pisa las letras de la siguiente canción', async () => {
  let finishFirst;
  const { load } = fixture(undefined, id => id === 'one' ? new Promise(resolve => { finishFirst = resolve; }) : Promise.resolve([{ synced: false, line: [{ value: 'Segunda canción' }] }]));
  const store = load('src/store/lyricsStore.ts').useLyricsStore;
  const first = store.getState().loadSong(song, true);
  while (!finishFirst) await new Promise(resolve => setImmediate(resolve));
  await store.getState().loadSong({ ...song, id: 'two', title: 'Segunda' }, true);
  finishFirst([{ synced: false, line: [{ value: 'Primera canción' }] }]);
  await first;
  assert.equal(store.getState().response.plainLyrics, 'Segunda canción');
  await store.getState().loadSong(null, true);
  assert.equal(store.getState().response, null);
});

test('el widget cambia de verso al buscar, refleja silencios y diferencia letra plana', () => {
  const calls = [];
  const { lyricsForWidget, syncWidgetLyrics } = createLoader({ './WidgetPlayback': { hasLyricWidgetConsumer: () => true }, 'react-native': { Platform: { OS: 'android' }, NativeModules: { WidgetModule: { updateLyrics: (...args) => calls.push(args) } } } })('src/services/WidgetLyrics.ts');
  const response = { syncedLyrics: [{ time: 2, text: 'Uno' }, { time: 5, text: '' }, { time: 7, text: 'Dos' }], plainLyrics: null, provider: 'LRCLIB' };
  assert.equal(lyricsForWidget(response, 0).next, 'Uno');
  assert.equal(lyricsForWidget(response, 5000).current, '♪');
  assert.equal(lyricsForWidget(response, 7500).current, 'Dos');
  assert.equal(lyricsForWidget(response, 2500).current, 'Uno');
  syncWidgetLyrics(response, 2000, false, null);
  syncWidgetLyrics(response, 3000, false, null);
  assert.equal(calls.length, 1);
  assert.match(lyricsForWidget({ plainLyrics: 'Uno\nDos' }, 99999).status, /Sin sincronización/);
  assert.equal(lyricsForWidget({ instrumental: true }, 0).current, 'Pista instrumental');
});


test('sin widget de letras no publica; al añadirlo o despertar recupera el verso actual', () => {
  let consumer = false; const calls = [];
  const { syncWidgetLyrics, resetWidgetLyrics } = createLoader({
    './WidgetPlayback': { hasLyricWidgetConsumer: () => consumer },
    'react-native': { Platform: { OS: 'android' }, NativeModules: { WidgetModule: { updateLyrics: (...args) => calls.push(args) } } },
  })('src/services/WidgetLyrics.ts');
  const response = { syncedLyrics: [{ time: 0, text: 'Uno' }, { time: 1800, text: 'Dos' }] };
  for (let second = 0; second < 3600; second++) syncWidgetLyrics(response, second * 1000, false, null);
  assert.equal(calls.length, 0);
  consumer = true; syncWidgetLyrics(response, 3_000_000, false, null);
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 'Dos');
  resetWidgetLyrics(); syncWidgetLyrics(response, 3_000_000, false, null);
  assert.equal(calls.length, 2);
});
