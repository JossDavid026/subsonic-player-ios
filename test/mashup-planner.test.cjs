const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { arrangementContentSignature, arrangementSignature, combinationSignature, discoverMashup, discoverMashupAsync, editMashup, evaluateMashup,
  planMashup, planMashupAsync, toMashupTrack, validateMashup } =
  load('src/features/mashup/planner.ts');

function fixture(id, options = {}) {
  const { bpm = 120, meter = 4, offset = 0, camelot = '8B', vocal = 186, confidence = 0.94,
    hasStems = true, duration = 96, energy = 170, profileAt } = options;
  const beatSeconds = 60 / bpm;
  const beats = Array.from({ length: Math.floor((duration - offset) / beatSeconds) }, (_, beat) => offset + beat * beatSeconds);
  const downbeats = beats.filter((_, beat) => beat % meter === 0);
  const phraseStarts = downbeats.filter((_, bar) => bar % 4 === 0);
  const song = { id, title: id, duration, album: 'Test', artist: 'Test', suffix: 'flac', isDir: false, parent: 'test' };
  return toMashupTrack(song, {
    audio_fingerprint: `fingerprint-${id}`, analyzer_version: 1, duration_secs: duration, basic_status: 'Complete', deep_status: 'Complete',
    bpm, bpm_confidence: confidence, key: 'C mayor', camelot, key_confidence: confidence,
    beats_secs: beats, downbeats_secs: downbeats, phrase_starts_secs: phraseStarts,
    intro_secs: [offset, 8], outro_secs: [duration - 8, duration], entry_cues_secs: [downbeats[4]], exit_cues_secs: [downbeats.at(-1)],
    energy: downbeats.map((_, bar) => profileAt?.(bar)[0] ?? (bar < 4 ? energy - 65 : bar < 20 ? energy : energy - 50)),
    vocal_activity: downbeats.map((_, bar) => profileAt?.(bar)[1] ?? (bar < 4 ? Math.floor(vocal / 4) : vocal)),
    bass_activity: downbeats.map((_, bar) => profileAt?.(bar)[2] ?? 120),
  }, hasStems);
}

const ids = candidate => [...new Set(candidate.arrangement.clips.map(clip => clip.trackId))].sort();
const plan = (mode, tracks, more = {}) => planMashup({ mode, tracks, baseId: tracks[0].song.id, ...more });

test('proyecta rejilla y ámbito de análisis como medidas y estimaciones, con desconocidos conservados', () => {
  const track = fixture('base', { bpm: 112, meter: 3 });
  assert.deepEqual(track.analysis.bpmAlternatives, [56, 224]);
  assert.equal(track.analysis.beatsPerBar, 3);
  assert.equal(track.analysis.state, 'complete');
  assert.ok(track.analysis.sections.some(section => section.kind === 'rise' && section.quality === 'estimated'));
  assert.ok(track.analysis.sections.some(section => section.kind === 'intro'));

  const partial = toMashupTrack(track.song, {
    audio_fingerprint: track.fingerprint, analyzer_version: 1, duration_secs: 80, bpm: null,
    deep_status: 'Pending', downbeats_secs: [1, 3, NaN, 5], energy: [255, 0, 77, 127],
  }, false);
  assert.equal(partial.analysis.beatsPerBar, null);
  assert.equal(partial.analysis.camelot, null);
  assert.equal(partial.analysis.bpm, null);
  assert.deepEqual(partial.analysis.energy, [1, 0, 127 / 255]);
  assert.equal(partial.analysis.sections[0].vocalActivity, null);
});

test('las etiquetas tentativas exigen un patrón vocal repetido o un salto sostenido de energía y graves', () => {
  const profileAt = bar => {
    if ((bar >= 4 && bar < 8) || (bar >= 20 && bar < 24)) return [190 - bar % 4 * 5, 195 + bar % 4 * 3, 132 - bar % 4 * 4];
    if (bar >= 12 && bar < 16) return [205, 36, 200];
    if (bar >= 8 && bar < 12) return [70, 29, 73];
    return [96, 47, 117];
  };
  const sections = fixture('repeticiones', { profileAt }).analysis.sections;
  assert.deepEqual(sections.filter(section => section.kind === 'chorus').map(section => section.startSeconds), [8, 40]);
  assert.deepEqual(sections.filter(section => section.kind === 'drop').map(section => section.startSeconds), [24]);
  assert.ok(sections.filter(section => section.kind === 'chorus' || section.kind === 'drop').every(section => section.quality === 'estimated'));
  assert.ok(!fixture('uniforme', { profileAt: () => [180, 180, 120] }).analysis.sections.some(section => ['chorus', 'drop'].includes(section.kind)));
});

