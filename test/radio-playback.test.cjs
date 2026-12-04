const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const SONGS = ['one', 'two', 'three', 'four', 'five'].map(id => ({
    id, title: id, album: 'Disco', artist: 'Artista', duration: 100, parent: '', isDir: false,
}));
const [first, seed, later, recommendation, another] = SONGS;
const Event = Object.fromEntries([
    'PlaybackState', 'PlaybackActiveTrackChanged', 'PlaybackQueueEnded', 'PlaybackError', 'PlaybackProgressUpdated',
    'RemotePlay', 'RemotePause', 'RemoteStop', 'RemoteNext', 'RemotePrevious', 'RemoteSeek',
].map(event => [event, event]));
const State = Object.fromEntries(['Playing', 'Paused', 'Stopped', 'None', 'Ended', 'Error'].map(state => [state, state]));
const RepeatMode = { Off: 0, Queue: 1, Track: 2 };
const settle = () => new Promise(setImmediate);

function fixture({ scope = 'first-scope', disk = new Map(), queue = [], index, position = 0, state = State.Paused, television = false } = {}) {
    let nativeQueue = [...queue];
    let nativeIndex = index;
    let nativePosition = position;
    let nativeState = state;
    let now = Date.now();
    let resolveLocal = songId => `file:///${songId}.flac`;
    let resolveStream = async (_song, url) => url;
    let fileReadable = true;
    let replacementError;
    let deviceEnabled = false;
    let sleepWaiting = false;
    let timeoutId = 0;
    const listeners = new Map();
    const calls = [];
    const records = [];
    const scrobbles = [];
    const streamRequests = [];
    const documentWrites = [];
    const heartbeats = [];
    const device = { availabilityMode: 'foreground', connected: false };
    const timers = new Map();
    const emit = (event, value) => Promise.all((listeners.get(event) ?? []).map(listener => listener(value)));
    const setState = nextState => {
        nativeState = nextState;
        void emit(Event.PlaybackState, { state: nextState });
    };
    const changeTrack = (nextIndex, nextPosition = 0) => {
        const lastIndex = nativeIndex;
        const lastTrack = nativeQueue[nativeIndex];
        const lastPosition = nativePosition;
        nativeIndex = nextIndex;
        nativePosition = nextPosition;
        void emit(Event.PlaybackActiveTrackChanged, {
            index: nextIndex, lastIndex, lastTrack, track: nativeQueue[nextIndex], lastPosition,
        });
    };
    const native = {
        Event, State, RepeatMode, Capability: {}, AppKilledPlaybackBehavior: {},
        setupPlayer: async () => {},
        updateOptions: async () => {},
        addEventListener(event, listener) {
            const registered = listeners.get(event) ?? [];
            registered.push(listener);
            listeners.set(event, registered);
        },
        getQueue: async () => [...nativeQueue],
        getActiveTrackIndex: async () => nativeIndex,
        getActiveTrack: async () => nativeQueue[nativeIndex],
        getProgress: async () => ({ position: nativePosition, duration: nativeQueue[nativeIndex]?.duration ?? 0 }),
        getPlaybackState: async () => ({ state: nativeState }),
        add: async tracks => {
            calls.push(['add', tracks.map(track => track.id)]);
            nativeQueue.push(...tracks);
            if (nativeIndex === undefined && tracks.length) changeTrack(0);
        },
        setQueue: async tracks => {
            if (replacementError) {
                const error = replacementError;
                replacementError = undefined;
                throw error;
            }
            calls.push(['setQueue', tracks.map(track => track.id)]);
            nativeQueue = [...tracks];
            changeTrack(tracks.length ? 0 : undefined);
        },
        remove: async indexes => {
            calls.push(['remove', [...indexes]]);
            const previous = nativeQueue[nativeIndex];
            nativeQueue = nativeQueue.filter((_, candidate) => !indexes.includes(candidate));
            const active = nativeQueue.indexOf(previous);
            nativeIndex = active >= 0 ? active : undefined;
        },
        skip: async (target, seek) => {
            assert.ok(nativeQueue[target], `native skip index ${target} must exist`);
            calls.push(['skip', target, seek]);
            changeTrack(target, seek);
        },
        move: async (from, to) => {
            calls.push(['move', from, to]);
            const previous = nativeQueue[nativeIndex];
            const [moved] = nativeQueue.splice(from, 1);
            nativeQueue.splice(to, 0, moved);
            nativeIndex = nativeQueue.indexOf(previous);
        },
        skipToNext: async () => native.skip(nativeIndex + 1),
        setRepeatMode: async mode => calls.push(['repeatMode', mode]),
        play: async () => { calls.push(['play']); setState(State.Playing); },
        pause: async () => { calls.push(['pause']); setState(State.Paused); },
        stop: async () => { calls.push(['stop']); setState(State.Stopped); },
        reset: async () => { calls.push(['reset']); nativeQueue = []; nativeIndex = undefined; setState(State.None); },
        seekTo: async seek => { calls.push(['seek', seek]); nativePosition = seek; },
    };
    const asyncStorage = {
        getItem: async key => disk.get(key) ?? null,
        setItem: async (key, value) => {
            assert.ok(Buffer.byteLength(value) < 2_000_000, 'AsyncStorage must not store the full large queue');
            disk.set(key, value);
        },
        removeItem: async key => { disk.delete(key); },
    };
    const load = createLoader({
        'react-native-track-player': native,
        'react-native': {
            Platform: { OS: 'test', isTV: television }, Alert: { alert() {} },
            AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
        },
        '../api/subsonic': { subsonicApi: {
            appMode: 'cloud', getStreamUrl: id => { streamRequests.push(id); return `https://media.test/${id}`; }, getCoverArtUrl: () => null,
            scrobble: async id => { scrobbles.push(id); },
        } },
        '../services/CacheManager': { CacheManager: {
            getLocalUri: songId => resolveLocal(songId), getPlaybackUri: (...args) => resolveStream(...args),
            getCoverArtUri: () => null, _touchEntry: async () => {},
            cancelQueuedAutoDownloads() {}, cancelDownload() {}, cancelAllDownloads() {},
        } },
        '../features/automix/stemsNative': {},
        '../features/mashup/catalog': { catalogScope: () => scope },
        '../features/mashup/native': {},
        'expo-file-system/legacy': { getInfoAsync: async () => ({ exists: fileReadable, isDirectory: false }) },
        './sleepTimerStore': {
            handleSleepTimerTrackChange: () => { if (sleepWaiting) void native.pause(); sleepWaiting = false; },
            useSleepTimerStore: { getState: () => ({ waitingForSongEnd: sleepWaiting }) },
        },
        '../store/sleepTimerStore': { checkSleepTimerExpiry() {} },
        './themeStore': {}, './widgetStore': {},
        './networkStore': { useNetworkStore: { getState: () => ({ isOffline: false }), subscribe: () => {} } },
        '../store/networkStore': { useNetworkStore: { getState: () => ({ isOffline: true }) } },
        './configStore': { useConfigStore: { getState: () => ({ getCloudFingerprint: () => scope }) } },
        '../store/configStore': { useConfigStore: {
            getState: () => ({ getCloudFingerprint: () => scope, appMode: 'cloud', isConfigured: true }),
            subscribe: () => () => {},
        } },
        '../store/authStore': { useAuthStore: {
            getState: () => ({ token: deviceEnabled ? 'test-token' : null, user: null, isReady: true }),
            subscribe: () => () => {},
        } },
        '../store/deviceStore': { useDeviceStore: {
            getState: () => device, setState: state => Object.assign(device, state), subscribe: () => () => {},
        } },
        '../api/auth': { AUTH_API_BASE: 'https://media.test' },
        '../api/devices': {
            createDeviceWsTicket: async () => { throw new Error('socket no disponible en la prueba'); },
            deviceRequest: async (_token, path, body) => {
                if (path.endsWith('/heartbeat')) heartbeats.push(body.state);
                return { commands: [], devices: [] };
            },
        },
        '../store/listeningStatsStore': { useListeningStatsStore: {
            getState: () => ({ ready: true, scope, recordListening: (...record) => records.push(record) }),
            subscribe() {},
        } },
        './audioFxStore': { registerNormalizationListener: () => {}, useAudioFxStore: { getState: () => ({ applyNormalization() {} }) } },
        './lyricsStore': { useLyricsStore: { getState: () => ({ loadSong() {} }) } },
        '../services/tvAccountStorage': { accountStorage: asyncStorage },
        './tvAccountStorage': { accountStorage: asyncStorage },
        '../services/documentStorage': {
            readDocument: async key => disk.get(`document:${key}`) ?? null,
            writeDocument: async (key, raw) => { documentWrites.push(key); disk.set(`document:${key}`, raw); },
            removeDocument: async key => { disk.delete(`document:${key}`); },
        },
        '../services/WidgetPlayback': { hasLyricWidgetConsumer: () => false },
        '../services/WidgetLyrics': {}, '../services/LyricsService': {},
        '../services/equalizerNative': { syncEqAudioSession: async () => {} },
    }, {
        console: { log() {}, warn: console.warn, error: console.error },
        Date: class extends Date { static now() { return now; } },
        setTimeout: (callback, delay) => { timers.set(++timeoutId, { callback, delay }); return timeoutId; },
        clearTimeout: id => timers.delete(id),
    });
    const store = load('src/store/playerStore.ts').usePlayerStore;
    const playback = load('src/features/radio/playback.ts');
    const events = [];
    playback.subscribeRadioPlayback(event => events.push([event.kind, event.song.id]));
    return {
        store, calls, events, playback, disk, emit, listeners, scrobbles, records, native, streamRequests, documentWrites, heartbeats,
        failNextReplacement: error => { replacementError = error; },
        removeLocalFile: () => { fileReadable = false; },
        setScope: nextScope => { scope = nextScope; },
        setQuietAtEnd: () => { sleepWaiting = true; },
        prepareSong: resolver => {
            resolveLocal = id => id === recommendation.id ? null : `file:///${id}.flac`;
            resolveStream = resolver;
        },
        async setup(logicalQueue) {
            await store.getState().initTrackPlayer();
            if (logicalQueue) store.setState(current => ({
                player: {
                    ...current.player, queue: logicalQueue, originalQueue: [later, first, seed],
                    currentSong: seed, currentIndex: 1, position: nativePosition * 1000,
                    duration: 100_000, shuffleMode: true, shuffleOrder: [first.id, seed.id, later.id],
                    shufflePointer: 1, repeatMode: 'all',
                },
            }));
        },
        async naturalEnd() {
            nativePosition = nativeQueue[nativeIndex].duration;
            if (nativeQueue[nativeIndex + 1]) changeTrack(nativeIndex + 1);
            else {
                setState(State.Ended);
                await emit(Event.PlaybackQueueEnded, { track: nativeIndex, position: nativePosition });
            }
            await settle();
        },
        async progress(seconds) {
            now += 1000;
            nativePosition = seconds;
            await emit(Event.PlaybackProgressUpdated, { track: nativeIndex, position: seconds, duration: 100 });
        },
        async advanceScrobbleTimers() {
            for (const [id, timer] of timers) {
                if (timer.delay !== 30000) continue;
                timers.delete(id);
                timer.callback();
            }
            await settle();
        },
        startRecorder: () => load('src/services/ListeningRecorder.ts').startListeningRecorder(),
        startService: () => load('src/services/PlaybackService.ts').PlaybackService(),
        startDevice() {
            deviceEnabled = true;
            return load('src/services/DeviceAgent.ts').startDeviceAgent();
        },
    };
}

