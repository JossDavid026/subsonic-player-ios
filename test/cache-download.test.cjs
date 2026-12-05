const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeStorage, loadCacheManager, settle, audioBody, textBody } = require('./fake-storage.cjs');
const { createLoader } = require('./helpers/load-typescript.cjs');

const MB = 1024 * 1024;
const song = (id, extra = {}) => ({ id, title: `Canción ${id}`, suffix: 'mp3', ...extra });
const url = (id) => `https://music.test/rest/stream?id=${id}`;
const INDEX_KEY = '@music_cache_index_v2';
const LAYOUT_KEY = '@music_cache_layout';

async function startOne(fake, CacheManager, id, options) {
  const promise = CacheManager.downloadSong(song(id), url(id), options);
  await settle(1);
  const transfer = fake.pending().find((candidate) => candidate.url === url(id));
  return { promise, transfer };
}

// ---- Integridad ----

test('un temporal de un proceso anterior se borra al arrancar y nunca se sirve', async () => {
  const fake = createFakeStorage();
  fake.dirs.add('file:///private/music_cache');
  fake.dirs.add('file:///private/music_cache/.tmp');
  fake.putFile('file:///private/music_cache/.tmp/a.mp3.abc.part', 5 * MB);
  fake.store.set(LAYOUT_KEY, '3');

  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  assert.equal(CacheManager.getLocalUri('a', 'mp3'), null);
  assert.equal(fake.files.size, 0);
});

test('una descarga cortada por el Content-Length se rechaza y se reintenta', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const { promise, transfer } = await startOne(fake, CacheManager, 'a');

  transfer.finish({ headers: { 'content-length': String(4 * MB) }, body: audioBody(MB) });
  await settle();
  assert.equal(CacheManager.getLocalUri('a', 'mp3'), null, 'lo incompleto no se publica');

  const retry = fake.pending()[0];
  assert.ok(retry, 'hay un segundo intento');
  retry.finish({ headers: { 'content-length': String(4 * MB) }, body: audioBody(4 * MB) });
  assert.equal(await promise, 4 * MB);
  assert.equal(CacheManager.getFileSize('a', 'mp3'), 4 * MB);
});

test('tres cortes de red seguidos terminan en fallo, sin archivo y con motivo', async () => {
  const fake = createFakeStorage({ onTransfer: (transfer) => setTimeout(() => transfer.fail(), 1) });
  const { CacheManager } = loadCacheManager(fake);

  assert.equal(await CacheManager.downloadSong(song('a'), url('a')), 0);
  assert.equal(fake.transfers.length, 3);
  assert.equal(fake.files.size, 0);
  assert.match(CacheManager.getLastDownloadError('a'), /conexión/);
});

test('un error de Subsonic con HTTP 200 no se guarda como canción ni se reintenta', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const { promise, transfer } = await startOne(fake, CacheManager, 'a');

  // Más de 64 KiB: el umbral antiguo lo habría dado por bueno.
  const xml = textBody('<?xml version="1.0"?><subsonic-response status="failed">' + 'x'.repeat(80 * 1024));
  transfer.finish({ headers: { 'Content-Type': 'text/xml; charset=utf-8' }, body: xml });

  assert.equal(await promise, 0);
  assert.equal(fake.transfers.length, 1, 'una respuesta de error no cambia por reintentar');
  assert.equal(fake.files.size, 0);
});

test('una página HTML servida como audio/mpeg se rechaza por su contenido', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const { promise, transfer } = await startOne(fake, CacheManager, 'a');

  transfer.finish({ headers: { 'Content-Type': 'audio/mpeg' }, body: textBody('\n<!DOCTYPE html><html>' + 'x'.repeat(100 * 1024)) });
  assert.equal(await promise, 0);
  assert.equal(CacheManager.getLocalUri('a', 'mp3'), null);
});

test('un audio corto y válido se acepta aunque pese menos de 64 KiB', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const { promise, transfer } = await startOne(fake, CacheManager, 'a');

  transfer.finish({ headers: { 'Content-Length': '20000' }, body: audioBody(20000) });
  assert.equal(await promise, 20000);
  assert.equal(CacheManager.getLocalUri('a', 'mp3'), 'file:///private/music_cache/a.mp3');
});

