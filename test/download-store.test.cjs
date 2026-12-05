const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('zustand/vanilla');
const { createFakeStorage, settle, audioBody } = require('./fake-storage.cjs');
const { createLoader } = require('./helpers/load-typescript.cjs');

const MB = 1024 * 1024;
const song = (id, extra = {}) => ({ id, title: `Canción ${id}`, artist: 'Artista', album: 'Álbum', suffix: 'mp3', duration: 180, ...extra });
const playlist = (id, name = `Lista ${id}`) => ({ id, name });
const streamUrl = (id) => `https://music.test/rest/stream?id=${id}`;

/**
 * Carga `downloadStore` con el `CacheManager` real sobre un almacenamiento
 * simulado. Las transferencias terminan solas con `respond(url)`, salvo que la
 * prueba pida controlarlas a mano.
 */
function setup(options = {}) {
  const documents = new Map();
  const fake = options.fake || createFakeStorage({
    onTransfer: options.manual ? undefined : (transfer) => setTimeout(() => {
      const response = options.respond ? options.respond(transfer.url) : {};
      if (response === 'fail') transfer.fail();
      else transfer.finish(response);
    }, 1),
  });

  // API legacy de archivos para los documentos (registro de descargas).
  Object.assign(fake.mocks['expo-file-system/legacy'], {
    documentDirectory: 'file:///private/',
    async makeDirectoryAsync() { },
    async writeAsStringAsync(uri, content) { documents.set(uri, content); },
    async readAsStringAsync(uri) {
      if (!documents.has(uri)) throw new Error(`No such file: ${uri}`);
      return documents.get(uri);
    },
    async deleteAsync(uri) { documents.delete(uri); },
  });

  const network = createStore(() => ({
    isOffline: false, isWifi: true, isCellular: false, isConnectionExpensive: false, isPoorConnection: false,
    ...options.network,
  }));
  const config = { downloadLyricsForOffline: false, downloadWifiOnly: false, appMode: 'cloud', isConfigured: true, ...options.config };
  const notifications = [];
  let interruptDownloads;
  const lyrics = new Set(options.cachedLyrics || []);
  const remotePlaylists = options.remotePlaylists || {};

  // Las esperas largas (guardado agrupado, reintentos) se acortan, salvo que la
  // prueba quiera observar el agrupado con su retardo real.
  const quickTimeout = (fn, ms, ...args) => setTimeout(fn, options.realDelays || ms > 5000 ? ms : Math.min(ms, 5), ...args);
  const load = createLoader({
    ...fake.mocks,
    ...(options.nativeAudio ? { './downloadAudioNative': { downloadAudioNative: options.nativeAudio(fake) } } : {}),
    '../features/automix/native': { autoMix: options.autoMix, offlineStems: options.offlineStems },
    'zustand/react': { create: (initializer) => {
      const store = createStore(initializer);
      return Object.assign(() => store.getState(), store);
    } },
    '../api/subsonic': { subsonicApi: {
      getStreamUrl: (id, query) => streamUrl(id) + (query?.original ? '&format=raw' : ''),
      getCoverArtUrl: () => null,
      getPlaylist: async (id) => remotePlaylists[id],
    } },
    './networkStore': { useNetworkStore: network },
    './configStore': { useConfigStore: { getState: () => config } },
    '../services/LyricsService': { LyricsService: {
      hasCachedLyrics: async (item) => lyrics.has(item.id),
      fetchLyricsForSong: async (item) => {
        await options.waitForLyrics?.();
        if (options.lyricsFailToStore) return { lines: [] };
        lyrics.add(item.id);
        return { lines: [] };
      },
    } },
    '../services/downloadNotifications': {
      showDownloadNotification: (value) => notifications.push({ show: value }),
      hideDownloadNotification: (summary) => notifications.push({ hide: summary ?? null }),
      onDownloadNotificationCancel: () => () => { },
      onDownloadNotificationInterrupted: (handler) => { interruptDownloads = handler; },
    },
  }, {
    console: { log: () => { }, warn: () => { }, error: () => { } },
    setTimeout: quickTimeout,
  });

  const { useDownloadStore, __downloadStoreInternals, downloadWithStems } = load('src/store/downloadStore.ts');
  const { CacheManager } = load('src/services/CacheManager.ts');
  return { fake, documents, network, config, notifications, lyrics, store: useDownloadStore, CacheManager, downloadWithStems, interruptDownloads, flush: __downloadStoreInternals.flushPendingWrites };
}

const downloadedIds = (env) => Object.keys(env.store.getState().downloadedSongs).sort();

