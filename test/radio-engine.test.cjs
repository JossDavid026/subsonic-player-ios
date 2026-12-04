const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { recommend, recommendAsync } = load('src/features/radio/engine.ts');
const { radioFacts, radioCompatibility, radioMusicalDistance } = load('src/features/radio/compatibility.ts');
const { defaultRadioSettings, getRadioContext } = load('src/features/radio/settings.ts');
const { toMashupTrack } = load('src/features/mashup/music.ts');

const now = 2_000_000_000_000;
const day = 86_400_000;
const make = (id, { bpm = 120, key = '8A', confidence = 0.94, energy = [120, 180, 170, 190, 120, 180, 170, 190], voice = [],
  artist = id, genre = 'Pop', fingerprint = 'hash-' + id, isrc } = {}) => toMashupTrack({
  id, title: id, artist, album: id + ' album', genre, isrc, duration: 180, parent: '', isDir: false,
}, {
  audio_fingerprint: fingerprint, analyzer_version: 1, duration_secs: 180, basic_status: 'Complete', deep_status: 'Complete',
  bpm, camelot: key, bpm_confidence: confidence, key_confidence: confidence,
  beats_secs: Array.from({ length: 32 }, (_, index) => index / 2),
  downbeats_secs: [0, 2, 4, 6, 8, 10, 12, 14], phrase_starts_secs: [0, 2, 4, 6], energy, vocal_activity: voice,
}, false);
const unmeasured = id => toMashupTrack({ id, title: id, artist: id, album: '', duration: 180, parent: '', isDir: false }, {
  audio_fingerprint: '', analyzer_version: 0, duration_secs: 180,
}, false);
const originalSeed = make('seed');
function candidate(track, ids = ['chosen']) { return { track, playlistIds: ids, playlistNames: ['Mi selección'] }; }
function request(candidates, options = {}) {
  const settings = { ...defaultRadioSettings, exploration: 0, ...options.settings };
  const seed = options.seed ?? originalSeed;
  const context = getRadioContext(settings, { hour: 14, minute: 0 });
  return { seed, candidates: candidates.map(item => item.track ? item : candidate(item)), context, now, sessionId: 'active-session',
    played: [seed.song], rejected: [], signals: {}, history: [], ...options, settings };
}
const ids = outcome => outcome.recommendations.map(pick => pick.song.id);
const signal = fields => ({ count: 0, lastAt: 0, likes: 0, repeats: 0, skips: 0, appearances: 0, ...fields });

test('la alarma ordena Radio según la franja programada y utiliza los perfiles guardados', async () => {
  const tracks = [unmeasured('despertar'), unmeasured('tarde'), unmeasured('noche')];
  const playlistNames = ['Música para despertar', 'La tarde', 'Música de noche'];
  const settings = { ...defaultRadioSettings, timeContextEnabled: false, moodText: 'noche', customContextId: 'road' };
  const alarmLoader = createLoader({
    '../mashup/catalog': { catalogScope: () => 'biblioteca' },
    './catalog': { RadioCatalog: class {
      async load() { return tracks.map((track, index) => ({ song: track.song, playlistNames: [playlistNames[index]] })); }
      async playable() { return true; }
    } },
    './memory': { recall: async () => ({ settings }) },
    './profiles': { RadioProfiles: class {
      async get(song) { return tracks.find(track => track.song.id === song.id); }
      close() {}
    } },
  });
  const { selectAlarmRadioSongs } = alarmLoader('src/features/radio/alarm.ts');
  for (const [hour, expected] of [[7, 'despertar'], [14, 'tarde'], [22, 'noche']]) {
    const { songs, downloadedOnly } = await selectAlarmRadioSongs({ hour, minute: 0, sessionId: 'alarm', offline: true, guard() {} });
    assert.equal(songs[0].id, expected);
    assert.equal(downloadedOnly, true);
  }
});

