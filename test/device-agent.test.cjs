const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function harness(commands, { fail = false, platform = 'android', storage = new Map(), locks, availabilityMode = 'foreground', television = false } = {}) {
  const source = fs.readFileSync(require.resolve('../src/services/DeviceAgent.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = []; const acknowledgements = []; const requests = [];
  const heartbeats = [];
  let volume = 7;
  let heartbeatFailures = 0; let commandGate = null;
  let onAppState; let onAuth; let token = 'test-token';
  let now = Date.now(); let timerId = 0; let requestFailures = 0;
  const timers = new Map(); const sockets = [];
  class FakeDate extends Date { static now() { return now; } }
  function timeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; }
  function pulse() {
    const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    if (!entry) return;
    timers.delete(entry[0]); now = entry[1].at; entry[1].fn();
  }
  const player = { isTrackPlayerReady: true,
    player: { isPlaying: false, lastError: null, queue: [], currentIndex: 0, volume: 1 }, clearError() {},
    async playQueueIndex(index) { calls.push(['queueJump', index]); },
    setVolume(level) { calls.push(['playerVolume', level]); },
    async playNext() { calls.push('next'); if (fail) throw new Error('Audio no disponible'); },
    async togglePlay() { calls.push('play'); player.player.isPlaying = !player.player.isPlaying; },
  };
  const device = { connected: false, error: null, availabilityMode };
  const modules = {
    'react-native': { Platform: { OS: platform }, AppState: { currentState: 'active', addEventListener: (_, fn) => { onAppState = fn; return { remove() {} }; } },
      NativeModules: { TVRemoteVolume: {
        async getVolume() { return { level: volume, min: 0, max: 15 }; },
        async setVolume(level) { volume = Math.round(level * 15); return true; },
      } },
    },
    './tvAccountStorage': { accountStorage: { async getItem(k) { return storage.get(k) || null; }, async setItem(k, v) { storage.set(k, v); } } },
    './television': { isTelevision: television },
    '../api/auth': { AUTH_API_BASE: 'https://example.test' },
    '../api/devices': { async createDeviceWsTicket() { return 'one-time-ticket'; }, async deviceRequest(t, path, body) {
      requests.push(path);
      if (requestFailures > 0) { requestFailures--; throw new Error('offline'); }
      if (path.endsWith('/heartbeat') && calls.length && heartbeatFailures > 0) {
        heartbeatFailures -= 1;
        throw new Error('Network lost after playback');
      }
      if (path.endsWith('/heartbeat')) heartbeats.push(body.state);
      if (path.endsWith('/queue')) return { revision: 17 };
      if (path === '/v1/devices/commands') { const batch = [...commands]; if (commandGate) await commandGate; return { commands: batch }; }
      if (path.endsWith('/ack')) acknowledgements.push({ token: t, body });
      return { devices: [] };
    } },
    '../store/authStore': { useAuthStore: { getState: () => ({ token, isReady: true }), subscribe: fn => { onAuth = fn; return () => {}; } } },
    '../store/configStore': { useConfigStore: { getState: () => ({ appMode: 'cloud', isConfigured: true, getCloudFingerprint: () => 'one' }), subscribe: () => () => {} } },
    '../store/playerStore': { usePlayerStore: { getState: () => player, subscribe: () => () => {} } },
    '../store/deviceStore': { useDeviceStore: { getState: () => device, setState: s => Object.assign(device, s), subscribe: () => () => {} } },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: name => modules[name], Date: FakeDate, Math, navigator: { locks },
    setTimeout: timeout, clearTimeout: id => timers.delete(id),
    setInterval: (fn, ms) => timeout(function repeat() { fn(); timeout(repeat, ms); }, ms),
    clearInterval: id => timers.delete(id),
    WebSocket: class {
      constructor() { sockets.push(this); }
      close() { this.onclose?.(); }
      send() {}
      open() { this.onopen?.(); }
      message(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
    },
  });
  const stop = exports.startDeviceAgent();
  return { calls, acknowledgements, requests, heartbeats, player, device, stop, start: exports.startDeviceAgent,
    failNextHeartbeat: () => { heartbeatFailures = 1; },
    holdCommands: () => {
      let release; commandGate = new Promise(resolve => { release = resolve; });
      return () => { commandGate = null; release(); };
    },
    timers, sockets, pulse,
    failRequests: n => { requestFailures = n; },
    foreground: () => onAppState('active'),
    async advance(ms) {
      const end = now + ms;
      while ([...timers.values()].some(t => t.at <= end)) { pulse(); await flush(); }
      now = end;
    },
    background: () => onAppState('background'), logout: () => { token = null; onAuth(); } };
}
async function flush() { for (let i = 0; i < 20; i++) await new Promise(setImmediate); }
const command = overrides => ({ id: '1', command: 'next', payload: {}, expiresAt: new Date(Date.now() + 60000).toISOString(), ...overrides });

test('un ACK perdido no ejecuta siguiente dos veces', async t => {
  const h = harness([command()]); t.after(h.stop);
  await flush(); h.pulse(); await flush();
  assert.deepEqual(h.calls, ['next']);
  assert.equal(h.acknowledgements.length, 2);
  assert.equal(h.acknowledgements[1].body.ok, true);
});
test('una orden caducada no se reproduce', async t => {
  const h = harness([command({ expiresAt: new Date(0).toISOString() })]); t.after(h.stop);
  await flush(); assert.equal(h.calls.length, 0);
  assert.equal(h.acknowledgements[0].body.ok, false);
});
test('la TV usa el volumen multimedia y confirma su nivel en el canal de dispositivos', async t => {
  const h = harness([command({ command: 'volume', payload: { volume: 0.2 } })], { television: true });
  t.after(h.stop);
  await flush();
  assert.deepEqual(h.calls, []);
  assert.equal(h.heartbeats[0].volume, 7 / 15);
  assert.equal(h.heartbeats.at(-1).volume, 3 / 15);
  assert.equal(h.acknowledgements[0].body.ok, true);
});
test('la TV ejecuta un salto de cola únicamente con la revisión publicada', async t => {
  const h = harness([
    command({ command: 'queueJump', payload: { index: 0, revision: 16 } }),
    command({ id: '2', command: 'queueJump', payload: { index: 1, revision: 17 } }),
  ], { television: true });
  t.after(h.stop);
  h.player.player.queue = [{ id: 'uno' }, { id: 'dos' }];
  await flush();
  assert.deepEqual(h.calls, [['queueJump', 1]]);
  assert.deepEqual(h.acknowledgements.map(ack => ack.body.ok), [false, true]);
  assert.equal(h.heartbeats[0].queueRevision, 17);
});
test('probe confirma conectividad sin cambiar la reproducción', async t => {
  const h = harness([command({ command: 'probe' })]); t.after(h.stop);
  h.player.player.lastError = 'Error anterior';
  h.player.clearError = () => { throw new Error('probe must not clear audio errors'); };
  await flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.acknowledgements[0].body.ok, true);
  assert.equal(h.player.player.lastError, 'Error anterior');
});
test('un heartbeat fallido después de reproducir conserva el ACK exitoso', async t => {
  const h = harness([command()]); t.after(h.stop);
  h.failNextHeartbeat();
  await flush();
  assert.deepEqual(h.calls, ['next']);
  assert.equal(h.acknowledgements[0].body.ok, true);
  h.pulse(); await flush();
  assert.deepEqual(h.calls, ['next']);
  assert.equal(h.acknowledgements[1].body.ok, true);
});
test('un fallo de audio se confirma como fallo y no se vuelve a ejecutar', async t => {
  const h = harness([command()], { fail: true }); t.after(h.stop);
  await flush(); h.pulse(); await flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.acknowledgements[1].body.ok, false);
  assert.equal(h.acknowledgements[1].body.error, 'Audio no disponible');
});
test('segundo plano y cierre de sesión detienen el consumo', async t => {
  const h = harness([]); t.after(h.stop); await flush();
  h.device.devices = [{ deviceId: 'previous-account' }];
  h.background(); h.pulse(); h.logout(); await flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.acknowledgements.length, 0);
  assert.equal(h.device.devices.length, 0);
  assert.equal(h.device.lastHeartbeatAt, null);
});
test('cerrar sesión mientras se persiste una orden evita ejecutar su efecto', async t => {
  const storage = new Map();
  const set = storage.set.bind(storage);
  let h;
  storage.set = (key, value) => {
    set(key, value);
    if (key === 'remote_playback_completed') h.logout();
    return storage;
  };
  h = harness([command()], { storage }); t.after(h.stop);
  await flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.acknowledgements.length, 0);
  assert.equal(h.device.connected, false);
});
test('pausar en segundo plano confirma la orden aunque termine la disponibilidad', async t => {
  const commands = [];
  const h = harness(commands, { availabilityMode: 'playback' }); t.after(h.stop);
  await flush();
  h.player.player.isPlaying = true;
  h.background();
  commands.push(command({ command: 'pause' }));
  await flush(); h.pulse(); await flush();
  assert.equal(h.player.player.isPlaying, false);
  assert.equal(h.acknowledgements.length, 1);
  assert.equal(h.acknowledgements[0].body.ok, true);
});
test('la pantalla y la tarea Android comparten consumidor y liberan una sola vez', async t => {
  const commands = [];
  const h = harness(commands); t.after(h.stop);
  await flush();
  const stopTask = h.start(); t.after(stopTask);
  h.stop();
  commands.push(command());
  h.pulse(); await flush();
  assert.deepEqual(h.calls, ['next']);
  stopTask(); stopTask();
  const count = h.requests.length;
  h.pulse(); await flush();
  assert.equal(h.requests.length, count);
});
test('dos pestañas comparten la reclamación y no ejecutan la misma orden', async t => {
  let locked = false;
  const locks = { async request(_name, _options, callback) {
    if (locked) return callback(null);
    locked = true;
    try { return await callback({}); } finally { locked = false; }
  } };
  const storage = new Map(); const commands = [command()];
  const first = harness(commands, { platform: 'web', storage, locks });
  const second = harness(commands, { platform: 'web', storage, locks });
  t.after(first.stop); t.after(second.stop);
  await flush(); second.pulse(); await flush();
  commands.push(command({ id: '2' }));
  first.pulse(); await flush(); second.pulse(); await flush();
  assert.equal(first.calls.length + second.calls.length, 2);
});


