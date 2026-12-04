const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

test('convertir la playlist ofrece Opus 192 y Opus 128 y muestra el resultado de las canciones', async () => {
  let dialog;
  let finish;
  const statusMessage = new Promise(resolve => { finish = resolve; });
  const playlist = { id: 'p1', name: 'Mi playlist' };
  const songs = [{ id: 'a' }, { id: 'b' }];
  const load = createLoader({
    '../services/downloadAudioNative': { downloadAudioNative: {} },
    '../store/configStore': { useConfigStore: { getState: () => ({ defaultSongQuality: 'flac' }) } },
    '../store/dialogStore': { useDialogStore: { getState: () => ({
      showConfirm: value => { dialog = value; },
      showMessage: (...args) => { finish(args); },
    }) } },
    '../store/downloadStore': { useDownloadStore: { getState: () => ({
      async convertPlaylist(list, tracks, quality) {
        assert.equal(list, playlist);
        assert.equal(tracks, songs);
        assert.equal(quality, 'opus128');
        return { converted: 1, skipped: 0, failed: ['Canción B'] };
      },
    }) } },
  });
  const { showPlaylistConversion } = load('src/components/downloadQualityDialog.ts');

  showPlaylistConversion(playlist, songs);
  assert.deepEqual(dialog.actions.map(action => action.label), ['Opus 192', 'Opus 128', 'Cancelar']);
  dialog.actions[1].onPress();
  assert.deepEqual(await statusMessage, [
    'Conversión de playlist', '1 canción convertida a Opus 128 · 1 con error\n\nCanción B',
  ]);
});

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
