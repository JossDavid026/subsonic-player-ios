from pathlib import Path
import argparse
import json
import shlex
import subprocess


root = Path(__file__).resolve().parent
remote = '/data/local/tmp/whisper-bench'
refs = json.loads((root / 'references.json').read_text())
model = Path('/tmp/subsonic-whisper-phase5/ggml-tiny-q5_1.bin')
parser = argparse.ArgumentParser(description='CPU-only local Whisper comparison')
parser.add_argument('platform', choices=('linux', 'android'))
parser.add_argument('--serial', default='emulator-5570')
parser.add_argument('--threads', default=2, type=int)
parser.add_argument('--auto', action='store_true')
parser.add_argument('--dtw', action='store_true')
parser.add_argument('--no-flash', action='store_true')
parser.add_argument('--fallback', action='store_true')
parser.add_argument('--greedy', action='store_true')
parser.add_argument('--trial', default=1, type=int)
parser.add_argument('cases', nargs='*', choices=refs)
args = parser.parse_intermixed_args()
adb = ['adb', '-s', args.serial]
cases = args.cases or [case for case in refs if not case.endswith('_window')]
profile = f'{args.platform}-t{args.threads}'
for enabled, suffix in ((args.auto, 'auto'), (args.dtw, 'dtw'), (args.dtw or args.no_flash, 'nfa'),
                        (args.fallback, 'fallback'), (args.greedy, 'greedy')):
    if enabled:
        profile += '-' + suffix
output = root / 'runs' / f'{profile}-{args.trial}'
output.mkdir(parents=True, exist_ok=True)

if args.platform == 'android':
    subprocess.run([*adb, 'shell', f'mkdir -p {remote}/audio {remote}/results/{profile}-{args.trial}'], check=True)
    cli = f'{remote}/whisper-cli'
    model_path = f'{remote}/{model.name}'
    for case in cases:
        wav = root / 'audio' / f'{case}.wav'
        subprocess.run([*adb, 'push', wav, f'{remote}/audio/{wav.name}'], check=True, stdout=subprocess.DEVNULL)
else:
    cli = str(root / 'linux/bin/whisper-cli')
    model_path = str(model)

for case in cases:
    reference = refs[case]
    wav = root / 'audio' / f'{case}.wav'
    result = output / case
    result_remote = f'{remote}/results/{profile}-{args.trial}/{case}'
    cmd = [cli, '-m', model_path, '-t', str(args.threads), '-ng', '-ojf', '-l',
           'auto' if args.auto else reference['language']]
    if not args.fallback:
        cmd.append('-nf')
    if args.dtw:
        cmd.extend(('-dtw', 'tiny'))
    if args.dtw or args.no_flash:
        cmd.append('-nfa')
    if args.greedy:
        cmd.extend(('-bs', '1', '-bo', '1', '-mc', '0'))
    if args.platform == 'android':
        cmd.extend(('-of', result_remote, '-f', f'{remote}/audio/{wav.name}'))
        cmd = [*adb, 'shell', shlex.join(['toybox', 'time', '-v', *cmd])]
    else:
        cmd.extend(('-of', str(result), '-f', str(wav)))
        cmd = [str(root / 'measure'), *cmd]
    print(f'{profile} trial {args.trial} {case}', flush=True)
    with result.with_suffix('.log').open('w') as log, result.with_suffix('.stdout').open('w') as stdout:
        subprocess.run(cmd, check=True, stdout=stdout, stderr=log)
    if args.platform == 'android':
        subprocess.run([*adb, 'pull', result_remote + '.json', result.with_suffix('.json')], check=True,
                       stdout=subprocess.DEVNULL)
