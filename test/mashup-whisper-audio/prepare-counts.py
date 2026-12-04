from array import array
from pathlib import Path
import json
import subprocess
import wave


root = Path(__file__).resolve().parent
rate = 16000
names = ('uno', 'dos', 'tres', 'cuatro', 'cinco')


def pcm(source):
    data = subprocess.check_output(['ffmpeg', '-loglevel', 'error', '-i', source,
                                    '-ac', '1', '-ar', str(rate), '-f', 's16le', '-'])
    return array('h', data)


numerals = {word: pcm(root / 'src' / f'count-es-{word}.{"mp3" if word == "tres" else "wav"}') for word in names}
music = pcm(root / 'src' / 'instrumental.ogg')[:rate * 3]
refs = json.loads((root / 'references.json').read_text())

for suffix, ordered in (('up', names), ('down', names[::-1])):
    audio = array('h', [0] * (rate * 8))
    labels = []
    for index, word in enumerate(ordered):
        samples = numerals[word]
        time = index * 0.84 + 0.30
        offset = round(rate * time)
        audio[offset:offset + len(samples)] = samples
        peak = max(map(abs, samples))
        audible = [pos for pos, value in enumerate(samples) if abs(value) >= max(180, peak * 0.04)]
        labels.append({'start': (offset + min(audible)) / rate,
                       'end': (offset + max(audible) + 1) / rate, 'text': word})
    drop = round(4.5 * rate)
    audio[drop:drop + len(music)] = music
    case = f'count_es_{suffix}'
    with wave.open(str(root / 'audio' / f'{case}.wav'), 'wb') as output:
        output.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        output.writeframes(audio.tobytes())
    refs[case] = {'language': 'es', 'category': 'controlled real speech count with music entrance',
                  'text': ' '.join(ordered), 'words': labels, 'lines': [], 'music_entrance_s': drop / rate}

(root / 'references.json').write_text(json.dumps(refs, ensure_ascii=False, indent=2) + '\n')