test('automático y profesional incluyen todas las canciones elegidas y permiten cambiar base', () => {
  const tracks = [fixture('base'), fixture('vox', { bpm: 117 }), fixture('bass', { bpm: 121, vocal: 22 }), fixture('otro', { bpm: 60 })];
  for (const mode of ['automatic', 'professional']) {
    const { candidates, issues } = plan(mode, tracks);
    assert.ok(candidates.length, JSON.stringify(issues));
    assert.deepEqual(ids(candidates[0]), ['base', 'bass', 'otro', 'vox']);
    assert.equal(candidates[0].arrangement.baseId, 'base');
    assert.equal(candidates[0].arrangement.clips[0].stem, 'instrumental');
    assert.ok(candidates[0].arrangement.clips.slice(1).every(clip => clip.stem !== 'mix'));
  }
  const result = plan('automatic', tracks, { baseId: 'vox' });
  assert.equal(result.candidates[0].arrangement.baseId, 'vox');
  assert.deepEqual(ids(result.candidates[0]), ['base', 'bass', 'otro', 'vox']);
});

test('tempo medio/doble, compases y cortes de cuatro compases aterrizan en ambas rejillas', () => {
  const tracks = [fixture('base', { bpm: 120, offset: 0.18 }), fixture('half', { bpm: 61, offset: 0.41 })];
  const { candidates, issues } = plan('professional', tracks, { basePositionSeconds: 23 });
  assert.ok(candidates.length, JSON.stringify(issues));
  const { arrangement, evaluation } = candidates[0];
  const [base, layer] = arrangement.clips;
  const onGrid = (grid, time) => grid.some(beat => Math.abs(beat - time) < 0.001);
  assert.ok(base.sourceStartSeconds > 0);
  assert.ok(layer.sourceStartSeconds > 0);
  assert.ok(onGrid(tracks[0].analysis.downbeats, base.sourceStartSeconds + layer.timelineStartSeconds));
  assert.ok(onGrid(tracks[1].analysis.downbeats, layer.sourceStartSeconds));
  assert.ok(onGrid(tracks[1].analysis.downbeats, layer.sourceStartSeconds + layer.durationSeconds * layer.playbackRate));
  assert.ok(Math.abs(layer.playbackRate - 120 / 122) < 0.001);
  assert.ok(evaluation.rhythm > 0.95);
  assert.ok(base.fadeInSeconds > 0 && layer.fadeOutSeconds > 0);
});

test('atonal batería o transposición moderada cuando las capas tonales chocan', () => {
  const tracks = [fixture('base'), fixture('shift', { camelot: '3B' })];
  const result = plan('automatic', tracks);
  const [candidate] = result.candidates;
  assert.ok(candidate, JSON.stringify(result.issues));
  assert.equal(candidate.arrangement.clips[1].pitchSemitones, -1);
  assert.equal(candidate.evaluation.harmony, 1);
  const impossibleTempo = plan('automatic', [tracks[0], fixture('incompatible', { bpm: 84 })]);
  assert.equal(impossibleTempo.candidates.length, 0);
  assert.ok(impossibleTempo.issues.some(problem => problem.trackId === 'incompatible' && problem.code === 'tempo-conflict'));
});

