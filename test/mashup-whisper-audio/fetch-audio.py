from pathlib import Path
from urllib.parse import urlencode
import json
import subprocess


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / 'src'
SOURCE.mkdir(exist_ok=True)
(ROOT / 'audio').mkdir(exist_ok=True)
USER_AGENT = 'SubsonicOfflineBench/1.0 (local validation)'
COMMONS = 'https://upload.wikimedia.org/wikipedia/commons/'
TRACKS = {
    'en': [(0, 'embers', 'Avercage_-_Embers'), (5, 'crowdpleaser', 'JASON_MILLER_-_CROWD_PLEASER')],
    'es': [(1, 'baila', 'Baila_-_Alfonso_Lugo'), (2, 'besando_sapos', 'Besando_Sapos_-_Dream_Tabu'),
           (3, 'pensando_en_ti', 'CLUB_DESTINO__-_Pensando_en_ti_-_CLUB_DESTINO')],
}


def fetch(url, destination):
    pending = destination.with_suffix(destination.suffix + '.part')
    subprocess.run(['curl', '-fLsS', '--retry', '2', '--max-time', '90', '-A', USER_AGENT,
                    url, '-o', str(pending)], check=True)
    pending.replace(destination)


def dataset_rows(dataset, config, split, destination):
    query = urlencode(dict(dataset=dataset, config=config, split=split))
    fetch(f'https://datasets-server.huggingface.co/first-rows?{query}', destination)
    return {record['row_idx']: record['row'] for record in json.loads(destination.read_text())['rows']}


def asset(row, revision):
    url = row['audio'][0]['src']
    if f'/{revision}/' not in url:
        raise RuntimeError(f'The source revision changed: expected {revision}')
    return url


cv = dataset_rows('ittailup/common_voice_es', 'default', 'train', SOURCE / 'cv-es-rows.json')
for index in (6, 9, 12, 17, 38, 41):
    fetch(asset(cv[index], 'bab490522e50615d2621b1d2f3e44cc23a2a1edf'), SOURCE / f'cv_es_{index}.mp3')

for language, tracks in TRACKS.items():
    jamendo = dataset_rows('jamendolyrics/jamendolyrics', language, 'test', SOURCE / f'jamendo-{language}-rows.json')
    for index, name, expected in tracks:
        row = jamendo[index]
        if row['name'] != expected:
            raise RuntimeError(f'Unexpected {language} track at index {index}: {row["name"]}')
        url = asset(row, 'de188c963fd4539bc769b3feb83582e5a9595e36')
        fetch(url, SOURCE / f'{name}.source')
        row['audio'] = url.partition('?')[0]
        (SOURCE / f'{name}.json').write_text(json.dumps(row, ensure_ascii=False, indent=2))

media = {
    'banner_en.ogg': '4/4d/%22The_Star-Spangled_Banner%22_-_Solo_vocalist_-_U.S._Navy_Band.oga',
    'instrumental.ogg': '6/65/Star_Spangled_Banner_instrumental.ogg',
    'apollo8.ogg': '5/55/Apollo_8_liftoff.ogg',
}
for name, path in media.items():
    fetch(COMMONS + path, SOURCE / name)

for prefix, word in [('6/68', 'uno'), ('2/23', 'dos'), ('1/12', 'cuatro'), ('8/8d', 'cinco')]:
    media = f'LL-Q1321_%28spa%29-Elxavovel-{word}.wav'
    query = 'utm_campaign=index&utm_content=original&utm_source=commons.wikimedia.org'
    fetch(f'{COMMONS}{prefix}/{media}?{query}', SOURCE / f'count-es-{word}.wav')

name = 'LL-Q1321_%28spa%29-Elxavovel-tres.wav'
fetch(f'{COMMONS}transcoded/a/a0/{name}/{name}.mp3', SOURCE / 'count-es-tres.mp3')
