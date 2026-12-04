const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const song = (id, genre = 'Jazz') => ({
  id, title: `Pista ${id}`, artist: `Artista ${id}`, album: `Disco ${id}`, genre, duration: 120,
});

function television() {
  const storage = new Map();
  const requests = [];
  const recommendations = [];
  const mediaCalls = [];
  const remoteSongs = [song('a'), song('b'), song('c'), song('d')];
  const config = { appMode: 'cloud', serverConfig: { url: 'http://catalog.test', username: 'david' }, getCloudFingerprint: () => 'catalog' };
  const network = { isConnected: true, isOffline: true };
  const networkListeners = [];
  const store = (state, listeners = []) => ({ getState: () => state, subscribe: listener => listeners.push(listener) });
  const forbiddenMedia = () => {
    mediaCalls.push('acceso local');
    throw new Error('Radio para TV solo debe consultar metadatos remotos.');
  };

  function boot(accountId = 'primary') {
    storage.set('@tv_accounts_v1', JSON.stringify({ activeId: accountId, accounts: [{ id: accountId, name: 'TV', subtitle: '' }] }));
    const load = createLoader({
      'react-native': { Platform: { isTV: false }, NativeModules: { TVAccountSession: { isTVRelease: true } } },
      'expo-crypto': { randomUUID: () => 'tv-radio-test' },
      'expo-file-system/legacy': { getInfoAsync: forbiddenMedia },
      '@react-native-async-storage/async-storage': {
        getItem: async key => storage.get(key) ?? null,
        setItem: async (key, value) => storage.set(key, value),
        removeItem: async key => storage.delete(key),
      },
      '../../api/subsonic': { subsonicApi: {
        getRandomSongs: async () => { requests.push('sample'); return [song('seed'), song('local-1'), ...remoteSongs]; },
        getPlaylists: async () => [{ id: 'night', name: 'Jazz de noche' }],
        getPlaylist: async id => { requests.push(id); return { songs: remoteSongs.slice(0, 3) }; },
      } },
      '../../store/playerStore': { usePlayerStore: store({ player: { currentSong: song('seed') } }) },
      '../../store/configStore': { useConfigStore: store(config) },
      '../../store/authStore': { useAuthStore: store({ user: null }) },
      '../../store/networkStore': { useNetworkStore: store(network, networkListeners) },
      '../../store/downloadStore': { useDownloadStore: store({ loadDownloads: forbiddenMedia }) },
      '../../store/libraryStore': { useLibraryStore: store({}) },
      '../../store/localPlaylistStore': { useLocalPlaylistStore: store({ loadPlaylists: forbiddenMedia }) },
      '../../store/listeningStatsStore': { useListeningStatsStore: store({ scope: 'guest', years: {} }) },
      '../../store/personalLibraryStore': { usePersonalLibraryStore: store({ selections: { songs: [] } }) },
      '../../services/CacheManager': { CacheManager: { getLocalUri: forbiddenMedia, downloadSong: forbiddenMedia } },
      '../../services/lyrics': {},
      '../mashup/native': { bridge: { cachedProfile: forbiddenMedia, inspect: forbiddenMedia } },
      './playback': {
        subscribeRadioPlayback: () => {},
        beginRadioPlayback: async () => {},
        endRadioPlayback: async () => {},
        setRadioNext: async (_, next, localUri) => { assert.equal(localUri, undefined); recommendations.push(next?.id ?? null); },
      },
    });
    return { load, ready: load('src/services/tvAccountStorage.ts').prepareTVStorageScope() };
  }

  const setConnected = isConnected => {
    const previous = { ...network };
    network.isConnected = isConnected;
    networkListeners.forEach(listener => listener(network, previous));
  };
  return { boot, requests, recommendations, mediaCalls, setConnected, storage };
}

async function until(matches) {
  for (let tries = 0; tries < 180; tries++) {
    if (matches()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Radio no alcanzó el estado esperado.');
}

test('Radio TV usa el catálogo LAN, aplica personalidad y horario y mantiene las preferencias por perfil', async t => {
  const tv = television();
  const account = 'b'.repeat(24);
  const { load, ready } = tv.boot(account);
  await ready;
  const { useRadio } = load('src/features/radio/runtime.ts');
  const get = useRadio.getState;
  await get().initialize();
  t.after(() => get().stop());

  await get().configure({ downloadedOnly: true, personality: 'exploratory' });
  await get().setMoment('night');
  assert.equal(get().settings.downloadedOnly, false);
  await get().start();
  await until(() => !get().busy && get().recommendations.length === 3);
  assert.ok(tv.requests.includes('sample'));
  assert.ok(get().recommendations.every(pick => !['seed', 'local-1'].includes(pick.song.id)));
  assert.equal(get().metrics.reads, 0);

  const { catalogScope } = load('src/features/mashup/catalog.ts');
  const key = `@radio/1/${catalogScope()}/session`;
  const evaluation = JSON.parse(tv.storage.get(`@tv-account:${account}:${key}`)).evaluation;
  assert.equal(evaluation.context.moment, 'night');
  assert.equal(evaluation.settings.personality, 'exploratory');
  assert.equal(tv.storage.has(key), false);

  await get().configure({ scope: 'playlists', playlistIds: ['night'] });
  assert.deepEqual(new Set(get().recommendations.map(pick => pick.song.id)), new Set(['a', 'b', 'c']));
  assert.ok(get().recommendations.every(pick => pick.components.playlistBias > 0));
  await get().setMoment('afternoon');
  assert.ok(get().recommendations.every(pick => pick.components.playlistBias === 0));
  const alternative = get().recommendations[2].song.id;
  await get().choose(alternative);
  assert.equal(tv.recommendations.at(-1), alternative);

  tv.setConnected(false);
  await until(() => !get().busy && get().recommendations.length === 0);
  assert.match(get().message, /conexión al servidor/);
  assert.equal(tv.recommendations.at(-1), null);
  tv.setConnected(true);
  await until(() => !get().busy && get().recommendations.length === 3);

  const other = tv.boot();
  await other.ready;
  const otherRadio = other.load('src/features/radio/runtime.ts').useRadio.getState;
  await otherRadio().initialize();
  assert.equal(otherRadio().settings.personality, 'dynamic');
  assert.equal(otherRadio().active, false);
  assert.deepEqual(tv.mediaCalls, []);
});
