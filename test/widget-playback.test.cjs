const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function setup(platform = 'android', initial = { count: 1, hasLyrics: false, screenOn: true }) {
  const calls = [];
  let consumerEvent;
  const modules = {
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) }, DeviceEventEmitter: { addListener: (_, fn) => { consumerEvent = fn; return { remove() {} }; } }, Platform: { OS: platform }, NativeModules: { WidgetModule: {
      updateWidget: (...args) => calls.push(['metadata', ...args]),
      updatePlayback: (...args) => calls.push(['progress', ...args]),
    } } },
    '../api/subsonic': { subsonicApi: { getCoverArtUrl: art => art ? `https://music.test/${art}` : '' } },
    './CacheManager': { CacheManager: { getCoverArtUri: (_art, url) => url } },
  };
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(require.resolve('../src/services/WidgetPlayback.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(compiled, { exports, require: name => modules[name] });
  const player = { currentSong: { id: 'one', title: 'Canción', artist: 'Artista', coverArt: 'cover' }, isPlaying: true, position: 0, duration: 100000, repeatMode: 'none', shuffleMode: false };
  let latest = player;
  const sync = (value = player, color = '#12CBA6', style = 'artwork_square') => { latest = value; exports.syncWidgetPlayback(value, color, style); };
  let ready = false;
  exports.observeWidgetConsumers?.(() => { if (ready) sync(latest); });
  consumerEvent?.(initial);
  ready = true;
  return { calls, player, sync, consumers: value => consumerEvent?.(value) };
}

test('el progreso no vuelve a publicar metadatos ni a solicitar la portada', () => {
  const { calls, player, sync } = setup();
  sync();
  sync({ ...player, position: 1000 });
  sync({ ...player, position: 2000 });
  assert.equal(calls.filter(([type]) => type === 'metadata').length, 1);
  assert.equal(calls.filter(([type]) => type === 'progress').length, 3);
});

test('cambiar el tema o el estilo repinta aunque la reproducción esté pausada', () => {
  const { calls, player, sync } = setup();
  player.isPlaying = false;
  sync();
  sync(player, '#FF7799');
  sync(player, '#FF7799', 'album_pill');
  assert.equal(calls.filter(([type]) => type === 'metadata').length, 3);
  assert.equal(calls.at(-1).at(-1), 'album_pill');
});

test('una canción sin portada y vaciar la cola limpian la imagen anterior', () => {
  const { calls, player, sync } = setup();
  sync();
  sync({ ...player, currentSong: { id: 'two', title: 'Sin portada', artist: 'Artista' } });
  assert.equal(calls.at(-1)[4], null);
  sync({ ...player, currentSong: null, isPlaying: false, position: 0, duration: 0 });
  assert.deepEqual(calls.at(-1).slice(1, 5), ['Subsonic Player', 'Elige una pista…', false, null]);
});

test('repetir y aleatorio se reflejan sin cambiar de pista', () => {
  const { calls, player, sync } = setup();
  sync();
  sync({ ...player, repeatMode: 'one', shuffleMode: true });
  assert.deepEqual(calls.at(-1), ['progress', 0, 100000, 'one', true]);
});

for (const uri of ['file:///music/cover.jpg', 'content://media/album/1', '/storage/music/cover.jpg']) {
  test(`conserva la portada local ${uri.split(':')[0]}`, () => {
    const { calls, player, sync } = setup();
    sync({ ...player, currentSong: { ...player.currentSong, coverArt: uri } });
    assert.equal(calls.find(([type]) => type === 'metadata')[4], uri);
  });
}

test('en iOS no invoca el módulo de widgets Android', () => {
  const { calls, sync } = setup('ios');
  sync();
  assert.equal(calls.length, 0);
});


test('sin widgets o con pantalla apagada: cero llamadas/h; añadirlo recupera la pista actual', () => {
  const f = setup('android', { count: 0, hasLyrics: false, screenOn: true });
  for (let second = 1; second <= 3600; second++) f.sync({ ...f.player, position: second * 1000, duration: 4_000_000 });
  assert.equal(f.calls.length, 0);
  f.consumers({ count: 1, hasLyrics: false, screenOn: true });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls.find(([kind]) => kind === 'progress')[1], 3_600_000);
  f.consumers({ count: 1, hasLyrics: false, screenOn: false });
  const count = f.calls.length;
  for (let second = 1; second <= 3600; second++) f.sync({ ...f.player, position: second * 1000 });
  assert.equal(f.calls.length, count);
  f.consumers({ count: 1, hasLyrics: false, screenOn: true });
  assert.equal(f.calls.length, count + 2);
});

test('el mismo porcentaje de progreso se deduplica antes del puente nativo', () => {
  const f = setup(); f.calls.length = 0;
  for (let second = 0; second < 3600; second++) f.sync({ ...f.player, position: second * 1000, duration: 3_600_000 });
  assert.equal(f.calls.filter(([kind]) => kind === 'progress').length, 100);
});

test('Android comprueba consumidores y deduplica antes de escribir preferencias', () => {
  const source = fs.readFileSync('android/app/src/main/java/com/subsonic/player/widget/WidgetModule.kt', 'utf8');
  const method = source.slice(source.indexOf('fun updatePlayback('), source.indexOf('fun setStyle('));
  assert.ok(method.indexOf('if (!hasWidgets(context)') < method.indexOf('.edit()'));
  assert.ok(method.indexOf('if (step == lastProgressStep') < method.indexOf('.edit()'));
  assert.match(method, /safeDuration == lastDuration/);
});
