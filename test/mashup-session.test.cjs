const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createLoader } = require('./helpers/load-typescript.cjs');

const makeSong = id => ({ id, title: id, duration: 48, artist: 'Artista', album: 'Disco', isDir: false, parent: 'a' });
function harness(languageEnabled = false) {
  const songs = ['a','b','c','d','e'].map(makeSong);
  const beats = Array.from({ length: 96 }, (_, i) => i / 2);
  const grid = beats.filter((_, i) => i % 4 === 0);
  const scope = { value: 'one' };
  const counters = { inspect: 0, render: 0, lists: [], ids: [], plays: 0 };
  const language = { quality: 'rapid', mode: 'off', supported: true, model: { state: 'installed' }, tracks: {} };
  const evidence = new Map(), requested = [], consulted = [];
  const evicted = new Set(), prepared = [];
  const projects = new Map(), rows = new Map(), events = new Map();
  const playback = { active: false, addEventListener(name, callback) {
    events.set(name, callback); return { remove() { events.delete(name); } };
  }, async getPlayWhenReady() { return this.active; } };
  let preview = 'stopped';
  class Catalog {
    constructor(guard) { this.guard = guard; }
    async playlists() { return ['yes','no'].map(id => ({id, name: id})); }
    async songs(id) { counters.lists.push(id); return id === 'yes' ? songs.slice(0,4) : songs.slice(4); }
    async audio(song) { this.guard(); return 'file:///' + song.id; }
    localAudio(song) { return 'file:///' + song.id; }
    async synchronizedServerLyrics() { return null; }
  }
  const bridge = {
    stemSupport: true, async available() { return true; }, async begin() {}, cancel() {}, release() {}, async drop() {},
    async inspect(_session, uri, id) {
      counters.inspect++; counters.ids.push(id);
      return JSON.stringify({ hasStems: !evicted.has(id), profile: { audio_fingerprint: id.repeat(64), analyzer_version: 1,
        duration_secs: 48, bpm: 120, bpm_confidence: 0.95, camelot: '8A', key_confidence: 0.92,
        deep_status: 'Complete', beats_secs: beats, downbeats_secs: grid, phrase_starts_secs: grid.filter((_,i) => i%4 === 0),
        energy: grid.map(() => 160), vocal_activity: grid.map(() => 180), bass_activity: grid.map(() => 100) } });
    },
    async render(scope, session, key, json) {
      const plan = JSON.parse(json);
      assert.ok(plan.clips.every(clip => plan.sources.some(source => source.id === clip.trackId)));
      assert.ok(plan.clips.some(clip => clip.stem !== 'mix'));
      if (plan.clips.some(clip => clip.stem !== 'mix' && evicted.has(clip.trackId))) throw new Error('Faltan stems preparados para esta capa.');
      counters.render++;
      return JSON.stringify({ uri: 'file:///cache/' + key, frames: plan.durationSeconds * 48000, sampleRate: 48000, peak: 0.8 });
    },
    async save(scope, session, key, saved, id, encoded) { projects.set(id, JSON.parse(encoded)); },
    async list() { return JSON.stringify([...projects.values()].map(item => item.header)); },
    async open(scope, session, key) { return JSON.stringify({ project: projects.get(key), uri: 'file:///saved/' + key }); },
    async remove(scope, session, key) { projects.delete(key); },
    async control(id, action) { if (action !== 'state') preview = action === 'pause' ? 'paused' : 'stopped'; return preview; },
    async listen() { preview = 'playing'; counters.plays++; },
  };
  if (languageEnabled) Object.assign(bridge, {
    async activateLanguage() {},
    async languageStatus() { return JSON.stringify(language); },
    async configureLanguage(_scope, field, value) { language[field] = value; },
    async languageEvidence(_scope, _uri, fingerprint, whisper) {
      consulted.push({ fingerprint, whisper });
      const record = evidence.get(fingerprint);
      return JSON.stringify(record?.source === 'whisper' ? { whisper: whisper ? record : undefined } : { lrc: record });
    },
    async queueWhisper(_scope, _uri, fingerprint, _title, automatic) {
      if (language.mode === 'off' || automatic && language.mode !== 'automatic') throw new Error('Whisper desactivado');
      requested.push({ fingerprint, automatic });
    },
  });
  const { MashupSession } = createLoader({
    'expo-crypto': { randomUUID }, 'react-native-track-player': { __esModule: true, default: playback, Event: { PlaybackPlayWhenReadyChanged: 'intent' } },
    './catalog': { MashupCatalog: Catalog, catalogScope: () => scope.value }, './native': { bridge },
    '../automix/stemsNative': { offlineStems: undefined, playlistStemSong: song => makeSong(song.id) },
    './preparation': { async prepareStems(_id, inputs) {
      for (const {song} of inputs) {
        assert.ok(evicted.delete(song.id), 'existing stems must be reused');
        prepared.push(song.id);
      }
      return [];
    } },
    '@react-native-async-storage/async-storage': { async getItem(key) { return rows.get(key) ?? null; }, async setItem(key,v) {rows.set(key,v);} },
  })('src/features/mashup/session.ts');
  return {songs, scope, counters, projects, rows, session: new MashupSession(), playback, events, evicted, prepared,
    evidence, requested, consulted};
}

