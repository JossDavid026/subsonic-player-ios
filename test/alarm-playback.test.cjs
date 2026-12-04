const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const flush = () => new Promise(resolve => setImmediate(resolve));
const song = id => ({ id, title: id, artist: 'Artist', album: 'Album', duration: 60, suffix: 'mp3', path: `file:///${id}.mp3` });

function fixture(options = {}) {
  const calls = [];
  const hooks = {};
  const events = new Map();
  const state = { active: true, playing: 'playing', position: 0, volume: 1, track: 'one', mediaAudible: true, now: 1000 };
  const session = { sessionId: 'session-A', alarmId: 'A', muted: false, music: false,
    alarm: { id: 'A', mode: 'playlist', playlistId: 'p', snoozeEnabled: true, soundEnabled: true, ...options.alarm } };
  const songs = options.songs || [song('one')];
  const playerState = { isTrackPlayerReady: true, player: { queue: [] }, initTrackPlayer: async () => {
    calls.push(['init']); if (hooks.init) await hooks.init();
  } };
  const player = {
    getState: () => playerState,
    setState: update => Object.assign(playerState, typeof update === 'function' ? update(playerState) : update),
  };
  const invoke = name => async (...args) => { calls.push([name, ...args]); if (hooks[name]) await hooks[name](); };
  const trackPlayer = Object.fromEntries(['reset', 'add', 'play', 'pause', 'setVolume'].map(name => [name, invoke(name)]));
  Object.assign(trackPlayer, {
    getPlaybackState: async () => ({ state: state.playing }),
    getActiveTrack: async () => ({ id: state.track, alarmSessionId: session.sessionId }),
    getProgress: async () => ({ position: state.position }),
    getVolume: async () => state.volume,
    addEventListener: (event, callback) => { events.set(event, callback); return { remove: () => events.delete(event) }; },
  });
  const native = {
    isSessionActive: async () => state.active,
    prepareMusic: async () => { calls.push(['prepare']); if (hooks.prepare) await hooks.prepare(); return state.active; },
    confirmMusic: async () => { calls.push(['confirm']); return state.active && state.mediaAudible; },
    resumeTone: async () => { calls.push(['tone']); return state.active; },
    setSessionMuted: async (_, muted) => { calls.push(['muteNative', muted]); return state.active; },
    acknowledgeStop: invoke('ack'),
  };
  const config = { appMode: options.local ? 'local' : 'cloud', serverConfig: options.local ? null : { url: 'https://test' },
    loadConfig: invoke('config') };
  const cache = {
    getLocalUri: id => options.cached?.includes(id) ? `file:///cache/${id}.mp3` : null,
    getCoverArtUri: () => null,
  };
  const api = {
    setConfig: () => {},
    getPlaylist: async () => { calls.push(['playlist']); if (hooks.playlist) await hooks.playlist(); return { songs }; },
    getRandomSongs: async () => songs,
    getSong: async () => songs[0],
    getStreamUrl: id => { calls.push(['stream', id]); return `https://test/${id}.mp3`; },
  };
  const load = createLoader({
    'react-native': { NativeModules: { AlarmModule: native } },
    'react-native-track-player': { __esModule: true, default: trackPlayer, State: { Playing: 'playing' }, Event: { PlaybackError: 'error', PlaybackQueueEnded: 'end' } },
    '@react-native-community/netinfo': { fetch: async () => ({ isConnected: !options.offline, isInternetReachable: !options.offline }) },
    'expo-file-system': { File: class { constructor(path) { this.exists = !options.deleted?.includes(path); } } },
    '../api/subsonic': { subsonicApi: api },
    './CacheManager': { CacheManager: cache },
    '../store/configStore': { useConfigStore: { getState: () => config } },
    '../store/libraryStore': { useLibraryStore: { getState: () => ({ localSongs: songs }) } },
    '../store/localPlaylistStore': { useLocalPlaylistStore: { getState: () => ({ loadPlaylists: async () => {}, getPlaylist: () => ({ songs }) }) } },
    '../store/downloadStore': { useDownloadStore: { getState: () => ({ loadDownloads: invoke('downloads'),
      downloadedPlaylists: { p: { songs } }, downloadedSongs: Object.fromEntries(songs.map(s => [s.id, { song: s }])) }) } },
    '../store/playerStore': { usePlayerStore: player, endRadioForAlarm: invoke('endRadio') },
    '../store/sleepTimerStore': { useSleepTimerStore: { getState: () => ({ cancelTimer: () => calls.push(['cancelSleep']) }) } },
    '../features/radio/alarm': {
      selectAlarmRadioSongs: async input => {
        calls.push(['radio', input.hour, input.minute, input.offline]);
        if (hooks.radio) await hooks.radio();
        input.guard();
        return { songs, downloadedOnly: Boolean(options.radioDownloadedOnly) };
      },
    },
  }, {
    console: { warn() {} },
    Date: { now: () => state.now },
    // The monitor is advanced explicitly; bounded network timeouts still use real timers.
    setTimeout: (fn, ms) => ms === 1000 ? { monitor: fn } : setTimeout(fn, ms),
    clearTimeout: id => { if (!id?.monitor) clearTimeout(id); },
  });
  const { AlarmPlayback, withAlarmPlayerLock } = load('src/services/AlarmPlayback.ts');
  const audio = [];
  const playback = new AlarmPlayback(session, value => audio.push(value));
  return { playback, withAlarmPlayerLock, calls, hooks, events, state, audio, session, playerState };
}

