from array import array
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import wave

root = Path(sys.argv[1]).resolve()
wav = root / 'professional.wav'
plan = json.loads((root / 'render-plan.json').read_text())
render = json.loads((root / 'render.log').read_text())
with wave.open(str(wav), 'rb') as opened:
    channels, rate, width, frames = opened.getnchannels(), opened.getframerate(), opened.getsampwidth(), opened.getnframes()
    pcm = array('h')
    pcm.frombytes(opened.readframes(frames))
assert channels == 2 and rate == 48000 and width == 2
assert frames == round(plan['durationSeconds'] * rate) == render['meters']['frames']
peak = max(abs(sample) for sample in pcm) / 32767
rms = math.sqrt(sum(sample * sample for sample in pcm) / len(pcm)) / 32767
assert 0.0 < rms < peak < 1.0
assert abs(rms - render['meters']['rms']) < 1e-6 and abs(peak - render['meters']['peak']) < 1e-6

def ffmpeg(filter_name, log):
    result = subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-i', str(wav), '-af', filter_name, '-f', 'null', '-'], capture_output=True, text=True, check=True)
    (root / log).write_text(result.stderr)
    return result.stderr

summary = ffmpeg('ebur128=peak=true:framelog=verbose', 'ffmpeg-headroom.log').rsplit('Summary:', 1)[1]
true_peak_db = float(re.findall(r'Peak:\s+(-?\d+\.\d+) dBFS', summary)[-1])
assert true_peak_db <= -1.0
bands = {}
for lower, upper in [(20, 150), (150, 2000), (2000, 18000)]:
    logs = ffmpeg(f'highpass=f={lower},lowpass=f={upper},astats', f'ffmpeg-band-{lower}-{upper}.log')
    bands[f'{lower}-{upper}'] = float(re.findall(r'RMS level dB:\s+(-?\d+\.\d+)', logs)[-1])
assert all(math.isfinite(value) for value in bands.values())
window = rate // 10
signal = [math.sqrt(sum(sample * sample for sample in pcm[2 * offset:2 * (offset + window)]) / (2 * window)) / 32767
          for offset in range(window, frames - 2 * window, window)]
positions = sorted({round(clip['timelineStartSeconds'] * rate) for clip in plan['clips'] if clip['timelineStartSeconds'] > 0})
transitions = []
for frame in positions:
    radius = rate // 100
    start = 2 * max(0, frame - radius)
    end = 2 * min(frames - 1, frame + radius)
    delta = max(abs(pcm[index + 2] - pcm[index]) for index in range(start, end)) / 32767
    transitions.append({'seconds': frame / rate, 'sampleStep': delta})
report = {'frames': frames, 'seconds': frames / rate, 'channels': channels, 'sampleRate': rate, 'rms': rms, 'peak': peak,
          'ffmpegTruePeakDbTp': true_peak_db, 'nativeTruePeakDbTp': 20 * math.log10(render['meters']['truePeak']),
          'filterBandRmsDb': bands, 'clippedSamples': sum(abs(sample) >= 32767 for sample in pcm),
          'quietestInterior100msRms': min(signal), 'entryWindowMaxDeltas': transitions}
print(json.dumps(report, indent=2))