test('respuestas 404 y 503: la primera no se reintenta, la segunda sí', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);

  const missing = await startOne(fake, CacheManager, 'a');
  missing.transfer.finish({ status: 404, body: textBody('not found') });
  assert.equal(await missing.promise, 0);
  assert.equal(fake.transfers.length, 1);

  const busy = await startOne(fake, CacheManager, 'b');
  busy.transfer.finish({ status: 503, body: textBody('busy') });
  await settle();
  fake.pending()[0].finish({ body: audioBody(MB) });
  assert.equal(await busy.promise, MB);
});

test('si no se puede mover a su sitio, no queda ni archivo ni temporal', async () => {
  const fake = createFakeStorage({ failMove: true, onTransfer: (transfer) => setTimeout(() => transfer.finish(), 1) });
  const { CacheManager } = loadCacheManager(fake);

  assert.equal(await CacheManager.downloadSong(song('a'), url('a')), 0);
  assert.equal(fake.files.size, 0);
});

// ---- Cancelación ----

test('la capa legacy libera la transferencia aunque el callback nativo no llegue', async () => {
  const fake = createFakeStorage({ cancelImmediately: false });
  const deadlines = new Map();
  const { startTransfer } = createLoader(fake.mocks, {
    setTimeout(fn, ms) {
      const timer = Symbol();
      deadlines.set(timer, { fn, ms });
      return timer;
    },
    clearTimeout(timer) { deadlines.delete(timer); },
  })('src/services/audioDownload.ts');

  const stalled = startTransfer(url('stalled'), 'file:///private/stalled.part');
  const [firstDeadline] = deadlines.keys();
  fake.transfers[0].progress(MB);
  assert.equal(deadlines.has(firstDeadline), false, 'recibir bytes renueva el plazo');
  const [stallDeadline] = deadlines.values();
  stallDeadline.fn();
  await assert.rejects(stalled.outcome, /dejó de informar progreso/);
  assert.equal(fake.transfers[0].cancelled, true);
  assert.equal(deadlines.size, 0);

  const cancelled = startTransfer(url('cancelled'), 'file:///private/cancelled.part');
  cancelled.cancel();
  const [cancelDeadline] = deadlines.values();
  assert.ok(cancelDeadline.ms < stallDeadline.ms, 'cancelar espera menos que un corte de red');
  cancelDeadline.fn();
  assert.deepEqual(await cancelled.outcome, { kind: 'cancelled' });
  assert.equal(deadlines.size, 0);

  fake.transfers.forEach(transfer => transfer.finish());
  await settle(1);
  assert.equal(fake.files.size, 0, 'los callbacks tardíos solo dejan temporales desechables');
});

test('cancelar mantiene el trabajo registrado hasta que la transferencia se corta de verdad', async () => {
  const fake = createFakeStorage({ cancelImmediately: false });
  const { CacheManager } = loadCacheManager(fake);
  const first = await startOne(fake, CacheManager, 'a', { priority: 'auto' });
  first.transfer.progress(128 * 1024, 4 * MB);

  CacheManager.cancelDownload('a');
  assert.equal(first.transfer.cancelled, true, 'la orden llega a la capa nativa');
  assert.equal(CacheManager.getLocalUri('a', 'mp3'), null, 'el parcial no se vuelve reproducible');

  // Otra petición mientras la anterior aún no soltó el archivo: no arranca en paralelo.
  const second = CacheManager.downloadSong(song('a'), url('a'));
  await settle(1);
  assert.equal(fake.transfers.length, 1);

  first.transfer.confirmCancel();
  assert.equal(await first.promise, 0);
  await settle();
  assert.equal(fake.transfers.length, 2, 'la nueva empieza cuando la vieja terminó');
  fake.pending()[0].finish({ body: audioBody(2 * MB) });
  assert.equal(await second, 2 * MB);
  assert.deepEqual([...fake.files.keys()], ['file:///private/music_cache/a.mp3']);
});

