const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const target = path.resolve(__dirname, '../android/app/src/main/res/raw/alarm_fallback.wav');

// Original synthesized two-note pulse. No recording, sample or third-party melody.
function generateFallback() {
  const rate = 22050;
  const frames = rate * 2;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate;
    const pulse = t % 0.5;
    const frequency = Math.floor(t / 0.5) % 2 ? 660 : 880;
    const envelope = pulse < 0.32 ? Math.min(1, pulse / 0.015, (0.32 - pulse) / 0.03) : 0;
    const sample = 0.5 * envelope * (Math.sin(2 * Math.PI * frequency * t) + 0.2 * Math.sin(4 * Math.PI * frequency * t));
    wav.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return wav;
}

if (process.argv.includes('--write')) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, generateFallback());
} else {
  require('node:test').test('respaldo empaquetado es WAV PCM original, reproducible y no silencioso (H5)', () => {
    const actual = fs.readFileSync(target);
    assert.deepEqual(actual, generateFallback());
    assert.equal(actual.toString('ascii', 0, 4), 'RIFF');
    assert.equal(actual.readUInt16LE(20), 1);
    assert.equal(actual.readUInt32LE(24), 22050);
    assert.equal(actual.readUInt16LE(34), 16);
    let energy = 0;
    for (let i = 44; i < actual.length; i += 2) energy += (actual.readInt16LE(i) / 32768) ** 2;
    assert.ok(Math.sqrt(energy / ((actual.length - 44) / 2)) > 0.2);
    assert.equal(actual.readInt16LE(actual.length - 2), 0);
  });
}
