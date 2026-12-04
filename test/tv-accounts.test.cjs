const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const secondId = '0123456789abcdef01234567';
const primary = { url: 'https://musica.example', username: 'david', password: 'example-primary' };
const second = { url: 'https://musica.example', username: 'sofia', password: 'example-secondary' };
const TV_ACCOUNTS_KEY = '@tv_accounts_v1';

function fixture({ legacy = true } = {}) {
  const raw = new Map(legacy ? [
    ['subsonic_app_mode', 'cloud'], ['playback_session_v1', '{"currentSong":"primera"}'],
    ['@downloaded_songs:guest', '{"same-id":"primary"}'],
  ] : []);
  const secrets = new Map(legacy ? [['subsonic_server_config', JSON.stringify(primary)]] : []);
  const actions = [];
  let allowPing = true;
  let allowReload = true;
  const stored = {
    async getItem(key) { return raw.get(key) ?? null; },
    async setItem(key, value) { raw.set(key, value); },
    async removeItem(key) { raw.delete(key); },
    async multiRemove(keys) { keys.forEach(key => raw.delete(key)); },
    async getAllKeys() { return [...raw.keys()]; },
  };
  const secure = {
    async getItemAsync(key) { return secrets.get(key) ?? null; },
    async setItemAsync(key, value) { secrets.set(key, value); },
    async deleteItemAsync(key) { secrets.delete(key); },
  };
  const boot = () => {
    const load = createLoader({
      '@react-native-async-storage/async-storage': stored,
      'expo-secure-store': secure,
      'react-native': { NativeModules: { TVAccountSession: {
        async reload() {
          actions.push('reload');
          if (!allowReload) throw new Error('no activity');
        },
      } } },
      '../api/subsonicClient': { SubsonicAPI: class { setConfig() {} async ping() { return allowPing; } } },
      '../utils/secureRandom': { randomHex: () => secondId },
      './playerStore': { usePlayerStore: { getState: () => ({
        async prepareForTVAccountSwitch() { actions.push('stop'); },
        cancelTVAccountSwitch() {},
      }) } },
      './downloadStore': { async flushPendingDownloadWrites() { actions.push('downloads'); } },
      './listeningStatsStore': { useListeningStatsStore: { getState: () => ({ async flush() { actions.push('listening'); } }) } },
      '../services/cacheIndex': { cacheIndex: { async flush() { actions.push('cache'); } } },
      '../services/RemotePlaybackAvailability': { async syncRemotePlaybackAvailability() { actions.push('remote'); } },
    });
    return {
      store: load('src/store/tvAccountsStore.ts').useTVAccountsStore,
      storage: load('src/services/tvAccountStorage.ts'),
      secure: load('src/services/tvAccountSecureStorage.ts').accountSecureStorage,
    };
  };
  return { boot, raw, secrets, actions, denyPing: () => { allowPing = false; }, denyReload: () => { allowReload = false; } };
}

test('la actualización muestra la cuenta anterior y conserva sus claves de reproducción', async () => {
  const env = fixture();
  const { store, storage } = env.boot();
  await store.getState().initialize();
  assert.equal(store.getState().inside, false);
  assert.deepEqual(store.getState().record.accounts.map(account => account.name), ['david']);
  await store.getState().select('primary');
  assert.equal(store.getState().inside, true);
  assert.equal(await storage.accountStorage.getItem('playback_session_v1'), '{"currentSong":"primera"}');
  assert.equal(storage.tvAccountDirectory('music_cache'), 'music_cache');
  assert.equal(env.actions.length, 0);
});

test('agregar la primera cuenta guarda el servidor y abre la biblioteca sin reiniciar', async () => {
  const env = fixture({ legacy: false });
  const { store } = env.boot();
  await store.getState().initialize();
  await store.getState().add(second, 'Sofía');
  assert.equal(store.getState().inside, true);
  assert.deepEqual(store.getState().record.accounts.map(account => account.name), ['Sofía']);
  assert.deepEqual(JSON.parse(env.secrets.get('subsonic_server_config')), second);
  assert.doesNotMatch(env.raw.get(TV_ACCOUNTS_KEY), /example-secondary/);
  assert.deepEqual(env.actions, []);
});