const storedTrack = song => ({ ...song, listeningSong: song, url: `file:///${song.id}.flac` });
const makeFixture = (options = {}) => fixture({
    queue: [first, seed, later].map(storedTrack), index: 1, position: 35, state: State.Playing, ...options,
});
const ids = queue => queue.map(item => item.id);

test('la Radio releva la pista actual sin reiniciarla y restaura toda la cola y sus modos', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    assert.equal(f.store.getState().player.radioPrivate, true);
    assert.equal(f.store.getState().player.radioTrack, false);
    assert.deepEqual(ids(await f.native.getQueue()), [seed.id]);
    assert.ok(!f.calls.some(([operation]) => ['reset', 'setQueue', 'seek', 'play'].includes(operation)));
    await f.playback.setRadioNext('station', recommendation);
    assert.equal((await f.native.getQueue())[1].radioSessionId, 'station');
    await f.naturalEnd();
    assert.equal(f.store.getState().player.currentSong.id, recommendation.id);
    assert.equal(f.store.getState().player.radioTrack, true);
    assert.deepEqual(ids(f.store.getState().player.queue), [first.id, seed.id, later.id]);
    assert.deepEqual(f.events, [['completed', seed.id], ['current', recommendation.id], ['played', recommendation.id]]);
    await f.progress(14);
    await f.playback.endRadioPlayback('station');
    const restored = f.store.getState().player;
    assert.deepEqual(ids(restored.queue), [first.id, seed.id, later.id]);
    assert.deepEqual(ids(restored.originalQueue), [later.id, first.id, seed.id]);
    assert.deepEqual([...restored.shuffleOrder], [first.id, seed.id, later.id]);
    assert.equal(restored.shufflePointer, 1);
    assert.equal(restored.repeatMode, 'all');
    assert.equal(restored.shuffleMode, true);
    assert.equal(restored.currentIndex, 1);
    assert.equal(restored.position, 35000);
    assert.equal((await f.native.getActiveTrack()).id, seed.id);
    assert.ok((await f.native.getQueue()).every(track => !track.radioSessionId));
    assert.deepEqual(f.events.slice(-2), [['partial', recommendation.id], ['stop', recommendation.id]]);
});