test('una canción descargada queda registrada, protegida y en un documento fuera de AsyncStorage', async () => {
  const env = setup({ respond: () => ({ body: audioBody(3 * MB) }) });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('a'));

  const record = env.store.getState().downloadedSongs.a;
  assert.equal(record.fileSize, 3 * MB);
  assert.equal(record.via, 'song');
  assert.equal(env.store.getState().currentDownload, null);

  const stats = await env.CacheManager.getStorageStats();
  assert.equal(stats.downloadsBytes, 3 * MB);
  assert.equal(stats.autoCacheBytes, 0);

  // El registro vive en un archivo; en AsyncStorage solo hay un puntero corto.
  assert.equal(env.documents.size, 1);
  assert.ok(JSON.parse([...env.documents.values()][0]).a);
  for (const [key, value] of env.fake.store) assert.ok(value.length < 200, `${key} es pequeño`);
});

test('una descarga repetida comparte el audio y el indicador desaparece antes de que llegue la letra', async () => {
  let finishLyrics;
  let signalLyricsStarted;
  const lyricsStarted = new Promise(resolve => { signalLyricsStarted = resolve; });
  const env = setup({ manual: true, config: { downloadLyricsForOffline: true }, waitForLyrics: () => {
    return new Promise(resolve => { finishLyrics = resolve; signalLyricsStarted(); });
  } });
  await env.store.getState().loadDownloads();
  const first = env.store.getState().downloadSong(song('a'));
  await settle(1);
  assert.equal(env.store.getState().currentDownload.songId, 'a');
  const duplicate = env.store.getState().downloadSong(song('a'));
  env.fake.pending()[0].finish();
  await lyricsStarted;
  await duplicate;
  assert.equal(env.fake.transfers.length, 1);
  assert.equal(env.store.getState().currentDownload, null);
  assert.equal(env.notifications.at(-1).hide, null);
  assert.ok(env.CacheManager.getLocalUri('a', 'mp3'));
  finishLyrics();
  await first;
  assert.equal(env.store.getState().offlineLyricsSongIds.a, true);
});

test('un error de escritura al encolar libera la descarga y admite otro intento', async () => {
  const env = setup();
  await env.store.getState().loadDownloads();
  env.fake.storage.failWrites = true;
  await env.store.getState().downloadSong(song('a'));
  assert.equal(env.store.getState().currentDownload, null);
  assert.equal(env.store.getState().failures[0].song.id, 'a');
  assert.equal(env.fake.transfers.length, 0);

  env.fake.storage.failWrites = false;
  await env.store.getState().downloadSong(song('a'));
  assert.deepEqual(downloadedIds(env), ['a']);
  assert.equal(env.store.getState().currentDownload, null);
});

test('una interrupción en segundo plano limpia el indicador y conserva la petición de audio', async () => {
  const env = setup({ manual: true });
  await env.store.getState().loadDownloads();
  // La descarga en calidad original espera a que termine una precarga de la misma canción.
  const prefetch = env.CacheManager.downloadSong(song('a'), streamUrl('a'), { priority: 'auto' });
  const requested = env.store.getState().downloadSong(song('a'), 'flac');
  await settle(1);
  assert.equal(env.store.getState().currentDownload.songId, 'a');
  env.interruptDownloads();
  await Promise.all([prefetch, requested]);
  assert.equal(env.store.getState().currentDownload, null);
  assert.equal(env.fake.transfers.length, 1, 'la cadena interrumpida no arranca otra transferencia');
  assert.ok([...env.fake.store.keys()].some(key => key.startsWith('@download_pending_song')));

  await env.store.getState().resumePendingDownloads({ manual: true });
  await settle(1);
  env.fake.pending()[0].finish();
  await settle(1);
  assert.deepEqual(downloadedIds(env), ['a']);
  assert.equal(env.store.getState().currentDownload, null);
});

test('los registros de una versión anterior se migran y siguen ahí tras reiniciar', async () => {
  const fake = createFakeStorage({ onTransfer: (transfer) => setTimeout(() => transfer.finish(), 1) });
  fake.dirs.add('file:///private/music_cache');
  fake.putFile(fake.cacheUri('old.mp3'), 4 * MB);
  fake.store.set('@music_cache_index_v2', JSON.stringify([{ songId: 'old', extension: 'mp3', fileSize: 4 * MB, lastAccessed: 1 }]));
  fake.store.set('@downloaded_songs:guest', JSON.stringify({ old: { song: song('old'), downloadedAt: 1, fileSize: 4 * MB } }));
  fake.store.set('@downloaded_playlists:guest', JSON.stringify({ p1: { playlist: playlist('p1'), songs: [song('old')], downloadedAt: 1 } }));

  const first = setup({ fake });
  await first.store.getState().loadDownloads();
  assert.deepEqual(downloadedIds(first), ['old']);
  assert.equal(fake.store.has('@downloaded_songs:guest'), false, 'la clave grande ya no está en AsyncStorage');

  // Nuevo proceso sobre el mismo almacenamiento.
  const second = setup({ fake });
  Object.assign(fake.mocks['expo-file-system/legacy'], {
    readAsStringAsync: async (uri) => first.documents.get(uri),
  });
  await second.store.getState().loadDownloads();
  assert.deepEqual(downloadedIds(second), ['old']);
  assert.ok(second.store.getState().downloadedPlaylists.p1);
});