test('la exclusión vocal evita coincidencias y la evaluación conserva la superposición intencional', () => {
  const tracks = [fixture('base'), fixture('vocals-a'), fixture('vocals-b')];
  const result = plan('professional', tracks, { vocalStrategy: 'exclude' });
  assert.ok(result.candidates.length, JSON.stringify(result.issues));
  assert.ok(!result.candidates[0].evaluation.issues.some(problem => problem.code === 'vocal-conflict'));
  const arrangement = result.candidates[0].arrangement;
  const base = { ...arrangement.clips[0], automation: undefined };
  const [a, b] = arrangement.clips.slice(1).map(clip => ({ ...clip, stem: 'vocals', timelineStartSeconds: 8, durationSeconds: 8 }));
  const overlap = { ...arrangement, clips: [base, a, b] };
  const excluded = evaluateMashup(overlap, tracks);
  assert.ok(excluded.issues.some(problem => problem.code === 'vocal-conflict'));
  const intentional = evaluateMashup({ ...overlap, vocalStrategy: 'overlap' }, tracks);
  assert.ok(!intentional.issues.some(problem => problem.code === 'vocal-conflict'));
  assert.ok(intentional.vocals > excluded.vocals);
});

test('manual respeta edición exacta y permite varios fragmentos por canción, con validación de límites', () => {
  const tracks = [fixture('base'), fixture('voz')];
  const automatic = plan('automatic', tracks).candidates[0].arrangement;
  const [base, layer] = automatic.clips;
  const first = { ...layer, gainDb: -10, stem: 'vocals', pitchSemitones: -2, timelineStartSeconds: 8, durationSeconds: 8 };
  const second = { ...first, id: 'second', timelineStartSeconds: 24, sourceStartSeconds: 32 };
  const clips = [base, first, second];
  const manual = plan('manual', tracks, { manualClips: clips }).candidates[0];
  assert.deepEqual(manual.arrangement.clips, clips);
  const bad = { ...second, fingerprint: 'olddigest', playbackRate: 1.2, pitchSemitones: 3, sourceStartSeconds: 94 };
  const edit = editMashup(manual.arrangement, { clips: [base, first, bad] }, tracks);
  for (const code of ['stale-source', 'tempo-conflict', 'harmony-conflict', 'invalid-timing']) {
    assert.ok(edit.issues.some(problem => problem.code === code && problem.clipId === 'second' && problem.severity === 'error'));
  }
  const foreign = { ...first, trackId: 'entrada-externa' };
  assert.ok(validateMashup({ ...manual.arrangement, clips: [base, foreign, second] }, tracks)
    .some(problem => problem.code === 'selection' && problem.trackId === foreign.trackId));
});

test('reintentar usa las notas en memoria y devuelve otro arreglo sin cambiar la selección', () => {
  const tracks = [fixture('b'), fixture('a'), fixture('c')];
  const first = plan('professional', tracks).candidates.at(0);
  const next = plan('professional', tracks, { previous: first }).candidates.at(0);
  assert.ok(first && next);
  assert.notEqual(next.signature, first.signature);
  assert.deepEqual(ids(next), ids(first));
  assert.equal(next.arrangement.baseId, first.arrangement.baseId);
  assert.ok(next.arrangement.clips.some((clip, index) => clip.sourceStartSeconds !== first.arrangement.clips[index].sourceStartSeconds ||
    clip.timelineStartSeconds !== first.arrangement.clips[index].timelineStartSeconds || clip.stem !== first.arrangement.clips[index].stem ||
    clip.durationSeconds !== first.arrangement.clips[index].durationSeconds));
});

test('el reintento excluye fragmentos ya mostrados aunque cambie su mezcla y acaba cuando se agotan', () => {
  const tracks = [fixture('base'), fixture('voz')];
  const result = plan('automatic', tracks);
  const shown = result.candidates.map(candidate => arrangementContentSignature(candidate.arrangement));
  const original = result.candidates[0].arrangement;
  const adjusted = { ...original, clips: original.clips.map(clip => ({ ...clip, gainDb: clip.gainDb - 1 })) };
  assert.notEqual(arrangementSignature(original), arrangementSignature(adjusted));
  assert.equal(arrangementContentSignature(original), arrangementContentSignature(adjusted));
  assert.ok(plan('automatic', tracks, { excludeSignatures: shown }).candidates.every(candidate =>
    !shown.includes(arrangementContentSignature(candidate.arrangement))));
  const editable = plan('manual', tracks, { manualClips: adjusted.clips }).candidates[0];
  const exhausted = plan('manual', tracks, { manualClips: adjusted.clips,
    excludeSignatures: [arrangementContentSignature(editable.arrangement)] });
  assert.deepEqual(exhausted.issues, [{ code: 'alternatives-exhausted', severity: 'warning' }]);
});

