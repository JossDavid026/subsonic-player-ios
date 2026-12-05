const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
const { createStore } = require('zustand/vanilla');
const { createLoader } = require('./helpers/load-typescript.cjs');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function clockFixture(state = 'active') {
  let now = 0, id = 0;
  const timers = new Map(), listeners = new Set();
  const app = { currentState: state, addEventListener: (_, fn) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; } };
  const globals = {
    setTimeout: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; },
    clearTimeout: key => timers.delete(key),
    setInterval: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms, interval: ms }); return key; },
    clearInterval: key => timers.delete(key),
  };
  return { app, globals, timers,
    change(state) { app.currentState = state; listeners.forEach(fn => fn(state)); },
    async advance(ms) {
      const end = now + ms;
      while (true) {
        const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) break;
        const [key, task] = entry; now = task.at;
        if (task.interval) task.at += task.interval; else timers.delete(key);
        task.fn(); await flush();
      }
      now = end;
    },
  };
}

function lyricsFixture({ enabled = true, playing = true, state = 'active', hold = false } = {}) {
  const clock = clockFixture(state), positions = [];
  let calls = 0, release;
  const pending = hold ? new Promise(resolve => { release = resolve; }) : null;
  const player = createStore(() => ({ player: { isPlaying: playing, position: 12000 } }));
  const load = createLoader({
    'react': {}, 'react-native': { AppState: clock.app },
    'react-native-track-player': { getProgress: async () => { calls++; if (pending) await pending; return { position: 12 }; } },
    '../store/playerStore': { usePlayerStore: player }, '../store/networkStore': {}, '../store/downloadStore': {},
    '../store/authStore': {}, '../store/configStore': {},
    '../store/lyricsStore': {}, '../services/LyricsService': {},
  }, clock.globals);
  const stop = load('src/hooks/useSyncedLyrics.ts').startLyricsProgress(enabled, position => positions.push(position));
  return { ...clock, player, positions, stop, calls: () => calls, release };
}

for (const options of [{ enabled: false }, { playing: false }, { state: 'background' }]) {
  test(`letras sin consumidor, en pausa o background: cero consultas/h ${JSON.stringify(options)}`, async () => {
    const f = lyricsFixture(options); await f.advance(3_600_000);
    assert.equal(f.calls(), 0); assert.equal(f.timers.size, 0); f.stop();
  });
}

test('letras visibles conservan 250 ms; pausa, seek y foreground actualizan sin sondeo inútil', async () => {
  const f = lyricsFixture(); await flush(); const base = f.calls();
  await f.advance(3_600_000); assert.equal(f.calls() - base, 14400);
  f.player.setState({ player: { isPlaying: false, position: 18000 } });
  const count = f.calls(); await f.advance(3_600_000); assert.equal(f.calls(), count); assert.equal(f.positions.at(-1), 18);
  f.player.setState({ player: { isPlaying: false, position: 24000 } }); assert.equal(f.positions.at(-1), 24);
  f.change('background'); f.player.setState({ player: { isPlaying: true, position: 25000 } });
  await f.advance(3_600_000); assert.equal(f.calls(), count);
  f.change('active'); await flush(); assert.equal(f.calls(), count + 1); f.stop();
});

test('una consulta de letras en vuelo no rearma el timer ni publica después de suspender', async () => {
  const f = lyricsFixture({ hold: true }); assert.equal(f.calls(), 1);
  f.change('background'); const positions = f.positions.length;
  f.release(); await flush(); await f.advance(3_600_000);
  assert.equal(f.calls(), 1); assert.equal(f.positions.length, positions); assert.equal(f.timers.size, 0); f.stop();
});