test('Radio usa la hora programada, conserva la primera selección y toma el control de la cola', async () => {
  const h = fixture({ alarm: { mode: 'radio', hour: 18, minute: 55 }, songs: [song('one'), song('two')] });
  await h.playback.start();
  assert.deepEqual(h.calls.find(([name]) => name === 'radio'), ['radio', 18, 55, false]);
  const commands = h.calls.map(([name]) => name);
  assert.ok(commands.indexOf('endRadio') < commands.indexOf('reset'));
  assert.equal(h.calls.find(([name]) => name === 'add')[1].id, 'one');
  await h.playback.stop();
});

test('Radio en modo solo descargas usa exclusivamente los archivos locales', async () => {
  const h = fixture({ alarm: { mode: 'radio', hour: 7, minute: 0 }, radioDownloadedOnly: true,
    cached: ['one'], songs: [song('one'), song('two')] });
  await h.playback.start();
  assert.equal(h.calls.filter(([name]) => name === 'add').length, 1);
  assert.equal(h.calls.find(([name]) => name === 'add')[1].url, 'file:///cache/one.mp3');
  assert.ok(!h.calls.some(([name]) => name === 'stream'));
  await h.playback.stop();
});

test('Detener mientras Radio elige música invalida la selección pendiente', async () => {
  const h = fixture({ alarm: { mode: 'radio', hour: 22, minute: 30 } });
  const entered = deferred();
  const gate = deferred();
  h.hooks.radio = () => { entered.resolve(); return gate.promise; };
  const work = h.playback.start();
  await entered.promise;
  h.state.active = false;
  await h.playback.stop();
  gate.resolve();
  await work;
  assert.ok(!h.calls.some(([name]) => ['endRadio', 'reset', 'add', 'play'].includes(name)));
});

for (const action of ['Detener', 'Posponer']) {
  test(`${action} durante metadatos no vuelve a modificar ni reproducir la cola (H4)`, async () => {
    const h = fixture();
    const gate = deferred();
    h.hooks.playlist = () => gate.promise;
    const work = h.playback.start();
    await flush();
    h.state.active = false;
    await h.playback.stop();
    gate.resolve();
    await work;
    assert.equal(h.calls.some(([name]) => ['reset', 'add', 'play'].includes(name)), false);
  });
}

