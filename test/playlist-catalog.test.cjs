const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const davidCatalog = 'https://musica.dvguzman.com';
const playlist = (id, fields = {}) => ({ id, name: id, duration: 0, songCount: 0, ...fields });
const owned = playlist('owned', { ownedByAccount: true, public: true });
const shared = playlist('shared', { ownedByAccount: false, public: true });
const catalogOnly = playlist('legacy');

function fixture({ admin = true, url = davidCatalog, username = 'david', linked = true } = {}) {
  const config = { url, username };
  let connection = linked ? { server: url, username, token: 'session', key: 'session' } : null;
  const calls = [];
  const replies = [];
  const direct = {
    getConfig: () => config,
    getPlaylists: async () => {
      calls.push('Navidrome list');
      return [playlist(owned.id), playlist(shared.id), catalogOnly];
    },
    getPlaylist: async id => {
      calls.push(`Navidrome detail ${id}`);
      return { playlist: playlist(id), songs: [] };
    },
    createPlaylist: async name => { calls.push(`Navidrome create ${name}`); },
    deletePlaylist: async id => { calls.push(`Navidrome delete ${id}`); },
  };
  const load = createLoader({
    './subsonicClient': { subsonicClient: direct },
    '../store/personalLibraryStore': { getLibraryConnection: () => connection },
    '../store/authStore': { useAuthStore: { getState: () => ({ isAdmin: () => admin }) } },
    './auth': { AUTH_API_BASE: 'https://playlist-api.example.test' },
  }, {
    fetch: async (url, request) => {
      const path = new URL(url).pathname.replace('/v1/library/personal/playlists', '');
      calls.push(`Personal ${request.method} ${path || '/'}`);
      assert.equal(request.headers.Authorization, 'Bearer session');
      const { body, status = 200 } = replies.shift() ?? {};
      return { status, ok: status < 300, json: async () => body };
    },
  });
  return {
    api: load('src/api/subsonic.ts').subsonicApi,
    changeSession: () => { connection = { ...connection, key: 'different-session' }; },
    direct, replies, calls,
  };
}

test('combina las playlists de David por ID y conserva los permisos personales', async () => {
  const { api, replies, calls } = fixture();
  const personalOnly = playlist('personal', { ownedByAccount: true });
  const body = { playlists: [owned, personalOnly], shared: [owned, shared] };
  replies.push({ body }, { body });
  assert.deepEqual(await api.getPlaylists(), [owned, personalOnly, shared, {
    ...catalogOnly, ownedByAccount: false, catalogOnly: true,
  }]);
  assert.deepEqual(await api.getSharedPlaylists(), [owned, shared]);
  assert.equal(calls.filter(call => call === 'Navidrome list').length, 1);
});

test('retiene las playlists del catálogo durante un fallo transitorio y las actualiza al recuperarse', async () => {
  const { api, direct, replies } = fixture();
  const body = { playlists: [], shared: [shared] };
  replies.push({ body }, { body }, { body });
  const first = await api.getPlaylists();
  direct.getPlaylists = async () => { throw new Error('timeout'); };
  assert.deepEqual(await api.getPlaylists(first), first);
  direct.getPlaylists = async () => [];
  assert.deepEqual(await api.getPlaylists(first), [shared]);
});

test('descarta el catálogo si cambia la cuenta durante la consulta', async () => {
  const { api, direct, replies, changeSession } = fixture();
  replies.push({ body: { playlists: [owned], shared: [] } });
  let signalStarted;
  const started = new Promise(resolve => { signalStarted = resolve; });
  direct.getPlaylists = () => new Promise(resolve => { signalStarted(resolve); });
  const loading = api.getPlaylists();
  const finish = await started;
  changeSession();
  finish([catalogOnly]);
  await assert.rejects(loading, { message: 'library_connection_changed' });
});

test('las otras cuentas y conexiones mantienen el filtrado de biblioteca personal', async () => {
  for (const options of [
    { admin: false }, { url: 'https://other.example.test' }, { username: 'another-user' },
  ]) {
    const { api, replies, calls } = fixture(options);
    replies.push({ body: { playlists: [owned], shared: [shared] } });
    replies.push({ status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await api.getPlaylists(), [owned]);
    await assert.rejects(api.getPlaylist(catalogOnly.id), { message: 'not_found' });
    assert.ok(calls.every(call => call.startsWith('Personal ')));
  }
});

test('abre una playlist del catálogo en solo lectura y mantiene las escrituras personales', async () => {
  const { api, replies, calls } = fixture();
  replies.push(
    { status: 404, body: { error: 'not_found' } },
    { status: 401, body: { error: 'session_required' } },
    { status: 401, body: { error: 'session_required' } },
    { status: 201, body: { playlist: owned } },
    { status: 204 },
    { status: 404, body: { error: 'not_found' } },
  );
  assert.deepEqual(await api.getPlaylist(catalogOnly.id), {
    playlist: { ...catalogOnly, ownedByAccount: false, catalogOnly: true }, songs: [],
  });
  await assert.rejects(api.getPlaylist('denied'), { message: 'session_required' });
  await assert.rejects(api.getPlaylists(), { message: 'session_required' });
  await api.createPlaylist('new');
  await api.deletePlaylist(owned.id);
  await assert.rejects(api.deletePlaylist(catalogOnly.id), { message: 'not_found' });
  assert.ok(calls.includes('Personal POST /'));
  assert.deepEqual(calls.filter(call => call.startsWith('Navidrome detail')), ['Navidrome detail legacy']);
  assert.ok(calls.every(call => !/^Navidrome (create|delete)/.test(call)));
});

test('sin biblioteca vinculada se mantiene la ruta directa para las playlists', async () => {
  const { api, calls } = fixture({ linked: false });
  assert.equal((await api.getPlaylists()).length, 3);
  assert.deepEqual(await api.getPlaylist(catalogOnly.id), { playlist: catalogOnly, songs: [] });
  await api.createPlaylist('new');
  await api.deletePlaylist(catalogOnly.id);
  assert.deepEqual(calls, ['Navidrome list', 'Navidrome detail legacy', 'Navidrome create new', 'Navidrome delete legacy']);
});