test('consulta únicamente la membresía autorizada cuando hay IDs, incluso si el nombre coincide', () => {
  const entries = [candidate(make('dentro')), candidate(make('fuera'), ['unrelated'])];
  const settings = { scope: 'playlists', playlistIds: ['chosen'] };
  assert.deepEqual(ids(recommend(request(entries, { settings }))), ['dentro']);
  assert.deepEqual(ids(recommend(request(entries, { settings: { ...settings, playlistIds: [] } }))), []);
  assert.deepEqual(ids(recommend(request(entries, { settings: { ...settings, playlistIds: ['unknown'] } }))), []);
});

test('plegado de BPM, mediciones auditables y filtros secundarios se mantienen frente a candidatos con mejor historial', () => {
  const double = make('doble', { bpm: 60 });
  const offBeat = make('fuera-de-margen', { bpm: 90, artist: originalSeed.song.artist });
  const offKey = make('otro-tono', { key: '2B' });
  const unknown = make('sin-notas', { confidence: 0.2 });
  const signals = { [offBeat.song.id]: signal({ likes: 50, count: 10 }) };
  const { recommendations } = recommend(request([offBeat, double, offKey, unknown], { signals, settings: {
    secondaryRestrictions: { genre: true, tempo: true, key: true },
  } }));
  assert.deepEqual(recommendations.map(pick => pick.song.id), ['doble']);
  assert.equal(recommendations[0].evidence.tempoFactor, 2);
  assert.equal(recommendations[0].evidence.bpmDifference, 0);
  assert.equal(recommendations[0].evidence.bpmDifferencePercent, 0);
  assert.ok(recommendations[0].explanation.some(reason => reason.includes('tempo doble')));
  assert.ok(recommendations[0].confidence > 0.60);
  const [half] = recommend(request([make('mitad', { bpm: 122, key: '8B' })], { seed: make('lenta', { bpm: 60 }) })).recommendations;
  assert.equal(half.evidence.tempoFactor, 0.5);
  assert.equal(half.evidence.bpmDifference, 1);
  assert.ok(Math.abs(half.evidence.bpmDifferencePercent - 1.66667) < 0.00001);
  assert.ok(half.explanation.some(reason => reason.includes('tempo medio')));
  assert.ok(half.explanation.some(reason => reason.includes('Tonos relativos')));
  assert.ok(half.explanation.some(reason => reason.includes('energía relativa')));
});

test('continúa sin análisis en alcance autorizado y declara la falta de coordenadas', () => {
  const unknown = unmeasured('descubierta');
  const seed = unmeasured('origen');
  const playlist = { scope: 'playlists', playlistIds: ['chosen'] };
  const result = recommend(request([unknown], { seed, settings: playlist, signals: { descubierta: signal({ count: 2 }) } }));
  assert.deepEqual(ids(result), ['descubierta']);
  const [pick] = result.recommendations;
  assert.equal(pick.evidence.source, 'fallback');
  assert.deepEqual(pick.evidence.fallback, ['playlist', 'history']);
  assert.ok(pick.evidence.missing.includes('bpm'));
  assert.ok(pick.explanation.some(reason => reason.includes('confianza baja')));
  assert.deepEqual(ids(recommend(request([unknown], { seed }))), ['descubierta']);
  assert.deepEqual(ids(recommend(request([unknown], { seed, settings: { ...playlist,
    secondaryRestrictions: { genre: false, tempo: true, key: false },
  } }))), []);
  assert.equal(radioMusicalDistance(radioFacts(seed), radioFacts(unknown), defaultRadioSettings), null);
});

test('arranca por evidencia fuerte y usa caracteres descriptivos y audio parcial sin inventar BPM', () => {
  const energyOnly = make('ritmo-desconocido', { bpm: null, key: null, genre: '', voice: [80, 180] });
  const measured = make('medida');
  const result = recommend(request([energyOnly, measured]));
  assert.deepEqual(ids(result), ['medida', 'ritmo-desconocido']);
  const pick = result.recommendations[1];
  assert.ok(pick.evidence.fallback.includes('partial-audio'));
  assert.equal(pick.evidence.bpmDifference, null);
  assert.equal(pick.explanation.some(reason => reason.includes('BPM')), false);
  assert.equal(pick.evidence.measurements.energy != null, true);
});

