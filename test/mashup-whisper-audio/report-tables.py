import json
from pathlib import Path
import statistics


ROOT = Path(__file__).resolve().parent
profiles = json.loads((ROOT / 'results.json').read_text())
linux = profiles['linux-t2-1']
android = profiles['android-t2-1']
cases = {
    'jfk': 'Locución inglesa JFK', 'speech_fast_en': 'Locución inglesa a 1.45×',
    'speech_es': 'Locución española, seis lecturas', 'speech_effect_es': 'Locución española con filtro y eco',
    'speech_overlap': 'Voces simultáneas EN y ES, objetivo EN', 'count_en': 'Conteo natural inglés, Apollo 8',
    'count_es_up': 'Conteo ascendente español editado', 'count_es_down': 'Conteo descendente español editado',
    'silence': 'Silencio', 'instrumental': 'Instrumental', 'apollo_noise': 'Ruido de lanzamiento, prueba de estrés',
    'banner_en': 'Canto inglés, U.S. Navy', 'embers': 'Canto inglés, Embers',
    'baila': 'Canto español con números, Baila', 'crowdpleaser': 'Rap inglés, Crowdpleaser',
    'besando_sapos': 'Canto polifónico español, Besando Sapos',
    'pensando_en_ti': 'Canto electrónico polifónico español, Pensando en ti',
}


def str_wer(result):
    if result is None:
        return '—'
    if result.get('wer_pct') is not None:
        return f"{result['wer_pct']:.2f}%"
    return str(result['hypothesis_words']) + ' palabras'


def str_cost(result):
    if result is None:
        return '—'
    return f"{result['wall_s']:.2f} / {result['cpu_s']:.2f} / {result['rss_mib']:.1f}"


def str_timing(result):
    if result is None or not (time := result.get('timing')):
        return '—'
    if not time['start']:
        return f"0/{time['gold_words']}"
    n = time['start']['n']
    t0 = time['start']['median_ms']
    t1 = time['end']['median_ms']
    within = time['start']['within_250_ms']
    return f"{n}/{time['gold_words']} · {t0:.0f}/{t1:.0f} ms · {within:.0f}%"


def str_hooks(result):
    if result is None or not (hooks := result.get('repeated_phrases')) or not hooks['gold']:
        return '—'
    return f"{hooks['recovered']}/{hooks['gold']} · {hooks['spurious_time']} adicionales · {hooks['missing_time']} sin tiempo"


lines = [
    '### Reconocimiento y recursos', '',
    '| Caso | Audio (s) | WER o palabras falsas/no anotadas Linux | WER o palabras falsas/no anotadas Android | Linux tiempo / CPU / RSS | Android tiempo / CPU / RSS |',
    '|---|---:|---:|---:|---:|---:|',
]
for case, label in cases.items():
    host = linux.get(case)
    guest = android.get(case)
    if host is None and guest is None:
        continue
    lines.append(f"| {label} | {(host or guest)['audio_s']:.2f} | {str_wer(host)} | {str_wer(guest)} | {str_cost(host)} | {str_cost(guest)} |")
lines.extend(['', 'Los recursos se expresan en segundos de reloj, segundos de CPU y MiB de RSS pico por proceso, en ese orden.', '',
              '### Tiempo de palabra y frases repetidas', '',
              '| Caso | Linux palabras cronometradas, mediana inicio/fin, inicios a ±250 ms | Android palabras cronometradas, mediana inicio/fin, inicios a ±250 ms | Linux repeticiones | Android repeticiones |',
              '|---|---|---|---|---|'])
for case, label in cases.items():
    host = linux.get(case)
    guest = android.get(case)
    if not any(item and 'timing' in item for item in (host, guest)):
        continue
    lines.append(f'| {label} | {str_timing(host)} | {str_timing(guest)} | {str_hooks(host)} | {str_hooks(guest)} |')

lines.extend(['', '### Conteos y confianza textual', '',
              '| Plataforma | Caso | Secuencias numéricas consecutivas reconocidas (mínimo tres números) |', '|---|---|---|'])
for platform, values in [('Linux', linux), ('Android', android)]:
    for case in ('count_en', 'count_es_up', 'count_es_down', 'baila', 'instrumental', 'silence'):
        if case not in values:
            continue
        seqs = '; '.join('→'.join(map(str, seq)) for seq in values[case]['numeric_runs'])
        lines.append(f'| {platform} | {cases[case]} | {seqs or "ninguna"} |')

lines.extend(['', '| Plataforma | Probabilidad mínima de los tokens de una palabra | Coincidencias textuales / palabras emitidas |',
              '|---|---|---:|'])
for platform, values in [('Linux', linux), ('Android', android)]:
    totals = {}
    for case in ('embers', 'baila', 'crowdpleaser', 'besando_sapos', 'pensando_en_ti'):
        for bucket, record in values.get(case, {}).get('by_text_probability', {}).items():
            count = totals.setdefault(bucket, [0, 0])
            count[0] += record['matches']
            count[1] += record['total']
    for bucket in ('0-.50', '.50-.75', '.75-.90', '.90-1'):
        if bucket not in totals:
            continue
        same, all_words = totals[bucket]
        lines.append(f'| {platform} | {bucket} | {same}/{all_words} ({100*same/all_words:.1f}%) |')

lines.extend(['', '### Canciones completas y factor de tiempo real', '',
              '| Plataforma | Canciones Jamendo medidas | RTF (mín.–máx.) | Tiempo mediano estimado de 180 s | Tiempo real observado | CPU s por s de audio |',
              '|---|---:|---:|---:|---:|---:|'])
for platform, values in [('Linux', linux), ('Android', android)]:
    subset = [values[case] for case in ('embers', 'baila', 'crowdpleaser', 'besando_sapos', 'pensando_en_ti') if case in values]
    if not subset:
        continue
    rtfs = [item['rtf'] for item in subset]
    wall = [item['wall_s'] for item in subset]
    cpu = [item['cpu_s_per_audio_s'] for item in subset]
    lines.append(f'| {platform} | {len(subset)} | {min(rtfs):.3f}–{max(rtfs):.3f} | {180*statistics.median(rtfs):.1f} s | {min(wall):.1f}–{max(wall):.1f} s | {min(cpu):.3f}–{max(cpu):.3f} |')

for key, values in profiles.items():
    if key in ('linux-t2-1', 'android-t2-1') or not values:
        continue
    lines.extend(['', f'### Corrida {key}', '', '| Caso | Idioma anunciado | WER | RTF | Tiempo / CPU / RSS | Punto DTW, mediana de inicio |',
                  '|---|---|---:|---:|---:|---:|'])
    for case, result in values.items():
        dtw = result.get('timing', {}).get('dtw')
        point = f"{dtw['median_ms']:.0f} ms ({dtw['n']} palabras)" if dtw else '—'
        lines.append(f"| {cases.get(case, case)} | {result['language']} | {str_wer(result)} | {result['rtf']:.3f} | {str_cost(result)} | {point} |")

(ROOT / 'TABLES.md').write_text('\n'.join(lines) + '\n')