test('la cola manual conserva todas sus pistas al editar y un candidato tardío queda invalidado', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    let release;
    f.prepareSong(() => new Promise(resolve => { release = resolve; }));
    const pending = f.playback.setRadioNext('station', recommendation);
    await settle();
    await f.store.getState().reorderQueue(2, 0);
    release('https://media.test/late');
    await pending;
    assert.deepEqual(ids(f.store.getState().player.queue), [later.id, first.id, seed.id]);
    assert.equal(f.store.getState().player.currentSong.id, seed.id);
    assert.equal(f.store.getState().player.currentIndex, 2);
    assert.equal(f.disk.has('radio_playback_v1'), false);
    assert.ok((await f.native.getQueue()).every(track => !track.radioSessionId));
});

test('Siguiente en controles remotos emite skip una sola vez y Anterior repite', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.startService();
    await f.startService();
    assert.equal(f.listeners.get(Event.RemoteNext).length, 1);
    await f.playback.beginRadioPlayback('station');
    await f.playback.setRadioNext('station', recommendation);
    await f.emit(Event.RemoteNext);
    await settle();
    await f.emit(Event.RemotePrevious);
    await settle();
    assert.deepEqual(f.events, [['skip', seed.id], ['current', recommendation.id], ['played', recommendation.id], ['repeat', recommendation.id]]);
    assert.equal(f.store.getState().player.position, 0);
    assert.equal(f.store.getState().player.radioPrivate, true);
});

