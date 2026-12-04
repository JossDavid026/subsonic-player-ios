const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function fixture({ live = false, focused = true, foreground = true } = {}) {
  let now = 0, id = 0, reads = 0, receives = 0, deferred;
  const timers = new Map(), listeners = new Set(), sockets = [];
  const app = { currentState: foreground ? 'active' : 'background', addEventListener: (_, fn) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; } };
  const api = createLoader({ 'react-native': { AppState: app } }, {
    setTimeout: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; }, clearTimeout: key => timers.delete(key),
    WebSocket: class {
      constructor() { sockets.push(this); }
      close() { this.onclose?.(); }
      open() { this.onopen(); }
      message(queue) { this.onmessage({ data: JSON.stringify({ type: 'jam_queue_updated', queue }) }); }
    },
  })('src/services/JamSync.ts');
  const stop = api.startJamSync({ live, focused, url: 'wss://test', onConnection() {},
    async refresh(current) { reads++; if (deferred) await deferred; if (current()) reads++; },
    async onQueue(_queue, current) { if (current()) receives++; },
  });
  return { api, stop, timers, sockets, counts: () => ({ reads, receives }),
    app: state => { app.currentState = state; listeners.forEach(fn => fn(state)); },
    hold: () => { let release; deferred = new Promise(resolve => { release = resolve; }); return () => { deferred = null; release(); }; },
    async advance(ms) {
      await flush(); const end = now + ms;
      while (true) {
        const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) break;
        timers.delete(entry[0]); now = entry[1].at; entry[1].fn(); await flush();
      }
      now = end;
    },
  };
}

test('Jam manual fuera de foco o en segundo plano: cero GET y cero sockets por hora', async () => {
  for (const options of [{ focused: false }, { foreground: false }]) {
    const f = fixture(options); await f.advance(3_600_000);
    assert.equal(f.counts().reads, 0); assert.equal(f.sockets.length, 0); assert.equal(f.timers.size, 0); f.stop();
  }
});

test('Jam manual se suspende con una consulta en vuelo y recupera al volver', async () => {
  const f = fixture(); await f.advance(0); const release = f.hold();
  await f.advance(15_000); f.app('background'); const count = f.counts().reads;
  release(); await flush(); await f.advance(3_600_000);
  assert.equal(f.counts().reads, count); assert.equal(f.timers.size, 0);
  f.app('active'); await flush(); assert.equal(f.counts().reads, count + 2); f.stop();
});

test('Jam sincronizada sigue en background: socket principal, 240 GET/h de respaldo y reconexión', async () => {
  const f = fixture({ live: true, focused: false }); f.sockets[0].open(); await f.advance(0);
  f.app('background'); const base = f.counts().reads;
  f.sockets[0].message({ revision: 2 }); await flush(); assert.equal(f.counts().receives, 1);
  await f.advance(3_600_000); assert.equal(f.counts().reads - base, 240);
  f.sockets[0].close(); await f.advance(1000); assert.equal(f.sockets.length, 2);
  f.sockets[1].open(); f.sockets[1].message({ revision: 3 }); await flush(); assert.equal(f.counts().receives, 2);
  f.stop(); assert.equal(f.timers.size, 0);
});

test('respaldo sin socket: 480 GET/h; pausa sin cambios: cero reenvíos de cola', async () => {
  const f = fixture({ live: true }); await f.advance(0); const base = f.counts().reads;
  await f.advance(3_600_000); assert.equal(f.counts().reads - base, 480);
  const sent = []; const publish = f.api.createJamPublisher(async payload => { sent.push(payload); }, () => true);
  const payload = { songs: [{ id: 'one' }], currentSongId: 'one', positionMs: 12000, isPlaying: false };
  await publish(payload);
  for (let second = 1; second <= 3600; second++) await publish({ ...payload });
  assert.equal(sent.length, 1);
  await publish({ ...payload, positionMs: 12500 }); assert.equal(sent.length, 2);
  await publish({ ...payload, songs: [...payload.songs, { id: 'two' }] }); assert.equal(sent.length, 3);
  f.stop();
});


test('el anfitrión conserva sólo el último cambio si llega durante una publicación', async () => {
  const f = fixture({ live: true }); await f.advance(0);
  let release; const held = new Promise(resolve => { release = resolve; });
  const sent = []; let current = true;
  const publish = f.api.createJamPublisher(async payload => { sent.push(payload); if (sent.length === 1) await held; }, () => current);
  const initial = { songs: [{ id: 'one' }], currentSongId: 'one', positionMs: 0, isPlaying: false };
  const pending = publish(initial);
  await publish({ ...initial, positionMs: 1000 }); await publish({ ...initial, positionMs: 2000 });
  release(); await pending;
  assert.deepEqual(sent.map(payload => payload.positionMs), [0, 2000]);
  current = false; await publish({ ...initial, positionMs: 3000 }); assert.equal(sent.length, 2); f.stop();
});

test('la pantalla delega el ciclo con foco y el host publica desde la suscripción de audio', () => {
  const source = require('node:fs').readFileSync('src/screens/JamScreen.tsx', 'utf8');
  assert.match(source, /startJamSync\(\{[\s\S]*live: liveSyncEnabled, focused/);
  assert.match(source, /usePlayerStore\.subscribe/);
  assert.doesNotMatch(source, /setInterval\(async/);
});
