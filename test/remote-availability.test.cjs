const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules) {
  const compiled = ts.transpileModule(fs.readFileSync(require.resolve(file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: name => modules[name] });
  return exports;
}

test('desactivar durante un arranque lento deja el servicio detenido', async () => {
  let completeStart;
  const calls = [];
  const state = {};
  const native = {
    start: () => { calls.push('start'); return new Promise(resolve => { completeStart = resolve; }); },
    stop: async () => { calls.push('stop'); return true; },
  };
  const { syncRemotePlaybackAvailability: sync } = load('../src/services/RemotePlaybackAvailability.ts', {
    'react-native': { NativeModules: { RemotePlaybackModule: native }, Platform: { OS: 'android' } },
    '../store/deviceStore': { useDeviceStore: { setState: update => Object.assign(state, update) } },
  });
  const start = sync('always', true, false);
  await new Promise(setImmediate);
  const stop = sync('foreground', true, false);
  assert.deepEqual(calls, ['start']);
  completeStart(true);
  await Promise.all([start, stop]);
  assert.deepEqual(calls, ['start', 'stop']);
  assert.equal(state.backgroundServiceActive, false);
});

for (const alreadyStopped of [false, true]) {
  test(alreadyStopped ? 'la tarea se libera si el servicio paró antes de escuchar' : 'detener el servicio libera la tarea de fondo', async () => {
    let listener;
    let releases = 0;
    let removals = 0;
    const { remotePlaybackTask } = load('../src/services/RemotePlaybackTask.ts', {
      'react-native': {
        DeviceEventEmitter: { addListener: (_name, callback) => { listener = callback; return { remove: () => { removals += 1; } }; } },
        NativeModules: { RemotePlaybackModule: { isRunning: async () => !alreadyStopped } },
      },
      './DeviceAgent': { startDeviceAgent: () => () => { releases += 1; } },
    });
    const task = remotePlaybackTask();
    await new Promise(setImmediate);
    if (!alreadyStopped) listener();
    await task;
    assert.equal(releases, 1);
    assert.equal(removals, 1);
  });
}

test('el evento de parada y la comprobación nativa liberan la tarea una sola vez', async () => {
  let listener;
  let completeCheck;
  let releases = 0;
  let removals = 0;
  const { remotePlaybackTask } = load('../src/services/RemotePlaybackTask.ts', {
    'react-native': {
      DeviceEventEmitter: { addListener: (_name, callback) => { listener = callback; return { remove: () => { removals += 1; } }; } },
      NativeModules: { RemotePlaybackModule: { isRunning: () => new Promise(resolve => { completeCheck = resolve; }) } },
    },
    './DeviceAgent': { startDeviceAgent: () => () => { releases += 1; } },
  });
  const task = remotePlaybackTask();
  listener();
  completeCheck(false);
  await task;
  await new Promise(setImmediate);
  assert.equal(releases, 1);
  assert.equal(removals, 1);
});