test('sin letra sincronizada el hook deshabilita el sondeo; progreso nativo conserva un segundo', () => {
  const hook = fs.readFileSync('src/hooks/useSyncedLyrics.ts', 'utf8');
  assert.match(hook, /startLyricsProgress\(enabled && isSynced/);
  assert.doesNotMatch(hook, /useProgress\(250\)/);
  assert.match(fs.readFileSync('src/store/playerStore.ts', 'utf8'), /progressUpdateEventInterval:\s*1\b/);
});

test('cambiar de canción sin consumidores no busca letras; añadir un widget solicita la actual', () => {
  const source = fs.readFileSync('src/store/playerStore.ts', 'utf8');
  const fragment = source.slice(source.indexOf('const loadCurrentLyrics ='), source.indexOf("    DeviceEventEmitter.addListener('WidgetControl'")) + '\n}';
  const player = createStore(() => ({ player: { currentSong: null, position: 0 } }));
  const network = createStore(() => ({ isOffline: false }));
  let consumer = false, changed;
  const loads = [];
  const lyrics = createStore(() => ({ songKey: '', response: null, loadSong: song => { loads.push(song); return Promise.resolve(); } }));
  new Function('usePlayerStore', 'useLyricsStore', 'useNetworkStore', 'Platform', 'hasLyricWidgetConsumer', 'hasWidgetConsumers',
    'resetWidgetLyrics', 'observeWidgetConsumers', 'LyricsService', 'syncWidgetLyrics', 'syncWidgetPlayback', 'useThemeStore', 'useWidgetStore', fragment)(
    player, lyrics, network, { OS: 'android' }, () => consumer, () => consumer, () => {}, fn => { changed = fn; },
    { songKey: song => song.id }, () => {}, () => {}, createStore(() => ({ currentTheme: { colors: { primary: '#fff' } } })), createStore(() => ({ widgetStyle: 'lyrics' })),
  );
  for (let minute = 0; minute < 60; minute++) player.setState({ player: { currentSong: { id: String(minute) }, position: 0 } });
  assert.equal(loads.length, 0);
  consumer = true; changed(); assert.equal(loads.length, 1); assert.equal(loads[0].id, '59');
});

function selectors(filename, name) {
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let body;
  const find = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) body = node.initializer;
    ts.forEachChild(node, find);
  };
  find(source); assert.ok(body, name);
  const result = [];
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'usePlayerStore') {
      assert.ok(node.arguments[0], `${name} no debe observar el store completo`);
      result.push(new Function('state', 'showQueue', 'showLyrics', `return (${node.arguments[0].getText(source)})(state)`));
    }
    ts.forEachChild(node, visit);
  };
  visit(body); assert.ok(result.length > 0);
  return result;
}

test('un evento de progreso no cambia selectores del MiniPlayer/navegador ni FullPlayer con cola visible', () => {
  const before = { player: { currentSong: { id: 'one' }, position: 0, duration: 180000, queue: [] } };
  const after = { ...before, player: { ...before.player, position: 1000 } };
  for (const [filename, name] of [['src/components/MiniPlayer.tsx', 'MiniPlayer'], ['src/navigation/MobileNavigator.tsx', 'MobileNavigator'], ['src/components/FullPlayer.tsx', 'FullPlayer']]) {
    for (const select of selectors(filename, name)) assert.equal(select(after, true, false), select(before, true, false), name);
  }
});

for (const [filename, setter, ms] of [['src/screens/HomeScreen.tsx', 'setCurrentHour', 60000], ['src/screens/DevicesScreen.tsx', 'setNow', 5000]]) {
  test(`reloj ${setter}: foreground ${3_600_000 / ms}/h, background cero`, async () => {
    const clock = clockFixture(); let updates = 0;
    const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let effect;
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect' && node.arguments[0]?.getText(source).includes('setInterval') && node.arguments[0].getText(source).includes(setter)) effect = node.arguments[0];
      ts.forEachChild(node, visit);
    };
    visit(source); assert.ok(effect);
    const compiled = ts.transpileModule(`exports.run = ${effect.getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    vm.runInNewContext(compiled, { exports, AppState: clock.app, ...clock.globals, [setter]: () => { updates++; } });
    const stop = exports.run(); const initial = updates;
    await clock.advance(3_600_000); assert.equal(updates - initial, 3_600_000 / ms);
    clock.change('background'); const count = updates;
    await clock.advance(3_600_000); assert.equal(updates, count); assert.equal(clock.timers.size, 0);
    clock.change('active'); assert.equal(updates, count + 1); stop();
  });
}


test('abrir Conexiones pide la lista una vez y descarta la respuesta al salir', async () => {
  const filename = 'src/screens/DevicesScreen.tsx';
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'useFocusEffect') effect = node.arguments[0].arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(source); assert.ok(effect);
  let requests = 0, release;
  const devices = createStore(() => ({ devices: [] }));
  const compiled = ts.transpileModule(`exports.run = ${effect.getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, cloudReady: true, token: 'token',
    useDeviceStore: devices, useAuthStore: { getState: () => ({ token: 'token' }) },
    deviceRequest: () => { requests++; return new Promise(resolve => { release = resolve; }); },
  });
  const close = exports.run(); assert.equal(requests, 1);
  close(); release({ devices: [{ deviceId: 'stale' }] }); await flush();
  assert.deepEqual(devices.getState().devices, []);
  const closeAgain = exports.run(); release({ devices: [{ deviceId: 'current' }] }); await flush();
  assert.equal(requests, 2); assert.equal(devices.getState().devices[0].deviceId, 'current'); closeAgain();
});