test('las propuestas dejan las voces cerca de su tempo y tono originales', () => {
  const base = fixture('base');
  for (const track of [fixture('tempo', { bpm: 110 }), fixture('tono', { camelot: '10B' })]) {
    const result = plan('professional', [base, track]);
    assert.ok(result.candidates.length);
    assert.ok(result.candidates.every(candidate => candidate.arrangement.clips.every(clip => clip.stem !== 'vocals')));
  }
  const compatible = fixture('voz', { camelot: '9B' });
  const [natural] = plan('automatic', [base, compatible]).candidates;
  const vocal = natural.arrangement.clips.find(clip => clip.stem === 'vocals');
  assert.ok(vocal && vocal.pitchSemitones === 0);
  const changed = { ...natural.arrangement, clips: natural.arrangement.clips.map(clip => clip === vocal ? { ...clip, pitchSemitones: 1 } : clip) };
  assert.ok(natural.evaluation.vocals > evaluateMashup(changed, [base, compatible]).vocals);
});

test('la capacidad limita clips simultáneos y permite más canciones en relevos', () => {
  const tracks = [fixture('base'), fixture('a'), fixture('b'), fixture('c')];
  const { candidates, issues } = plan('automatic', tracks, { maximumLayers: 2, vocalStrategy: 'exclude' });
  assert.ok(candidates.length, JSON.stringify(issues));
  const { arrangement } = candidates[0];
  const layers = arrangement.clips.slice(1).sort((a, b) => a.timelineStartSeconds - b.timelineStartSeconds);
  assert.deepEqual(ids(candidates[0]), ['a', 'b', 'base', 'c']);
  assert.ok(layers.every((clip, index) => index === 0 || layers[index - 1].timelineStartSeconds + layers[index - 1].durationSeconds <= clip.timelineStartSeconds + 0.00002));
  assert.equal(arrangementSignature(arrangement), arrangementSignature({ ...arrangement, clips: [...arrangement.clips].reverse() }));
});

test('profesional devuelve una respuesta vocal de otra frase sin sumar fuentes ni densidad simultánea', () => {
  const tracks = [fixture('base', { duration: 120 }), fixture('voz-a', { duration: 120 }), fixture('voz-b', { duration: 120, bpm: 118 })];
  const { candidates, issues } = plan('professional', tracks,
    { preferredDurationSeconds: 64, maximumLayers: 2, vocalStrategy: 'exclude' });
  const alternative = candidates.find(candidate => candidate.arrangement.clips.length === 3);
  const refined = candidates.find(candidate => candidate.arrangement.clips.length > 3);
  assert.ok(refined, JSON.stringify(issues));
  assert.ok(alternative);
  assert.deepEqual(ids(refined), ['base', 'voz-a', 'voz-b']);
  const [base, ...layers] = refined.arrangement.clips;
  const after = layers.find(clip => clip.id.includes(':return-'));
  assert.equal(after.stem, 'vocals');
  const original = layers.find(clip => clip.trackId === after.trackId && clip.id !== after.id);
  assert.ok(after.sourceStartSeconds >= original.sourceStartSeconds + original.durationSeconds * original.playbackRate - 0.00002 ||
    original.sourceStartSeconds >= after.sourceStartSeconds + after.durationSeconds * after.playbackRate - 0.00002);
  const onGrid = (grid, time) => grid.some(beat => Math.abs(beat - time) < 0.00002);
  assert.ok(onGrid(tracks[0].analysis.downbeats, base.sourceStartSeconds + after.timelineStartSeconds));
  assert.ok(onGrid(tracks[0].analysis.downbeats, base.sourceStartSeconds + after.timelineStartSeconds + after.durationSeconds));
  const track = tracks.find(track => track.song.id === after.trackId);
  assert.ok(onGrid(track.analysis.downbeats, after.sourceStartSeconds));
  assert.ok(onGrid(track.analysis.downbeats, after.sourceStartSeconds + after.durationSeconds * after.playbackRate));
  assert.ok(layers.filter(clip => clip.id !== after.id).every(clip => clip.timelineStartSeconds + clip.durationSeconds <= after.timelineStartSeconds + 0.00002 ||
    after.timelineStartSeconds + after.durationSeconds <= clip.timelineStartSeconds + 0.00002));
  assert.deepEqual(validateMashup(refined.arrangement, tracks, 2), []);
  assert.ok(refined.evaluation.density >= alternative.evaluation.density - 0.015);
  assert.ok(!refined.evaluation.issues.some(issue => issue.code === 'vocal-conflict' || issue.code === 'headroom'));
});

