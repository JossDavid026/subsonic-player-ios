const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

function fixture() {
  const calls = [];
  const load = createLoader({
    'react-native': { Platform: { OS: 'android' }, NativeModules: { EqualizerModule: {
      setBands: (freqs, gains) => calls.push(['bands', freqs, gains]), setEnabled: enabled => calls.push(['enabled', enabled]),
      setAudioSessionId: id => calls.push(['session', id]),
    }, TrackPlayerModule: { getAudioSessionId: async () => 123 } } },
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    '../services/audioEffectsNative': { setBassBoost() {}, setVirtualizer() {} },
  });
  return { load, calls, store: load('src/store/audioFxStore.ts').useAudioFxStore };
}

test('una barra aplica su ganancia sin alterar las frecuencias vecinas', () => {
  const { store, calls } = fixture();
  store.getState().setManualGain(3, 6);
  const gains = calls.filter(call => call[0] === 'bands').at(-1)[2];
  assert.equal(gains[3], 6);
  assert.ok(gains.every((gain, index) => index === 3 || gain === 0));
  assert.equal(store.getState().eqMode, 'manual');
  assert.equal(store.getState().presetId, 'custom');
});

test('las barras limitan ganancias, rechazan índices inválidos y ponen a cero', () => {
  const { store } = fixture();
  store.getState().setManualGain(0, 99);
  store.getState().setManualGain(1, -99);
  store.getState().setManualGain(20, 4);
  store.getState().setManualGain(2, NaN);
  assert.deepEqual(store.getState().manualGains.slice(0, 3), [12, -12, 0]);
  assert.equal(store.getState().manualGains.length, 16);
  store.getState().setPreset('flat');
  assert.ok(store.getState().manualGains.every(gain => gain === 0));
});

test('apagar conserva las barras y volver a encender aplica el ajuste', () => {
  const { store, calls } = fixture();
  store.getState().setManualGain(5, -3.5);
  store.getState().setEqMode('off');
  assert.deepEqual(calls.at(-1), ['enabled', false]);
  store.getState().setEqMode('manual');
  assert.equal(calls.filter(call => call[0] === 'bands').at(-1)[2][5], -3.5);
});

test('el puente usa la sesión de audio del reproductor', async () => {
  const { load, calls } = fixture();
  await load('src/services/equalizerNative.ts').syncEqAudioSession();
  assert.ok(calls.some(call => call[0] === 'session' && call[1] === 123));
});
