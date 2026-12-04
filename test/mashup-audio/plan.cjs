const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createLoader } = require('../helpers/load-typescript.cjs');
const ids = ['pulso', 'sincopa', 'melodia'];

function plan(output) {
  const load = createLoader();
  const { planMashup, toMashupTrack } = load('src/features/mashup/planner.ts');
  const stems = JSON.parse(fs.readFileSync(path.join(output, 'stem-sources.json'), 'utf8'));
  const started = performance.now();
  const tracks = ids.map(id => {
    const raw = JSON.parse(fs.readFileSync(path.join(output, `${id}.json`), 'utf8'));
    assert.equal(raw.deep_status, 'Complete', `Análisis profundo incompleto para ${id}`);
    const song = {
      id, title: id, artist: 'Síntesis para prueba', album: 'Mashup',
      duration: raw.duration_secs, suffix: 'wav', isDir: false, parent: 'test',
    };
    return toMashupTrack(song, raw, fs.existsSync(stems.directories[id]));
  });
  const result = planMashup({ mode: 'professional', tracks, baseId: 'pulso', vocalStrategy: 'alternate' });
  fs.writeFileSync(path.join(output, 'planner-result.json'), JSON.stringify(result, null, 2));
  assert.ok(result.candidates.length, JSON.stringify(result.issues));
  const { arrangement, signature, evaluation } = result.candidates[0];
  assert.deepEqual([...new Set(arrangement.clips.map(clip => clip.trackId))].sort(), [...ids].sort());
  const render = {
    ...arrangement,
    clips: arrangement.clips.map(clip => ({
      ...clip,
      sourcePath: path.join(output, `${clip.trackId}.wav`),
      stemDirectory: stems.directories[clip.trackId],
    })),
  };
  assert.deepEqual(render.clips.map(({ sourcePath, stemDirectory, ...clip }) => clip), arrangement.clips);
  fs.writeFileSync(path.join(output, 'render-plan.json'), JSON.stringify(render, null, 2));
  console.log(JSON.stringify({
    mode: arrangement.mode, durationSeconds: arrangement.durationSeconds, signature, evaluation,
    tracks: tracks.map(track => ({ name: track.song.id, meter: track.analysis.beatsPerBar, state: track.analysis.state })),
    clips: arrangement.clips, wallSeconds: (performance.now() - started) / 1000, peakRssKiB: process.resourceUsage().maxRSS,
  }));
}

if (require.main === module && process.argv[2]) plan(path.resolve(process.argv[2]));