test('saltar de pista no cancela una descarga que pidió el usuario', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);

  // Empieza como precarga y el usuario pide descargarla: pasa a ser suya.
  const auto = CacheManager.downloadSong(song('a'), url('a'), { priority: 'auto' });
  const explicit = CacheManager.downloadSong(song('a'), url('a'));
  assert.equal(auto, explicit, 'comparten el mismo trabajo');
  await settle(1);

  CacheManager.cancelDownload('a');
  assert.equal(fake.pending().length, 1, 'sigue descargando');
  fake.pending()[0].finish({ body: audioBody(MB) });
  assert.equal(await explicit, MB);

  // Con `force` (quitar la descarga) sí se cancela.
  const again = await startOne(fake, CacheManager, 'b');
  CacheManager.cancelDownload('b', { force: true });
  assert.equal(await again.promise, 0);
});

test('una canción ya guardada no deja una promesa resuelta para siempre', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const first = await startOne(fake, CacheManager, 'a');
  first.transfer.finish({ body: audioBody(MB) });
  await first.promise;

  assert.equal(await CacheManager.downloadSong(song('a'), url('a')), MB, 'ya está: no descarga');
  assert.equal(fake.transfers.length, 1);

  await CacheManager.removeSong('a');
  assert.equal(await CacheManager.isCached('a'), false);
  const again = await startOne(fake, CacheManager, 'a');
  assert.ok(again.transfer, 'tras borrarla se vuelve a descargar');
  again.transfer.finish({ body: audioBody(MB) });
  assert.equal(await again.promise, MB);
});

// ---- Cola ----

test('25 precargas a la vez: dos transferencias, seis en espera y el resto se descarta', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);

  const results = [];
  for (let i = 0; i < 25; i++) results.push(CacheManager.downloadSong(song(`s${i}`), url(`s${i}`), { priority: 'auto' }));
  await settle(2);

  assert.equal(fake.pending().length, 2, 'solo dos transferencias simultáneas');
  const discarded = await Promise.all(results.slice(8));
  assert.deepEqual(discarded, new Array(17).fill(0));

  // Una descarga del usuario no espera a la precarga: usa el tercer hueco.
  const explicit = CacheManager.downloadSong(song('mine'), url('mine'));
  await settle(1);
  assert.equal(fake.pending().length, 3);
  assert.ok(fake.pending().some((transfer) => transfer.url === url('mine')));

  // Al terminar una, entra la siguiente en orden de llegada.
  fake.pending().find((transfer) => transfer.url === url('s0')).finish({ body: audioBody(MB) });
  await results[0];
  await settle(1);
  assert.ok(fake.pending().some((transfer) => transfer.url === url('s2')));

  // Cambiar de lista vacía la espera, salvo lo que se quiera conservar.
  CacheManager.cancelQueuedAutoDownloads(['s3']);
  assert.deepEqual(await Promise.all(results.slice(4, 8)), [0, 0, 0, 0]);
  fake.pending().forEach((transfer) => transfer.finish({ body: audioBody(MB) }));
  await explicit;
  await settle(2);
  assert.ok(fake.pending().some((transfer) => transfer.url === url('s3')), 's3 sigue en la cola');
  fake.pending().find((transfer) => transfer.url === url('s3')).finish();
  await results[3];
});

test('el progreso por bytes llega a quien escucha', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const seen = [];
  const stop = CacheManager.addDownloadProgressListener((id, written, expected) => seen.push([id, written, expected]));

  const { promise, transfer } = await startOne(fake, CacheManager, 'a');
  transfer.progress(MB, 4 * MB);
  transfer.progress(3 * MB, 4 * MB);
  stop();
  transfer.progress(4 * MB, 4 * MB);
  transfer.finish({ body: audioBody(4 * MB) });
  await promise;

  assert.deepEqual(seen, [['a', MB, 4 * MB], ['a', 3 * MB, 4 * MB]]);
});

// ---- Índice ----

test('dos descargas que terminan a la vez quedan las dos en el índice', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  const a = await startOne(fake, CacheManager, 'a');
  const b = await startOne(fake, CacheManager, 'b');

  a.transfer.finish({ body: audioBody(MB) });
  b.transfer.finish({ body: audioBody(2 * MB) });
  await Promise.all([a.promise, b.promise]);
  await settle();

  const saved = JSON.parse(fake.store.get(INDEX_KEY));
  assert.deepEqual(saved.map((entry) => [entry.songId, entry.fileSize]).sort(), [['a', MB], ['b', 2 * MB]]);
});

