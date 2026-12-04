const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('zustand/vanilla');
const { createLoader } = require('./helpers/load-typescript.cjs');

function fixture() {
  let now = new Date(2026, 8, 15, 12).getTime();
  let nativeIndex = 0;
  const initialTime = now;
  const events = new Map();
  const appEvents = new Set();
  const records = [];
  const song = { id: 'first', title: 'Primera', artist: 'Artista', album: 'Álbum', duration: 180, parent: '', isDir: false };
  const track = { ...song, listeningSong: song, listeningSource: 'original-server' };
  const eventNames = ['PlaybackActiveTrackChanged', 'PlaybackState', 'PlaybackProgressUpdated', 'PlaybackQueueEnded'];
  const Event = Object.fromEntries(eventNames.map(name => [name, name]));
  const stats = createStore(() => ({
    ready: true, scope: 'a@example.test',
    recordListening: (...record) => records.push(record),
  }));
  const player = {
    addEventListener: (name, listener) => {
      if (!events.has(name)) events.set(name, []);
      events.get(name).push(listener);
    },
    getActiveTrack: async () => track,
    getActiveTrackIndex: async () => nativeIndex,
    getPlaybackState: async () => ({ state: 'playing' }),
    getProgress: async () => ({ position: 0 }),
  };
  const load = createLoader({
    'react-native-track-player': { ...player, Event, State: { Playing: 'playing' } },
    'react-native': { Platform: { isTV: false }, AppState: { addEventListener: (_name, listener) => { appEvents.add(listener); return { remove: () => appEvents.delete(listener) }; } } },
    '../store/listeningStatsStore': { useListeningStatsStore: stats },
    '../store/authStore': { useAuthStore: { getState: () => ({ token: null, user: null }) } },
    '../store/configStore': { useConfigStore: { getState: () => ({ getCloudFingerprint: () => 'changed-server' }) } },
    '../store/networkStore': { useNetworkStore: { getState: () => ({ isOffline: true }) } },
  }, { Date: class extends Date { static now() { return now; } } });
  return {
    start: load('src/services/ListeningRecorder.ts').startListeningRecorder,
    events, records, song, track, stats,
    at: seconds => { now = initialTime + seconds * 1000; },
    emit: (name, value) => {
      if (name === Event.PlaybackActiveTrackChanged) nativeIndex = value.index;
      events.get(name).forEach(listener => listener(value));
    },
    app: state => appEvents.forEach(listener => listener(state)),
    total: () => records.reduce((sum, [, seconds]) => sum + seconds, 0),
  };
}

test('el servicio registra una vez y sigue contando con la aplicación en segundo plano', async () => {
  const f = fixture();
  await f.start();
  await f.start();
  assert.ok([...f.events.values()].every(listeners => listeners.length === 1));
  for (let second = 1; second <= 35; second++) {
    f.at(second);
    f.emit('PlaybackProgressUpdated', { track: 0, position: second });
    if (second === 15) {
      f.app('background');
      assert.equal(f.total(), 15);
    }
  }
  f.at(36);
  f.emit('PlaybackActiveTrackChanged', { lastTrack: f.track, lastPosition: 36, index: 1, track: { ...f.track, id: 'second', listeningSong: { ...f.song, id: 'second' } } });
  assert.equal(f.total(), 36);
  assert.equal(f.records.reduce((sum, [, , plays]) => sum + plays, 0), 1);
  assert.ok(f.records.every(([song, , , , source, scope]) => song.id === 'first' && source === 'original-server' && scope === 'a@example.test'));
});

test('ignora eventos de otra pista y conserva la escucha al reordenar la cola', async () => {
  const f = fixture();
  await f.start();
  for (let second = 1; second <= 15; second++) {
    f.at(second);
    f.emit('PlaybackProgressUpdated', { track: 0, position: second });
  }
  f.emit('PlaybackActiveTrackChanged', { lastTrack: f.track, lastPosition: 15, index: 4, track: f.track });
  f.at(16);
  f.emit('PlaybackProgressUpdated', { track: 0, position: 100 });
  for (let second = 16; second <= 35; second++) {
    f.at(second);
    f.emit('PlaybackProgressUpdated', { track: 4, position: second });
  }
  f.emit('PlaybackState', { state: 'paused' });
  f.at(65);
  f.emit('PlaybackProgressUpdated', { track: 4, position: 35 });
  assert.equal(f.total(), 35);
  assert.equal(f.records.reduce((sum, [, , plays]) => sum + plays, 0), 1);
});


test('sin pendientes no hay temporizador; nueva escucha, reconexión y foreground sí sincronizan', async () => {
  let now = 1_000_000, id = 0;
  const timers = new Map(), listeners = new Set(), calls = [];
  const auth = createStore(() => ({ token: 'token', user: { email: 'a@example.test' } }));
  const network = createStore(() => ({ isOffline: false }));
  const stats = createStore(() => ({ ready: true, buckets: {}, flush: async () => {},
    sync: async (...args) => { calls.push(args); stats.setState({ buckets: {} }); },
  }));
  const load = createLoader({
    'react-native': { Platform: { isTV: false }, AppState: { addEventListener: (_, fn) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; } } },
    'react-native-track-player': {},
    '../store/listeningStatsStore': { useListeningStatsStore: stats },
    '../store/authStore': { useAuthStore: auth },
    '../store/configStore': {},
    '../store/networkStore': { useNetworkStore: network },
  }, { Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; },
    clearTimeout: key => timers.delete(key),
    setInterval: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; },
    clearInterval: key => timers.delete(key),
  });
  const stop = load('src/services/ListeningRecorder.ts').startListeningSync();
  assert.equal(calls.length, 1); assert.equal(calls[0][3], true);
  now += 3_600_000;
  assert.equal(timers.size, 0); assert.equal(calls.length, 1);
  stats.setState({ buckets: { one: { seconds: 10, syncedSeconds: 0, plays: 0, syncedPlays: 0 } } });
  assert.equal(timers.size, 1);
  const [key, task] = [...timers][0]; timers.delete(key); now = task.at; task.fn();
  assert.equal(calls.length, 2); assert.equal(calls[1][3], false); assert.equal(timers.size, 0);
  network.setState({ isOffline: true });
  stats.setState({ buckets: { two: { seconds: 5, syncedSeconds: 0, plays: 0, syncedPlays: 0 } } });
  assert.equal(timers.size, 0);
  network.setState({ isOffline: false }); assert.equal(calls.length, 3); assert.equal(calls[2][3], false);
  listeners.forEach(fn => fn('active')); assert.equal(calls.length, 4); assert.equal(calls[3][3], true);
  stop(); assert.equal(timers.size, 0);
});