test('deduplica grabaciones por huella e ISRC, y el descarte alcanza sus alias', () => {
  const prior = make('descartada', { fingerprint: 'recording', isrc: 'USAAA0000001' });
  const alias = make('misma-huella', { fingerprint: 'recording' });
  const alternate = make('misma-grabacion', { isrc: 'US-AAA-00-00001' });
  const excludedSeed = make('alias-semilla', { fingerprint: originalSeed.fingerprint });
  const valid = make('permitida');
  const result = recommend(request([alias, alternate, prior, valid, excludedSeed], { rejected: [prior.song.id] }));
  assert.deepEqual(ids(result), ['permitida']);
  assert.equal(result.evaluated, 1);
});

test('solo relaja recencia tras agotar alternativas y siempre excluye la pista actual', () => {
  const old = make('primera-escucha');
  const recent = make('segunda-escucha');
  const latest = make('actual');
  const fresh = make('nueva');
  const played = [originalSeed.song, old.song, recent.song, latest.song];
  const repeats = [originalSeed, old, recent, latest];
  const freshResult = recommend(request([...repeats, fresh], { seed: latest, played }));
  assert.deepEqual(ids(freshResult), ['nueva']);
  assert.equal(freshResult.repeated, false);
  const exhausted = recommend(request(repeats, { seed: latest, played }));
  assert.deepEqual(ids(exhausted), ['seed', 'primera-escucha', 'segunda-escucha']);
  assert.equal(exhausted.repeated, true);
  assert.ok(exhausted.recommendations[0].explanation.some(reason => reason.includes('agotar')));
  const longSession = recommend(request([old, fresh], { seed: latest,
    played: [...played, ...Array(15).fill(latest.song)], settings: { recentWindow: 3 },
  }));
  assert.deepEqual(ids(longSession), ['nueva']);
});

test('al cambiar de tanda sigue reconociendo huellas escuchadas o descartadas con otros metadatos', () => {
  const previous = make('anterior');
  const rejected = make('omitida');
  const alias = make('otro-titulo', {fingerprint:previous.fingerprint});
  const blocked = make('otro-artista', {fingerprint:rejected.fingerprint});
  const fresh = make('nueva');
  const options = {played:[previous.song,originalSeed.song], rejected:[rejected.song.id],
    fingerprints:{anterior:previous.fingerprint,omitida:rejected.fingerprint}};
  assert.deepEqual(ids(recommend(request([alias,blocked,fresh],options))),['nueva']);
  const remaining = recommend(request([blocked,alias],options)).recommendations;
  assert.deepEqual(remaining.map(p=>[p.song.id,p.repeated]),[['otro-titulo',true]]);
});

test('una biblioteca de dos canciones alterna sin volver a seleccionar la pista actual', () => {
  const next = make('segunda');
  const tracks = [originalSeed, next];
  assert.deepEqual(ids(recommend(request(tracks))), ['segunda']);
  const second = recommend(request(tracks, { seed: next, played: [originalSeed.song, next.song] }));
  assert.deepEqual(ids(second), ['seed']);
  assert.equal(second.repeated, true);
  assert.deepEqual(ids(recommend(request([next], { seed: next }))), []);
});

test('mantiene la alternativa manual mientras siga elegible y conserva los descartes', () => {
  const available = [make('alfa'), make('beta'), make('gamma'), make('zeta')];
  const favorite = 'zeta';
  assert.equal(ids(recommend(request(available))).includes(favorite), false);
  assert.equal(ids(recommend(request(available, { preferredId: favorite })))[0], favorite);
  assert.equal(ids(recommend(request(available, { preferredId: favorite, rejected: [favorite] }))).includes(favorite), false);
  assert.equal(ids(recommend(request(available, { preferredId: favorite, played: [originalSeed.song, available.at(-1).song] }))).includes(favorite), false);
});

