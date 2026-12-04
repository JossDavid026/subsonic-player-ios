const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loader(mocks, globals = {}) {
  return file => {
    const code = ts.transpileModule(fs.readFileSync(path.resolve(file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    const mockedRequire = name => {
      if (!Object.hasOwn(mocks, name)) throw new Error(`Dependencia inesperada: ${name}`);
      return mocks[name];
    };
    new Function('require', 'module', 'exports', ...Object.keys(globals), code)(mockedRequire, module, module.exports, ...Object.values(globals));
    return module.exports;
  };
}

function fixture() {
  let token = 'session-a';
  const replies = [];
  const calls = [];
  const load = loader({
    'zustand/react': { create: initialize => {
      let state;
      const get = () => state;
      const set = patch => { state = { ...state, ...patch }; };
      state = initialize(set, get);
      return { getState: get, setState: set };
    } },
    '../services/tvAccountStorage': { accountStorage: {} },
    'react-native': {},
    './authStore': { useAuthStore: { getState: () => ({ token }) } },
    '../api/deemix': { deemixApi: { status: requestedToken => { calls.push(requestedToken); return replies.shift()(); } } },
  });
  const store = load('src/store/deemixStore.ts').useDeemixStore;
  return { store, calls, reply: fn => replies.push(fn), setToken: value => { token = value; } };
}

const allowed = { allowed: true, libraries: [{ id: 'music', name: 'Music' }], bitrates: [{ value: 1 }] };

test('un fallo inicial queda como error recuperable y la siguiente consulta restaura el acceso', async () => {
  const f = fixture();
  f.reply(async () => { throw new Error('Tiempo de espera agotado'); });
  await f.store.getState().checkStatus();
  assert.equal(f.store.getState().status, null);
  assert.equal(f.store.getState().statusError, 'Tiempo de espera agotado');
  f.reply(async () => allowed);
  await f.store.getState().checkStatus();
  assert.equal(f.store.getState().status.allowed, true);
  assert.equal(f.store.getState().statusError, null);
});

test('la red no revoca un acceso confirmado pero el servidor sí puede denegarlo', async () => {
  const f = fixture();
  f.reply(async () => allowed);
  await f.store.getState().checkStatus();
  f.reply(async () => { throw new Error('fetch failed'); });
  await f.store.getState().checkStatus();
  assert.equal(f.store.getState().status.allowed, true);
  f.reply(async () => ({ allowed: false, reason: 'not_admin' }));
  await f.store.getState().checkStatus();
  assert.equal(f.store.getState().status.allowed, false);
});

test('inicio y barra lateral comparten una sola solicitud pendiente', async () => {
  const f = fixture();
  let resolve;
  f.reply(() => new Promise(done => { resolve = done; }));
  const first = f.store.getState().checkStatus();
  const second = f.store.getState().checkStatus();
  assert.equal(first, second);
  assert.equal(f.calls.length, 1);
  resolve(allowed);
  await second;
  assert.equal(f.store.getState().isCheckingStatus, false);
});

test('una respuesta de la sesión anterior no concede acceso a la nueva cuenta', async () => {
  const f = fixture();
  let resolve;
  f.reply(() => new Promise(done => { resolve = done; }));
  const previous = f.store.getState().checkStatus();
  f.setToken('session-b');
  f.reply(async () => ({ allowed: false, reason: 'not_admin' }));
  await f.store.getState().checkStatus();
  resolve(allowed);
  await previous;
  assert.equal(f.store.getState().status.reason, 'not_admin');
});

test('cerrar sesión limpia la autorización anterior', async () => {
  const f = fixture();
  f.reply(async () => allowed);
  await f.store.getState().checkStatus();
  f.setToken(null);
  await f.store.getState().checkStatus();
  assert.deepEqual(f.store.getState().status, { allowed: false, reason: 'session_required' });
});

function accessHook({ status = null, statusError = null, offline = false, mode = 'cloud', token = 'session-a' } = {}) {
  const effects = [];
  const scheduled = [];
  let listener;
  let checks = 0;
  const load = loader({
    react: { useEffect: effect => effects.push(effect) },
    'react-native': { AppState: { currentState: 'active', addEventListener: (_, fn) => { listener = fn; return { remove() {} }; } } },
    '../store/authStore': { useAuthStore: selector => selector({ token }) },
    '../store/configStore': { useConfigStore: selector => selector({ appMode: mode }) },
    '../store/networkStore': { useNetworkStore: selector => selector({ isOffline: offline }) },
    '../store/deemixStore': { useDeemixStore: selector => selector({ status, statusError, checkStatus: async () => { checks++; } }) },
  }, { setTimeout: (fn, ms) => { scheduled.push({ fn, ms }); return 1; }, clearTimeout() {} });
  load('src/hooks/useDeemixAccess.ts').useDeemixAccess();
  const cleanups = effects.map(effect => effect());
  return { scheduled, checks: () => checks, activate: () => listener?.('active'), cleanup: () => cleanups.forEach(fn => fn?.()) };
}

test('el navegador raíz consulta también en web móvil y revalida al volver a la app', () => {
  const h = accessHook();
  assert.equal(h.checks(), 1);
  h.activate();
  assert.equal(h.checks(), 2);
  assert.equal(h.scheduled.length, 0);
  h.cleanup();
});

test('los errores de red y de Navidrome se reintentan; no se repite una denegación definitiva', () => {
  for (const options of [{ statusError: 'fetch failed' }, { status: { allowed: false, reason: 'navidrome_unreachable: timeout' } }]) {
    const h = accessHook(options);
    assert.equal(h.scheduled.length, 1);
    assert.equal(h.scheduled[0].ms, 15000);
    h.scheduled[0].fn();
    assert.equal(h.checks(), 2);
    h.cleanup();
  }
  const denied = accessHook({ status: { allowed: false, reason: 'not_admin' } });
  assert.equal(denied.scheduled.length, 0);
  denied.cleanup();
});

test('sin red o en modo local no hay consultas ni reintentos', () => {
  for (const options of [{ offline: true }, { mode: 'local' }]) {
    const h = accessHook({ ...options, statusError: 'fetch failed' });
    assert.equal(h.checks(), 0);
    assert.equal(h.scheduled.length, 0);
    h.cleanup();
  }
});

// Una respuesta HTTP concluyente sí debe revocar el permiso anterior.
test('una sesión caducada revoca el acceso y no activa reintentos de red', async () => {
  const f = fixture();
  f.reply(async () => allowed);
  await f.store.getState().checkStatus();
  f.reply(async () => { throw Object.assign(new Error('session_required'), { code: 'session_required', status: 401 }); });
  await f.store.getState().checkStatus();
  assert.equal(f.store.getState().status.allowed, false);
  assert.equal(f.store.getState().status.reason, 'session_required');
  const h = accessHook({ status: f.store.getState().status, statusError: f.store.getState().statusError });
  assert.equal(h.scheduled.length, 0);
  h.cleanup();
});
