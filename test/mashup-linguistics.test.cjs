const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { detectVocalEvents, estimatedVocalBoundary, vocalClipEdges, vocalEvidenceAt, vocalWindowFit, wordCut } = load('src/features/mashup/linguistics.ts');
const { discoverMashup, evaluateMashup, planMashup, toMashupTrack, validateMashup } = load('src/features/mashup/planner.ts');

const duration = 88;
function track(id, { bpm = 120, drop, activity = 155 } = {}) {
  const beats = Array.from({ length: Math.floor(duration * bpm / 60) }, (_, index) => index * 60 / bpm);
  const downbeats = beats.filter((_, index) => index % 4 === 0);
  return toMashupTrack({ id, title: id, duration }, {
    audio_fingerprint: 'sha-' + id, analyzer_version: 2, duration_secs: duration, basic_status: 'Complete', deep_status: 'Complete',
    bpm, bpm_confidence: 0.94, camelot: '8B', key_confidence: 0.91, beats_secs: beats, downbeats_secs: downbeats,
    phrase_starts_secs: downbeats.filter((_, bar) => bar % 4 === 0),
    energy: downbeats.map(time => drop === undefined ? 155 : time < drop ? 68 : 220),
    vocal_activity: downbeats.map(time => drop === undefined ? activity : time < drop ? 48 : 208),
    bass_activity: downbeats.map(time => drop === undefined ? 140 : time < drop ? 62 : 182),
  }, true);
}

const observation = (kind, text, startSeconds, endSeconds, timeConfidence = 0.93) =>
  ({ kind, text, startSeconds, endSeconds, textConfidence: 0.95, timeConfidence });
const evidence = (sourceTrack, observations, more = {}) => ({ ...sourceTrack, linguistics: {
  fingerprint: sourceTrack.fingerprint, state: 'ready', source: 'whisper',
  coverage: [{ startSeconds: 0, endSeconds: duration }], observations, ...more,
} });
const wordSequence = (words, start) => words.map((word, index) =>
  observation('word', word, start + index * 0.5, start + index * 0.5 + 0.19));
const clip = (source, stem, more = {}) => ({ id: source.song.id, trackId: source.song.id,
  fingerprint: source.fingerprint, stem, sourceStartSeconds: 0, timelineStartSeconds: 0, durationSeconds: 8,
  playbackRate: 1, pitchSemitones: 0, gainDb: -9, fadeInSeconds: 0.04, fadeOutSeconds: 0.08, ...more });
const arrangement = (base, layers, more = {}) => ({ mode: 'manual', baseId: base.song.id,
  targetBpm: 120, durationSeconds: 32, vocalStrategy: 'alternate',
  clips: [clip(base, 'instrumental', { durationSeconds: 32 }), ...layers], ...more });

test('el conteo bilingüe exige secuencia, pulsos y entrada corroborada, y admite la anacrusa', () => {
  const descending = wordSequence(['Three', '2', 'ONE', 'Go!'], 12.5);
  const english = evidence(track('count-en', { drop: 14 }), descending);
  const marks = detectVocalEvents(english).filter(marker => marker.kind === 'count-in');
  assert.equal(marks.length, 1);
  assert.equal(marks[0].startSeconds, 12.5);
  assert.equal(marks[0].anchorSeconds, 12);
  assert.equal(marks[0].precision, 'word');
  assert.ok(marks[0].timeConfidence > 0.9);
  assert.ok(vocalWindowFit(english, 12, 16) > vocalWindowFit(english, 14, 18));
  assert.equal(vocalWindowFit(english, 12, 13), 0);

  const spanish = evidence(track('count-es', { drop: 6 }), wordSequence(['Uno', 'DÓS', '3', 'cuatro', '¡ya!'], 4));
  assert.equal(detectVocalEvents(spanish).find(marker => marker.kind === 'count-in')?.text, 'Uno DÓS 3 cuatro ¡ya!');

  for (const source of [
    evidence(track('uniform'), descending),
    evidence(track('wrong-step', { drop: 14 }), wordSequence(['one', 'two', 'four', 'go'], 12.5)),
    evidence(track('off-beat', { drop: 14 }), wordSequence(['one', 'two', 'three', 'go'], 12.75)),
    evidence(track('in-lyrics', { drop: 14 }), [
      observation('word', 'Take', 12.12, 12.41),
      ...descending.slice(0, 3),
      observation('word', 'trains', 13.75, 13.98),
    ]),
  ]) assert.ok(!detectVocalEvents(source).some(marker => marker.kind === 'count-in'), source.song.id);
});

