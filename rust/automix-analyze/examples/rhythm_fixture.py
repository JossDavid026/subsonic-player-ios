"""Generate a deterministic one-minute rhythm fixture without a music download."""

import argparse
import array
import math
import sys
import wave

RATE = 22_050
CHORDS = (
    (164.814, 207.652, 246.942),
    (164.814, 207.652, 246.942),
    (220.0, 277.183, 329.628),
    (246.942, 311.127, 369.994),
)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output")
parser.add_argument("--bpm", type=float, default=120.0)
parser.add_argument("--semitones", type=int, default=0)
args = parser.parse_args()
period = 60.0 / args.bpm
bar = 4.0 * period
transpose = 2.0 ** (args.semitones / 12.0)

samples = array.array("h")
for frame in range(RATE * 60):
    second = frame / RATE
    beat = second % period
    accent = 1.0 if second % bar < period else 0.68
    kick_phase = 50.0 * beat + 0.6 * (1.0 - math.exp(-22.0 * beat))
    kick = accent * 0.45 * math.exp(-27.0 * beat) * math.sin(math.tau * kick_phase)
    chord = CHORDS[int(second / bar) % len(CHORDS)]
    harmony = sum(
        gain * math.sin(math.tau * (frequency * transpose) * second)
        for frequency, gain in zip(chord, (0.14, 0.092, 0.095))
    )
    envelope = min(1.0, 80.0 * beat) * math.exp(-2.2 * beat)
    samples.append(round(32767 * (kick + harmony * envelope)))

if sys.byteorder != "little":
    samples.byteswap()
with wave.open(args.output, "wb") as output:
    output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
    output.writeframes(samples.tobytes())
