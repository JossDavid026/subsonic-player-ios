const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');

function renderWithHooks() {
  const slots = [];
  let index = 0;
  return {
    react: {
      useEffect() {},
      useRef(value) {
        const slot = index++;
        return slots[slot] ??= { current: value };
      },
      useState(value) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = value;
        return [slots[slot], next => { slots[slot] = next; }];
      },
    },
    render(component) {
      index = 0;
      return component();
    },
  };
}

function findElement(node, match) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
  }
  if (!node?.props) return undefined;
  return match(node) ? node : findElement(node.props.children, match);
}

function fixture(fetch) {
  const hooks = renderWithHooks();
  const messages = [];
  let selections = 0;
  let store;
  const load = createLoader({
    react: hooks.react,
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      Platform: { OS: 'android' },
      StyleSheet: { create: styles => styles, hairlineWidth: 1 },
      ActivityIndicator: 'ActivityIndicator', Modal: 'Modal', Text: 'Text', TouchableOpacity: 'Button', View: 'View',
    },
    'expo-document-picker': {
      async getDocumentAsync() {
        const name = `playlist-${++selections}.csv`;
        return { canceled: false, assets: [{ name, uri: `file:///${name}` }] };
      },
    },
    'expo-crypto': { randomUUID },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../utils/playlistCsv': createLoader()('src/utils/playlistCsv.js'),
    '../services/tvAccountStorage': {},
    '../theme/chrome': { withOpacity: () => '#888' },
    '../store/themeStore': { useThemeStore: select => select({ currentTheme: { colors: {} } }) },
    '../store/dialogStore': { useDialogStore: select => select({ showMessage: (...message) => messages.push(message) }) },
    '../store/deemixStore': { useDeemixStore: select => select(store.getState()) },
    '../store/authStore': { useAuthStore: { getState: () => ({ token: 'test-token' }) } },
    './authStore': { useAuthStore: { getState: () => ({ token: 'test-token' }) } },
    'zustand/react': { create: require('zustand/vanilla').createStore },
  }, { fetch });
  store = load('src/store/deemixStore.ts').useDeemixStore;
  return { hooks, load, store, messages };
}

const csv = 'Título,Artista\nCanción,Artista\n';
const json = value => new Response(JSON.stringify(value));
const button = (tree, label) => findElement(tree, node => node.props.accessibilityLabel === label);

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Cancelada', 'AbortError')), { once: true });
  });
}

test('Cancelar el envío aborta el POST y cancela en el servidor solo su UUID', async () => {
  const uploads = [];
  const cancellations = [];
  let imports = [];
  const { hooks, load, store, messages } = fixture(async (url, options) => {
    if (url.startsWith('file:')) return new Response(csv);
    if (options.method === 'GET') return json({ imports });
    if (url.endsWith('/cancel')) {
      cancellations.push({ url, signal: options.signal, payload: JSON.parse(options.body) });
      return json({ id: uploads[0].payload.importId, canceled: true });
    }
    uploads.push({ signal: options.signal, payload: JSON.parse(options.body) });
    if (uploads.length === 1) return waitForAbort(options.signal);
    imports = [{ id: uploads[1].payload.importId, name: 'playlist-2', status: 'downloading' }];
    return json({ import: imports[0] });
  });
  const { CsvPlaylistImport } = load('src/components/CsvPlaylistImport.tsx');
  const render = () => hooks.render(() => CsvPlaylistImport({}));
  const pick = () => button(render(), 'Seleccionar CSV');

  const first = pick().props.onPress();
  await nextTurn();
  assert.equal(uploads.length, 1);
  assert.equal(pick().props.disabled, true);
  await button(render(), 'Cancelar importación CSV').props.onPress();
  assert.equal(uploads[0].signal.aborted, true);
  assert.equal(cancellations.length, 1);
  assert.ok(cancellations[0].url.endsWith(`/${uploads[0].payload.importId}/cancel`));
  assert.equal(cancellations[0].signal.aborted, false);
  assert.deepEqual(cancellations[0].payload, { pendingUpload: true });
  assert.equal(pick().props.disabled, false);
  assert.equal(button(render(), 'Cancelar importación CSV'), undefined);

  await pick().props.onPress();
  await first;
  assert.deepEqual(uploads.map(upload => upload.payload.name), ['playlist-1', 'playlist-2']);
  assert.notEqual(uploads[0].payload.importId, uploads[1].payload.importId);
  assert.deepEqual(store.getState().imports, imports);
  assert.deepEqual(messages, []);
});

test('el mismo botón cancela una importación que el servidor sigue procesando', async () => {
  const active = { id: randomUUID(), status: 'downloading' };
  const previous = { id: randomUUID(), status: 'done' };
  const cancellations = [];
  let imports = [active, previous];
  const { hooks, load, store, messages } = fixture(async (url, options) => {
    if (options.method === 'GET') return json({ imports });
    cancellations.push({ url, body: JSON.parse(options.body) });
    imports = [{ ...active, status: 'failed', error: 'import_canceled' }, previous];
    return json({ id: active.id, canceled: true });
  });
  const { CsvPlaylistImport } = load('src/components/CsvPlaylistImport.tsx');
  const render = () => hooks.render(() => CsvPlaylistImport({}));
  await store.getState().loadImports();
  await button(render(), 'Cancelar importación CSV').props.onPress();
  assert.equal(cancellations.length, 1);
  assert.ok(cancellations[0].url.endsWith(`/${active.id}/cancel`));
  assert.deepEqual(cancellations[0].body, { pendingUpload: false });
  assert.deepEqual(store.getState().imports, imports);
  assert.equal(button(render(), 'Seleccionar CSV').props.disabled, false);
  assert.deepEqual(messages, []);
});