test('la selección cambia las claves sólo en el contexto siguiente y separa sesiones y descargas', async () => {
  const env = fixture();
  const first = env.boot();
  await first.store.getState().initialize();
  await first.store.getState().add(second, 'Sofía');
  assert.deepEqual(env.actions, ['remote', 'stop', 'downloads', 'listening', 'cache', 'reload']);
  assert.equal(await first.storage.accountStorage.getItem('@downloaded_songs:guest'), '{"same-id":"primary"}');

  const own = env.boot();
  await own.store.getState().initialize();
  assert.equal(own.store.getState().inside, true);
  assert.equal(own.store.getState().record.activeId, secondId);
  assert.equal(await own.storage.accountStorage.getItem('playback_session_v1'), null);
  assert.equal(await own.storage.accountStorage.getItem('@downloaded_songs:guest'), null);
  assert.deepEqual(JSON.parse(await own.secure.getItemAsync('subsonic_server_config')), second);
  assert.equal(own.storage.tvAccountDirectory('music_cache'), `music_cache.tv.${secondId}`);
  await own.storage.accountStorage.setItem('playback_session_v1', '{"currentSong":"segunda"}');
  await own.storage.accountStorage.setItem('@downloaded_songs:guest', '{"same-id":"secondary"}');
  assert.equal(await first.storage.accountStorage.getItem('playback_session_v1'), '{"currentSong":"primera"}');
  assert.equal(await first.storage.accountStorage.getItem('@downloaded_songs:guest'), '{"same-id":"primary"}');
  assert.ok(!(await first.storage.accountStorage.getAllKeys()).some(key => key.startsWith('@tv-account:')));

  const cold = env.boot();
  await cold.store.getState().initialize();
  assert.equal(cold.store.getState().inside, false, 'la selección sólo omite el selector durante el reinicio inmediato');
  assert.equal(cold.store.getState().record.accounts.length, 2);
  assert.equal(await cold.storage.accountStorage.getItem('playback_session_v1'), '{"currentSong":"segunda"}');
});

test('un servidor inválido y un reinicio fallido conservan la cuenta activa', async () => {
  const env = fixture();
  const current = env.boot();
  await current.store.getState().initialize();
  env.denyPing();
  await assert.rejects(current.store.getState().add(second), /No se pudo conectar/);
  assert.equal(current.store.getState().record.accounts.length, 1);
  assert.deepEqual(env.actions, []);

  const accepted = fixture();
  const app = accepted.boot();
  await app.store.getState().initialize();
  accepted.denyReload();
  await assert.rejects(app.store.getState().add(second), /no activity/);
  const record = JSON.parse(accepted.raw.get(TV_ACCOUNTS_KEY));
  assert.equal(record.activeId, 'primary');
  assert.equal(record.enterOnReload, undefined);
  assert.equal(record.accounts.length, 2);
  assert.equal(app.store.getState().busy, false);
});

test('una cuenta vinculada guarda el token en SecureStore y nunca en la lista de perfiles', async () => {
  const env = fixture();
  const current = env.boot();
  await current.store.getState().initialize();
  await current.store.getState().add(second, undefined, {
    token: 'example-linked-token',
    user: { id: 'account-2', email: 'sofia@example.com', name: 'Sofía', role: 'user' },
  });
  assert.equal(env.secrets.get(`tv.${secondId}.auth_token`), 'example-linked-token');
  assert.equal(env.secrets.get('auth_token'), undefined);
  assert.doesNotMatch(env.raw.get(TV_ACCOUNTS_KEY), /example-linked-token|example-secondary/);
  assert.equal(JSON.parse(env.raw.get(TV_ACCOUNTS_KEY)).accounts[1].name, 'Sofía');
});

test('un evento de cola vacía al arrancar y un evento tardío al cambiar de cuenta conservan la reanudación', async () => {
  const disk = new Map([['playback_session_v1', '{"currentSong":{"id":"before-restart"}}']]);
  const storeSubscription = { subscribe() {} };
  const api = { appMode: 'cloud' };
  const load = createLoader({
    'react-native': { Platform: { OS: 'ios' } },
    'react-native-track-player': {
      async getQueue() { return [{}]; },
      async pause() {},
      async getProgress() { return { position: 21 }; },
      async reset() {},
    },
    '../api/subsonic': { subsonicApi: api },
    '../services/CacheManager': { CacheManager: { cancelAllDownloads() {} } },
    '../services/tvAccountStorage': { accountStorage: {
      async setItem(key, value) { disk.set(key, value); },
      async removeItem(key) { disk.delete(key); },
    } },
    '../features/automix/stemsNative': {},
    './sleepTimerStore': {},
    './configStore': {},
    './themeStore': {},
    './widgetStore': {},
    './networkStore': { useNetworkStore: storeSubscription },
    './audioFxStore': { registerNormalizationListener() {} },
    '../services/WidgetPlayback': { hasLyricWidgetConsumer: () => false },
    '../services/WidgetLyrics': {},
    './lyricsStore': {},
    '../services/LyricsService': {},
    '../services/equalizerNative': {},
  });
  const player = load('src/store/playerStore.ts').usePlayerStore;
  await player.getState().persistPlaybackSession();
  assert.equal(JSON.parse(disk.get('playback_session_v1')).currentSong.id, 'before-restart');

  const track = { id: 'current', title: 'En escucha' };
  player.setState(state => ({
    isTrackPlayerReady: true,
    player: { ...state.player, currentSong: track, queue: [track], currentIndex: 0 },
  }));
  await player.getState().persistPlaybackSession();
  await player.getState().prepareForTVAccountSwitch();
  player.setState(state => ({ player: { ...state.player, currentSong: null, queue: [], currentIndex: -1 } }));
  await player.getState().persistPlaybackSession();
  assert.equal(JSON.parse(disk.get('playback_session_v1')).currentSong.id, 'current');
  assert.equal(JSON.parse(disk.get('playback_session_v1')).position, 21000);
});

