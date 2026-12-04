const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const { linesForRecording, lrcForTrack, chooseLanguageEvidence } = createLoader()('src/features/mashup/languageSources.ts');

const track = { song: { title: 'Canción', artist: 'Banda' }, fingerprint: 'a'.repeat(64), durationSeconds: 75 };

test('LRC conserva el offset de las líneas y omite tiempos de palabra no respaldados', () => {
  const lines = linesForRecording('[ti:Cancion]\n[ar:Banda]\n[length:1:15]\n[offset:500]\n[00:10.00] <0:10.10>hola mundo\n[00:15.50] Otra', track);
  const record = lrcForTrack(lines, track, 'selected');
  assert.equal(record.source, 'lrc');
  assert.equal(record.fingerprint, track.fingerprint);
  assert.deepEqual(record.observations.map(item => [item.kind, item.startSeconds, item.endSeconds, item.text]),
    [['line', 9.5, undefined, 'hola mundo'], ['line', 15, undefined, 'Otra']]);
});

test('LRC de otra versión, fuera de duración o sin marcas distintas se rechaza', () => {
  assert.throws(() => linesForRecording('[ti:Otra versión]\n[00:10]Hola', track), /título o artista/);
  assert.throws(() => linesForRecording('[length:2:05]\n[00:10]Hola', track), /duración/);
  assert.equal(lrcForTrack([{ text: 'Hola', time: 2 }, { text: 'Mundo', time: 100 }], track, 'sidecar'), undefined);
  assert.equal(lrcForTrack([{ text: 'Hola', time: 2 }, { text: 'Mundo', time: 2 }], track, 'subsonic'), undefined);
});

test('el LRC tiene prioridad, con reconocimiento fiable como respaldo cuando no hay LRC', () => {
  const lrc = lrcForTrack([{ text: 'Hola', time: 2 }, { text: 'Mundo', time: 8 }], track, 'subsonic');
  const speech = { ...lrc, source: 'whisper', observations: [
    { kind: 'word', text: 'hola', startSeconds: 2, endSeconds: 2.5, textConfidence: 0.85, timeConfidence: 0.6 },
  ] };
  assert.equal(chooseLanguageEvidence(speech, lrc), lrc);
  assert.equal(chooseLanguageEvidence(speech), speech);
  assert.equal(chooseLanguageEvidence({ ...speech, state: 'partial' }, lrc), lrc);
  assert.equal(chooseLanguageEvidence({ ...speech, observations: [{ ...speech.observations[0], timeConfidence: 0.1 }] }, lrc), lrc);
  assert.equal(chooseLanguageEvidence({ ...speech, observations: [{ ...speech.observations[0], timeConfidence: 0.1 }] }), undefined);
});