test('registra continuidad viable a dos pasos y separa la distancia simétrica del cruce direccional', () => {
  const quietIntro = make('entrada-baja', { energy: [10, 10, 10, 10, 255, 255, 255, 255] });
  const loudIntro = make('entrada-alta', { bpm: 59, energy: [255, 255, 255, 255, 100, 100, 100, 100] });
  const a = radioFacts(quietIntro);
  const b = radioFacts(loudIntro);
  assert.equal(radioMusicalDistance(a, b, defaultRadioSettings), radioMusicalDistance(b, a, defaultRadioSettings));
  assert.notEqual(radioCompatibility(a, b, defaultRadioSettings).measurements.energy,
    radioCompatibility(b, a, defaultRadioSettings).measurements.energy);
  const result = recommend(request([quietIntro, loudIntro]));
  assert.ok(result.recommendations.every(pick => pick.continuation && pick.continuation.songId !== pick.song.id));
});

test('aplica afinidad de escucha y recuperación de olvidadas entre candidatas comparables', () => {
  const remembered = make('olvidada');
  const consumed = make('reciente');
  const loved = make('preferida', { artist: 'autora preferida' });
  const sister = make('por-afinidad', { artist: loved.song.artist });
  const popularity = signal({ count: 15, lastAt: now - day, appearances: 10 });
  const memory = { olvidada: signal({ count: 4, lastAt: now - 180 * day }), reciente: popularity,
    preferida: signal({ likes: 4, repeats: 2 }) };
  const result = recommend(request([remembered, consumed, loved, sister], { signals: memory }));
  assert.ok(ids(result).includes('olvidada'));
  assert.ok(ids(result).indexOf('reciente') < 0 || ids(result).indexOf('olvidada') < ids(result).indexOf('reciente'));
  assert.ok(result.recommendations.find(pick => pick.song.id === sister.song.id)?.components.personal > 0.4);
  assert.ok(result.recommendations.find(pick => pick.song.id === remembered.song.id)?.explanation.some(reason => reason.includes('hace tiempo')));
});

test('las referencias de otras fuentes influyen en el gusto sin entrar a la cola y exigir dos rechazos evita inferir por un alias', () => {
  const current = make('seleccionada');
  const previous = make('preferida');
  const rejected = make('evitada', { fingerprint: 'misma' });
  const alias = make('alias-evitada', { fingerprint: 'misma' });
  const another = make('otra-evitada');
  const settings = { scope: 'playlists', playlistIds: ['chosen'] };
  const context = { settings, signals: { preferida: signal({ likes: 3 }) }, rejected: ['evitada', 'alias-evitada', 'otra-evitada'] };
  const [one] = recommend(request([current], { ...context, referenceTracks: [previous, rejected, alias] })).recommendations;
  assert.equal(one.song.id, 'seleccionada');
  assert.ok(one.components.personal >= 0.50);
  assert.equal(one.components.rejection, 0);
  const [two] = recommend(request([current], { ...context, referenceTracks: [previous, rejected, alias, another] })).recommendations;
  assert.ok(two.components.rejection > 0.1);
  assert.ok(two.score < one.score);
});

