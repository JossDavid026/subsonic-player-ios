const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

test('el ranking de Metro conserva Unicode y evita métodos nativos dentro del worker', async () => {
  const runtime = vm.createContext({});
  vm.runInContext(`
    for (const method of ['normalize', 'toLowerCase', 'toUpperCase', 'localeCompare']) {
      String.prototype[method] = () => { throw new Error('Método nativo en worker: ' + method); };
    }
  `, runtime);
  const worklets = new Map();
  const modules = new Map();
  const runOnJS = callback => callback;
  let workerAnswer;

  function hydrate(worklet) {
    if (worklet === runOnJS || typeof worklet !== 'function') return worklet;
    if (!worklets.has(worklet)) {
      assert.ok(worklet.__initData?.code, `${worklet.name} no está preparado para el worker`);
      const execute = vm.runInContext(`(${worklet.__initData.code})`, runtime);
      const closure = Object.fromEntries(Object.entries(worklet.__closure).map(([key, value]) => [key, hydrate(value)]));
      worklets.set(worklet, execute.bind({ __closure: closure }));
    }
    return worklets.get(worklet);
  }

  const reanimated = {
    createWorkletRuntime(name) { assert.equal(name, 'Radio ranking'); return runtime; },
    runOnJS,
    runOnRuntime(_runtime, worklet) {
      const execute = hydrate(worklet);
      return (input, textFold, answer) => setImmediate(() => execute(input, textFold, output => {
        workerAnswer = output;
        answer(output);
      }));
    },
  };

  function loadMetro(filename) {
    filename = path.resolve(filename);
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} };
    modules.set(filename, module);
    const { code } = babel.transformFileSync(filename, {
      caller: { name: 'metro', platform: 'android', isDev: false, supportsStaticESM: false },
    });
    const requireModule = name => {
      if (name === 'react-native') return { Platform: { OS: 'android', isTV: false } };
      if (name === 'react-native-reanimated') return reanimated;
      if (name.startsWith('.')) return loadMetro(path.resolve(path.dirname(filename), name + '.ts'));
      return require(name);
    };
    new Function('require', 'module', 'exports', code)(requireModule, module, module.exports);
    return module.exports;
  }

  const { toMashupTrack } = loadMetro('src/features/mashup/music.ts');
  const { defaultRadioSettings, getRadioContext } = loadMetro('src/features/radio/settings.ts');
  const { recommend, recommendAsync } = loadMetro('src/features/radio/engine.ts');
  const { normalizeRadioText } = loadMetro('src/features/radio/compatibility.ts');
  const makeTrack = (id, title, bpm, key) => toMashupTrack({
    id, title, artist: 'Ártïstas', album: 'México 🇲🇽', genre: 'Éxitos', duration: 160, parent: '', isDir: false,
    isrc: `us-aaa-00-0000${id}`,
  }, {
    audio_fingerprint: 'hash-' + id, analyzer_version: 1, duration_secs: 160,
    bpm, camelot: key, bpm_confidence: 0.94, key_confidence: 0.90,
  }, false);
  const seed = makeTrack('1', 'Energía', 120, '8B');
  const settings = { ...defaultRadioSettings, personality: 'nostalgic' };
  const input = {
    seed, settings, context: getRadioContext(settings, { hour: 22 }),
    candidates: ['2', '3', '4', '5'].map((id, i) => ({
      track: makeTrack(id, 'Acción y recuerdos ' + id, 100 + i * 15, '8A'),
      playlistNames: ['Noche'], playlistTargets: ['moment:night'],
    })),
    now: 2_000_000_000_000, played: [seed.song], signals: {}, rejected: [], history: [], sessionId: 'metro', preferredId: '4',
  };
  const { maxSliceMs, ...asynchronous } = await recommendAsync(input, () => {});
  assert.equal(typeof workerAnswer, 'string');
  assert.ok(Number.isFinite(maxSliceMs));
  assert.deepEqual(asynchronous, { ...JSON.parse(JSON.stringify(recommend(input))), execution: 'worker' });
  assert.equal(normalizeRadioText('ΟΣ'), normalizeRadioText('ος'));
});