test('las líneas LRC conservan su propio instante y las marcas con huella o cobertura inválida se descartan', () => {
  const source = track('lrc', { drop: 14 });
  const line = evidence(source, [observation('line', 'Tres, dos, uno, ya', 12.5, 14)], { source: 'lrc', coverage: [] });
  const events = detectVocalEvents(line);
  const count = events.find(marker => marker.kind === 'count-in');
  assert.equal(count?.precision, 'line');
  assert.equal(count?.startSeconds, 12.5);
  assert.equal(count?.endSeconds, undefined);
  assert.ok(events.some(marker => marker.kind === 'phrase-start' && marker.precision === 'line'));
  assert.ok(!events.some(marker => marker.kind === 'phrase-end'));
  assert.equal(wordCut(line, 13, 'start'), undefined);
  assert.equal(vocalEvidenceAt(line, 13), null);

  const stale = evidence(source, wordSequence(['one', 'two', 'three'], 12.5), { fingerprint: 'older-audio' });
  assert.deepEqual(detectVocalEvents(stale), []);
  const partial = evidence(source, [
    observation('segment', 'Listo para cantar', 15, 16),
    observation('word', 'Continúa', 20, 21),
  ], { state: 'partial', coverage: [{ startSeconds: 14, endSeconds: 18 }] });
  assert.equal(vocalEvidenceAt(partial, 15.5), 1);
  assert.equal(vocalEvidenceAt(partial, 20.5), null);
  assert.equal(wordCut(partial, 20.5, 'end'), undefined);
  assert.ok(detectVocalEvents(partial).every(marker => marker.startSeconds < 18));
});

test('el gancho requiere letra informativa, posición en compás y contexto musical compatibles', () => {
  const source = track('hook');
  const phrase = text => observation('segment', text, 16.5, 17.9);
  const repeat = (text, start = 40.5) => observation('segment', text, start, start + 1.4);
  const exact = evidence(source, [phrase('Bring back the night'), repeat('Bring back the night')]);
  const exactHooks = detectVocalEvents(exact).filter(marker => marker.kind === 'hook');
  assert.deepEqual(exactHooks.map(marker => marker.startSeconds), [16.5, 40.5]);

  const approximate = evidence(source, [phrase('Bring back the night'), repeat('Bring back the light')]);
  assert.ok(!detectVocalEvents(approximate).some(marker => marker.kind === 'hook'));
  assert.equal(detectVocalEvents(approximate, 'detailed').filter(marker => marker.kind === 'hook').length, 2);
  const differentPhase = evidence(source, [phrase('Bring back the night'), repeat('Bring back the night', 41)]);
  assert.ok(!detectVocalEvents(differentPhase, 'detailed').some(marker => marker.kind === 'hook'));
  const filler = evidence(source, [phrase('Oh yeah oh yeah'), repeat('Oh yeah oh yeah')]);
  assert.ok(!detectVocalEvents(filler, 'detailed').some(marker => marker.kind === 'hook'));
});

