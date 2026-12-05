import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { registerTvRemoteRoutes } from '../src/tvRemote.js';

const path = '/v1/tv-remote';

function fixture() {
  const phone = { id: randomUUID(), sessionId: randomUUID() };
  const tv = { id: phone.id, sessionId: randomUUID() };
  const other = { id: randomUUID(), sessionId: randomUUID() };
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (route, handler) => {
    routes.set(`${method} ${route}`, handler);
  }]));
  let revoked = false;
  registerTvRemoteRoutes(app, {
    async query(_sql, [userId, sessionId]) {
      return { rows: !revoked && userId === tv.id && (!sessionId || sessionId === tv.sessionId)
        ? [{ id: tv.sessionId, device_name: 'Sala' }] : [] };
    },
  });

  async function call(method, suffix, appUser, body) {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, destroyed: false, body: null,
      status(statusCode) { this.statusCode = statusCode; return this; },
      json(output) { this.body = output; this.emit('close'); return this; },
    });
    await routes.get(`${method} ${path}${suffix}`)({ appUser, body, params: { id: tv.sessionId } }, res);
    return res;
  }

  const receiverId = randomUUID();
  const state = {
    currentSong: { title: 'Una canción', artist: 'Un artista', streamUrl: 'private' },
    isPlaying: true, currentIndex: 0, queueToken: randomUUID(), queue: [{ index: 0, title: 'Una canción' }],
    volume: { source: 'system', min: 0, level: 8, max: 15 },
  };
  return {
    list: (user = phone) => call('get', '', user),
    poll: (receipt, id = receiverId, user = tv) => call('post', '/receiver', user, { receiverId: id, state, receipt }),
    disconnect: (id = receiverId) => call('delete', '/receiver', tv, { receiverId: id }),
    send: (action, user = phone) => call('post', '/:id/command', user, action),
    revoke: () => { revoked = true; },
    state,
  };
}

test('descubre solo televisiones vinculadas a la cuenta y publica solo los campos del control', async () => {
  const f = fixture();
  assert.equal((await f.list({})).statusCode, 401);
  assert.deepEqual((await f.list({ id: randomUUID() })).body.televisions, []);
  assert.equal((await f.send({ type: 'next' }, { id: randomUUID() })).statusCode, 404);
  assert.equal((await f.list()).body.televisions[0].state, null);
  await f.poll();
  assert.deepEqual((await f.list()).body.televisions[0].state.currentSong, { title: 'Una canción', artist: 'Un artista' });
  f.revoke();
  assert.deepEqual((await f.list()).body.televisions, []);
  assert.equal((await f.poll()).statusCode, 403);
});

test('entrega una sola vez y espera a que la TV confirme la ejecución', async () => {
  const f = fixture();
  await f.poll();
  const action = { type: 'select', index: 0, queueToken: f.state.queueToken };
  const pending = await f.send(action);
  assert.equal(pending.body, null);
  assert.equal((await f.send({ type: 'next' })).body.error, 'tv_busy');
  const { command } = (await f.poll()).body;
  assert.deepEqual(command.action, action);
  assert.equal((await f.poll({ id: randomUUID(), ok: true })).body.command, null);
  assert.equal(pending.body, null);
  await f.poll({ id: command.id, ok: false, error: 'Cambió la cola.' });
  assert.deepEqual(pending.body, { status: 'failed', error: 'Cambió la cola.' });
  await f.disconnect();
});

test('una orden vencida se descarta aunque la TV vuelva a sondear', async t => {
  const f = fixture();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await f.poll();
  const pending = await f.send({ type: 'volume', direction: 1 });
  now += 4_001;
  assert.equal((await f.poll()).body.command, null);
  assert.deepEqual(pending.body, { status: 'offline' });
  await f.disconnect();
});

test('renovar el receptor descarta órdenes del anterior y un cierre tardío no quita la TV nueva', async () => {
  const f = fixture();
  await f.poll();
  const pending = await f.send({ type: 'previous' });
  const newId = randomUUID();
  assert.equal((await f.poll(undefined, newId)).body.command, null);
  assert.deepEqual(pending.body, { status: 'offline' });
  await f.disconnect();
  assert.ok((await f.list()).body.televisions[0].state);
  await f.disconnect(newId);
  assert.equal((await f.send({ type: 'play' })).body.error, 'tv_offline');
});
