const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('zustand/vanilla');
const { createLoader } = require('./helpers/load-typescript.cjs');

function fixture() {
  const auth = createStore(() => ({ token: 'session-A' }));
  const config = createStore(() => ({
    appMode: 'cloud', serverConfig: { url: 'https://music.example.test/library/', username: 'shared' },
  }));
  const waiting = [];
  const load = createLoader({
    './authStore': { useAuthStore: auth },
    './configStore': { useConfigStore: config },
    './auth': { AUTH_API_BASE: 'https://playlist-api.example.test' },
  }, {
    fetch: (url, options) => new Promise(resolve => waiting.push({
      url: new URL(url), method: options.method, token: options.headers.Authorization,
      finish: (body, status = 200) => resolve({ status, ok: status < 300, json: async () => body }),
    })),
  });
  return { auth, config, waiting, store: load('src/store/personalLibraryStore.ts').usePersonalLibraryStore };
}

const selections = (songs = []) => ({ songs, albums: [], artists: [] });

test('el cambio de cuenta o servidor descarta las selecciones y respuestas anteriores', async () => {
  const { auth, config, waiting, store } = fixture();
  const song = { id: 'song-in-A' };
  const get = () => store.getState();
  const oldLoad = get().load();
  const [old] = waiting;
  assert.equal(old.token, 'Bearer session-A');
  assert.equal(old.url.searchParams.get('server'), 'https://music.example.test/library');
  auth.setState({ token: 'session-B' });
  assert.deepEqual(get().selections, selections());
  const currentLoad = get().load();
  waiting[1].finish(selections([{ id: 'song-in-B' }]));
  await currentLoad;
  old.finish(selections([song]));
  await oldLoad;
  assert.deepEqual(get().selections, selections([{ id: 'song-in-B' }]));

  const removing = get().toggle('songs', 'song-in-B');
  assert.equal(waiting[2].method, 'DELETE');
  config.setState({ serverConfig: { url: 'https://music.example.test/different', username: 'shared' } });
  assert.deepEqual(get().pending, []);
  assert.deepEqual(get().selections, selections());
  waiting[2].finish(undefined, 204);
  assert.equal(await removing, false);
  config.setState({ appMode: 'local' });
  await get().load();
  assert.equal(waiting.length, 3);
});

test('una lectura iniciada antes de quitar la canción no la repone', async () => {
  const { waiting, store } = fixture();
  const song = { id: 'track' };
  const get = () => store.getState();
  const startup = get().load();
  waiting[0].finish(selections([song]));
  await startup;

  const refresh = get().load();
  const remove = get().toggle('songs', song.id);
  waiting[2].finish(undefined, 204);
  assert.equal(await remove, true);
  waiting[1].finish(selections([song]));
  await refresh;
  assert.equal(get().status, 'ready');
  assert.deepEqual(get().selections, selections());
});
