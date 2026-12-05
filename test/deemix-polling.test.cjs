const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function fixture(activeJob = false) {
  let now = 0, id = 0, jobs = 0, imports = 0, deferred;
  const timers = new Map(), listeners = new Set();
  const app = { currentState: 'active', addEventListener: (_, fn) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; } };
  const load = createLoader({
    'react-native': { AppState: app },
    '@react-native-async-storage/async-storage': {},
    './authStore': { useAuthStore: { getState: () => ({ token: 'token' }) } },
    '../api/deemix': { isJobActive: job => job.active, isImportActive: item => item.status === 'resolving', deemixApi: {
      listJobs: async () => { jobs++; if (deferred) await deferred; return { jobs: activeJob ? [{ active: true }] : [] }; },
      listImports: async () => { imports++; return { imports: [{ status: 'resolving' }] }; },
    } },
  }, { setTimeout: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; }, clearTimeout: key => timers.delete(key) });
  const store = load('src/store/deemixStore.ts').useDeemixStore;
  return { store, timers, counts: () => ({ jobs, imports }),
    app: state => { app.currentState = state; for (const fn of listeners) fn(state); },
    hold: () => { let release; deferred = new Promise(resolve => { release = resolve; }); return () => { deferred = null; release(); }; },
    async advance(ms) {
      const end = now + ms;
      while (true) {
        const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) break;
        timers.delete(entry[0]); now = entry[1].at; entry[1].fn(); await flush();
      }
      now = end;
    },
  };
}

test('la respuesta tardía en background no consulta importaciones ni rearma el timer', async () => {
  const f = fixture(true);
  f.store.setState({ imports: [{ status: 'resolving' }] });
  const release = f.hold(); f.store.getState().startPolling(); await f.advance(0);
  f.app('background'); release(); await flush();
  assert.equal(f.timers.size, 0);
  assert.equal(f.store.getState().jobs.length, 0, 'la respuesta del ciclo suspendido no reemplaza los datos');
  await f.advance(3_600_000);
  assert.deepEqual(f.counts(), { jobs: 1, imports: 0 });
  f.app('active'); await f.advance(0);
  assert.deepEqual(f.counts(), { jobs: 2, imports: 1 });
  f.store.getState().stopPolling();
});

test('detener y reiniciar invalida los ciclos antiguos sin duplicar los timers', async () => {
  const f = fixture(); const release = f.hold();
  f.store.getState().startPolling(); await f.advance(0);
  f.store.getState().stopPolling(); f.store.getState().startPolling(); await f.advance(0);
  release(); await flush();
  assert.equal(f.timers.size, 1);
  await f.advance(20_000); assert.equal(f.counts().jobs, 3);
  f.store.getState().stopPolling(); await f.advance(3_600_000); assert.equal(f.counts().jobs, 3);
});

for (const active of [false, true]) test(`una hora con trabajos activos=${active}: foreground conserva cadencia; background cero`, async () => {
  const f = fixture(active); f.store.getState().startPolling(); await f.advance(0);
  await f.advance(3_600_000);
  assert.equal(f.counts().jobs - 1, active ? 1440 : 180);
  f.app('background'); const count = f.counts().jobs;
  await f.advance(3_600_000); assert.equal(f.counts().jobs, count);
  f.store.getState().stopPolling();
});
