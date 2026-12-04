const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const load = createLoader();
const { PlaylistPreloader, songPreviewPosition } = load('src/features/playlistSnake/preload.ts');
const { SnakeSwipe } = load('src/features/playlistSnake/gestures.ts');
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const songs = Array.from({ length: 8 }, (_, index) => ({ id: `song-${index}`, duration: 181, title: `Canción ${index}` }));

test('elige la mitad de la canción y trata duraciones desconocidas o cortas', () => {
  assert.equal(songPreviewPosition(181), 90);
  assert.equal(songPreviewPosition(20), 10);
  for (const duration of [0, -2, NaN, Infinity]) assert.equal(songPreviewPosition(duration), 0);
});

test('los deslizamientos giran antes de soltar y admiten dos esquinas con el mismo dedo', () => {
  const swipe = new SnakeSwipe();
  assert.equal(swipe.move(3, -4), null);
  assert.equal(swipe.move(0, -16), 'up');
  assert.equal(swipe.move(-20, -16), 'left');
  assert.equal(swipe.move(-20, 4), 'down');
  swipe.reset();
  assert.equal(swipe.move(18, 0), 'right');
});

test('una diagonal ambigua y el temblor del dedo no provocan giros accidentales', () => {
  const swipe = new SnakeSwipe();
  assert.equal(swipe.move(13, 13), null);
  assert.equal(swipe.move(13, 22), 'down');
  assert.equal(swipe.move(15, 24), null);
  swipe.reset(100, 100);
  assert.equal(swipe.move(101, 102), null);
});

test('precarga sólo tres canciones con dos descargas simultáneas y prioriza la nueva comida', async () => {
  const started = [];
  const finish = new Map();
  let snapshot = {};
  const loader = new PlaylistPreloader({
    isReady: () => false,
    prepare: song => { started.push(song.id); return new Promise(resolve => finish.set(song.id, resolve)); },
    onChange: value => { snapshot = value; },
  });
  loader.setWindow(songs);
  await nextTurn();
  assert.deepEqual(started, ['song-0', 'song-1']);
  assert.deepEqual(Object.keys(snapshot), ['song-0', 'song-1', 'song-2']);
  loader.setWindow(songs.slice(3));
  finish.get('song-0')(true);
  await nextTurn();
  assert.deepEqual(started, ['song-0', 'song-1', 'song-3']);
  loader.dispose();
  finish.get('song-1')(true);
  finish.get('song-3')(true);
  await nextTurn();
  assert.equal(started.length, 3);
});

test('reutiliza archivos locales y permite reintentar tras recuperar la conexión', async () => {
  let online = false;
  let snapshot = {};
  const calls = [];
  const cached = new Set(['song-0']);
  const loader = new PlaylistPreloader({
    isReady: song => cached.has(song.id),
    prepare: async song => { calls.push(song.id); if (online) cached.add(song.id); return online; },
    onChange: value => { snapshot = value; },
  });
  loader.setWindow(songs.slice(0, 2));
  await nextTurn();
  assert.deepEqual(snapshot, { 'song-0': 'ready', 'song-1': 'streaming' });
  online = true;
  loader.setWindow(songs.slice(0, 2), true);
  await nextTurn();
  assert.deepEqual(calls, ['song-1', 'song-1']);
  assert.equal(snapshot['song-1'], 'ready');
  loader.dispose();
});

test('cerrar el juego descarta descargas aún no iniciadas y fallos no bloquean la cola', async () => {
  const started = [];
  const snapshots = [];
  const loader = new PlaylistPreloader({ isReady: () => false, prepare: async song => { started.push(song.id); throw new Error('Sin red'); }, onChange: value => snapshots.push(value) });
  loader.setWindow(songs);
  await nextTurn();
  assert.equal(started.length, 3);
  assert.ok(Object.values(snapshots.at(-1)).every(status => status === 'streaming'));
  loader.setWindow(songs.slice(4));
  loader.dispose();
  await nextTurn();
  assert.equal(started.length, 3);
});

function playerFixture() {
  const calls = [];
  let resolveUri = async () => 'file:///cache/song.mp3';
  const trackPlayer = Object.fromEntries(['pause', 'setQueue', 'setRepeatMode', 'skip', 'play', 'reset'].map(name => [name, async (...args) => { calls.push([name, ...args]); }]));
  const mocks = {
    'react-native-track-player': { ...trackPlayer, State: {}, Capability: {}, RepeatMode: { Off: 0 }, Event: {}, AppKilledPlaybackBehavior: {} },
    'react-native': { Platform: { OS: 'test' }, Alert: { alert: () => {} } },
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    '../api/subsonic': { subsonicApi: { getStreamUrl: () => 'https://music.test/stream', getCoverArtUrl: () => null, scrobble: async () => {} } },
    '../services/CacheManager': { CacheManager: { getLocalUri: () => null, getPlaybackUri: (...args) => resolveUri(...args), getCoverArtUri: () => null, cancelQueuedAutoDownloads: () => {} } },
    './sleepTimerStore': { handleSleepTimerTrackChange: () => {} },
    './themeStore': {}, './widgetStore': {},
    './networkStore': { useNetworkStore: { getState: () => ({ isOffline: false }), subscribe: () => {} } },
    './configStore': { useConfigStore: { getState: () => ({ getCloudFingerprint: () => 'cloud' }) } },
    './audioFxStore': { registerNormalizationListener: () => {} },
    './lyricsStore': { useLyricsStore: { getState: () => ({ loadSong: () => {} }) } },
    '../services/WidgetPlayback': { hasLyricWidgetConsumer: () => false, hasWidgetConsumers: () => false, observeWidgetConsumers: () => {}, syncWidgetPlayback: () => {} }, '../services/WidgetLyrics': {}, '../services/LyricsService': {}, '../services/equalizerNative': {},
  };
  const store = createLoader(mocks, { setTimeout: () => 1, clearTimeout: () => {} })('src/store/playerStore.ts').usePlayerStore;
  store.setState({ isTrackPlayerReady: true });
  return { store, calls, resolve: fn => { resolveUri = fn; } };
}

test('la reproducción del bocado posiciona antes de sonar y evita reset de 300 ms', async () => {
  const f = playerFixture();
  await f.store.getState().playSongPreview(songs[0], 90);
  assert.deepEqual(f.calls.map(([name]) => name), ['pause', 'setQueue', 'setRepeatMode', 'skip', 'play']);
  assert.deepEqual(f.calls.find(([name]) => name === 'skip'), ['skip', 0, 90]);
  assert.equal(f.calls.find(([name]) => name === 'setQueue')[1][0].url, 'file:///cache/song.mp3');
  assert.equal(f.store.getState().player.position, 90000);
  assert.equal(f.store.getState().player.queue.length, 1);
});

test('una preparación tardía no interrumpe la canción más reciente', async () => {
  const f = playerFixture();
  let finish;
  f.resolve(() => new Promise(resolve => { finish = resolve; }));
  const first = f.store.getState().playSongPreview(songs[0], 90);
  await nextTurn();
  f.resolve(async () => 'file:///cache/second.mp3');
  await f.store.getState().playSongPreview(songs[1], 90);
  finish('file:///cache/first.mp3');
  await first;
  assert.equal(f.calls.filter(([name]) => name === 'play').length, 1);
  assert.equal(f.store.getState().player.currentSong.id, 'song-1');
});