test('si el índice no se puede guardar, el archivo sigue siendo válido y se adopta al reiniciar', async () => {
  const fake = createFakeStorage();
  const first = loadCacheManager(fake);
  await first.CacheManager.init();
  fake.storage.failWrites = true;

  const { promise, transfer } = await startOne(fake, first.CacheManager, 'a');
  transfer.finish({ body: audioBody(MB) });
  assert.equal(await promise, MB, 'el archivo está completo y en su sitio');
  assert.equal(fake.store.has(INDEX_KEY), false);

  // Nuevo proceso, con el almacenamiento otra vez sano.
  fake.storage.failWrites = false;
  const second = loadCacheManager(fake);
  await second.CacheManager.init();
  assert.equal(second.CacheManager.getLocalUri('a', 'mp3'), 'file:///private/music_cache/a.mp3');
  assert.equal(await second.CacheManager.getTotalSize(), MB);
});

test('una entrada del índice sin archivo se limpia al arrancar', async () => {
  const fake = createFakeStorage();
  fake.store.set(LAYOUT_KEY, '3');
  fake.store.set(INDEX_KEY, JSON.stringify([{ songId: 'gone', extension: 'mp3', fileSize: MB, lastAccessed: 1 }]));
  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  assert.equal(await CacheManager.getCachedCount(), 0);
  assert.equal(await CacheManager.isCached('gone'), false);
});

// ---- Verificación única del contenido heredado ----

function legacyFixture() {
  const fake = createFakeStorage();
  fake.dirs.add('file:///private/music_cache');
  fake.putFile(fake.cacheUri('ok.mp3'), 5 * MB); // tamaño igual al del índice
  fake.putFile(fake.cacheUri('cut.flac'), 2 * MB); // el índice decía 30 MB: descarga cortada
  fake.putFile(fake.cacheUri('orphan.mp3'), 128 * 1024); // sin registro: parcial de un proceso muerto
  fake.putFile(fake.cacheUri('mine.mp3'), 7 * MB); // solo en el registro de descargas
  fake.store.set(INDEX_KEY, JSON.stringify([
    { songId: 'ok', extension: 'mp3', fileSize: 5 * MB, lastAccessed: 10 },
    { songId: 'cut', extension: 'flac', fileSize: 30 * MB, lastAccessed: 20 },
  ]));
  fake.store.set('@downloaded_songs:david@example.test', JSON.stringify({
    mine: { song: { id: 'mine', suffix: 'mp3' }, fileSize: 7 * MB, downloadedAt: 1 },
  }));
  return fake;
}

test('lo heredado se conserva solo si su tamaño coincide con el registrado', async () => {
  const fake = legacyFixture();
  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  assert.equal(CacheManager.getLocalUri('ok', 'mp3'), fake.cacheUri('ok.mp3'));
  assert.equal(CacheManager.getLocalUri('mine', 'mp3'), fake.cacheUri('mine.mp3'));
  assert.equal(CacheManager.getLocalUri('cut', 'flac'), null);
  assert.equal(CacheManager.getLocalUri('orphan', 'mp3'), null);
  assert.deepEqual([...fake.files.keys()].sort(), [fake.cacheUri('mine.mp3'), fake.cacheUri('ok.mp3')]);
  assert.equal(CacheManager.getLegacyFilesRemoved(), 2);
  assert.equal(fake.store.get(LAYOUT_KEY), '3');
  assert.equal(await CacheManager.getTotalSize(), 12 * MB, 'el índice refleja lo que quedó');
});

test('la verificación solo ocurre una vez: después, un archivo sin anotar se adopta', async () => {
  const fake = legacyFixture();
  await loadCacheManager(fake).CacheManager.init();

  fake.putFile(fake.cacheUri('later.mp3'), 3 * MB);
  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  assert.equal(CacheManager.getLocalUri('later', 'mp3'), fake.cacheUri('later.mp3'));
  assert.equal(CacheManager.getLegacyFilesRemoved(), 0);
});

