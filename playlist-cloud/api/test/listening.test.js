import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { validateListeningBucket } from '../src/listening.js';

const year = new Date().getFullYear();
const at = Date.UTC(year, 0, 15, 12);
const bucket = overrides => ({ id: randomUUID(), day: `${year}-01-15`, trackKey: 'server:song-one',
  song: { id: 'song-one', title: 'Canción de prueba', artist: 'Artista', album: 'Disco', duration: 180 },
  seconds: 10, plays: 1, firstAt: at, lastAt: at + 10000, ...overrides });

test('valida fechas, contadores y metadatos sin guardar URLs ni rutas privadas', () => {
  for (const invalid of [{ day: `${year}-02-30` }, { seconds: NaN }, { seconds: -1 }, { seconds: 90000 }, { plays: 1.5 }, { trackKey: '__proto__' }, { id: 'bad' }]) {
    assert.equal(validateListeningBucket(bucket(invalid)), null);
  }
  const value = validateListeningBucket(bucket({ song: { id: 'a', title: 'A', coverArt: 'https://server/image?token=secret', path: '/private/file', password: 'secret' } }));
  assert.ok(value);
  assert.ok(!JSON.stringify(value).includes('secret'));
  assert.ok(!JSON.stringify(value).includes('/private'));
});

test('resumen entre dispositivos en PostgreSQL desechable', { skip: !process.env.INTEGRATION_DATABASE_URL, timeout: 60000 }, async t => {
  const database = process.env.INTEGRATION_DATABASE_URL;
  assert.match(new URL(database).pathname, /test/);
  const root = process.env.LISTENING_TEST_API_ROOT || new URL('..', import.meta.url).pathname;
  const port = 31396;
  const server = spawn(process.execPath, ['src/server.js'], { cwd: root,
    env: { PATH: process.env.PATH, DATABASE_URL: database, PORT: String(port), CREDENTIALS_ENC_KEY: 'ab'.repeat(32) },
    stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.on('data', output => { if (String(output).includes('listening on')) resolve(); });
    server.once('exit', code => reject(new Error(`API exited ${code}`)));
    server.stderr.on('data', output => { if (String(output).includes('failed to start')) reject(new Error(String(output))); });
  });
  const base = `http://127.0.0.1:${port}`;
  const request = (path, token, body) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: {
    'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  const register = async () => {
    const response = await request('/auth/register', null, { email: `${randomUUID()}@recap.test`, name: 'Recap Test', password: 'only-disposable-test' });
    assert.equal(response.status, 201);
    return response.json();
  };
  const first = await register();
  const second = await register();
  const send = async (buckets, token = first.token) => {
    const response = await request('/v1/account/listening', token, { buckets, ownerKey: second.user.email });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const read = async (token = first.token, selectedYear = year) => {
    const response = await request(`/v1/account/listening/${selectedYear}`, token);
    assert.equal(response.status, 200);
    return response.json();
  };
  const phone = bucket();

  await t.test('exige cuenta y rechaza años y lotes inválidos', async () => {
    assert.equal((await request(`/v1/account/listening/${year}`, 'invalid')).status, 401);
    assert.equal((await request('/v1/account/listening/not-a-year', first.token)).status, 400);
    assert.equal((await request('/v1/account/listening', first.token, { buckets: [] })).status, 400);
    assert.equal((await request('/v1/account/listening', first.token, { buckets: [bucket({ seconds: -10 })] })).status, 400);
  });
  await t.test('un reintento y un contador atrasado no duplican ni restan', async () => {
    await send([phone]);
    await send([phone]);
    await send([{ ...phone, seconds: 20 }]);
    await send([{ ...phone, seconds: 3, plays: 0 }]);
    const result = await read();
    assert.equal(result.stats.tracks[phone.trackKey].seconds, 20);
    assert.equal(result.stats.tracks[phone.trackKey].plays, 1);
  });
  await t.test('dos dispositivos suman en una misma cuenta', async () => {
    await send([bucket()]);
    const result = await read();
    assert.equal(result.stats.tracks[phone.trackKey].seconds, 30);
    assert.equal(result.stats.tracks[phone.trackKey].plays, 2);
    assert.equal(Object.keys(result.stats.tracks).length, 1);
  });
  await t.test('otro usuario no recibe ni modifica las escuchas ajenas', async () => {
    assert.deepEqual((await read(second.token)).stats.tracks, {});
    await send([{ ...phone, seconds: 7 }], second.token);
    assert.equal((await read()).stats.tracks[phone.trackKey].seconds, 30);
    assert.equal((await read(second.token)).stats.tracks[phone.trackKey].seconds, 7);
  });
  await t.test('conserva los años completos por separado', async () => {
    const previousAt = Date.UTC(year - 1, 11, 31, 12);
    await send([bucket({ day: `${year - 1}-12-31`, firstAt: previousAt, lastAt: previousAt + 10000, seconds: 8 })]);
    assert.equal((await read(first.token, year - 1)).stats.tracks[phone.trackKey].seconds, 8);
    assert.equal((await read()).stats.tracks[phone.trackKey].seconds, 30);
    assert.deepEqual((await read()).availableYears, [year, year - 1]);
  });
  await t.test('un conflicto de identidad revierte todo el lote', async () => {
    const response = await request('/v1/account/listening', first.token, { buckets: [bucket({ trackKey: 'new-song' }), { ...phone, trackKey: 'another-song' }] });
    assert.equal(response.status, 409);
    assert.equal((await read()).stats.tracks['new-song'], undefined);
  });
  await t.test('las cargas simultáneas de dispositivos independientes se conservan', async () => {
    await Promise.all([send([bucket({ trackKey: 'simultaneous-a' })]), send([bucket({ trackKey: 'simultaneous-b' })])]);
    const result = await read();
    assert.equal(result.stats.tracks['simultaneous-a'].seconds, 10);
    assert.equal(result.stats.tracks['simultaneous-b'].seconds, 10);
  });
});
