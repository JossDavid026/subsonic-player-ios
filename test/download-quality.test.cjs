const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

test('estimaciones por duración y cuatro stems con tamaños decimales', () => {
  const { estimateDownloadBytes, songFormat } = createLoader()('src/services/downloadQuality.ts');
  const short = [{ duration: 180, bitRate: 1_000, size: 22_550_000 }];
  const long = [{ duration: 300 }];
  assert.equal(estimateDownloadBytes(short, 'flac', 'song'), 22_550_000);
  assert.equal(estimateDownloadBytes(short, 'opus128', 'stems'), 11_635_200);
  assert.equal(estimateDownloadBytes(long, 'opus128', 'stems'), 19_392_000);
  assert.equal(estimateDownloadBytes(short, 'opus192', 'stems'), 17_452_800);
  assert.equal(estimateDownloadBytes(long, 'opus192', 'stems'), 29_088_000);
  assert.equal(estimateDownloadBytes([{ duration: 0 }], 'opus128', 'song'), null);
  assert.equal(songFormat({ suffix: 'flac' }, 'opus128', 'opus'), 'Opus 128');
  assert.equal(songFormat({ suffix: 'flac' }), 'FLAC');
  assert.equal(songFormat({ suffix: 'mp3' }, 'flac', 'mp3'), 'MP3');
});

test('pregunta con pesos, respeta la elección y aplica una preferencia por tipo', async () => {
  let dialog;
  const config = { defaultSongQuality: null, defaultStemQuality: 'opus128' };
  const load = createLoader({
    '../services/downloadAudioNative': { downloadAudioNative: {} },
    '../store/configStore': { useConfigStore: { getState: () => config } },
    '../store/dialogStore': { useDialogStore: { getState: () => ({ showConfirm: value => { dialog = value; } }) } },
    '../store/downloadStore': { useDownloadStore: { getState: () => ({ downloadedSongs: {} }) } },
  });
  const { chooseDownloadQuality } = load('src/components/downloadQualityDialog.ts');
  let chosen;
  const songs = [{ suffix: 'flac', id: 'a', duration: 180 }];
  chooseDownloadQuality(songs, 'song', value => { chosen = value; });
  assert.equal(dialog.title, '¿En qué calidad quieres descargarla?');
  assert.deepEqual(dialog.actions.map(row => row.label), ['FLAC', 'Opus 192', 'Opus 128', 'Cancelar']);
  assert.ok(dialog.actions.slice(0, 3).every(row => /^≈ [0-9.]+ MB$/.test(row.trailing)));
  await dialog.actions[1].onPress();
  assert.equal(chosen, 'opus192');

  dialog = undefined;
  chooseDownloadQuality(songs, 'stems', value => { chosen = value; });
  assert.equal(chosen, 'opus128');
  assert.equal(dialog, undefined);

  chooseDownloadQuality(songs, 'stems', value => { chosen = value; }, true);
  assert.match(dialog.title, /convertirla/);
});
