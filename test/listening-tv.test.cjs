const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createStore } = require('zustand/vanilla');
const { createLoader } = require('./helpers/load-typescript.cjs');

const profile = '0123456789abcdef01234567';
const user = { id: 'linked-account', email: 'linked@example.test', name: 'Cuenta de prueba', role: 'user' };
const song = { id: 'track', title: 'Pista', artist: 'Artista', album: 'Disco', duration: 180, parent: '', isDir: false };
const year = 2026;
const missingSession = /Vincula este perfil de TV/;
const settled = () => new Promise(resolve => setImmediate(resolve));

function fixture({ linked = true, released = true } = {}) {
  const raw = new Map([
    ['@tv_accounts_v1', JSON.stringify({ activeId: profile, accounts: [
      { id: 'primary', name: 'Otro perfil', subtitle: 'other@example.test' },
      { id: profile, name: user.name, subtitle: user.email, userId: user.id },
    ] })],
    ['auth_user', JSON.stringify({ id: 'other-account', email: 'other@example.test' })],
  ]);
  const secrets = new Map([['auth_token', 'other-token']]);
  const link = () => {
    raw.set(`@tv-account:${profile}:auth_user`, JSON.stringify(user));
    secrets.set(`tv.${profile}.auth_token`, 'linked-token');
  };
  if (linked) link();
  const requests = [];
  const cloud = new Map();
  const playbackEvents = new Map();
  const radioTrack = { ...song, listeningSong: song, listeningSource: 'server', radioSessionId: 'radio', radioEntryId: 'entry' };
  let now = new Date(year, 10, 23, 12).getTime();
  let status = 200;
  let rejectWrite = false;
  const network = createStore(() => ({ isOffline: false }));
  const auth = createStore(() => ({ token: 'wrong-token', user: { email: 'wrong@example.test' } }));
  const model = createLoader()('src/features/listening/model.ts');
  const cloudYear = () => Array.from(cloud.values()).reduce((stats, bucket) => model.addListening(stats, bucket), model.emptyYear());
  const load = createLoader({
    '@react-native-async-storage/async-storage': {
      getItem: async key => raw.get(key) ?? null,
      setItem: async (key, value) => { if (rejectWrite) throw new Error('Disco lleno'); raw.set(key, value); },
    },
    'expo-secure-store': { getItemAsync: async key => secrets.get(key) ?? null },
    'expo-file-system/legacy': { documentDirectory: null },
    'expo-crypto': { randomUUID },
    'react-native-track-player': {
      Event: Object.fromEntries(['PlaybackActiveTrackChanged', 'PlaybackState', 'PlaybackProgressUpdated', 'PlaybackQueueEnded'].map(name => [name, name])),
      State: { Playing: 'playing' },
      addEventListener: (event, listener) => playbackEvents.set(event, listener),
      getActiveTrack: async () => radioTrack,
      getActiveTrackIndex: async () => 0,
      getPlaybackState: async () => ({ state: 'playing' }),
      getProgress: async () => ({ position: 45 }),
    },
    'react-native': {
      Platform: { isTV: true },
      AppState: { addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: styles => styles }, Text: 'text', View: 'view',
    },
    react: { useEffect() {}, useMemo: fn => fn(), useState: value => [value, () => {}] },
    'expo-linear-gradient': { LinearGradient: 'gradient' },
    '../store/authStore': { useAuthStore: auth },
    '../store/networkStore': { useNetworkStore: network },
    '../store/configStore': {},
    '../../store/listeningStatsStore': { useListeningStatsStore: () => store.getState() },
    '../../features/listening/useRecapDate': { useRecapDate: () => new Date(year, 10, 23) },
    '../../features/recap/RecapAvailability': { useRecapAvailability: () => ({ available: released, canOpen: () => released }) },
    '../../features/recap/RecapLaunch': { RecapLaunch: 'countdown' },
    './TVUI': { TVAction: 'action', TVFeedback: 'feedback', TVBack: 'back', TVHeading: 'heading', TVPage: 'page', TVSongs: 'songs', tv: {}, tvStyles: {} },
    './tvMedia': {},
  }, { Date: class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }, fetch: async (_url, { method, headers, body }) => {
    requests.push({ method, token: headers.Authorization });
    if (status !== 200) return new Response('{}', { status });
    if (method === 'GET') return Response.json({ year, stats: cloudYear(), availableYears: [year] });
    const { buckets } = JSON.parse(body);
    for (const bucket of buckets) {
      const previous = cloud.get(bucket.id);
      cloud.set(bucket.id, { ...bucket, seconds: Math.max(bucket.seconds, previous?.seconds ?? 0),
        plays: Math.max(bucket.plays, previous?.plays ?? 0) });
    }
    return Response.json({ accepted: buckets.map(bucket => cloud.get(bucket.id)), years: { [year]: cloudYear() } });
  } });
  const store = load('src/store/listeningStatsStore.ts').useListeningStatsStore;
  const storage = load('src/features/listening/storage.ts');
  const recorder = load('src/services/ListeningRecorder.ts');
  const screen = load('src/screens/tv/TVRecapScreen.tsx').TVRecapScreen;
  const render = () => screen({ navigation: { goBack() {} } });
  return {
    store, storage, recorder, requests, cloud, network, link, render,
    status(code) { status = code; },
    rejectWrite(value) { rejectWrite = value; },
    seconds: () => model.summarizeYear(store.getState().getYear(year)).totalSeconds,
    record(seconds, plays = 1) {
      const state = store.getState();
      state.recordListening(song, seconds, plays, new Date(year, 10, 23, 12).getTime(), 'server', state.scope);
    },
    async listenToRadio(seconds) {
      await recorder.startListeningRecorder();
      for (let second = 1; second <= seconds; second++) {
        now += 1000;
        playbackEvents.get('PlaybackProgressUpdated')({ track: 0, position: 45 + second });
      }
      playbackEvents.get('PlaybackState')({ state: 'paused' });
    },
  };
}