test('la variante TV ignora descargas y trabajos heredados, y reproduce por streaming', async () => {
  const fake = createFakeStorage();
  fake.mocks['react-native'].NativeModules.TVAccountSession = { isTVRelease: true };
  fake.dirs.add('file:///private/music_cache');
  const uri = fake.cacheUri('old.mp3');
  fake.putFile(uri, 4 * MB);
  const old = song('old');
  fake.store.set('@downloaded_songs:guest', JSON.stringify({ old: { song: old, downloadedAt: 1, fileSize: 4 * MB } }));
  fake.store.set('@downloaded_playlists:guest', JSON.stringify({ p1: { playlist: playlist('p1'), songs: [old], downloadedAt: 1 } }));
  fake.store.set('@download_pending:guest', JSON.stringify(['p1']));

  const { store, CacheManager } = setup({ fake });
  await CacheManager.init();
  await store.getState().loadDownloads();
  await store.getState().syncAutoDownloadPlaylists();
  await store.getState().resumePendingDownloads({ manual: true });
  await store.getState().downloadSong(old, 'opus-192');
  await store.getState().downloadPlaylist(playlist('p2'), [old]);

  assert.equal(CacheManager.getLocalUri(old.id, old.suffix), null);
  assert.equal(await CacheManager.getPlaybackUri(old, streamUrl(old.id)), streamUrl(old.id));
  assert.equal(await CacheManager.downloadSong(old, streamUrl(old.id)), 0);
  await assert.rejects(CacheManager.convertDownload(old, 'opus-192', () => true), /no está disponible/);
  assert.deepEqual(store.getState().downloadedSongs, {});
  assert.deepEqual(store.getState().downloadedPlaylists, {});
  assert.deepEqual(store.getState().pendingPlaylistIds, []);
  assert.equal(fake.transfers.length, 0);
  assert.equal(fake.files.get(uri).size, 4 * MB);
  assert.deepEqual(fake.storage.writes, []);
});

test('una descarga cuyo archivo ya no existe se quita y aparece en diagnóstico para repetirla', async () => {
  const fake = createFakeStorage();
  fake.store.set('@music_cache_layout', '3');
  fake.store.set('@downloaded_songs:guest', JSON.stringify({ lost: { song: song('lost'), downloadedAt: 1, fileSize: 4 * MB } }));
  const env = setup({ fake });
  await env.store.getState().loadDownloads();

  assert.deepEqual(downloadedIds(env), []);
  const [failure] = env.store.getState().failures;
  assert.equal(failure.song.id, 'lost');
  assert.match(failure.reason, /incompleto|ya no existe/);
});

test('al reabrir solo se retoman las canciones sueltas que seguían pendientes', async () => {
  const fake = createFakeStorage({ onTransfer: transfer => setImmediate(() => transfer.finish()) });
  const done = song('already-saved');
  fake.dirs.add('file:///private/music_cache');
  fake.putFile(fake.cacheUri(`${done.id}.mp3`), MB);
  fake.store.set('@downloaded_songs:guest', JSON.stringify({ [done.id]: { song: done, fileSize: MB, downloadedAt: 50 } }));
  const prefix = `@download_pending_song:${encodeURIComponent('@downloaded_songs:guest')}:`;
  fake.store.set(prefix + done.id, JSON.stringify({ song: done, replaceAt: 25, quality: 'flac' }));
  fake.store.set(prefix + 'interrupted', JSON.stringify({ song: song('interrupted'), quality: 'flac' }));

  const env = setup({ fake });
  await env.store.getState().loadDownloads();
  await env.store.getState().resumePendingDownloads();
  await settle(12);
  assert.equal([...fake.store.keys()].some(key => key.startsWith(prefix)), false);
  assert.deepEqual(downloadedIds(env), ['already-saved', 'interrupted']);
  assert.deepEqual(fake.transfers.map(transfer => transfer.url), [streamUrl('interrupted') + '&format=raw']);
});