for (const stage of ['init', 'reset', 'add', 'setVolume', 'prepare', 'play']) {
  test(`invalidación durante ${stage}: no hay órdenes posteriores y pause sigue a la orden enviada (H4)`, async () => {
    const h = fixture();
    const entered = deferred(); const gate = deferred();
    h.hooks[stage] = () => { entered.resolve(); return gate.promise; };
    const work = h.playback.start();
    await entered.promise;
    h.state.active = false;
    const stopping = h.playback.stop();
    gate.resolve();
    await Promise.all([work, stopping]);
    const commands = h.calls.map(([name]) => name);
    assert.equal(commands.filter(name => name === 'play').length, stage === 'play' ? 1 : 0);
    assert.equal(commands.at(-1), 'ack');
    assert.ok(commands.lastIndexOf('pause') > commands.indexOf(stage));
  });
}

test('una sesión invalidada nativamente se descarta aunque no llegue el evento JS (H4/H6)', async () => {
  const h = fixture(); const gate = deferred();
  h.hooks.playlist = () => gate.promise;
  const work = h.playback.start(); await flush();
  h.state.active = false; gate.resolve(); await work;
  assert.equal(h.calls.some(([name]) => name === 'play'), false);
  await h.playback.stop();
});

test('play resuelto y Playing sin avance conservan el respaldo; avance real permite relevo (H3)', async () => {
  const h = fixture(); await h.playback.start();
  assert.equal(h.calls.some(([name]) => name === 'confirm'), false);
  await h.playback.checkProgress(); await h.playback.checkProgress();
  assert.equal(h.calls.some(([name]) => name === 'confirm'), false);
  h.state.position = 1; await h.playback.checkProgress();
  assert.deepEqual(h.audio, ['music']);
  await h.playback.stop();
});

for (const state of ['buffering', 'error', 'ended', 'paused']) {
  test(`tras relevo, ${state} recupera el tono (H3)`, async () => {
    const h = fixture(); await h.playback.start();
    await h.playback.checkProgress(); h.state.position = 1; await h.playback.checkProgress();
    h.state.playing = state; await h.playback.checkProgress();
    assert.equal(h.audio.at(-1), 'tone'); await h.playback.stop();
  });
}

test('error asíncrono y final de cola recuperan el respaldo (H3/H5)', async () => {
  const h = fixture(); await h.playback.start();
  h.events.get('error')(); await flush();
  h.events.get('end')(); await flush();
  assert.equal(h.calls.filter(([name]) => name === 'tone').length, 2);
  await h.playback.stop();
  assert.equal(h.events.size, 0);
});

test('Playing con posición congelada recupera tono tras tres segundos (H3)', async () => {
  const h = fixture(); await h.playback.start();
  await h.playback.checkProgress(); h.state.position = 1; await h.playback.checkProgress();
  assert.equal(h.audio.at(-1), 'music');
  h.state.now += 3001; await h.playback.checkProgress();
  assert.equal(h.audio.at(-1), 'tone'); await h.playback.stop();
});

test('se cancelan también los lotes restantes tras Detener (H4)', async () => {
  const h = fixture({ songs: Array.from({ length: 25 }, (_, i) => song(`s${i}`)) });
  const entered = deferred(); const gate = deferred(); let additions = 0;
  h.hooks.add = () => { if (++additions === 2) { entered.resolve(); return gate.promise; } };
  const work = h.playback.start(); await entered.promise;
  h.state.active = false; const stopping = h.playback.stop();
  gate.resolve(); await Promise.all([work, stopping]);
  assert.equal(additions, 2);
  assert.ok(h.calls.findIndex(([name]) => name === 'pause') > h.calls.findIndex(([name]) => name === 'play'));
});

test('volumen multimedia cero o pista ajena impiden entregar el audio (H3)', async () => {
  const h = fixture(); await h.playback.start();
  await h.playback.checkProgress(); h.state.position = 1; h.state.mediaAudible = false;
  await h.playback.checkProgress(); assert.equal(h.audio.at(-1), 'tone');
  h.state.mediaAudible = true; h.state.track = 'not-alarm'; h.state.position = 2;
  await h.playback.checkProgress(); assert.equal(h.audio.includes('music'), false);
  await h.playback.stop();
});

test('música apagada conserva tono y cancela temporizador sin pedir música (H12)', async () => {
  const h = fixture({ alarm: { soundEnabled: false } }); await h.playback.start();
  assert.equal(h.calls[0][0], 'cancelSleep');
  assert.equal(h.calls.some(([name]) => ['playlist', 'downloads', 'play', 'confirm'].includes(name)), false);
  await h.playback.stop();
});

