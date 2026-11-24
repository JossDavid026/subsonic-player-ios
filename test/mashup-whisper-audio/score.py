from collections import defaultdict
from pathlib import Path
import bisect
import json
import re
import statistics
import unicodedata
import wave


ROOT = Path(__file__).resolve().parent
WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*", re.UNICODE)
ANNOTATION = re.compile(r'\[[^\[\]]*\]|\([^()]*\)')
NUMBERS = {
    'en': 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
    'es': 'cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve veinte',
}


def normalize(word, language):
    word = unicodedata.normalize('NFD', word.casefold().replace('’', "'"))
    word = unicodedata.normalize('NFC', word.replace('\u0301', '').replace('\u0308', ''))
    if word in NUMBERS[language].split():
        return str(NUMBERS[language].split().index(word))
    return word


def words(text, language):
    return [normalize(match.group(), language) for match in WORD.finditer(ANNOTATION.sub(' ', text))]


def align(expected, actual):
    height, width = len(expected) + 1, len(actual) + 1
    cells = [list(range(width))] + [[row] + [0] * (width - 1) for row in range(1, height)]
    for row, e in enumerate(expected, 1):
        for col, a in enumerate(actual, 1):
            cells[row][col] = min(cells[row - 1][col - 1] + (e != a), cells[row - 1][col] + 1, cells[row][col - 1] + 1)
    row, col = height - 1, width - 1
    pairs = []
    while row or col:
        if row and col and expected[row - 1] == actual[col - 1]:
            pairs.append(('equal', row - 1, col - 1))
            row, col = row - 1, col - 1
        elif row and col and cells[row][col] == cells[row - 1][col - 1] + 1:
            pairs.append(('substitution', row - 1, col - 1))
            row, col = row - 1, col - 1
        elif row and cells[row][col] == cells[row - 1][col] + 1:
            pairs.append(('deletion', row - 1, None))
            row -= 1
        else:
            pairs.append(('insertion', None, col - 1))
            col -= 1
    return list(reversed(pairs))


def recognized(transcription, language, vocab):
    for segment in transcription:
        spans = []
        fragment = ''
        for token in segment['tokens']:
            if token['id'] >= vocab - 1 or token['text'].startswith('[_'):
                continue
            spans.append((len(fragment), len(fragment) + len(token['text']), token))
            fragment += token['text']
        nonwords = [match.span() for match in ANNOTATION.finditer(fragment)]
        for match in WORD.finditer(fragment):
            if any(start <= match.start() and match.end() <= end for start, end in nonwords):
                continue
            members = [token for start, end, token in spans if start < match.end() and end > match.start()]
            offsets = [token['offsets'] for token in members if token['offsets']['from'] >= 0 and token['offsets']['to'] > token['offsets']['from']]
            dtw = [token['t_dtw'] * 10 for token in members if token['t_dtw'] >= 0]
            yield {'word': normalize(match.group(), language), 'p': min(token['p'] for token in members),
                   'start': min((pair['from'] for pair in offsets), default=None),
                   'end': max((pair['to'] for pair in offsets), default=None),
                   'dtw': min(dtw, default=None)}