test('la preparación de stems verifica en disco una descarga que desapareció del índice en memoria', async () => {
  const env = setup();
  const track = song('missing-stem-input');
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(track);
  const uri = env.CacheManager.getLocalUri(track.id, track.suffix);
  assert.ok(uri);
  env.fake.files.delete(uri);
  assert.equal(env.CacheManager.getLocalUri(track.id, track.suffix), uri);
  assert.equal(env.CacheManager.getVerifiedLocalUri(track.id, track.suffix), null);
  await env.store.getState().downloadSong(track);
  assert.equal(env.CacheManager.getVerifiedLocalUri(track.id, track.suffix), uri);
  assert.equal(env.fake.transfers.length, 2);
});

test('una playlist se descarga entera con un solo guardado agrupado del registro', async () => {
  const env = setup({ respond: () => ({ body: audioBody(MB) }), realDelays: true });
  await env.store.getState().loadDownloads();
  const songs = Array.from({ length: 12 }, (_, i) => song(`s${i}`));

  await env.store.getState().downloadPlaylist(playlist('p1'), songs);

  assert.equal(downloadedIds(env).length, 12);
  assert.ok(Object.values(env.store.getState().downloadedSongs).every((record) => record.via === 'playlist'));
  assert.equal(env.store.getState().playlistDownloadProgress, null);
  assert.deepEqual(env.store.getState().pendingPlaylistIds, []);
  const songWrites = env.fake.storage.writes.filter((key) => key.startsWith('@document:')).length;
  assert.ok(songWrites <= 3, `el registro no se reescribe por canción (hubo ${songWrites} escrituras)`);
  assert.match(env.notifications.at(-1).hide, /12 canciones listas/);
});

test('cancelar corta la canción en curso al momento y no deja nada pendiente', async () => {
  const env = setup({ manual: true });
  await env.store.getState().loadDownloads();
  const songs = [song('a'), song('b'), song('c')];

  const running = env.store.getState().downloadPlaylist(playlist('p1'), songs);
  await settle(2);
  env.fake.pending()[0].finish({ body: audioBody(MB) });
  await settle(2);
  assert.equal(env.store.getState().playlistDownloadProgress.completed, 1);

  env.store.getState().cancelPlaylistDownload();
  await running;

  assert.deepEqual(downloadedIds(env), ['a']);
  assert.equal(env.fake.transfers.length, 2, 'la tercera canción ni empieza');
  assert.equal(env.fake.transfers[1].cancelled, true);
  assert.equal(env.store.getState().playlistDownloadProgress, null);
  assert.deepEqual(env.store.getState().pendingPlaylistIds, []);
  assert.equal(env.CacheManager.getLocalUri('b', 'mp3'), null);
});

test('dos playlists se descargan en fila y cada una conserva su progreso', async () => {
  const env = setup({ manual: true });
  await env.store.getState().loadDownloads();

  const first = env.store.getState().downloadPlaylist(playlist('p1', 'Uno'), [song('a')]);
  const second = env.store.getState().downloadPlaylist(playlist('p2', 'Dos'), [song('b')]);
  const again = env.store.getState().downloadPlaylist(playlist('p1', 'Uno'), [song('a')]);
  assert.equal(first, again, 'pedir la misma playlist no lanza otro bucle');
  await settle(2);

  assert.equal(env.store.getState().playlistDownloadProgress.playlistName, 'Uno');
  assert.equal(env.store.getState().playlistDownloadProgress.queued, 1);
  assert.equal(env.fake.pending().length, 1, 'la segunda espera turno');

  env.fake.pending()[0].finish({ body: audioBody(MB) });
  await first;
  await settle(2);
  assert.equal(env.store.getState().playlistDownloadProgress.playlistName, 'Dos');
  env.fake.pending()[0].finish({ body: audioBody(MB) });
  await second;
  assert.deepEqual(downloadedIds(env), ['a', 'b']);
});

test('con «solo Wi-Fi» la playlist se pausa al pasar a datos y se retoma al volver el Wi-Fi', async () => {
  const env = setup({ manual: true, config: { downloadWifiOnly: true } });
  await env.store.getState().loadDownloads();
  const songs = [song('a'), song('b')];

  const running = env.store.getState().downloadPlaylist(playlist('p1'), songs);
  await settle(2);
  env.network.setState({ isWifi: false, isCellular: true });
  env.fake.pending()[0].finish({ body: audioBody(MB) });
  await running;

  assert.deepEqual(downloadedIds(env), ['a']);
  assert.equal(env.store.getState().pausedReason, 'wifi');
  assert.deepEqual(env.store.getState().pendingPlaylistIds, ['p1']);
  assert.equal(env.fake.transfers.length, 1, 'no se descarga nada con datos móviles');

  env.network.setState({ isWifi: true, isCellular: false });
  await settle(4);
  env.fake.pending()[0].finish({ body: audioBody(MB) });
  await settle(4);
  assert.deepEqual(downloadedIds(env), ['a', 'b']);
  assert.deepEqual(env.store.getState().pendingPlaylistIds, []);
});

