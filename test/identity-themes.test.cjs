const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function fixture() {
  const cache = new Map();
  let persistence;
  const mocks = {
    'zustand/middleware': {
      persist: (initialize, options) => { persistence = options; return initialize; },
      createJSONStorage: () => ({}),
    },
    '@react-native-async-storage/async-storage': {},
  };
  function load(filename) {
    filename = path.resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const localRequire = name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name) + '.ts');
      return require(name);
    };
    new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
    return module.exports;
  }
  const { useThemeStore } = load('src/store/themeStore.ts');
  return { store: useThemeStore, merge: previous => persistence.merge(previous, useThemeStore.getState()) };
}

function luminance(color, backdrop = '#000000') {
  if (color === 'transparent') return luminance(backdrop);
  let rgb;
  if (color.startsWith('#')) rgb = color.slice(1).match(/../g).map(channel => parseInt(channel, 16));
  else {
    const values = color.match(/[\d.]+/g).map(Number);
    const base = backdrop.slice(1).match(/../g).map(channel => parseInt(channel, 16));
    rgb = values.slice(0, 3).map((channel, index) => channel * values[3] + base[index] * (1 - values[3]));
  }
  const channels = rgb.map(channel => channel / 255).map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(first, second) {
  const pair = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (pair[0] + 0.05) / (pair[1] + 0.05);
}

test('DVG y Somnia están disponibles en una instalación nueva y se pueden elegir', () => {
  const { store } = fixture();
  for (const id of ['dvg', 'somnia']) {
    const themes = store.getState().installedThemes.filter(theme => theme.id === id);
    assert.equal(themes.length, 1);
    store.getState().setTheme(id);
    assert.equal(store.getState().currentTheme.id, id);
  }
});

test('actualizar conserva el tema importado elegido y añade los nuevos diseños', () => {
  const f = fixture();
  const custom = { id: 'personal-importado', name: 'Mi tema', colors: { primary: '#abcdef' } };
  const restored = f.merge({ currentTheme: custom, installedThemes: [custom] });
  assert.equal(restored.currentTheme, custom);
  assert.ok(restored.installedThemes.some(theme => theme.id === custom.id));
  for (const id of ['dvg', 'somnia']) assert.equal(restored.installedThemes.filter(theme => theme.id === id).length, 1);
});

test('la restauración actualiza la paleta integrada y evita duplicados antiguos', () => {
  const f = fixture();
  const old = { id: 'dvg', name: 'Viejo', colors: { primary: '#000000' } };
  const restored = f.merge({ currentTheme: old, installedThemes: [old, old] });
  assert.equal(restored.currentTheme.name, 'DVG');
  assert.notEqual(restored.currentTheme.colors.primary, old.colors.primary);
  assert.equal(restored.installedThemes.filter(theme => theme.id === 'dvg').length, 1);
});

test('los textos y controles de ambos temas conservan contraste AA', () => {
  const { store } = fixture();
  for (const id of ['dvg', 'somnia']) {
    const { colors } = store.getState().installedThemes.find(theme => theme.id === id);
    for (const background of [colors.background, colors.surface]) {
      for (const text of [colors.text, colors.textSecondary, colors.lyricsActive]) {
        assert.ok(contrast(text, background) >= 4.5, `${id}: ${text} sobre ${background}`);
      }
    }
    assert.ok(contrast(colors.black, colors.primary) >= 4.5, `${id}: texto de los controles`);
  }
});
