const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

test('una hora de diagnósticos no escribe preferencias; sólo persiste cambios de modo', async () => {
  const writes = [];
  const load = createLoader({
    '@react-native-async-storage/async-storage': {
      getItem: async () => JSON.stringify({ state: { availabilityMode: 'playback' }, version: 0 }),
      setItem: async (key, value) => writes.push([key, JSON.parse(value)]), removeItem: async () => {},
    },
  });
  const store = load('src/store/deviceStore.ts').useDeviceStore;
  await new Promise(setImmediate);
  assert.equal(store.getState().availabilityMode, 'playback');
  for (let now = 0; now < 3_600_000; now += 5000) {
    store.setState({ connected: false });
    store.setState({ lastHeartbeatAt: now });
  }
  assert.equal(writes.length, 0);
  store.getState().setAvailabilityMode('always');
  store.getState().setAvailabilityMode('always');
  store.getState().setAvailabilityMode('foreground');
  await new Promise(setImmediate);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map(([, value]) => value.state), [{ availabilityMode: 'always' }, { availabilityMode: 'foreground' }]);
});