test('con «solo Wi-Fi» una canción suelta no se descarga con datos y lo explica', async () => {
  const env = setup({ config: { downloadWifiOnly: true }, network: { isWifi: false, isCellular: true } });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('a'));

  assert.equal(env.fake.transfers.length, 0);
  assert.match(env.store.getState().failures[0].reason, /Wi-Fi/);
});

test('lo que quedó pendiente al cerrarse la app se retoma al volver a abrirla', async () => {
  const fake = createFakeStorage({ onTransfer: (transfer) => setTimeout(() => transfer.finish({ body: audioBody(MB) }), 1) });
  const first = setup({ fake });
  await first.store.getState().loadDownloads();
  // Estado que deja un proceso muerto a media playlist.
  first.store.setState({ downloadedPlaylists: { p1: { playlist: playlist('p1'), songs: [song('a'), song('b')], downloadedAt: 1 } } });
  fake.store.set('@download_pending:guest', JSON.stringify(['p1']));
  await fake.AsyncStorage.setItem('@downloaded_playlists:guest', JSON.stringify(first.store.getState().downloadedPlaylists));

  const second = setup({ fake });
  await second.store.getState().loadDownloads();
  assert.deepEqual(second.store.getState().pendingPlaylistIds, ['p1']);
  await settle(8);

  assert.deepEqual(downloadedIds(second), ['a', 'b']);
  assert.deepEqual(second.store.getState().pendingPlaylistIds, []);
});

test('lo pendiente no se retoma solo con datos móviles, pero sí si el usuario lo pide', async () => {
  const fake = createFakeStorage({ onTransfer: (transfer) => setTimeout(() => transfer.finish({ body: audioBody(MB) }), 1) });
  fake.store.set('@download_pending:guest', JSON.stringify(['p1']));
  fake.store.set('@downloaded_playlists:guest', JSON.stringify({ p1: { playlist: playlist('p1'), songs: [song('a')], downloadedAt: 1 } }));
  const env = setup({ fake, network: { isWifi: false, isCellular: true } });
  await env.store.getState().loadDownloads();
  await settle(6);
  assert.equal(env.fake.transfers.length, 0);

  await env.store.getState().resumePendingDownloads({ manual: true });
  await settle(6);
  assert.deepEqual(downloadedIds(env), ['a']);
});

test('quitar una playlist puede liberar su audio sin tocar lo pedido aparte ni lo compartido', async () => {
  const env = setup({ respond: () => ({ body: audioBody(MB) }) });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('solo'));
  await env.store.getState().downloadPlaylist(playlist('p1'), [song('solo'), song('shared'), song('only1')]);
  await env.store.getState().downloadPlaylist(playlist('p2'), [song('shared')]);

  await env.store.getState().removePlaylistDownload('p1', { removeSongs: true });

  assert.deepEqual(downloadedIds(env), ['shared', 'solo']);
  assert.equal(env.CacheManager.getLocalUri('only1', 'mp3'), null);
  assert.ok(env.CacheManager.getLocalUri('shared', 'mp3'));
  assert.equal(env.store.getState().downloadedPlaylists.p1, undefined);

  // Sin la opción, quitar la playlist solo quita su seguimiento.
  await env.store.getState().removePlaylistDownload('p2');
  assert.deepEqual(downloadedIds(env), ['shared', 'solo']);
});

test('las letras se marcan solo si quedaron guardadas, también en canciones sueltas y ya descargadas', async () => {
  const env = setup({ respond: () => ({ body: audioBody(MB) }), config: { downloadLyricsForOffline: false } });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadPlaylist(playlist('p1'), [song('a'), song('b')]);
  assert.deepEqual(env.store.getState().offlineLyricsSongIds, {});

  // Se activa la opción después: repetir la descarga completa las letras.
  env.config.downloadLyricsForOffline = true;
  await env.store.getState().downloadPlaylist(playlist('p1'), [song('a'), song('b')]);
  assert.deepEqual(Object.keys(env.store.getState().offlineLyricsSongIds).sort(), ['a', 'b']);

  await env.store.getState().downloadSong(song('c'));
  assert.ok(env.store.getState().offlineLyricsSongIds.c, 'una canción suelta también guarda su letra');

  const failing = setup({ respond: () => ({ body: audioBody(MB) }), config: { downloadLyricsForOffline: true }, lyricsFailToStore: true });
  await failing.store.getState().loadDownloads();
  await failing.store.getState().downloadSong(song('z'));
  assert.deepEqual(failing.store.getState().offlineLyricsSongIds, {}, 'si no se pudo guardar, no se anuncia');
});

