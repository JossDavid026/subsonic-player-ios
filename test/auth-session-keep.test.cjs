const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLoader } = require('./helpers/load-typescript.cjs');

const profile = { id: 'u1', email: 'persona@example.test', name: 'Persona', role: 'user' };

function fixture(fetch, { cachedUser = profile, loadConfig = async () => {} } = {}) {
  const secure = new Map([['auth_token', 'token-guardado']]);
  const local = new Map(cachedUser ? [['auth_user', JSON.stringify(cachedUser)]] : []);
  const load = createLoader({
    '../services/tvAccountSecureStorage': {
      accountSecureStorage: {
        getItemAsync: async key => secure.get(key) ?? null,
        deleteItemAsync: async key => { secure.delete(key); },
      },
    },
    '../services/tvAccountStorage': {
      accountStorage: {
        getItem: async key => local.get(key) ?? null,
        setItem: async (key, value) => { local.set(key, value); },
      },
    },
    '@react-native-community/netinfo': {
      fetch: async () => ({ isConnected: true, isInternetReachable: true }),
    },
    './configStore': { useConfigStore: { getState: () => ({ loadConfig }) } },
  }, { fetch });
  const { useAuthStore } = load(path.resolve(__dirname, '../src/store/authStore.ts'));
  return {
    secure,
    local,
    state: () => useAuthStore.getState(),
    loadAuth: options => useAuthStore.getState().loadAuth({ skipScopedLoads: true, ...options }),
  };
}

for (const [name, fetch] of [
  ['un tiempo agotado', async () => { throw new DOMException('Abortado', 'AbortError'); }],
  ['un corte de red', async () => { throw new TypeError('Network request failed'); }],
  ['un 503 de la API', async () => new Response(null, { status: 503 })],
  ['un 403 del proxy', async () => new Response('Forbidden', { status: 403 })],
  ['un 401 del proxy', async () => new Response('<html>Unauthorized</html>', { status: 401 })],
]) test(`${name} conserva la sesión guardada aunque Android informe que hay conexión`, async () => {
  const current = fixture(fetch);
  await current.loadAuth({ skipConfigLoad: true });
  assert.equal(current.secure.get('auth_token'), 'token-guardado');
  assert.equal(current.state().token, 'token-guardado');
  assert.deepEqual(current.state().user, profile);
  assert.equal(current.state().isReady, true);
});

test('el rechazo de /auth/me elimina el token revocado o vencido', async () => {
  const current = fixture(async (url, request) => {
    assert.equal(new URL(url).pathname, '/auth/me');
    assert.equal(request.headers.Authorization, 'Bearer token-guardado');
    return new Response('{"error": "unauthorized"}', { status: 401 });
  });
  await current.loadAuth();
  assert.equal(current.secure.has('auth_token'), false);
  assert.equal(current.state().token, null);
  assert.equal(current.state().isReady, true);
});

test('sin perfil en disco se puede recuperar la sesión cuando vuelva el servicio', async () => {
  let available = false;
  const current = fixture(async () => available
    ? Response.json({ user: profile })
    : new Response(null, { status: 503 }), { cachedUser: null });
  await current.loadAuth();
  assert.equal(current.secure.get('auth_token'), 'token-guardado');
  assert.equal(current.state().token, null);
  available = true;
  await current.loadAuth();
  assert.equal(current.state().token, 'token-guardado');
  assert.deepEqual(current.state().user, profile);
  assert.deepEqual(JSON.parse(current.local.get('auth_user')), profile);
});

test('un error de configuración después de validar el token conserva la sesión', async () => {
  const refreshed = { ...profile, name: 'Nombre actualizado' };
  const current = fixture(async () => Response.json({ user: refreshed }), {
    loadConfig: async () => { throw new Error('Fallo de configuración local'); },
  });
  await current.loadAuth();
  assert.deepEqual(current.state().user, refreshed);
  assert.equal(current.state().isReady, true);
  assert.equal(current.secure.get('auth_token'), 'token-guardado');
});
