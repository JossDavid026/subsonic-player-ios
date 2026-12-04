const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { RowGeometry, isLongList, fraction, handleTravel } = createLoader()('src/components/fastScroll/geometry.ts');

test('la barra se muestra a partir de tres pantallas y llega a ambos extremos', () => {
  assert.equal(isLongList(2399, 800), false);
  assert.equal(isLongList(2400, 800), true);
  assert.equal(isLongList(1000, 0), false);
  assert.equal(handleTravel(800), 740);
  assert.equal(handleTravel(800, 64), 676);
  assert.equal(handleTravel(100, 64), 0);
  assert.equal(fraction(-5, 740), 0);
  assert.equal(fraction(370, 740), 0.5);
  assert.equal(fraction(750, 740), 1);
  assert.equal(fraction(10, 0), 0);
});

test('un salto hasta la última fila incluye la portada y las alturas medidas', () => {
  const rows = new RowGeometry();
  rows.header = 240;
  rows.measure(0, 80);
  rows.measure(1, 98);
  assert.deepEqual(rows.getItemLayout(null, 359), { index: 359, offset: 240 + 359 * 80 + 18, length: 80 });
  rows.measure(1, 90);
  assert.equal(rows.getItemLayout(null, 359).offset, 240 + 359 * 80 + 10);
  assert.equal(rows.measure(1, 90), false);
});

test('las pantallas móviles siguen conectadas al control después de actualizar la app', () => {
  const fs = require('node:fs');
  const ts = require('typescript');
  const screens = {
    'screens/PlaylistDetailScreen': 'FastDraggableList',
    'screens/AlbumDetailScreen': 'FastFlatList',
    'screens/ArtistDetailScreen': 'FastFlatList',
    'screens/LibraryScreen': 'FastFlatList',
    'screens/SearchScreen': 'FastScrollView',
    'screens/DownloadsScreen': 'FastScrollView',
    'components/FullPlayer': 'FastDraggableList',
    'components/PlaylistAddSongsModal': 'FastFlatList',
  };
  for (const [screen, control] of Object.entries(screens)) {
    const file = 'src/' + screen + '.tsx';
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const tags = new Set();
    function visit(node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) tags.add(node.tagName.getText(source));
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.ok(tags.has(control), screen + ' debe montar ' + control);
  }
});
