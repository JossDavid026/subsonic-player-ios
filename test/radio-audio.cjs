// node test/radio-audio.cjs <directory produced by test/mashup-audio/run.py>
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createLoader } = require('./helpers/load-typescript.cjs');
const load = createLoader();
const { recommend } = load('src/features/radio/engine.ts');
const { toMashupTrack } = load('src/features/mashup/music.ts');
const { defaultRadioSettings: settings, getRadioContext } = load('src/features/radio/settings.ts');
const directory = process.argv[2] || 'rust/target/mashup-validation/e2e';
function measuredTrack(id) {
  const profile = JSON.parse(readFileSync(path.join(directory, id + '.json'), 'utf8'));
  const audio = readFileSync(path.join(directory, id + '.wav'));
  assert.equal(createHash('sha256').update(audio).digest('hex'), profile.audio_fingerprint);
  assert.ok(profile.energy.length && profile.beats_secs.length);
  return toMashupTrack({ id, title: id, artist: 'Ensamble', album: 'Banco musical',
    parent: '', isDir: false, duration: profile.duration_secs, genre: 'Instrumental' }, profile, false);
}
const [seed, ...candidates] = ['pulso', 'melodia', 'sincopa'].map(measuredTrack);
const { recommendations } = recommend({ seed, candidates: candidates.map(track => ({ track, playlistNames: [] })),
  settings, context: getRadioContext(settings, { hour: 9, minute: 30 }), now: 1800000000000,
  sessionId: 'audio-validation', played: [seed.song], rejected: [], signals: {}, history: [] });
assert.equal(recommendations.length, 2);
for (const pick of recommendations) {
  const measured = candidates.find(track => track.song.id === pick.song.id);
  assert.equal(pick.evidence.bpmDifference, Math.abs(seed.analysis.bpm - measured.analysis.bpm));
  assert.ok(pick.evidence.weights.key > 0);
  assert.ok(pick.evidence.weights.energy > 0);
  assert.ok(pick.explanation.some(reason => reason.includes(measured.analysis.camelot)));
  console.log(JSON.stringify({from:seed.song.id, to:pick.song.id, score:pick.score, reasons:pick.explanation}));
}