test('Cancelar la lectura del CSV descarta su resultado aunque llegue después de elegir otro archivo', async () => {
  let signal;
  let finishOldRead;
  let finishNewRead;
  const uploads = [];
  const { hooks, load, messages } = fixture(async (url, options) => {
    if (url.endsWith('playlist-1.csv')) {
      signal = options.signal;
      return new Promise(resolve => { finishOldRead = () => resolve(new Response(csv)); });
    }
    if (url.endsWith('playlist-2.csv')) return new Promise(resolve => { finishNewRead = () => resolve(new Response(csv)); });
    if (options.method === 'GET') return json({ imports: [] });
    uploads.push(JSON.parse(options.body).name);
    return json({ import: { id: 'completed', status: 'done' } });
  });
  const { CsvPlaylistImport } = load('src/components/CsvPlaylistImport.tsx');
  const render = () => hooks.render(() => CsvPlaylistImport({}));
  const pick = () => button(render(), 'Seleccionar CSV');

  const first = pick().props.onPress();
  await nextTurn();
  button(render(), 'Cancelar importación CSV').props.onPress();
  assert.equal(signal.aborted, true);
  const second = pick().props.onPress();
  await nextTurn();
  finishOldRead();
  await first;
  assert.equal(pick().props.disabled, true);
  finishNewRead();
  await second;
  assert.deepEqual(uploads, ['playlist-2']);
  assert.deepEqual(messages, []);
});

test('el sondeo recupera la importación si el servidor la registra después de abortar el POST', { timeout: 1000 }, async t => {
  const registered = { id: 'existing', status: 'downloading', downloadsFinished: 1, downloads: 2 };
  let imports = [];
  let polled;
  const polling = new Promise(resolve => { polled = resolve; });
  const { store } = fixture(async (_, options) => {
    if (options.method === 'POST') return waitForAbort(options.signal);
    if (imports.length) polled();
    return json({ imports });
  });
  t.after(() => store.getState().stopPolling());
  store.setState({ status: { allowed: false } });
  const controller = new AbortController();
  const uploading = store.getState().importCsv('Prueba', csv, controller.signal);
  controller.abort();
  assert.deepEqual(await uploading, { ok: false });
  await nextTurn();
  assert.deepEqual(store.getState().imports, []);

  imports = [registered];
  store.getState().startPolling();
  await polling;
  await nextTurn();
  assert.deepEqual(store.getState().imports, [registered]);
});

test('Cancelar la comparación aborta la lectura, libera la UI y permite producir otro reporte', async () => {
  let signal;
  const { hooks, load, messages } = fixture(async (url, options) => {
    if (url.endsWith('playlist-1.csv')) {
      signal = options.signal;
      return waitForAbort(signal);
    }
    return new Response(csv);
  });
  const { usePlaylistCsvCompare } = load('src/components/PlaylistCsvCompare.tsx');
  const songs = [{ id: 'song', title: 'Canción', artist: 'Artista' }];
  const render = () => hooks.render(() => usePlaylistCsvCompare(songs));
  const report = () => findElement(render().report, node => node.type === 'Modal');

  const first = render().pickCsv();
  await nextTurn();
  assert.equal(render().busy, true);
  render().cancel();
  assert.equal(signal.aborted, true);
  assert.equal(render().busy, false);
  await first;
  assert.equal(report(), undefined);
  await render().pickCsv();
  assert.ok(report());
  assert.ok(findElement(report(), node => node.props.children === 'playlist-2.csv'));
  assert.deepEqual(messages, []);
});

test('el comparador conserva el resultado y puede abortar entre lotes de canciones', async () => {
  const pending = [];
  const load = createLoader({}, { setTimeout: callback => pending.push(callback) });
  const { comparePlaylistCsv, comparePlaylistCsvAsync } = load('src/utils/playlistCsv.js');
  const songs = Array.from({ length: 200 }, (_, index) => ({ id: String(index), title: `Canción ${index}` }));
  const source = 'Título\nCanción 1\nFaltante\n';
  const controller = new AbortController();
  const comparing = comparePlaylistCsvAsync(source, songs, controller.signal);
  pending.shift()();
  await nextTurn();
  assert.equal(pending.length, 1);
  controller.abort();
  pending.shift()();
  assert.equal(await comparing, undefined);

  const successful = comparePlaylistCsvAsync(source, songs, new AbortController().signal);
  for (const runBatch of pending) {
    runBatch();
    await nextTurn();
  }
  assert.deepEqual(await successful, comparePlaylistCsv(source, songs));
});