def summarize(errors):
    if not errors:
        return None
    errors = sorted(errors)
    return {'n': len(errors), 'mae_ms': round(statistics.mean(errors), 1), 'median_ms': round(statistics.median(errors), 1),
            'p90_ms': round(errors[max(0, (9 * len(errors) + 9) // 10 - 1)], 1),
            **{f'within_{edge}_ms': round(100 * bisect.bisect_right(errors, edge) / len(errors), 1) for edge in (100, 250, 500)}}


def timing(reference, actual):
    gold = [(word, row['start'] * 1000, row['end'] * 1000)
            for row in reference['words'] for word in words(row['text'], reference['language'])]
    pairs = align([word for word, _, _ in gold], [item['word'] for item in actual])
    errors = {key: [] for key in ('start', 'end', 'dtw')}
    start_by_p = defaultdict(list)
    exact = 0
    for operation, i, j in pairs:
        if operation != 'equal':
            continue
        exact += 1
        guess = actual[j]
        _, start, end = gold[i]
        if guess['start'] is not None:
            e = abs(guess['start'] - start)
            errors['start'].append(e)
            errors['end'].append(abs(guess['end'] - end))
            start_by_p[confidence_bin(guess['p'])].append(e)
        if guess['dtw'] is not None:
            errors['dtw'].append(abs(guess['dtw'] - start))
    return {'gold_words': len(gold), 'lexical_exact_matches': exact,
            **{key: summarize(values) for key, values in errors.items()},
            'start_by_text_confidence': {key: summarize(values) for key, values in start_by_p.items()}}


def hook_occurrences(reference, actual):
    phrases = defaultdict(list)
    language = reference['language']
    for row in reference['lines']:
        phrase = tuple(words(row['text'], language))
        if len(phrase) >= 3:
            phrases[phrase].append(row['start'] * 1000)
    decoded = [item['word'] for item in actual]
    gold_count = recovered = extras = without_time = 0
    for phrase, times in phrases.items():
        if len(times) < 2 or max(times) - min(times) < 2000:
            continue
        gold_count += len(times)
        remaining = list(times)
        for index in range(len(decoded) - len(phrase) + 1):
            if tuple(decoded[index:index + len(phrase)]) != phrase:
                continue
            start = actual[index]['start']
            if start is None:
                without_time += 1
                continue
            near = [(abs(start - time), idx) for idx, time in enumerate(remaining) if abs(start - time) <= 750]
            if near:
                _, matched = min(near)
                remaining.pop(matched)
                recovered += 1
            else:
                extras += 1
    return {'gold': gold_count, 'recovered': recovered, 'spurious_time': extras,
            'missing_time': without_time}


def count_sequences(decoded):
    seq = []
    found = []
    for token in [*decoded, None]:
        number = int(token) if token and token.isdecimal() and len(token) <= 2 else None
        if seq and (number is None or abs(number - seq[-1]) != 1 or len(seq) >= 2 and number - seq[-1] != seq[-1] - seq[-2]):
            if len(seq) >= 3:
                found.append(seq)
            seq = []
        if number is not None:
            seq.append(number)
    return found


def confidence_bin(probability):
    return ['0-.50', '.50-.75', '.75-.90', '.90-1'][bisect.bisect_right([0.5, 0.75, 0.90], probability)]


def resources(path, duration):
    log = path.read_text()
    def parse(label):
        return float(re.search(re.escape(label) + r':\s+([\d.]+)', log)[1])
    wall = parse('Real time (s)')
    cpu = parse('User time (s)') + parse('System time (s)')
    return {'wall_s': round(wall, 4), 'cpu_s': round(cpu, 4), 'rss_mib': round(parse('Max RSS (KiB)') / 1024, 2),
            'rtf': round(wall / duration, 4), 'cpu_s_per_audio_s': round(cpu / duration, 4)}


references = json.loads((ROOT / 'references.json').read_text())
results = {}
for profile in sorted((ROOT / 'runs').iterdir()):
    results[profile.name] = by_case = {}
    for file in sorted(profile.glob('*.json')):
        case = file.stem
        ref = references[case]
        with wave.open(str(ROOT / 'audio' / (case + '.wav'))) as wav:
            duration = wav.getnframes() / wav.getframerate()
        run = json.loads(file.read_text())
        items = list(recognized(run['transcription'], ref['language'], run['model']['vocab']))
        hypothesis = [item['word'] for item in items]
        transcript = ' '.join(item['text'].strip() for item in run['transcription']).strip()
        segment_hypothesis = words(transcript, ref['language'])
        if hypothesis != segment_hypothesis:
            raise ValueError(f'{profile.name}/{case}: timestamped token text differs from segment text')
        score = {'audio_s': round(duration, 3), 'language': run['result']['language'], 'hypothesis_words': len(hypothesis),
                 'raw_segments': len(run['transcription']), 'numeric_runs': count_sequences(hypothesis),
                 **resources(file.with_suffix('.log'), duration)}
        if ref['text'] is not None:
            expected = words(ref['text'], ref['language'])
            pairs = align(expected, hypothesis)
            counts = dict.fromkeys(('equal', 'substitution', 'deletion', 'insertion'), 0)
            calibration = defaultdict(lambda: {'matches': 0, 'total': 0})
            for operation, _, j in pairs:
                counts[operation] += 1
                if j is not None:
                    bucket = calibration[confidence_bin(items[j]['p'])]
                    bucket['total'] += 1
                    bucket['matches'] += operation == 'equal'
            score.update({'ref_words': len(expected), 'edits': counts,
                          'wer_pct': round(100 * (len(pairs) - counts['equal']) / len(expected), 2) if expected else None,
                          'by_text_probability': calibration})
        if 'words' in ref:
            score['timing'] = timing(ref, items)
            score['repeated_phrases'] = hook_occurrences(ref, items)
        by_case[case] = score

(ROOT / 'results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