test('el fin nativo espera un candidato y una pausa durante la espera evita reanudar', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    await f.naturalEnd();
    assert.deepEqual(f.events, [['completed', seed.id]]);
    await f.store.getState().pauseFromPlaybackService();
    await f.playback.setRadioNext('station', recommendation);
    assert.equal((await f.native.getActiveTrack()).id, recommendation.id);
    assert.equal((await f.native.getPlaybackState()).state, State.Paused);
    assert.deepEqual(f.events, [['completed', seed.id], ['current', recommendation.id]]);
    await f.store.getState().playFromPlaybackService();
    assert.deepEqual(f.events.at(-1), ['played', recommendation.id]);
    await f.naturalEnd();
    await f.playback.setRadioNext('station', another);
    assert.equal((await f.native.getPlaybackState()).state, State.Playing);
    assert.deepEqual(f.events.slice(-3), [['completed', recommendation.id], ['current', another.id], ['played', another.id]]);
});

test('restaura una estación en frío pausada y una estación nativa viva sin reconstruirla', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    await f.playback.setRadioNext('station', recommendation);
    await f.naturalEnd();
    await f.progress(30);
    await settle();
    const disk = new Map(f.disk);
    const cold = fixture({ disk: new Map(disk) });
    await cold.setup();
    assert.equal(await cold.store.getState().restorePlaybackSession(), false);
    assert.equal(await cold.playback.resumeRadioPlayback('station'), true);
    assert.equal(cold.store.getState().player.currentSong.id, recommendation.id);
    assert.deepEqual(ids(cold.store.getState().player.queue), [first.id, seed.id, later.id]);
    assert.equal((await cold.native.getPlaybackState()).state, State.Paused);
    assert.ok(!cold.calls.some(([operation]) => operation === 'play'));

    const warm = fixture({ disk, queue: await f.native.getQueue(), index: 1, position: 32, state: State.Playing });
    await warm.setup();
    assert.equal(await warm.playback.resumeRadioPlayback('station'), true);
    assert.equal(warm.store.getState().player.position, 32000);
    assert.deepEqual(ids(warm.store.getState().player.queue), [first.id, seed.id, later.id]);
    assert.deepEqual(warm.calls, []);
});