test('si los registros anteriores no se pueden leer no se borra nada', async () => {
  const fake = legacyFixture();
  fake.storage.failReads = (key) => key.startsWith('@downloaded_songs');
  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  assert.equal(fake.files.size, 4);
  assert.equal(fake.store.has(LAYOUT_KEY), false, 'se reintentará en el próximo arranque');
  // Sin verificar sigue valiendo la regla antigua del tamaño.
  assert.equal(CacheManager.getLocalUri('ok', 'mp3'), fake.cacheUri('ok.mp3'));
});

// ---- Cuota ----

async function fill(fake, CacheManager, id, size) {
  const { promise, transfer } = await startOne(fake, CacheManager, id, { priority: 'auto' });
  transfer.finish({ body: audioBody(size) });
  await promise;
  await settle(1);
}

test('las descargas del usuario no cuentan para la cuota ni se desalojan', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  CacheManager.setAutoCacheLimit(10 * MB);
  CacheManager.setProtectedIds(['mine1', 'mine2']);

  await fill(fake, CacheManager, 'mine1', 8 * MB);
  await fill(fake, CacheManager, 'mine2', 8 * MB);
  await fill(fake, CacheManager, 'auto1', 4 * MB);
  await fill(fake, CacheManager, 'auto2', 4 * MB);
  for (const id of ['mine1', 'mine2', 'auto1', 'auto2']) assert.ok(CacheManager.getLocalUri(id, 'mp3'), id);

  await fill(fake, CacheManager, 'auto3', 4 * MB);
  assert.equal(CacheManager.getLocalUri('auto1', 'mp3'), null, 'se va la más antigua de la caché automática');
  for (const id of ['mine1', 'mine2', 'auto2', 'auto3']) assert.ok(CacheManager.getLocalUri(id, 'mp3'), id);

  const stats = await CacheManager.getStorageStats();
  assert.equal(stats.downloadsBytes, 16 * MB);
  assert.equal(stats.autoCacheBytes, 8 * MB);
});

test('no se desaloja nada hasta saber qué descargas están protegidas', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  CacheManager.setAutoCacheLimit(2 * MB);

  await fill(fake, CacheManager, 'a', 4 * MB);
  await fill(fake, CacheManager, 'b', 4 * MB);
  assert.ok(CacheManager.getLocalUri('a', 'mp3'));
  assert.ok(CacheManager.getLocalUri('b', 'mp3'));

  CacheManager.setProtectedIds(['a']);
  await CacheManager._enforceLimit();
  assert.ok(CacheManager.getLocalUri('a', 'mp3'), 'la protegida se queda');
  assert.equal(CacheManager.getLocalUri('b', 'mp3'), null);
});

test('limpiar la caché automática deja intactas las descargas', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  CacheManager.setProtectedIds(['mine']);
  await fill(fake, CacheManager, 'mine', 3 * MB);
  await fill(fake, CacheManager, 'auto', 5 * MB);

  assert.equal(await CacheManager.clearAutoCache(), 5 * MB);
  assert.ok(CacheManager.getLocalUri('mine', 'mp3'));
  assert.equal(CacheManager.getLocalUri('auto', 'mp3'), null);
});

test('cuota en 0 significa sin límite', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  CacheManager.setAutoCacheLimit(0);
  CacheManager.setProtectedIds([]);
  await fill(fake, CacheManager, 'a', 50 * MB);
  await fill(fake, CacheManager, 'b', 50 * MB);
  assert.ok(CacheManager.getLocalUri('a', 'mp3'));
  assert.ok(CacheManager.getLocalUri('b', 'mp3'));
});

// ---- Carátulas ----

test('una carátula se publica solo cuando terminó de bajar', async () => {
  const fake = createFakeStorage();
  const { CacheManager } = loadCacheManager(fake);
  await CacheManager.init();

  await Promise.all([
    CacheManager.downloadCoverArt('al-1', 'https://music.test/cover'),
    CacheManager.downloadCoverArt('al-1', 'https://music.test/cover'),
  ]);
  assert.equal(CacheManager.getCoverArtUri('al-1', 'https://music.test/cover'), 'file:///private/cover_art_cache/al-1.jpg');
  assert.deepEqual([...fake.files.keys()], ['file:///private/cover_art_cache/al-1.jpg']);
});