test('el corte fiable muestra un compás alternativo y conserva la edición manual exacta', () => {
  const base = track('base');
  const vocal = track('vocal');
  const word = observation('word', 'resplandor', 3.8, 4.28);
  const notes = evidence(vocal, [word]);
  const clips = arrangement(base, [clip(vocal, 'vocals', { sourceStartSeconds: 4, timelineStartSeconds: 8 })]).clips;
  const result = planMashup({ mode: 'manual', quality: 'detailed', baseId: base.song.id, tracks: [base, notes], manualClips: clips });
  const candidate = result.candidates[0];
  assert.deepEqual(candidate.arrangement.clips, clips);
  assert.equal(candidate.arrangement.quality, 'detailed');
  const warning = candidate.evaluation.issues.find(issue => issue.code === 'word-cut');
  assert.deepEqual(warning, {
    code: 'word-cut', severity: 'warning', trackId: vocal.song.id, clipId: vocal.song.id,
    boundary: 'start', word: 'resplandor', suggestedSourceSeconds: 2,
  });
  assert.ok(candidate.evaluation.score < evaluateMashup(candidate.arrangement, [base, vocal]).score);
  assert.equal(wordCut(notes, word.startSeconds + 0.02, 'start'), undefined);

  const uncertain = evidence(vocal, [{ ...word, timeConfidence: 0.35 }]);
  assert.equal(wordCut(uncertain, 4, 'start'), undefined);
  const safe = { ...candidate.arrangement, clips: [clips[0], { ...clips[1], sourceStartSeconds: warning.suggestedSourceSeconds }] };
  assert.ok(!evaluateMashup(safe, [base, notes]).issues.some(issue => issue.code === 'word-cut'));
});

test('usa las líneas LRC y la transcripción para cortar antes y después de una frase completa', () => {
  const singer = track('vocal');
  const lrc = evidence(singer, [
    observation('line', 'Empieza la frase', 8.5, undefined, 0.67),
    observation('line', 'La siguiente línea', 15.5, undefined, 0.67),
  ], { source: 'lrc' });
  assert.deepEqual(vocalClipEdges(lrc, 8, 16, 'rapid'), { start: 8.38, end: 15.38, timed: true, blocked: false });
  const transcript = evidence(singer, [
    observation('segment', 'Primera frase', 7.61, 8.35),
    observation('segment', 'Siguiente frase', 8.8, 15.6),
    observation('segment', 'Otra frase', 15.9, 16.6),
  ]);
  const edges = vocalClipEdges(transcript, 8, 16, 'rapid');
  assert.ok(!edges.blocked && edges.start > 8.35 && edges.start < 8.8 && edges.end > 15.6 && edges.end < 15.9);
  assert.ok(vocalClipEdges(transcript, 10, 12, 'rapid').blocked);
  const analyzed = track('musical', { drop: 14 });
  assert.ok(estimatedVocalBoundary(analyzed, 14, 'start') > estimatedVocalBoundary(analyzed, 16, 'start'));
});

test('el plan conserva el desfase de la entrada vocal LRC respecto al compás de la base', () => {
  const base = track('base');
  const singer = track('vocal');
  const lrc = evidence(singer, Array.from({ length: 21 }, (_, index) =>
    observation('line', 'Una frase completa', index * 4 + 0.5, undefined, 0.67)), { source: 'lrc' });
  const result = planMashup({ mode: 'automatic', tracks: [base, lrc], baseId: base.song.id });
  const [backing, vocal] = result.candidates.find(item => item.arrangement.clips[1].stem === 'vocals').arrangement.clips;
  const sourcePhase = vocal.sourceStartSeconds % 2;
  const basePhase = (backing.sourceStartSeconds + vocal.timelineStartSeconds) % 2;
  assert.ok(Math.abs(sourcePhase - 0.38) < 0.001);
  assert.ok(Math.abs(sourcePhase - basePhase) < 0.001);
});