test('TV transmite Radio, conserva su posición al cambiar de perfil y vuelve a la cola manual al elegir una pista', async () => {
    const songs = [first, seed, later];
    const queue = songs.map(song => ({ ...storedTrack(song), url: `https://media.test/${song.id}` }));
    const tv = makeFixture({ television: true, queue });
    await tv.setup(songs);
    await tv.playback.beginRadioPlayback('station');
    await assert.rejects(tv.playback.setRadioNext('station', recommendation, 'file:///old-copy.flac'), /descarga/);
    await tv.playback.setRadioNext('station', recommendation);
    assert.equal((await tv.native.getQueue()).at(-1).url, `https://media.test/${recommendation.id}`);

    await tv.naturalEnd();
    await tv.progress(31);
    await tv.store.getState().prepareForTVAccountSwitch();
    assert.equal((await tv.native.getQueue()).length, 0);
    assert.equal(JSON.parse(tv.disk.get('radio_playback_v1')).position, 31_000);

    const restored = fixture({ television: true, disk: new Map(tv.disk) });
    await restored.setup();
    assert.equal(await restored.playback.resumeRadioPlayback('station'), true);
    assert.equal((await restored.native.getProgress()).position, 31);
    await restored.store.getState().playQueueIndex(2);
    assert.equal(restored.store.getState().player.radioPrivate, false);
    assert.equal((await restored.native.getActiveTrack()).id, later.id);
    assert.equal((await restored.native.getPlaybackState()).state, State.Playing);
    assert.ok((await restored.native.getQueue()).every(track => track.url.startsWith('https://')));
});

test('cambiar la cuenta descarta un transporte ajeno y evita preparar medios de aquella cuenta', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    await f.playback.setRadioNext('station', recommendation);
    await settle();
    const foreign = fixture({ disk: new Map(f.disk), scope: 'other-scope', queue: await f.native.getQueue(), index: 0 });
    await foreign.setup();
    assert.equal(await foreign.playback.resumeRadioPlayback('station'), false);
    assert.deepEqual(ids(await foreign.native.getQueue()), []);
    assert.ok(!foreign.calls.some(([operation]) => ['add', 'play'].includes(operation)));
    f.setScope('other-scope');
    await f.playback.abandonRadioPlayback('station');
    assert.deepEqual(ids(await f.native.getQueue()), []);
    assert.equal(f.disk.has('radio_playback_v1'), false);
});

test('la semilla y las recomendaciones suman escucha sin publicar historial ni scrobble', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.startRecorder();
    await f.playback.beginRadioPlayback('station');
    for (let second = 36; second <= 65; second++) await f.progress(second);
    await f.playback.setRadioNext('station', recommendation);
    await f.naturalEnd();
    for (let second = 1; second <= 42; second++) await f.progress(second);
    await f.native.pause();
    await f.advanceScrobbleTimers();
    assert.deepEqual(f.records.map(([song, seconds, plays]) => [song.id, seconds, plays]), [
        [seed.id, 10, 0], [seed.id, 10, 0], [seed.id, 10, 1],
        [recommendation.id, 10, 0], [recommendation.id, 10, 0], [recommendation.id, 10, 1],
        [recommendation.id, 10, 0], [recommendation.id, 2, 0],
    ]);
    assert.deepEqual(f.scrobbles, []);
    assert.equal(f.store.getState().playbackHistory.length, 0);
    await f.playback.endRadioPlayback('station');
    await f.advanceScrobbleTimers();
    assert.deepEqual(f.scrobbles, []);
});