test('recupera únicamente el stem expulsado y guarda metadatos de catálogo sin URLs de transporte', async () => {
  const {songs, session, projects, evicted, prepared, counters} = harness();
  songs[0].path = 'https://example.invalid/private-stream?transient=example';
  const draft = await session.create(songs.slice(0, 2), 'a', 'automatic', 0, () => {});
  evicted.add('a');
  await session.save(draft, 0, 'Recuperado', () => {});
  assert.deepEqual(prepared, ['a']);
  assert.equal(counters.render, 1);
  const stored = [...projects.values()][0];
  assert.equal(stored.renderState, 'ready');
  assert.ok(stored.draft.tracks.every(track => track.fingerprint));
  assert.ok(!JSON.stringify(stored).includes('private-stream'));
  session.dispose();
});

test('sesión normal conserva fuentes y cola, reutiliza render y notas, y abre el WAV guardado sin archivos fuente', async () => {
  const {songs, session, counters, projects, playback, events} = harness();
  const noop = () => {};
  const draft = await session.create(songs.slice(0,3), 'b', 'automatic', 8, noop);
  assert.deepEqual(counters.lists, []);
  assert.deepEqual(counters.ids, ['a','b','c']);
  const [first, second] = await Promise.all([session.render(draft,0,noop),session.render(draft,0,noop)]);
  assert.equal(first, second);
  assert.equal(counters.render,1);
  const retry = await session.retry(draft,noop);
  assert.deepEqual(retry.songs, draft.songs);
  assert.equal(counters.inspect,3);
  assert.ok(!draft.candidates.some(item => item.signature === retry.candidates[0].signature));
  assert.equal(counters.plays,0);
  playback.active = true;
  await assert.rejects(session.play(first), /Pausa/);
  playback.active = false;
  await session.play(first);
  assert.equal(await session.previewState(),'playing');
  events.get('intent')({playWhenReady:true});
  assert.equal(await session.previewState(),'stopped');
  await session.save(draft,0,'Prueba',noop);
  const [stored] = await session.saved();
  assert.equal(stored.name,'Prueba');
  const reopened = await session.open(stored.id);
  assert.deepEqual(reopened.candidates[0].arrangement, JSON.parse(JSON.stringify(draft.candidates[0].arrangement)));
  assert.ok((await session.render(reopened,0,noop)).includes('/saved/'));
  assert.equal(counters.render,1);
  await session.discard(reopened);
  assert.equal(projects.size,1);
  await session.remove(stored.id);
  assert.deepEqual(await session.saved(),[]);
  session.dispose();
  assert.equal(events.size,0);
});

test('Sorpréndeme enumera sólo las fuentes autorizadas y persiste resultado y descarte por propuesta',async () => {
  const {session, counters, rows, scope} = harness();
  const draft = await session.surprise({playlistIds:['yes'],count:2}, () => {});
  assert.deepEqual(counters.lists,['yes']);
  assert.ok(counters.ids.every(id => id !== 'e'));
  assert.ok(Object.values(draft.sources).every(names => names.length === 1 && names[0] === 'yes'));
  await session.discard(draft);
  const recorded = JSON.parse([...rows.values()][0]);
  assert.equal(recorded.length,1);
  assert.equal(recorded[0].outcome,'discarded');
  const alternative = await session.retry(draft, () => {});
  assert.notEqual(alternative.candidates[0].combinationSignature, draft.candidates[0].combinationSignature);
  scope.value = 'two';
  await assert.rejects(session.render(alternative,0,() => {}), /cambió/);
  session.dispose();
});

