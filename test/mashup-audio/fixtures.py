import array
import json
import math
from pathlib import Path
import sys
import wave

rate = 44100
root = Path(sys.argv[1]).resolve()
chunks = 11 * rate
step = chunks - chunks // 10
chords = ((164.814, 207.652, 246.942), (164.814, 207.652, 246.942), (220.000, 277.183, 329.628), (246.942, 311.127, 369.994))
fixtures = [('pulso', 120, 0, 56), ('sincopa', 117, 2, 54), ('melodia', 123, -1, 58)]

for index, (name, bpm, semitones, duration) in enumerate(fixtures):
    audio = array.array('h')
    source = array.array('f')
    split = array.array('f')
    frames = rate * duration
    period = 60.0 / bpm
    bar = 4 * period
    transpose = 2 ** (semitones / 12)
    hats = (5100, 7100, 8700)
    for frame in range(frames):
        second = frame / rate
        beat = second % period
        measure = int(second / bar)
        position = int(second / period) % 4
        accent = 1 if position == 0 else 0.68
        kick_phase = 50.0 * beat + 0.6 * (1.0 - math.exp(-22.0 * beat))
        kick = accent * 0.42 * math.exp(-27 * beat) * math.sin(math.tau * kick_phase)
        hat_beat = (beat + (period / 2 if index == 1 else 0)) % (period / 2)
        hat = 0.025 * math.exp(-140 * hat_beat) * sum(math.sin(math.tau * frequency * second) for frequency in hats)
        snare = (0.04 if position % 2 == 1 else 0) * math.exp(-42 * beat) * (math.sin(math.tau * 229 * second) + math.sin(math.tau * 2371 * second))
        drums = kick + hat + snare
        notes = chords[(measure + (1 if index == 2 else 0)) % 4]
        bass = 0.055 * min(1, 80 * beat) * math.exp(-3.2 * beat) * math.sin(math.tau * notes[0] * transpose * second / 2)
        harmony = sum(gain * math.sin(math.tau * frequency * transpose * second) for frequency, gain in zip(notes, (0.12, 0.08, 0.085)))
        other = harmony * min(1, 80 * beat) * math.exp(-2.2 * beat)
        lead_frequency = notes[(measure + position + index) % 3] * transpose * 2
        lead_level = 0.0 if index == 0 or (measure % 6) in (0, 5) else (0.03 if index == 1 else 0.05)
        lead = lead_level * math.sin(math.pi * beat / period) ** 2 * (math.sin(math.tau * lead_frequency * second) + 0.23 * math.sin(math.tau * 2 * lead_frequency * second))
        channels = ((drums, drums), (bass, bass), (other * 0.83, other), (lead, lead * 0.76))
        samples = tuple(sum(pair[channel] for pair in channels) for channel in range(2))
        integers = tuple(round(32767 * sample) for sample in samples)
        audio.extend(integers)
        source.extend(sample / 32768 for sample in integers)
        split.extend(sample for channel_pair in channels for sample in channel_pair)
    with wave.open(str(root / f'{name}.wav'), 'wb') as output:
        output.setparams((2, 2, rate, 0, 'NONE', 'not compressed'))
        output.writeframes(audio.tobytes())
    cache = root / 'known-stems' / name
    cache.mkdir(parents=True, exist_ok=True)
    (cache / 'audio.json').write_text(json.dumps({'frames': frames, 'mean': 0.0, 'deviation': 0.2}))
    (cache / 'source.f32').write_bytes(source.tobytes())
    count = max(0, (frames - chunks + step - 1) // step) + 1
    for part in range(count):
        start = part * step
        end = min(frames, start + chunks)
        (cache / f'chunk-{part}.f32').write_bytes(split[start * 8:end * 8].tobytes())
    print(json.dumps({'track': name, 'sourceBpm': bpm, 'semitones': semitones, 'seconds': duration, 'frames': frames, 'cacheChunks': count}), flush=True)