test('si se va la red a media playlist queda en pausa, no llena el diagnóstico de errores', async () => {
  const env = setup({ respond: () => 'fail' });
  await env.store.getState().loadDownloads();
  env.network.setState({ isOffline: true, isWifi: false });

  await env.store.getState().downloadPlaylist(playlist('p1'), [song('a'), song('b'), song('c')]);

  assert.equal(env.store.getState().pausedReason, 'offline');
  assert.deepEqual(env.store.getState().pendingPlaylistIds, ['p1']);
  assert.deepEqual(env.store.getState().failures, []);
  assert.equal(env.fake.transfers.length, 3, 'solo los intentos de la primera canción');
});

test('el progreso por bytes llega a la pantalla y a la notificación', async () => {
  const env = setup({ manual: true });
  await env.store.getState().loadDownloads();
  const running = env.store.getState().downloadSong(song('a'));
  await settle(2);

  env.fake.pending()[0].progress(2 * MB, 8 * MB);
  assert.deepEqual(
    [env.store.getState().currentDownload.bytesWritten, env.store.getState().currentDownload.bytesTotal],
    [2 * MB, 8 * MB],
  );
  const shown = env.notifications.filter((entry) => entry.show).at(-1).show;
  assert.match(shown.text, /2\.0 MB de 8\.0 MB/);
  assert.equal(shown.completed, 25);

  env.fake.pending()[0].finish({ body: audioBody(8 * MB) });
  await running;
  assert.equal(env.store.getState().currentDownload, null);
});

test('el desglose de espacio separa descargas, caché automática y letras', async () => {
  const env = setup({ respond: () => ({ body: audioBody(2 * MB) }) });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('mine'));
  await env.CacheManager.downloadSong(song('auto'), streamUrl('auto'), { priority: 'auto' });
  env.fake.store.set('@lyrics_cache:v2:x', '{}');
  env.fake.store.set('@lyrics_cache:v2:y', '{}');

  const before = await env.store.getState().getStorageBreakdown();
  assert.deepEqual([before.downloadsBytes, before.autoCacheBytes, before.lyricsCount], [2 * MB, 2 * MB, 2]);

  assert.equal(await env.store.getState().clearAutoCache(), 2 * MB);
  await env.store.getState().clearOfflineLyrics();
  const after = await env.store.getState().getStorageBreakdown();
  assert.deepEqual([after.downloadsBytes, after.autoCacheBytes, after.lyricsCount], [2 * MB, 0, 0]);
  assert.deepEqual(downloadedIds(env), ['mine']);
});

test('pedir la carga otra vez para la misma cuenta no relee ni reinicia el estado', async () => {
  const env = setup({ respond: () => ({ body: audioBody(MB) }) });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('a'));
  env.store.getState().markOfflineLyrics('a', true);

  // Si volviera a leer, estas lecturas fallarían y el estado quedaría vacío.
  env.fake.storage.failReads = (key) => key !== 'auth_user';
  await Promise.all([env.store.getState().loadDownloads(), env.store.getState().loadDownloads()]);

  assert.deepEqual(downloadedIds(env), ['a']);
  assert.ok(env.store.getState().offlineLyricsSongIds.a);
});

test('AutoMix conserva el audio y su registro si falla la publicación verificada', async () => {
  const fake = createFakeStorage({ onTransfer: transfer => setTimeout(() => transfer.finish({ body: audioBody(4 * MB) }), 1) });
  const env = setup({ fake, autoMix: { analyzeAutoMix: async () => 0 } });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(song('mix'));
  const uri = env.CacheManager.getLocalUri('mix', 'mp3');
  assert.ok(uri);
  let verified = false;
  const bytes = await env.CacheManager.downloadSong(song('mix'), streamUrl('mix'), {
    replacement: {
      uri,
      checking: () => { verified = true; },
      publish: async (temporary, destination, size) => {
        assert.notEqual(temporary, destination);
        assert.equal(destination, uri);
        assert.equal(size, 4 * MB);
        throw new Error('Error de verificación');
      },
    },
  });
  assert.equal(bytes, 0);
  assert.ok(verified);
  assert.equal(env.CacheManager.getLocalUri('mix', 'mp3'), uri);
  assert.equal(env.CacheManager.getFileSize('mix', 'mp3'), 4 * MB);
  assert.deepEqual(downloadedIds(env), ['mix']);
});