function findElement(node, predicate) {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return;
  }
  if (predicate(node)) return node;
  if (typeof node.type === 'function') return findElement(node.type(node.props), predicate);
  return findElement(node.props?.children, predicate);
}

test('la TV muestra la cuenta regresiva en lugar de las estadísticas de 2026 antes del estreno', async () => {
  const f = fixture({ released: false });
  await f.store.getState().load();
  f.record(30);
  assert.equal(f.render().type, 'countdown');
  assert.equal(findElement(f.render(), node => node.props?.focusKey === 'recap/refresh'), undefined);
  assert.equal(f.requests.length, 0);
});

test('la TV envía y consulta con el token y correo del perfil vinculado', async t => {
  const f = fixture();
  f.cloud.set('phone', { day: '2026-11-23', trackKey: 'server:phone', song,
    seconds: 120, plays: 1, firstAt: Date.UTC(year, 10, 23), lastAt: Date.UTC(year, 10, 23) });
  await f.store.getState().load();
  assert.equal(f.store.getState().scope, user.email);
  f.record(30);
  t.after(f.recorder.startListeningSync());
  await settled();
  assert.deepEqual(f.requests, [{ method: 'POST', token: 'Bearer linked-token' }]);
  assert.equal(f.seconds(), 150);
  findElement(f.render(), node => node.props?.focusKey === 'recap/refresh').props.onPress();
  await settled();
  assert.deepEqual(f.requests.at(-1), { method: 'GET', token: 'Bearer linked-token' });
  assert.ok(findElement(f.render(), node => node.props?.children === 'Escuchas sincronizadas.'));
});

test('la TV suma Radio al resumen del perfil desde una posición ya iniciada y sincroniza dos veces sin duplicar', async () => {
  const f = fixture();
  f.network.setState({ isOffline: true });
  await f.store.getState().load();
  f.record(30);
  await f.listenToRadio(65);
  assert.equal(f.store.getState().totalSecondsListened, 95);
  assert.equal(f.seconds(), 95);
  assert.equal(f.requests.length, 0);
  assert.ok(findElement(f.render(), node => node.props?.children?.join?.('') === '1 min'));

  f.network.setState({ isOffline: false });
  await f.recorder.refreshTVListening(year);
  await f.recorder.refreshTVListening(year);
  assert.deepEqual(f.requests, [
    { method: 'POST', token: 'Bearer linked-token' },
    { method: 'GET', token: 'Bearer linked-token' },
  ]);
  assert.equal(f.cloud.size, 1);
  const [bucket] = f.cloud.values();
  assert.equal(bucket.seconds, 95);
  assert.equal(bucket.plays, 2);
  assert.equal(f.seconds(), 95);
});

test('la migración conserva UUID, deduplica copias y sobrevive a un guardado fallido y a reinicios', async () => {
  const f = fixture({ linked: false });
  await f.store.getState().load();
  assert.equal(f.store.getState().scope, 'guest');
  f.record(20);
  await f.store.getState().flush();
  const guest = await f.storage.readJournal('guest');
  const [key, original] = Object.entries(guest.buckets)[0];
  const second = { ...original, id: randomUUID(), seconds: 10 };
  await f.storage.writeJournal('guest', JSON.stringify({ ...guest, buckets: { [key]: original, [second.id]: second } }));
  await f.storage.writeJournal(user.email, JSON.stringify(guest));
  await f.storage.writeJournal('other@example.test', JSON.stringify(guest));
  f.cloud.set(original.id, { ...original, seconds: 25 });
  f.link();
  f.rejectWrite(true);
  await f.store.getState().load();
  assert.equal(f.store.getState().ready, false);
  assert.equal((await f.storage.readJournal(user.email)).importedTVGuest, false);
  f.rejectWrite(false);
  await f.store.getState().load();
  assert.equal(f.seconds(), 30);
  assert.equal(Object.keys(f.store.getState().buckets).length, 2);
  await f.recorder.refreshTVListening(year);
  assert.equal(f.seconds(), 35);
  assert.equal(f.cloud.size, 2);
  await f.store.getState().load();
  await f.recorder.refreshTVListening(year);
  assert.equal(f.seconds(), 35);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
  assert.deepEqual(await f.storage.readJournal('other@example.test'), guest);
  assert.ok((await f.storage.readJournal('guest')).buckets[key]);
});

test('el botón muestra instrucciones sin sesión, sin red y cuando la API rechaza la petición', async () => {
  const f = fixture({ linked: false });
  await f.store.getState().load();
  const press = async message => {
    const button = findElement(f.render(), node => node.props?.focusKey === 'recap/refresh');
    assert.equal(button.props.label, 'Sincronizar');
    button.props.onPress();
    await settled();
    assert.ok(findElement(f.render(), node => node.props?.accessibilityLiveRegion === 'polite' &&
      typeof node.props.children === 'string' && message.test(node.props.children)));
  };
  await press(missingSession);
  assert.equal(f.requests.length, 0);
  f.link();
  await f.store.getState().load();
  f.network.setState({ isOffline: true });
  await press(/Sin conexión a Internet.*Conecta la televisión/);
  assert.equal(f.requests.length, 0);
  f.network.setState({ isOffline: false });
  for (const [status, message] of [[401, /sesión ya no es válida.*vincular/], [403, /servidor rechazó.*soporte/], [503, /servidor.*503.*Inténtalo de nuevo/]]) {
    f.status(status);
    await press(message);
  }
  f.status(200);
  await press(/Escuchas sincronizadas/);
});