test('la evidencia guardada se reutiliza en ambos modos sin lanzar reconocimiento', async () => {
  const { songs, session, evidence, requested, consulted } = harness(true);
  const record = { state: 'ready', fingerprint: 'a'.repeat(64), source: 'whisper', language: 'es',
    coverage: [{ startSeconds: 0, endSeconds: 48 }],
    observations: [
      { kind: 'segment', text: 'seguimos juntos', startSeconds: 8, endSeconds: 9.5, textConfidence: 0.93, timeConfidence: 0.8 },
    ] };
  evidence.set(record.fingerprint, record);
  for (const quality of ['rapid', 'detailed']) {
    await session.configureLanguage('quality', quality);
    for (const mode of ['off', 'demand']) {
      const status = await session.configureLanguage('mode', mode);
      assert.equal(status.quality, quality);
      const draft = await session.create(songs.slice(0, 2), 'a', 'automatic', 0, () => {});
      assert.equal(draft.quality, quality);
      assert.equal(draft.baseId, 'a');
      assert.deepEqual(draft.songs.map(song => song.id), ['a', 'b']);
      assert.ok(draft.candidates.length > 0);
      assert.equal(draft.tracks[0].linguistics?.source, 'whisper');
      assert.equal(consulted.at(-1).whisper, true);
    }
    assert.equal((await session.languageStatus()).mode, 'demand');
  }
  assert.equal(requested.length, 0);
  session.dispose();
});

test('Sorpréndeme conserva las combinaciones mostradas aunque permita repetir las de otras búsquedas', async () => {
  const { session } = harness();
  const progress = () => {};
  let draft = await session.surprise({ playlistIds: ['yes'], count: 2, avoidRecent: false, avoidCombinations: false }, progress);
  const shown = new Set([draft.candidates[0].combinationSignature]);
  for (let attempt = 0; attempt < 5; attempt++) {
    draft = await session.retry(draft, progress);
    const signature = draft.candidates[0].combinationSignature;
    assert.ok(!shown.has(signature));
    shown.add(signature);
  }
  await assert.rejects(session.retry(draft, progress), /No quedan propuestas nuevas/);
  assert.ok(await session.render(draft, 0, progress));
  session.dispose();
});

test('la cola automática omite LRC y parte del grupo de Sorpréndeme que eligió el planner musical', async () => {
  const { session, evidence, requested } = harness(true);
  const baseline = await session.surprise({ playlistIds: ['yes'], count: 2 }, () => {});
  const fingerprint = baseline.tracks[0].fingerprint;
  evidence.set(fingerprint, { state: 'ready', source: 'lrc', fingerprint, coverage: [], observations: [
    { kind: 'line', text: 'vuelve a comenzar', startSeconds: 6, textConfidence: 0.9, timeConfidence: 0.67 },
    { kind: 'line', text: 'déjate llevar', startSeconds: 12, textConfidence: 0.9, timeConfidence: 0.67 },
  ] });
  await session.configureLanguage('mode', 'automatic');
  await session.configureLanguage('quality', 'detailed');
  const draft = await session.surprise({ playlistIds: ['yes'], count: 2, avoidRecent: false, avoidCombinations: false }, () => {});
  assert.ok(draft.candidates.length > 0);
  assert.equal(draft.tracks.find(track => track.fingerprint === fingerprint)?.linguistics?.source, 'lrc');
  assert.deepEqual(requested, draft.tracks.filter(track => track.fingerprint !== fingerprint)
    .map(track => ({ fingerprint: track.fingerprint, automatic: true })));
  await session.configureLanguage('mode', 'off');
  const refreshed = await session.refreshEvidence(draft, true);
  assert.equal(refreshed.baseId, draft.baseId);
  assert.deepEqual(refreshed.songs.map(song => song.id), draft.songs.map(song => song.id));
  await assert.rejects(session.prepareWords(draft.tracks[0]), /desactivado/);
  session.dispose();
});