test('Stems recupera sin red una descarga publicada antes del cierre', async () => {
  const fake = createFakeStorage();
  const track = song('stem-verified');
  const uri = fake.cacheUri('stem-verified.mp3');
  const journal = 'stems:downloads:@downloaded_songs:guest';
  fake.dirs.add('file:///private/music_cache');
  fake.putFile(uri, 3 * MB);
  fake.store.set('@music_cache_layout', '3');
  const queued = [];
  const env = setup({
    fake,
    network: { isOffline: true, isWifi: false },
    autoMix: { getAutoMixFileIdentity: async () => 'published-inode' },
    offlineStems: {
      beginStemTransfer: async () => assert.fail('La descarga completa debe reutilizarse.'),
      enqueueDownloaded: async (...item) => { queued.push(item); return true; },
    },
  });
  await env.store.getState().loadDownloads();
  await settle();
  assert.equal(env.CacheManager.getLocalUri(track.id, track.suffix), uri);
  fake.store.set(journal, JSON.stringify([{ song: track, before: 'original-inode' }]));
  await env.downloadWithStems();
  assert.deepEqual(queued, [[uri, track.title, null]]);
  assert.deepEqual(downloadedIds(env), [track.id]);
  assert.equal(env.CacheManager.getFileSize(track.id, track.suffix), 3 * MB);
  assert.equal(fake.store.has(journal), false);
});


test('guarda el original byte a byte o el Opus elegido y convierte el mismo archivo sin usar red', async () => {
  const originalHead = Buffer.from('fLaC');
  const inputSize = 23_500_000;
  const calls = [];
  let failEncoding = false;
  const env = setup({
    respond: () => ({ body: audioBody(inputSize, originalHead) }),
    nativeAudio: (fake) => ({
      async transcode(input, output, quality) {
        calls.push({ input, quality, bytes: fake.files.get(input).size });
        if (failEncoding) throw new Error('encode failed');
        const head = quality === 'flac' ? originalHead : Buffer.from(`OggS OpusHead OpusTags SUBSONIC_QUALITY=${quality}`);
        const size = { flac: inputSize, opus192: 4_380_000, opus128: 2_920_000 }[quality];
        fake.putFile(output, size, head);
      },
      async publish(input, output) {
        assert.ok(fake.files.get(input));
        fake.files.set(output, fake.files.get(input));
        fake.files.delete(input);
      },
    }),
  });
  await env.store.getState().loadDownloads();
  for (const quality of ['flac', 'opus192', 'opus128']) {
    await env.store.getState().downloadSong(song(quality, { suffix: 'flac' }), quality);
    const record = env.store.getState().downloadedSongs[quality];
    assert.equal(record.quality, quality);
    assert.equal(record.format, quality === 'flac' ? 'flac' : 'opus');
    assert.equal(record.fileSize, { flac: inputSize, opus192: 4_380_000, opus128: 2_920_000 }[quality]);
    assert.match(env.fake.transfers.at(-1).url, /[&?]format=raw$/);
  }
  assert.deepEqual([...env.fake.files.get(env.fake.cacheUri('flac.flac')).head], [...originalHead]);
  assert.deepEqual(calls.map(x => x.quality), ['opus192', 'opus128']);

  failEncoding = true;
  const before = env.store.getState().downloadedSongs.flac;
  await assert.rejects(env.store.getState().convertSong('flac', 'opus128'), /encode failed/);
  assert.equal(env.store.getState().downloadedSongs.flac, before);
  assert.equal(env.fake.files.get(env.fake.cacheUri('flac.flac')).size, inputSize);

  failEncoding = false;
  env.network.setState({ isOffline: true });
  await env.store.getState().convertSong('flac', 'opus128');
  const saved = env.store.getState().downloadedSongs.flac;
  assert.equal(saved.fileSize, 2_920_000);
  assert.equal(saved.quality, 'opus128');
  assert.equal(env.fake.transfers.length, 3);
  assert.equal(calls.at(-1).input, env.fake.cacheUri('flac.flac'));
  assert.equal(env.fake.files.size, 3);
  const document = [...env.documents.values()].map(JSON.parse).find(value => value.flac);
  assert.equal(document.flac.quality, 'opus128');
  assert.equal(document.flac.fileSize, saved.fileSize);
});

