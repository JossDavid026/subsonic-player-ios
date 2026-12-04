const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');

const { updateWorkspaceSelection } = createLoader()('src/features/mashup/workspaceSelection.ts');
const base = { id: 'base', title: 'Base' };
const vocal = { id: 'vocal', title: 'Voz' };
const drums = { id: 'drums', title: 'Batería' };

test('el selector conserva solo las canciones marcadas, incluso al cambiar la base', () => {
    const state = { songs: [base], baseId: base.id };
    const withVocals = updateWorkspaceSelection(state, { type: 'toggle', song: vocal });
    const withDrums = updateWorkspaceSelection(withVocals, { type: 'toggle', song: drums });
    const changed = updateWorkspaceSelection(withDrums, { type: 'base', id: drums.id });

    assert.equal(changed.baseId, drums.id);
    assert.equal(changed.songs, withDrums.songs);
    assert.deepEqual(changed.songs, [base, vocal, drums]);
    assert.equal(updateWorkspaceSelection(changed, { type: 'base', id: 'otra' }), changed);
    assert.equal(updateWorkspaceSelection(changed, { type: 'toggle', song: drums }), changed);
    assert.deepEqual(updateWorkspaceSelection(changed, { type: 'toggle', song: vocal }), {
        songs: [base, drums], baseId: drums.id,
    });
});

test('quitar la base actual asigna otra canción ya marcada y el selector puede recuperarla desde vacío', () => {
    const withLayer = { songs: [base, vocal], baseId: base.id };
    const replacement = updateWorkspaceSelection(withLayer, { type: 'remove', id: base.id });
    const empty = updateWorkspaceSelection(replacement, { type: 'remove', id: vocal.id });
    const newBase = updateWorkspaceSelection(empty, { type: 'toggle', song: drums });

    assert.deepEqual(replacement, { songs: [vocal], baseId: vocal.id });
    assert.deepEqual(empty, { songs: [], baseId: '' });
    assert.deepEqual(newBase, { songs: [drums], baseId: drums.id });
    assert.deepEqual(withLayer, { songs: [base, vocal], baseId: base.id });
});
