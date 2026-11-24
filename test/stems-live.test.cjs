const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');

const { adjustStemMix, stemMix, stemMixChanged, stemMuted } =
  createLoader()('src/features/automix/stemMix.ts');

test('los controles conservan límites y restauran los dB exactos al quitar Off', () => {
  const neutral = stemMix();
  assert.equal(stemMixChanged(neutral), false);
  let mix = neutral;
  for (let press = 0; press < 10; press++) {
    mix = adjustStemMix(mix, 3, -1);
    mix = adjustStemMix(mix, 0, 1);
  }
  assert.deepEqual(mix.gains, [6, 0, 0, -6]);
  const muted = adjustStemMix(mix, 3);
  assert.equal(stemMuted(muted, 3), true);
  assert.equal(adjustStemMix(muted, 3, 1), muted);
  assert.deepEqual(adjustStemMix(muted, 3), mix);
  assert.equal(stemMixChanged(adjustStemMix(neutral, 0)), true);
});

test('cada pulsación publica la mezcla vigente sin pedir render ni esperar otra pulsación', async () => {
  const calls = [];
  const bridge = {
    setLiveMix(...args) { calls.push(['live', ...args]); return Promise.resolve(true); },
    saveLiveMix(...args) { calls.push(['save', ...args]); return Promise.resolve(); },
    requestMix() { assert.fail('Mover un control no debe pedir un render'); },
  };
  const { useStemMix } = createLoader({
    react: { useState: () => [undefined, () => {}], useRef: value => ({ current: value }) },
    './stemsNative': { offlineStems: bridge },
  })('src/features/automix/useStemMix.ts');

  const uri = 'file:///music_cache/song.flac';
  useStemMix(uri, { hasStems: false }, assert.fail).change(3, 1);
  assert.deepEqual(calls, []);

  const controls = useStemMix(uri, { hasStems: true }, assert.fail);
  controls.change(3, -1);
  controls.change(3, -1);
  controls.change(3);
  assert.deepEqual(calls, [
    ['live', uri, [0, 0, 0, -1], 0],
    ['live', uri, [0, 0, 0, -2], 0],
    ['live', uri, [0, 0, 0, -2], 8],
  ]);
  await controls.save(uri);
  assert.deepEqual(calls.at(-1), ['save', uri, [0, 0, 0, -2], 8]);
  controls.change(3);
  assert.deepEqual(calls.at(-1), ['live', uri, [0, 0, 0, -2], 0]);
});