test('la evaluación detallada proyecta las voces a distinta velocidad y pondera fades y automatización', () => {
  const base = track('base');
  const singerA = track('a', { activity: 16 });
  const singerB = track('b', { activity: 16 });
  const a = evidence(singerA, [observation('segment', 'First known phrase', 1, 2)]);
  const separated = evidence(singerB, [observation('segment', 'Known reply later', 13.9, 15.15)]);
  const together = evidence(singerB, [observation('segment', 'Known reply earlier', 10.8, 12.1)]);
  const early = clip(a, 'vocals', { timelineStartSeconds: 8 });
  const late = clip(separated, 'vocals', { sourceStartSeconds: 10, timelineStartSeconds: 8, playbackRate: 1.08 });
  const project = arrangement(base, [early, late], { quality: 'detailed' });
  const clean = evaluateMashup(project, [base, a, separated]);
  const conflict = evaluateMashup(project, [base, a, together]);
  const uncovered = evidence(singerB, [], { state: 'partial', coverage: [{ startSeconds: 21, endSeconds: 28 }] });
  assert.equal(clean.vocals, 1);
  assert.ok(conflict.vocals < clean.vocals);
  assert.ok(evaluateMashup(project, [base, a, uncovered]).vocals < clean.vocals);

  const fade = arrangement(base, [
    { ...early, fadeOutSeconds: 4 },
    { ...late, timelineStartSeconds: 14, fadeInSeconds: 4, automation: [{ timeSeconds: 0, gainDb: -25 }, { timeSeconds: 2, gainDb: -25 }] },
  ], { quality: 'detailed' });
  const hard = { ...fade, clips: [fade.clips[0], { ...fade.clips[1], fadeOutSeconds: 0 },
    { ...fade.clips[2], fadeInSeconds: 0, automation: undefined }] };
  assert.ok(evaluateMashup(fade, [base, singerA, singerB]).vocals > evaluateMashup(hard, [base, singerA, singerB]).vocals);
});

test('una llamada y una respuesta de pistas distintas requieren un hueco vocal comprobado', () => {
  const base = track('base');
  const call = evidence(track('call', { activity: 18 }), [observation('segment', 'Where do we go?', 6.8, 7.65)]);
  const answer = evidence(track('answer', { activity: 18 }), [observation('segment', 'Right back home', 10.25, 11.2)]);
  const project = arrangement(base, [clip(call, 'vocals', { timelineStartSeconds: 8 }),
    clip(answer, 'vocals', { sourceStartSeconds: 10, timelineStartSeconds: 16 })], { quality: 'detailed' });
  const result = evaluateMashup(project, [base, call, answer]);
  assert.deepEqual(result.vocalResponse && [result.vocalResponse.callClipId, result.vocalResponse.answerClipId,
    result.vocalResponse.callEndSeconds, result.vocalResponse.answerStartSeconds], ['call', 'answer', 15.65, 16.25]);
  const occupied = { ...project, clips: [{ ...project.clips[0], stem: 'mix' }, ...project.clips.slice(1)] };
  assert.equal(evaluateMashup(occupied, [base, call, answer]).vocalResponse, undefined);
});

test('Detallada encuentra arreglos musicales y la evidencia no cambia la selección de Sorpréndeme', () => {
  const tracks = [track('base'), track('a', { drop: 14 }), track('b', { bpm: 117 }), track('c', { bpm: 119 })];
  const request = { mode: 'automatic', tracks: tracks.slice(0, 3), baseId: tracks[0].song.id, maximumLayers: 2 };
  const musical = planMashup(request);
  const rapid = planMashup({ ...request, quality: 'rapid' });
  assert.deepEqual(rapid.candidates.map(item => item.signature), musical.candidates.map(item => item.signature));
  const detailed = planMashup({ ...request, quality: 'detailed' });
  assert.ok(detailed.candidates.length);
  assert.ok(detailed.candidates.every(candidate => candidate.arrangement.quality === 'detailed' &&
    validateMashup(candidate.arrangement, request.tracks, 2).length === 0 && candidate.evaluation.rhythm >= 0.95));

  const discovery = sources => discoverMashup({
    tracks: sources.map(source => ({ track: source, sourceIds: ['library'] })), requestedTrackCount: 3, maximumLayers: 2,
  });
  const withPronunciation = [...tracks];
  withPronunciation[1] = evidence(tracks[1], wordSequence(['three', 'two', 'one', 'go'], 12.5));
  const flatten = result => result.candidates.map(({ arrangement: { baseId }, combinationSignature, signature }) => [baseId, combinationSignature, signature]);
  assert.deepEqual(flatten(discovery(withPronunciation)), flatten(discovery(tracks)));
});
