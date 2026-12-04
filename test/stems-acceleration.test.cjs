const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');

const theme = { colors: {} };
const themeMocks = {
  '../../store/themeStore': { useThemeStore: select => select({ currentTheme: theme }) },
  '../../theme/chrome': { getThemeChrome: () => ({}) },
};
const primitives = {
  StyleSheet: { create: styles => styles },
  Text: 'Text', View: 'View', Switch: 'Switch', Modal: 'Modal', FlatList: 'FlatList', Pressable: 'Pressable',
};
const controls = createLoader({
  ...themeMocks,
  'react-native': primitives,
})('src/features/automix/PreparationControls.tsx');

function findElement(element, matches) {
  if (Array.isArray(element)) {
    for (const child of element) {
      const found = findElement(child, matches);
      if (found) return found;
    }
  }
  if (!element?.props) return undefined;
  return matches(element) ? element : findElement(element.props.children, matches);
}

test('el interruptor NNAPI expone el estado nativo y guía al reproceso de la misma playlist', () => {
  const changes = [];
  const rendered = controls.StemAccelerationSwitch({ value: true, onChange: enabled => changes.push(enabled) });
  const input = findElement(rendered, element => element.type === 'Switch');
  assert.equal(input.props.accessibilityLabel, 'Aceleración NNAPI');
  assert.equal(input.props.value, true);
  input.props.onValueChange(false);
  assert.deepEqual(changes, [false]);
  assert.ok(findElement(rendered, element => typeof element.props.children === 'string' &&
    element.props.children.includes('«Reprocesar todos» en la misma playlist')));
});

test('los resultados muestran el tiempo y el motor efectivo, incluso con fallback o caché', () => {
  const detail = result => controls.StemPreparationDetails({ result })?.props.children;
  assert.equal(detail({ preparationMs: 63700, engine: 'nnapi', engineReason: 'validated' }), 'Preparación 1 min 3,7 s · Motor NNAPI');
  assert.equal(detail({ preparationMs: 1990, engine: 'xnnpack', engineReason: 'disabled' }), 'Preparación 2 s · Motor XNNPACK (CPU) · NNAPI desactivada');
  assert.equal(detail({ engine: 'xnnpack', engineReason: 'too_slow' }), 'Motor XNNPACK (CPU) · NNAPI sin mejora suficiente');
  assert.equal(detail({ engine: 'cpu', engineReason: 'no_accelerator' }), 'Motor CPU · Sin acelerador NNAPI');
  assert.equal(detail({ preparationMs: 4, engine: 'cache', engineReason: 'cache_hit' }), 'Preparación 4 ms · Caché reutilizada');
  assert.equal(detail({ preparationMs: 17030, engine: 'mixed', engineReason: 'inference_failed' }), 'Preparación 17 s · Motores NNAPI y CPU · Falló la inferencia con NNAPI');
  assert.equal(detail({ preparationMs: 2930, engine: 'mixed', engineReason: 'resumed_nnapi' }), 'Preparación 2,9 s · Motor NNAPI en bloques nuevos');
  assert.equal(detail({ preparationMs: null, engine: null }), undefined);
});

test('cambiar el ajuste de la cola conserva la preparación y solo «Reprocesar todos» fuerza trabajo nuevo', async () => {
  const song = { id: 'local-1', path: '/fixtures/song.flac', title: 'Canción' };
  const source = { id: 'playlist', name: 'Prueba', songCount: 1, songs: [song] };
  const track = { id: song.id, title: song.title, state: 'ready', preparationMs: 930, engine: 'nnapi' };
  const batch = { id: source.id, mode: 'running', total: 1, ready: 1, failed: 0, percent: 100, tracks: [track] };
  const queue = { available: true, accelerated: true, fast: false, plugged: true, batches: [batch] };
  const states = [undefined, [], queue, '', false];
  let stateIndex = 0;
  const calls = [];
  const bridge = {
    status() {},
    async playlistStemsStatus() { return JSON.stringify(queue); },
    async setStemAcceleration(enabled) {
      queue.accelerated = enabled;
      calls.push(['acceleration', enabled]);
    },
    async enqueuePlaylistStems(id, name, entries, force) {
      calls.push(['enqueue', id, name, JSON.parse(entries), force]);
    },
  };
  const { PlaylistStemsPanel } = createLoader({
    ...themeMocks,
    'react-native': { ...primitives, NativeModules: { OfflineStems: bridge }, Platform: { OS: 'android' } },
    react: {
      useEffect() {},
      useRef: value => ({ current: value }),
      useState() {
        const index = stateIndex++;
        return [states[index], next => { states[index] = next; }];
      },
    },
    'react-native-track-player': {},
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../../api/subsonic': {},
    '../../services/CacheManager': {},
    '../../store/configStore': { useConfigStore: select => select({ appMode: 'local' }) },
    '../../store/networkStore': { useNetworkStore: Object.assign(select => select({}), { getState: () => ({}) }) },
    '../../store/localPlaylistStore': {},
    '../../store/downloadStore': { useDownloadStore: { getState: () => ({ loadDownloads: async () => {} }) } },
    '../../components/downloadQualityDialog': { chooseDownloadQuality: (songs, kind, select) => select('flac') },
    './PreparationControls': controls,
  })('src/features/automix/PlaylistStemsPanel.tsx');

  const renderList = () => {
    stateIndex = 0;
    return findElement(PlaylistStemsPanel({ visible: true, source, onClose() {} }), element => element.type === 'FlatList');
  };
  const switchIn = list => findElement(list.props.ListHeaderComponent, element => element.type === controls.StemAccelerationSwitch);
  const list = renderList();
  const row = list.props.renderItem({ item: track });
  assert.deepEqual(findElement(row, element => element.type === controls.StemPreparationDetails).props.result, track);
  assert.equal(switchIn(list).props.value, true);
  switchIn(list).props.onChange(false);
  await nextTurn();
  assert.deepEqual(calls, [['acceleration', false]]);
  const updated = renderList();
  assert.equal(switchIn(updated).props.value, false);
  assert.deepEqual(updated.props.data, [track]);

  const reprocess = findElement(updated.props.ListHeaderComponent, element =>
    element.type === 'Pressable' && element.props.children?.props.children === 'Reprocesar todos');
  reprocess.props.onPress();
  await nextTurn();
  assert.deepEqual(calls[1], ['enqueue', source.id, source.name, [{
    song: { id: song.id, title: song.title }, uri: 'file:///fixtures/song.flac', quality: 'flac',
  }], true]);

  delete states[2].accelerated;
  assert.equal(switchIn(renderList()), undefined);
});