test('evalúa el desfase real y la reserva de nivel cuando se mueve una capa manual', () => {
  const tracks = [fixture('base'), fixture('otra')];
  const { arrangement } = plan('automatic', tracks).candidates[0];
  const [base, layer] = arrangement.clips;
  const offBeat = { ...layer, timelineStartSeconds: layer.timelineStartSeconds + 0.25, gainDb: 6 };
  const evaluation = evaluateMashup({ ...arrangement, clips: [base, offBeat] }, tracks);
  assert.ok(evaluation.rhythm < 0.55);
  for (const code of ['tempo-conflict', 'transition', 'headroom']) assert.ok(evaluation.issues.some(problem => problem.code === code));
});

test('conserva la atenuación de la base durante toda la voz si ambas terminan juntas', () => {
  const tracks = [fixture('base-corta', { duration: 20 }), fixture('voz')];
  const { candidates } = plan('automatic', tracks, { preferredDurationSeconds: 20 });
  const endingTogether = candidates.find(({ arrangement: { clips: [base, ...layers] } }) =>
    layers.some(clip => clip.stem === 'vocals' && Math.abs(clip.timelineStartSeconds + clip.durationSeconds - base.durationSeconds) < 0.00002));
  assert.ok(endingTogether);
  const [base, ...layers] = endingTogether.arrangement.clips;
  const voice = layers.find(clip => clip.stem === 'vocals' && Math.abs(clip.timelineStartSeconds + clip.durationSeconds - base.durationSeconds) < 0.00002);
  const envelope = base.automation.filter(point => point.timeSeconds >= voice.timelineStartSeconds);
  assert.equal(envelope[0].timeSeconds, voice.timelineStartSeconds);
  assert.equal(envelope.at(-1).timeSeconds, base.durationSeconds);
  assert.ok(envelope.every(point => point.gainDb === -2.5));
});

test('stems ausentes, perfiles parciales y capacidad producen resultados explícitos', () => {
  const base = fixture('base');
  const missing = fixture('missing', { hasStems: false });
  const fallback = plan('automatic', [base, missing]).candidates[0];
  assert.ok(fallback);
  assert.equal(fallback.arrangement.clips[1].stem, 'mix');
  assert.ok(fallback.arrangement.clips[1].durationSeconds <= 8);
  assert.ok(fallback.evaluation.issues.some(problem => problem.code === 'missing-stem' && problem.trackId === missing.song.id && problem.severity === 'warning'));
  const missingResult = plan('automatic', [{ ...base, hasStems: false }, missing]);
  assert.equal(missingResult.candidates.length, 0);
  assert.ok(missingResult.issues.some(problem => problem.code === 'missing-stem' && problem.trackId === missing.song.id));
  const partial = toMashupTrack(missing.song, { audio_fingerprint: missing.fingerprint, analyzer_version: 1, duration_secs: 80 }, true);
  const partialResult = plan('automatic', [base, partial]);
  assert.ok(partialResult.candidates.length, JSON.stringify(partialResult.issues));
  assert.ok(partialResult.candidates[0].evaluation.issues.some(problem => problem.code === 'tempo-unknown'));
  const constrained = plan('automatic', [base, partial], { maximumLayers: 1 });
  assert.equal(constrained.candidates.length, 0);
  assert.equal(constrained.issues[0].code, 'layer-capacity');
});

