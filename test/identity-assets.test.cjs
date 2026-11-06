const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function fixture() {
  const cache = new Map();
  function load(filename) {
    filename = path.resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const localRequire = name => {
      const target = path.resolve(path.dirname(filename), name);
      if (/\.(webp|svg|png|jpg)$/.test(name)) {
        assert.ok(fs.existsSync(target), `Falta el recurso ${target}`);
        return { uri: target };
      }
      if (name.startsWith('.')) return load(target + '.ts');
      return require(name);
    };
    new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
    return module.exports;
  }
  return { assets: load('src/utils/identityAssets.ts'), backgrounds: load('src/utils/themeBackgroundSource.ts') };
}

test('cada identidad tiene fondos separados, emblema y control de avance propios', () => {
  const { assets } = fixture();
  for (const pack of ['dvg', 'somnia']) {
    const entry = assets.getIdentityAssets(pack);
    assert.ok(entry.mark.uri.includes(pack));
    assert.ok(entry.thumb.uri.endsWith('thumb.svg'));
    assert.notEqual(entry.wallpaperWide.uri, entry.wallpaperPortrait.uri);
  }
  assert.equal(assets.getIdentityAssets('tema-importado'), null);
});

test('el fondo cambia con la orientación sin mezclar identidades', () => {
  const { assets, backgrounds } = fixture();
  for (const pack of ['dvg', 'somnia']) {
    const flags = { useBackgroundImage: true, assetPack: pack, backgroundImageName: pack };
    assert.deepEqual(backgrounds.getThemeBackgroundImageSource(flags, false), assets.getIdentityAssets(pack).wallpaperPortrait);
    assert.deepEqual(backgrounds.getThemeBackgroundImageSource(flags, true), assets.getIdentityAssets(pack).wallpaperWide);
  }
});

test('reproducir y pausar usan tinta oscura en los controles claros', () => {
  const { assets } = fixture();
  for (const pack of ['dvg', 'somnia']) {
    for (const name of ['play', 'pause']) {
      const normal = assets.getIdentityIconSource(pack, name);
      const ink = assets.getIdentityIconSource(pack, name, true);
      assert.notEqual(normal.uri, ink.uri);
      assert.ok(ink.uri.endsWith('-ink.svg'));
    }
    assert.notEqual(assets.getIdentityIconSource(pack, 'play-skip-back').uri, assets.getIdentityIconSource(pack, 'play-skip-forward').uri);
  }
});

test('los temas y símbolos existentes conservan su alternativa estándar', () => {
  const { assets, backgrounds } = fixture();
  assert.equal(assets.getIdentityIconSource(undefined, 'play'), null);
  assert.equal(assets.getIdentityIconSource('somnia', 'settings-outline'), null);
  assert.equal(assets.getIdentityIconSource('personalizado', 'play'), null);
  assert.ok(backgrounds.getThemeBackgroundImageSource(undefined, false).uri.endsWith('fondo.jpg'));
});
