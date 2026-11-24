const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

test('una escritura o cambio de puntero fallido conserva el último historial completo', async () => {
  const pointers = new Map();
  const files = new Map();
  let failure = null;
  const load = createLoader({
    '@react-native-async-storage/async-storage': {
      getItem: async key => pointers.get(key) || null,
      setItem: async (key, value) => { if (failure === 'pointer') throw new Error('Sin espacio'); pointers.set(key, value); },
    },
    'expo-file-system/legacy': {
      documentDirectory: 'file:///private/',
      makeDirectoryAsync: async () => {},
      readAsStringAsync: async filename => files.get(filename),
      writeAsStringAsync: async (filename, value) => {
        if (failure === 'file') { files.set(filename, '{'); throw new Error('Escritura interrumpida'); }
        files.set(filename, value);
      },
      deleteAsync: async filename => { files.delete(filename); },
    },
    'expo-crypto': { randomUUID: require('node:crypto').randomUUID },
  });
  const { readJournal, writeJournal } = load('src/features/listening/storage.ts');
  await writeJournal('a@example.test', '{"seconds":10}');
  await writeJournal('b@example.test', '{"seconds":8}');
  for (const stage of ['file', 'pointer']) {
    failure = stage;
    await assert.rejects(writeJournal('a@example.test', '{"seconds":20}'));
    assert.deepEqual(await readJournal('a@example.test'), { seconds: 10 });
    assert.deepEqual(await readJournal('b@example.test'), { seconds: 8 });
  }
  failure = null;
  await writeJournal('a@example.test', '{"seconds":20}');
  assert.deepEqual(await readJournal('a@example.test'), { seconds: 20 });
  assert.deepEqual(await readJournal('b@example.test'), { seconds: 8 });
});