test('una cola de TV heredada cambia a streaming y conserva la pista activa y su posición', async () => {
  const calls = [];
  const legacy = { id: 'downloaded', title: 'En escucha', duration: 100, url: 'file:///music_cache/downloaded.mp3' };
  const online = { id: 'online', title: 'En línea', duration: 100, url: 'https://music.test/rest/stream?id=online' };
  const local = { id: 'local-only', url: 'file:///local.mp3', listeningSong: { id: 'local-only', title: 'Local', path: 'file:///local.mp3' } };
  let queue = [local, online, legacy];
  const subscription = { subscribe() {} };
  const load = createLoader({
    'react-native': { Platform: { OS: 'android', isTV: true }, DeviceEventEmitter: { addListener() {} } },
    'react-native-track-player': {
      State: { Playing: 'playing' }, Capability: {}, AppKilledPlaybackBehavior: {},
      Event: { PlaybackState: 0, PlaybackActiveTrackChanged: 1, PlaybackQueueEnded: 2, PlaybackProgressUpdated: 3, PlaybackError: 4 },
      async setupPlayer() {}, async updateOptions() {}, addEventListener() {},
      async getQueue() { return queue; },
      async getPlaybackState() { return { state: 'playing' }; },
      async getActiveTrackIndex() { return 2; },
      async getProgress() { return { position: 19 }; },
      async pause() { calls.push('pause'); },
      async setQueue(tracks) { queue = tracks; },
      async skip(index, position) { calls.push(['skip', index, position]); },
      async play() { calls.push('play'); },
    },
    '../api/subsonic': { subsonicApi: {
      getStreamUrl: id => `https://music.test/rest/stream?id=${id}`,
      getCoverArtUrl: () => null,
    } },
    '../services/CacheManager': { CacheManager: {
      getLocalUri() { throw new Error('La cola de TV no busca un archivo'); }, getCoverArtUri: () => null,
    } },
    '../services/tvAccountStorage': { accountStorage: { async getItem() { return null; } } },
    '../features/automix/stemsNative': {},
    './sleepTimerStore': {},
    './configStore': { useConfigStore: { getState: () => ({ getCloudFingerprint: () => 'source' }) } },
    './themeStore': { useThemeStore: subscription },
    './widgetStore': { useWidgetStore: subscription },
    './networkStore': { useNetworkStore: subscription },
    './audioFxStore': { registerNormalizationListener() {} },
    '../services/WidgetPlayback': { hasLyricWidgetConsumer: () => false, hasWidgetConsumers: () => false, observeWidgetConsumers() {} },
    '../services/WidgetLyrics': {},
    './lyricsStore': { useLyricsStore: subscription },
    '../services/LyricsService': {},
    '../services/equalizerNative': { syncEqAudioSession() {} },
  });
  const { usePlayerStore } = load('src/store/playerStore.ts');
  await Promise.all([usePlayerStore.getState().initTrackPlayer(), usePlayerStore.getState().initTrackPlayer()]);

  assert.equal(usePlayerStore.getState().isTrackPlayerReady, true);
  assert.deepEqual(queue.map(track => track.url), [online.url, 'https://music.test/rest/stream?id=downloaded']);
  assert.deepEqual(calls, ['pause', ['skip', 1, 19], 'play']);
  const { currentSong, currentIndex, position, isPlaying } = usePlayerStore.getState().player;
  assert.equal(currentSong.id, legacy.id);
  assert.equal(currentIndex, 1);
  assert.equal(position, 19000);
  assert.equal(isPlaying, true);
});