test('socket sano: 120 latidos/h, cero sondeos de órdenes/lista; eventos no provocan bucles', async t => {
  const h = harness([]); t.after(h.stop); await flush(); h.sockets[0].open(); await flush();
  h.requests.length = 0;
  await h.advance(3_600_000);
  assert.equal(h.requests.filter(p => p.endsWith('/heartbeat')).length, 120);
  assert.equal(h.requests.filter(p => p === '/v1/devices/commands').length, 0);
  assert.equal(h.requests.filter(p => p === '/v1/devices').length, 0);
  const count = h.requests.length;
  h.sockets[0].message({ type: 'device_list', devices: [{ deviceId: 'other' }] });
  h.sockets[0].message({ type: 'device_state', deviceId: 'other', state: { isPlaying: true } });
  await flush(); assert.equal(h.requests.length, count);
  assert.equal(h.device.devices[0].state.isPlaying, true);
  h.sockets[0].message({ type: 'command' }); await flush();
  assert.equal(h.requests.filter(p => p === '/v1/devices/commands').length, 1);
});

test('fallback: 720 consultas de órdenes/h, recupera el socket y no mantiene timers inelegible', async t => {
  const h = harness([]); t.after(h.stop); await flush(); h.requests.length = 0;
  await h.advance(3_600_000);
  assert.equal(h.requests.filter(p => p === '/v1/devices/commands').length, 720);
  h.sockets.at(-1).open(); await flush(); h.requests.length = 0;
  await h.advance(60_000);
  assert.equal(h.requests.filter(p => p === '/v1/devices/commands').length, 0);
  h.background(); await flush();
  assert.equal(h.timers.size, 0);
  const count = h.requests.length;
  await h.advance(3_600_000); assert.equal(h.requests.length, count);
  h.foreground(); await flush(); assert.ok(h.requests.length > count);
});

test('errores de red usan espera progresiva y las notificaciones no la eluden', async t => {
  const h = harness([]); t.after(h.stop); await flush(); h.failRequests(1000); h.requests.length = 0;
  await h.advance(3_600_000);
  assert.ok(h.requests.length >= 60 && h.requests.length <= 64, String(h.requests.length));
});


test('una notificación durante una consulta no se pierde ni ejecuta órdenes en paralelo', async t => {
  const commands = []; const h = harness(commands); t.after(h.stop);
  await flush(); h.sockets[0].open();
  const release = h.holdCommands(); commands.push(command());
  h.sockets[0].message({ type: 'command' }); await flush();
  commands.push(command({ id: '2' })); h.sockets[0].message({ type: 'command' });
  release(); await flush(); await h.advance(0);
  assert.deepEqual(h.calls, ['next', 'next']);
  assert.ok(h.acknowledgements.every(ack => ack.body.ok));
});
