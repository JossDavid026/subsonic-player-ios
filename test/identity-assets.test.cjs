const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function fixture(mocks = {}) {
  const cache = new Map();
  function load(filename) {
    filename = path.resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const localRequire = name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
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
  return { load, assets: load('src/utils/identityAssets.ts'), backgrounds: load('src/utils/themeBackgroundSource.ts') };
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

test('la superficie de alarmas aplica el tema activo en las dos orientaciones', () => {
  const size = { width: 390, height: 844 };
  const { assets, load } = fixture({
    'react-native': { ImageBackground: 'ImageBackground', View: 'View', StyleSheet: { create: s => s }, useWindowDimensions: () => size },
    'react-native-safe-area-context': { SafeAreaProvider: 'Provider', SafeAreaView: 'SafeArea' },
    './AnimatedBackground': { AnimatedBackground: 'Animation' },
  });
  const { AlarmSurface } = load('src/components/AlarmSurface.tsx');
  const { dvgTheme, somniaTheme } = load('src/store/identityThemes.ts');
  function backdrop(theme) {
    const screen = AlarmSurface({ theme, children: 'contenido' });
    return screen.props.children[0].props.children;
  }
  for (const theme of [dvgTheme, somniaTheme]) {
    for (const width of [390, 900]) {
      size.width = width;
      const [image, overlay] = backdrop(theme);
      const pack = assets.getIdentityAssets(theme.flags.assetPack);
      assert.equal(image.type, 'ImageBackground');
      assert.equal(image.props.source, width > size.height ? pack.wallpaperWide : pack.wallpaperPortrait);
      assert.equal(overlay.props.style.at(-1).backgroundColor, theme.flags.wallpaperOverlay);
    }
  }
  const animatedBackground = { type: 'starry', topColor: '#000', bottomColor: '#123', starColor: '#fff' };
  const [animation] = backdrop({ colors: {}, flags: { animatedBackground } });
  assert.equal(animation.type, 'Animation');
  assert.deepEqual(animation.props, animatedBackground);
  const [legacy] = backdrop({ colors: {}, flags: { useBackgroundImage: true } });
  assert.ok(legacy.props.source.uri.endsWith('fondo.jpg'));
  assert.equal(backdrop({ colors: { background: '#121212' } })[0], null);
});