test('si falla la restauración nativa, el snapshot permanece para un segundo intento', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    await f.playback.setRadioNext('station', recommendation);
    await f.naturalEnd();
    f.failNextReplacement(new Error('native replacement failed'));
    await assert.rejects(f.playback.endRadioPlayback('station'), /replacement failed/);
    assert.equal(f.disk.has('radio_playback_v1'), true);
    assert.equal(f.disk.has('document:radio_manual_snapshot_v1'), true);
    assert.equal(f.store.getState().player.radioPrivate, true);
    assert.ok(!f.events.some(([kind]) => kind === 'stop'));
    await f.playback.endRadioPlayback('station');
    assert.deepEqual(ids(f.store.getState().player.queue), [first.id, seed.id, later.id]);
    assert.equal(f.disk.has('radio_playback_v1'), false);
    assert.equal(f.disk.has('document:radio_manual_snapshot_v1'), false);
    assert.equal(f.events.filter(([kind]) => kind === 'stop').length, 1);
});

test('una descarga que desaparece no se sustituye por streaming ni al restaurar en frío', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    const uri = `file:///${recommendation.id}.flac`;
    await f.playback.setRadioNext('station', recommendation, uri);
    const cold = fixture({ disk: new Map(f.disk) });
    cold.removeLocalFile();
    await cold.setup();
    assert.equal(await cold.playback.resumeRadioPlayback('station'), true);
    assert.deepEqual(ids(await cold.native.getQueue()), [seed.id]);
    assert.deepEqual(cold.streamRequests, []);

    f.removeLocalFile();
    await assert.rejects(f.playback.setRadioNext('station', recommendation, uri), /descarga.*disponible/);
    assert.deepEqual(ids(await f.native.getQueue()), [seed.id]);
    assert.deepEqual(f.streamRequests, []);
});

test('una cola de más de dos megabytes se escribe en un documento una sola vez durante Radio', async () => {
    const completeQueue = Array.from({ length: 1600 }, (_, index) => ({
        ...first, id: `large-${index}`, title: `large-${index}-${'ç'.repeat(650)}`,
    }));
    const f = fixture({ queue: completeQueue.slice(0, 15).map(storedTrack), index: 1, position: 35 });
    await f.setup();
    f.store.setState(state => ({ player: {
        ...state.player, queue: completeQueue, originalQueue: completeQueue, currentSong: completeQueue[1],
        currentIndex: 1, position: 35000,
    } }));
    await f.playback.beginRadioPlayback('station');
    await f.playback.setRadioNext('station', recommendation);
    await f.progress(65);
    assert.equal(f.documentWrites.filter(key => key === 'radio_manual_snapshot_v1').length, 1);
    const snapshot = f.disk.get('document:radio_manual_snapshot_v1');
    assert.ok(Buffer.byteLength(snapshot) > 2_000_000);
    await f.playback.endRadioPlayback('station');
    assert.equal(f.disk.get('playback_session_v1'), 'document:v1');
    const cold = fixture({ disk: new Map(f.disk) });
    await cold.setup();
    assert.equal(await cold.store.getState().restorePlaybackSession(), true);
    assert.deepEqual(ids(cold.store.getState().player.queue), ids(completeQueue));
    assert.equal(cold.store.getState().player.position, 35000);
});

test('un temporizador pendiente deja en pausa el primer candidato aunque llegue tras el fin', async () => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    await f.playback.beginRadioPlayback('station');
    f.setQuietAtEnd();
    await f.naturalEnd();
    await f.playback.setRadioNext('station', recommendation);
    assert.deepEqual(f.events, [['completed', seed.id], ['current', recommendation.id]]);
    assert.equal((await f.native.getPlaybackState()).state, State.Paused);
});

test('los latidos de Conexiones no publican al activarse una recomendación privada', async t => {
    const f = makeFixture();
    await f.setup([first, seed, later]);
    t.after(f.startDevice());
    await settle();
    assert.equal(f.heartbeats.at(-1).currentSong.id, seed.id);
    await f.playback.beginRadioPlayback('station');
    await settle();
    assert.deepEqual(f.heartbeats.at(-1), { currentSong: null, positionMs: 0, isPlaying: false, queueRevision: 0 });
    const sent = f.heartbeats.length;
    await f.playback.setRadioNext('station', recommendation);
    await f.naturalEnd();
    assert.equal(f.heartbeats.length, sent);
    await f.playback.endRadioPlayback('station');
    await settle();
    assert.equal(f.heartbeats.at(-1).currentSong.id, seed.id);
});
