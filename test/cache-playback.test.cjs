const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeStorage, loadCacheManager, settle, audioBody } = require('./fake-storage.cjs');

for (const partialSize of [8192, 128 * 1024]) {
  test(`no reproduce ni borra un archivo parcial de ${partialSize} bytes durante su precarga`, async () => {
    const fake = createFakeStorage();
    const { CacheManager } = loadCacheManager(fake);
    const song = { id: 'one', title: 'Canción', suffix: 'mp3' };
    const remote = 'https://music.test/song.mp3';
    const local = 'file:///private/music_cache/one.mp3';

    const downloading = CacheManager.downloadSong(song, remote);
    await settle(1);
    const [transfer] = fake.pending();
    transfer.progress(partialSize, 1024 * 1024);

    // Lo que llega se escribe en un temporal: la canción todavía no es local.
    assert.equal(CacheManager.getLocalUri(song.id, song.suffix), null);
    assert.equal(await CacheManager.getPlaybackUri(song, remote), remote);
    assert.equal(fake.files.has(local), false);
    assert.equal(fake.transfers.length, 1, 'pedir la reproducción no lanza otra descarga');

    transfer.finish({ headers: { 'Content-Length': String(1024 * 1024) }, body: audioBody(1024 * 1024) });
    assert.equal(await downloading, 1024 * 1024);
    assert.equal(CacheManager.getLocalUri(song.id, song.suffix), local);
    assert.equal(await CacheManager.getPlaybackUri(song, remote), local);
    assert.deepEqual([...fake.files.keys()], [local], 'no queda ningún temporal');
  });
}
