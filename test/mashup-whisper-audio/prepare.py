from pathlib import Path
import json
import subprocess


root = Path(__file__).resolve().parent
source = root / 'src'
audio = root / 'audio'


def convert(name, *args):
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', *map(str, args),
                    '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', audio / f'{name}.wav'], check=True)


for song in ('embers', 'baila', 'crowdpleaser', 'besando_sapos', 'pensando_en_ti'):
    convert(song, '-i', source / f'{song}.source')

convert('banner_en', '-i', source / 'banner_en.ogg')
convert('instrumental', '-i', source / 'instrumental.ogg')
convert('silence', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '28')
convert('count_en', '-i', source / 'apollo8.ogg', '-t', '16.3')
convert('apollo_noise', '-ss', '22', '-i', source / 'apollo8.ogg', '-t', '24')

rows = json.loads((source / 'cv-es-rows.json').read_text())['rows']
speech_ids = (6, 9, 12, 17, 38, 41)
for index in speech_ids:
    convert(f'cv_es_{index}', '-i', source / f'cv_es_{index}.mp3')

concat = source / 'cv-es-concat.txt'
concat.write_text(''.join(f"file '{audio / f'cv_es_{index}.wav'}'\n" for index in speech_ids))
convert('speech_es', '-f', 'concat', '-safe', '0', '-i', concat)
convert('speech_effect_es', '-i', audio / 'speech_es.wav', '-af',
        'highpass=f=280,lowpass=f=2200,aecho=0.85:0.80:180|360:0.40|0.23')
convert('speech_fast_en', '-i', audio / 'jfk.wav', '-af', 'atempo=1.45')
convert('speech_overlap', '-i', audio / 'jfk.wav', '-i', audio / 'cv_es_9.wav',
        '-filter_complex', '[0:a]volume=0.82[a];[1:a]adelay=1500,volume=0.68[b];[a][b]amix=inputs=2:duration=first:normalize=0')

refs = {
    'jfk': {'language': 'en', 'category': 'speech', 'text':
        'And so my fellow Americans ask not what your country can do for you ask what you can do for your country'},
    'speech_es': {'language': 'es', 'category': 'speech', 'text':
        ' '.join(rows[index]['row']['sentence'] for index in speech_ids)},
    'banner_en': {'language': 'en', 'category': 'singing', 'text':
        'O say can you see by the dawn’s early light what so proudly we hailed at the twilight’s last gleaming '
        'whose broad stripes and bright stars through the perilous fight o’er the ramparts we watched were so gallantly streaming '
        'and the rockets’ red glare the bombs bursting in air gave proof through the night that our flag was still there '
        'O say does that star-spangled banner yet wave o’er the land of the free and the home of the brave'},
    'instrumental': {'language': 'en', 'category': 'negative', 'text': ''},
    'silence': {'language': 'en', 'category': 'negative', 'text': ''},
    'count_en': {'language': 'en', 'category': 'countdown', 'text':
        'T minus fifteen fourteen thirteen twelve eleven ten nine we have ignition sequence start the engines are on four three two one zero'},
    'apollo_noise': {'language': 'en', 'category': 'liftoff-noise stress', 'text': None},
}
for variant, base, category in (
    ('speech_effect_es', 'speech_es', 'speech with band limiting and echo'),
    ('speech_overlap', 'jfk', 'mixed simultaneous speech; English target'),
    ('speech_fast_en', 'jfk', 'speech accelerated 1.45×'),
):
    refs[variant] = {**refs[base], 'category': category}

for song, category in (
    ('embers', 'singing'), ('baila', 'singing with embedded numbers'), ('crowdpleaser', 'rap'),
    ('besando_sapos', 'polyphonic singing'), ('pensando_en_ti', 'polyphonic electronic singing'),
):
    row = json.loads((source / f'{song}.json').read_text())
    refs[song] = {'language': row['language'], 'category': category, 'text': row['text'],
                  'words': row['words'], 'lines': row['lines'], 'source': row['url'], 'licence': row['license_type']}

for song, start, duration in (('baila', 0, 23), ('embers', 30, 26)):
    excerpt = f'{song}_window'
    convert(excerpt, '-ss', start, '-i', audio / f'{song}.wav', '-t', duration)
    reference = refs[song]
    span = [word for word in reference['words'] if start <= (word['start'] + word['end']) / 2 < start + duration]
    refs[excerpt] = {'language': reference['language'], 'category': 'independent window', 'source': reference['source'],
                     'text': ' '.join(word['text'] for word in span), 'lines': [],
                     'words': [{**word, 'start': word['start'] - start, 'end': word['end'] - start} for word in span]}

(root / 'references.json').write_text(json.dumps(refs, ensure_ascii=False, indent=2) + '\n')
