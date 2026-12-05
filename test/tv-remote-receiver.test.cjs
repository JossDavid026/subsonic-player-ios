const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setImmediate: flush } = require('node:timers/promises');
const { createStore } = require('zustand/vanilla');
const { createLoader } = require('./helpers/load-typescript.cjs');

function receiverFixture({ foreground = true, mode = 'foreground' } = {}) {
  let nextCommand;
  let nextPoll;
  const polls = [];
  const operations = [];
  const auth = createStore(() => ({ token: 'paired-tv', isReady: true }));
  const player = createStore((set, get) => ({
    isTrackPlayerReady: true,
    player: { currentSong: { title: 'Canción', artist: 'Artista' }, queue: [{ title: 'Canción', artist: 'Artista' }], currentIndex: 0, isPlaying: true },
    async ensureNativeQueueSynced() {},
    async playFromPlaybackService() { operations.push('play'); },
    async pauseFromPlaybackService() {
      operations.push('pause');
      set({ player: { ...get().player, isPlaying: false } });
    },
    async playNext() { operations.push('next'); },
    async playPrevious() { operations.push('previous'); },
    async playQueueIndex(index) { operations.push(['select', index]); },
  }));
  const load = createLoader({
    'expo-crypto': { randomUUID },
    'react-native': {
      AppState: { currentState: foreground ? 'active' : 'background', addEventListener: () => ({ remove() {} }) },
      NativeModules: { TVRemoteVolume: {
        async getVolume() { return { min: 0, level: 7, max: 15 }; },
        async adjustVolume(direction) { operations.push(['volume', direction]); },
      } },
    },
    'react-native-track-player': { async getPlayWhenReady() { return player.getState().player.isPlaying; } },
    '../api/tvRemote': {
      TvRemoteError: Error,
      tvRemoteApi: {
        async receive(token, id, state, receipt) {
          polls.push({ token, id, state, receipt });
          const command = nextCommand ?? null;
          nextCommand = null;
          return { command };
        },
        async disconnect() { operations.push('disconnect'); },
      },
    },
    '../store/authStore': { useAuthStore: auth },
    '../store/configStore': { useConfigStore: createStore(() => ({ appMode: 'cloud', isConfigured: true })) },
    '../store/deviceStore': { useDeviceStore: createStore(() => ({ availabilityMode: mode, backgroundServiceActive: true })) },
    '../store/networkStore': { useNetworkStore: createStore(() => ({ isOffline: false })) },
    '../store/playerStore': { usePlayerStore: player },
  }, {
    setTimeout(callback) { nextPoll = callback; },
    clearTimeout() { nextPoll = null; },
  });
  return {
    stop: load('src/services/TvRemoteReceiver.ts').startTvRemoteReceiver(),
    async send(action) {
      const id = randomUUID();
      nextCommand = { id, action, remainingMs: 4_000 };
      nextPoll();
      await flush();
      return polls.at(-1).receipt;
    },
    polls, operations, player, auth,
  };
}

test('la TV usa el reproductor, informa la canción y aplica el volumen multimedia', async t => {
  const f = receiverFixture();
  t.after(f.stop);
  await flush();
  assert.equal(f.polls[0].token, 'paired-tv');
  assert.equal(f.polls[0].state.currentSong.title, 'Canción');
  assert.equal(f.polls[0].state.volume.source, 'system');
  for (const type of ['pause', 'play', 'next', 'previous']) assert.equal((await f.send({ type })).ok, true);
  assert.equal((await f.send({ type: 'volume', direction: -1 })).ok, true);
  assert.equal((await f.send({ type: 'select', index: 0, queueToken: f.polls[0].state.queueToken })).ok, true);
  assert.deepEqual(f.operations, ['pause', 'play', 'next', 'previous', ['volume', -1], ['select', 0]]);
});

test('la cola obsoleta y la reproducción privada se rechazan antes de actuar', async t => {
  const f = receiverFixture();
  t.after(f.stop);
  await flush();
  const { queueToken } = f.polls[0].state;
  f.player.setState({ player: { ...f.player.getState().player, queue: [{ title: 'Otra canción' }] } });
  assert.equal((await f.send({ type: 'select', index: 0, queueToken })).ok, false);
  f.player.setState({ player: { ...f.player.getState().player, radioPrivate: true } });
  assert.equal((await f.send({ type: 'next' })).ok, false);
  assert.equal(f.polls.at(-1).state.currentSong, null);
  assert.deepEqual(f.operations, []);
});

test('en segundo plano, confirma la pausa antes de retirar el receptor', async t => {
  const f = receiverFixture({ foreground: false, mode: 'playback' });
  t.after(f.stop);
  await flush();
  assert.equal((await f.send({ type: 'pause' })).ok, true);
  assert.deepEqual(f.operations, ['pause', 'disconnect']);
});

test('al cambiar de cuenta, se retira el receptor anterior y se usa una sesión nueva', async t => {
  const f = receiverFixture();
  t.after(f.stop);
  await flush();
  const previous = f.polls[0];
  f.auth.setState({ token: 'second-paired-tv' });
  await flush();
  assert.deepEqual(f.operations, ['disconnect']);
  assert.equal(f.polls.at(-1).token, 'second-paired-tv');
  assert.notEqual(f.polls.at(-1).id, previous.id);
});
