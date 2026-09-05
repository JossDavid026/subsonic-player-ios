const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function harness(commands, { fail = false, platform = 'android', storage = new Map(), locks } = {}) {
  const source = fs.readFileSync(require.resolve('../src/services/DeviceAgent.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = []; const acknowledgements = [];
  let pulse; let onAppState; let onAuth; let token = 'test-token';
  const player = { isTrackPlayerReady: true, player: { isPlaying: false, lastError: null }, clearError() {},
    async playNext() { calls.push('next'); if (fail) throw new Error('Audio no disponible'); },
    async togglePlay() { calls.push('play'); },
  };
  const device = { connected: false, error: null };
  const modules = {
    'react-native': { Platform: { OS: platform }, AppState: { currentState: 'active', addEventListener: (_, fn) => { onAppState = fn; return { remove() {} }; } } },
    '@react-native-async-storage/async-storage': { default: { async getItem(k) { return storage.get(k) || null; }, async setItem(k, v) { storage.set(k, v); } } },
    '../api/auth': { AUTH_API_BASE: 'https://example.test' },
    '../api/devices': { async deviceRequest(t, path, body) {
      if (path === '/v1/devices/commands') return { commands };
      if (path.endsWith('/ack')) acknowledgements.push({ token: t, body });
      return { devices: [] };
    } },
    '../store/authStore': { useAuthStore: { getState: () => ({ token, isReady: true }), subscribe: fn => { onAuth = fn; return () => {}; } } },
    '../store/configStore': { useConfigStore: { getState: () => ({ appMode: 'cloud', isConfigured: true, getCloudFingerprint: () => 'one' }) } },
    '../store/playerStore': { usePlayerStore: { getState: () => player } },
    '../store/deviceStore': { useDeviceStore: { getState: () => device, setState: s => Object.assign(device, s) } },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: name => modules[name], Date, Math, navigator: { locks },
    setInterval: fn => { pulse = fn; return 1; }, clearInterval() {},
    WebSocket: class { close() {} send() {} },
  });
  const stop = exports.startDeviceAgent();
  return { calls, acknowledgements, stop, pulse: () => pulse(), background: () => onAppState('background'), logout: () => { token = null; onAuth(); } };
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
test('un fallo de audio se confirma como fallo y no se vuelve a ejecutar', async t => {
  const h = harness([command()], { fail: true }); t.after(h.stop);
  await flush(); h.pulse(); await flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.acknowledgements[1].body.ok, false);
  assert.equal(h.acknowledgements[1].body.error, 'Audio no disponible');
});
test('segundo plano y cierre de sesión detienen el consumo', async t => {
  const h = harness([]); t.after(h.stop); await flush();
  h.background(); h.pulse(); h.logout(); await flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.acknowledgements.length, 0);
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