test('convierte una playlist offline una vez por canción y conserva los archivos omitidos o fallidos', async () => {
  const encoded = [];
  const published = [];
  const track = id => song(id, { suffix: 'flac' });
  const originalSize = 10 * MB;
  const smallerSize = 1 * MB;
  const outputSizes = { opus192: 4 * MB, opus128: 3 * MB };
  const env = setup({
    respond: url => ({ body: audioBody(url.includes('id=small') ? smallerSize : originalSize, Buffer.from('fLaC')) }),
    nativeAudio: fake => ({
      async transcode(input, output, quality) {
        encoded.push(input);
        if (input.endsWith('/broken.flac')) throw new Error('encode failed');
        fake.putFile(output, outputSizes[quality], Buffer.from(`OggS OpusHead OpusTags SUBSONIC_QUALITY=${quality}`));
      },
      async publish(input, output, preserveStems) {
        published.push({ output, preserveStems });
        fake.files.set(output, fake.files.get(input));
        fake.files.delete(input);
      },
    }),
  });
  await env.store.getState().loadDownloads();
  await env.store.getState().downloadSong(track('already192'), 'opus192');
  await env.store.getState().downloadSong(track('already128'), 'opus128');
  const songs = ['original', 'broken', 'original', 'already192', 'already128', 'small', 'last'].map(track);
  await env.store.getState().downloadPlaylist(playlist('p1'), songs, { quality: 'flac' });
  const untouched = ['already192', 'already128', 'broken', 'small'].map(id => env.store.getState().downloadedSongs[id]);
  const transfers = env.fake.transfers.length;
  encoded.length = published.length = 0;
  env.network.setState({ isOffline: true, isWifi: false });
  const progress = [];
  env.store.subscribe((state, previous) => {
    if (state.playlistConversionProgress !== previous.playlistConversionProgress) progress.push(state.playlistConversionProgress);
  });

  const result = await env.store.getState().convertPlaylist(playlist('p1'), [...songs, track('never-downloaded')], 'opus192');
  assert.equal(result.converted, 2);
  assert.equal(result.skipped, 3);
  assert.deepEqual([...result.failed], [track('broken').title]);
  assert.deepEqual(encoded, ['original', 'broken', 'small', 'last'].map(id => env.fake.cacheUri(`${id}.flac`)));
  assert.deepEqual(published, ['original', 'last'].map(id => ({ output: env.fake.cacheUri(`${id}.flac`), preserveStems: true })));
  assert.equal(env.fake.transfers.length, transfers);
  assert.equal(env.store.getState().downloadedPlaylists.p1.quality, 'flac');
  assert.deepEqual(progress.map(entry => entry && [entry.completed, entry.total]), [
    [0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 6], null,
  ]);
  assert.ok(env.notifications.some(entry => entry.show?.title === 'Convirtiendo Lista p1 a Opus 192' && entry.show.total === 6));
  assert.equal(env.notifications.at(-1).hide, 'Lista p1 · 2 de 6 convertidas a Opus 192');

  const { downloadedSongs } = env.store.getState();
  for (const original of untouched) assert.equal(downloadedSongs[original.song.id], original);
  assert.equal(env.fake.files.get(env.fake.cacheUri('broken.flac')).size, originalSize);
  assert.equal(env.fake.files.get(env.fake.cacheUri('small.flac')).size, smallerSize);
  assert.equal(env.fake.files.size, 6);
  const document = [...env.documents.values()].map(JSON.parse).find(value => value.original);
  assert.equal(document.original.quality, 'opus192');
  assert.equal(document.last.fileSize, outputSizes.opus192);
  assert.equal(document.last.via, 'playlist');
});

test('omitir una canción borrada durante la conversión no interrumpe el resto de la playlist', async () => {
  let signalEncoding;
  const encoding = new Promise(resolve => { signalEncoding = resolve; });
  let finishEncoding;
  const paused = new Promise(resolve => { finishEncoding = resolve; });
  const published = [];
  const env = setup({
    respond: () => ({ body: audioBody(8 * MB, Buffer.from('fLaC')) }),
    nativeAudio: fake => ({
      async transcode(input, output) {
        if (input.endsWith('/removed.flac')) {
          signalEncoding();
          await paused;
        }
        fake.putFile(output, 2 * MB, Buffer.from('OggS OpusHead OpusTags SUBSONIC_QUALITY=opus128'));
      },
      async publish(input, output) {
        published.push(output);
        fake.files.set(output, fake.files.get(input));
        fake.files.delete(input);
      },
    }),
  });
  await env.store.getState().loadDownloads();
  const songs = ['removed', 'remaining'].map(id => song(id, { suffix: 'flac' }));
  const { convertPlaylist, convertSong, downloadPlaylist, removeDownload } = env.store.getState();
  await downloadPlaylist(playlist('p1'), songs, { quality: 'flac' });
  published.length = 0;
  const conversion = convertPlaylist(playlist('p1'), songs, 'opus128');
  await encoding;
  await assert.rejects(convertPlaylist(playlist('p1'), songs, 'opus128'), /Ya se está convirtiendo/);
  await assert.rejects(convertSong('removed', 'opus128'), /Ya hay trabajo en curso/);

  const removal = removeDownload('removed');
  finishEncoding();
  await removal;
  const result = await conversion;
  assert.equal(result.converted, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed.length, 0);
  assert.deepEqual(published, [env.fake.cacheUri('remaining.flac')]);
  assert.deepEqual(downloadedIds(env), ['remaining']);
  assert.equal(env.fake.files.has(env.fake.cacheUri('removed.flac')), false);
  assert.equal(env.store.getState().playlistConversionProgress, null);
});