test('pondera el contexto real de la playlist una sola vez y respeta los conflictos de momento', () => {
  const evening = { ...candidate(make('z-contextual')), playlistTargets: ['moment:night'] };
  const other = candidate(make('a-neutra'));
  const conflicting = { ...candidate(make('c-conflictiva')), playlistTargets: ['moment:morning', 'moment:night'] };
  const clash = { ...candidate(make('incompatible', { bpm: 90 })), playlistTargets: ['moment:night'] };
  const input = request([other, conflicting, evening, clash]);
  const context = getRadioContext(input.settings, { hour: 23 });
  const result = recommend({ ...input, context });
  assert.deepEqual(ids(result), ['z-contextual', 'a-neutra', 'c-conflictiva']);
  assert.ok(result.recommendations[0].components.playlistBias > 0);
  assert.equal(result.recommendations[2].components.playlistBias, 0);
  const custom = { ...context, id: 'club', label: 'Club', mood: { recognized: [{ phrase: 'mi noche', targets: ['context:club', 'weather:rain'] }], unknown: [] } };
  const double = { ...evening, playlistTargets: ['moment:night', 'context:club', 'weather:rain', 'weather:rain'] };
  const customResult = recommend({ ...input, context: custom, candidates: [other, double] });
  assert.equal(customResult.recommendations[0].components.playlistBias, result.recommendations[0].components.playlistBias);
  assert.ok(customResult.recommendations[0].explanation.some(reason => reason.includes('Club')));
});

test('las cuatro personalidades cambian las prioridades musicales con evidencia', () => {
  const familiar = make('cercana');
  const novel = make('descubrimiento', { bpm: 126 });
  const signals = { cercana: signal({ count: 30, lastAt: now - day, appearances: 30 }) };
  const input = request([familiar, novel], { signals, settings: { exploration: 1 } });
  const neutral = { ...input.context, energyCurve: undefined, preferredMoods: [] };
  const rankings = personality => recommend({ ...input, context: neutral, settings: { ...input.settings, personality } });
  assert.equal(ids(rankings('conservative'))[0], 'cercana');
  assert.equal(ids(rankings('exploratory'))[0], 'descubrimiento');

  const remembered = make('Recuerdos antiguos', { energy: Array(8).fill(125) });
  const lively = make('Subidón', { energy: Array(8).fill(232) });
  const listen = { [remembered.song.id]: signal({ count: 5, lastAt: now - 100 * day, likes: 2 }) };
  const morning = request([remembered, lively], { signals: listen });
  const position = { ...morning.context, energyCurve: [0.92, 0.92, 0.92], preferredMoods: [] };
  const morningRanking = personality => recommend({ ...morning, context: position, settings: { ...morning.settings, personality } });
  const nostalgic = morningRanking('nostalgic');
  assert.equal(ids(nostalgic)[0], remembered.song.id);
  assert.ok(nostalgic.recommendations[0].explanation.some(reason => reason.includes('recuerdos')));
  assert.equal(ids(morningRanking('dynamic'))[0], lively.song.id);
});

test('el segundo paso favorece variar artista y alcanzar la energía del siguiente punto', () => {
  const arranged = make('salida', { artist: 'Mismo artista', energy: Array(8).fill(200) });
  const similarArtist = make('repetición de artista', { artist: 'Mismo artista', energy: Array(8).fill(200) });
  const different = make('continuidad con variedad', { energy: Array(8).fill(211) });
  const input = request([arranged, similarArtist, different], { settings: { diversity: { artist: 1, album: 1 } } });
  const result = recommend({ ...input, context: { ...input.context, energyCurve: [0.83, 0.83, 0.83] } });
  const step = result.recommendations.find(pick => pick.song.id === arranged.song.id).continuation;
  assert.equal(step.songId, different.song.id);
});

test('el respaldo cooperativo devuelve el mismo ranking y responde a cancelación entre tramos', async () => {
  const input = request(Array.from({ length: 80 }, (_, index) => make('track-' + index, { bpm: 110 + index % 15 })));
  const { maxSliceMs, ...result } = await recommendAsync(input, () => {});
  assert.ok(Number.isFinite(maxSliceMs) && maxSliceMs >= 0);
  assert.deepEqual(result, { ...recommend(input), execution: 'cooperative' });
  let current = true;
  const ranking = recommendAsync(input, () => { if (!current) throw new Error('cambio de cuenta'); });
  current = false;
  await assert.rejects(ranking, /cambio de cuenta/);
});