test('solo tono reconecta y pausa una cola nativa aunque JS aún no conozca el reproductor (H12)', async () => {
  const h = fixture({ alarm: { soundEnabled: false } });
  h.playerState.isTrackPlayerReady = false;
  await h.playback.start();
  assert.ok(h.calls.some(([name]) => name === 'init'));
  assert.ok(h.calls.some(([name]) => name === 'pause'));
  assert.equal(h.calls.some(([name]) => ['add', 'play', 'playlist'].includes(name)), false);
  await h.playback.setMuted(true); await h.playback.stop();
  assert.equal(h.calls.some(([name]) => name === 'setVolume'), false);
});

test('Silenciar alcanza tono y TrackPlayer y se reinicia por sesión (H12)', async () => {
  const h = fixture(); await h.playback.start(); await h.playback.setMuted(true);
  assert.ok(h.calls.some(([name, value]) => name === 'muteNative' && value === true));
  assert.ok(h.calls.some(([name, value]) => name === 'setVolume' && value === 0));
  await h.playback.checkProgress(); h.state.position = 1; await h.playback.checkProgress();
  assert.equal(h.audio.includes('music'), false); await h.playback.stop();
  assert.deepEqual(h.calls.at(-2), ['setVolume', 1], 'no dejar mudo el reproductor normal tras detener');
  const next = fixture(); await next.playback.start();
  assert.ok(next.calls.some(([name, value]) => name === 'setVolume' && value === 1));
  await next.playback.stop();
});

test('sesión terminada sin evento JS detiene el monitor y pausa su cola (H6)', async () => {
  const h = fixture(); await h.playback.start();
  h.state.active = false; await h.playback.checkProgress();
  assert.ok(h.calls.some(([name]) => name === 'pause'));
  assert.equal(h.events.size, 0);
  const before = h.calls.length; await h.playback.checkProgress();
  assert.equal(h.calls.length, before);
});

test('biblioteca local usa song.path sin servidor ni red (H9)', async () => {
  const h = fixture({ local: true, offline: true }); await h.playback.start();
  assert.equal(h.calls.find(([name]) => name === 'add')[1].url, 'file:///one.mp3');
  assert.equal(h.calls.some(([name]) => ['stream', 'playlist', 'downloads'].includes(name)), false);
  await h.playback.stop();
});

test('playlist descargada sin red omite archivos eliminados y usa CacheManager público (H9)', async () => {
  const h = fixture({ offline: true, songs: [song('missing'), song('saved')], cached: ['saved'] });
  await h.playback.start();
  assert.equal(h.calls.find(([name]) => name === 'add')[1].url, 'file:///cache/saved.mp3');
  assert.equal(h.calls.some(([name]) => ['playlist', 'stream'].includes(name)), false);
  await h.playback.stop();
});

test('fallo de metadatos remotos usa la descarga disponible (H9)', async () => {
  const h = fixture({ cached: ['one'] });
  h.hooks.playlist = () => { throw new Error('network failed'); };
  await h.playback.start();
  assert.equal(h.calls.find(([name]) => name === 'add')[1].url, 'file:///cache/one.mp3');
  await h.playback.stop();
});

test('archivo local eliminado y caché vacía mantienen el tono (H9)', async () => {
  for (const options of [{ local: true, deleted: ['file:///one.mp3'] }, { offline: true }]) {
    const h = fixture(options); await h.playback.start();
    assert.equal(h.calls.some(([name]) => ['play', 'confirm'].includes(name)), false);
    await h.playback.stop();
  }
});

test('el relevo espera a que termine la restauración musical normal (H4)', async () => {
  const h = fixture(); const gate = deferred();
  const restoring = h.withAlarmPlayerLock(() => gate.promise);
  const work = h.playback.start(); await flush();
  assert.equal(h.calls.some(([name]) => name === 'reset'), false);
  gate.resolve(); await Promise.all([restoring, work]);
  assert.equal(h.calls.some(([name]) => name === 'play'), true);
  await h.playback.stop();
});