test('Sorpréndeme usa procedencia permitida, favorece una base estable y evita combinaciones previas', () => {
  const strong = fixture('estabilidad', { confidence: 0.99, energy: 215 });
  const tracks = [
    { track: fixture('poca-confianza', { confidence: 0.25 }), sourceIds: ['p1'] },
    { track: fixture('capa-a', { confidence: 0.78 }), sourceIds: ['p1'] },
    { track: fixture('capa-b', { confidence: 0.80 }), sourceIds: ['p2'] },
    { track: strong, sourceIds: ['p2', 'p3'] },
    { track: fixture('fuera'), sourceIds: ['p3'] },
    { track: fixture('prohibida'), sourceIds: ['archivada'] },
  ];
  const scope = { tracks, sourceIds: ['p1', 'p2', 'archivada'], excludedSourceIds: ['archivada'], requestedTrackCount: 3 };
  const first = discoverMashup(scope).candidates[0];
  assert.ok(first);
  assert.equal(first.arrangement.baseId, strong.song.id);
  assert.equal(ids(first).length, 3);
  assert.ok(ids(first).every(id => id !== 'fuera' && id !== 'prohibida'));
  assert.deepEqual([...first.sourceIds].sort(), ['p1', 'p2']);
  assert.equal(first.arrangement.selectionOrigin, 'discovery');
  const played = tracks.map(item => item.track).filter(track => ids(first).includes(track.song.id));
  assert.equal(first.combinationSignature, combinationSignature([...played].reverse()));
  const history = [{ combinationSignature: first.combinationSignature, trackFingerprints: played.map(track => track.fingerprint), outcome: 'discarded', timestamp: 1 }];
  const retried = discoverMashup({ ...scope, history, previous: first }).candidates[0];
  assert.ok(retried);
  assert.notEqual(retried.combinationSignature, first.combinationSignature);
  assert.ok(!ids(retried).includes('prohibida'));
});

test('las búsquedas cooperativas conservan los candidatos y diagnósticos de las búsquedas síncronas', async () => {
  const tracks = [fixture('base'), fixture('voz', { bpm: 117 }), fixture('bajo', { bpm: 60, vocal: 22 }), fixture('fuera')];
  const selection = { mode: 'professional', tracks: tracks.slice(0, 3), baseId: 'base', basePositionSeconds: 18 };
  const normal = planMashup(selection);
  assert.ok(normal.candidates.length);
  const retry = { ...selection, previous: normal.candidates[0] };
  let checked = 0;
  assert.deepEqual(await planMashupAsync(retry, () => { checked++; }), planMashup(retry));
  assert.ok(checked >= 2);

  const discovery = { tracks: tracks.map((track, index) => ({ track, sourceIds: [index < 3 ? 'p1' : 'p2'] })), sourceIds: ['p1'] };
  const expected = discoverMashup(discovery);
  assert.ok(expected.candidates.length);
  assert.deepEqual(await discoverMashupAsync(discovery, () => {}), expected);
});

test('profesional y descubrimiento ceden el hilo antes de continuar y descartan una búsqueda cancelada', async () => {
  let elapsed = 0;
  const scheduled = [];
  const cooperative = createLoader({}, {
    performance: { now: () => elapsed += 8 },
    setTimeout: callback => { scheduled.push(callback); },
  })('src/features/mashup/planner.ts');
  const tracks = [fixture('a'), fixture('b'), fixture('c')];
  const jobs = [
    [cooperative.planMashupAsync, { mode: 'professional', tracks, baseId: 'a' }],
    [cooperative.discoverMashupAsync, { tracks: tracks.map(track => ({ track, sourceIds: ['playlist'] })) }],
  ];
  for (const [search, request] of jobs) {
    const cancellation = new Error('Cambió la biblioteca');
    let cancelled = false;
    let checks = 0;
    const pending = search(request, () => {
      checks++;
      if (cancelled) throw cancellation;
    });
    assert.equal(checks, 1);
    assert.equal(scheduled.length, 1);
    cancelled = true;
    scheduled.shift()();
    await assert.rejects(pending, error => error === cancellation);
    assert.equal(checks, 2);
    assert.equal(scheduled.length, 0);
  }
});
