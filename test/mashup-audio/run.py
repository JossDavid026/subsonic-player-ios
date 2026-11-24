"""Run the offline Mashup audio integration test from any working directory."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
RUST = REPO / 'rust'
TARGET = RUST / 'target'
TRACKS = ('pulso', 'sincopa', 'melodia')


def run(command, log, *, cwd=REPO, environment=None):
    with log.open('w') as output:
        result = subprocess.run(command, cwd=cwd, env=environment, stdout=output, stderr=subprocess.STDOUT)
    if result.returncode:
        raise SystemExit(f'Falló {Path(command[0]).name} ({result.returncode}). Consulta {log}')


def build_harness(output, environment):
    harness = output / 'harness'
    harness.mkdir()
    manifest = harness / 'Cargo.toml'
    manifest.write_text('\n'.join((
        '[package]', 'name = "mashup-audio-e2e"', 'version = "0.1.0"', 'edition = "2024"',
        '', '[workspace]', '', '[[bin]]', 'name = "mashup-audio-e2e"',
        f'path = {json.dumps(str(HERE / "host.rs"))}', '', '[dependencies]',
        *(f'{name} = {{ path = {json.dumps(str(RUST / name))} }}'
          for name in ('automix-analyze', 'automix-store', 'mashup-render')),
        'serde_json = "1"', '',
    )))
    # Seed resolution with the same crate versions used by the app workspace.
    shutil.copyfile(RUST / 'Cargo.lock', harness / 'Cargo.lock')
    run(['cargo', '+stable', 'build', '--offline', '--release', '--manifest-path', manifest],
        output / 'build.log', cwd=RUST, environment=environment)
    return TARGET / 'release' / 'mashup-audio-e2e'


def prepare_fixtures(output, previous):
    if previous is None:
        run([sys.executable, HERE / 'fixtures.py', output], output / 'fixtures.jsonl')
        return
    for name in (*[f'{track}.wav' for track in TRACKS], 'known-stems'):
        source = previous / name
        if not source.exists():
            raise SystemExit(f'Falta el fixture {source}')
        (output / name).symlink_to(source)
    (output / 'fixtures.jsonl').write_text(json.dumps({'reused': str(previous)}) + '\n')


def prepare_stems(output, models, runtime, environment):
    if runtime is None:
        return {'kind': 'synthetic-known',
                'directories': {track: str(output / 'known-stems' / track) for track in TRACKS}}

    run(['cargo', '+stable', 'build', '--offline', '--locked', '--release', '-p', 'automix-stems',
         '--example', 'measure'], output / 'build-scnet.log', cwd=RUST, environment=environment)
    native_environment = {**environment, 'ORT_DYLIB_PATH': str(runtime)}
    directories = {}
    for track in TRACKS:
        cache = output / f'scnet-{track}'
        run([TARGET / 'release' / 'examples' / 'measure', models / 'stems' / 'scnet.int8.onnx',
             output / f'{track}.wav', cache, '2'], output / f'{track}-scnet.log', environment=native_environment)
        profile = json.loads((output / f'{track}.json').read_text())
        directories[track] = str(cache / profile['audio_fingerprint'])
    return {'kind': 'scnet', 'directories': directories}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--models', type=Path, default=RUST / 'models', help='Directorio local de modelos')
    parser.add_argument('--scnet-runtime', type=Path, help='Biblioteca local ONNX Runtime con XNNPACK para usar SCNet')
    parser.add_argument('--reuse-fixtures', type=Path, help='Directorio de fixtures WAV y known-stems de otro banco')
    options = parser.parse_args()
    models = options.models.resolve()
    runtime = options.scnet_runtime.resolve() if options.scnet_runtime else None
    previous = options.reuse_fixtures.resolve() if options.reuse_fixtures else None
    required = [models / 'mel_spectrogram.onnx', models / 'beat_this_small.onnx']
    if runtime:
        required.extend((runtime, models / 'stems' / 'scnet.int8.onnx'))
    for source in required:
        if not source.is_file():
            parser.error(f'Falta el archivo local {source}')

    results = TARGET / 'mashup-validation'
    results.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix='e2e-run-', dir=results))
    print(f'Evidencia en {output}', flush=True)
    environment = {**os.environ, 'CARGO_TARGET_DIR': str(TARGET)}
    host = build_harness(output, environment)
    prepare_fixtures(output, previous)
    for track in TRACKS:
        run([host, 'analyze', output / f'{track}.wav', output / f'{track}.json', models, track],
            output / f'{track}-analysis.log')
    stems = prepare_stems(output, models, runtime, environment)
    (output / 'stem-sources.json').write_text(json.dumps(stems, indent=2) + '\n')

    run(['node', HERE / 'plan.cjs', output], output / 'planner.log')
    run([host, 'render', output / 'render-plan.json', output / 'professional.wav'], output / 'render.log')
    verification = output / 'verification.json'
    run([sys.executable, HERE / 'verify.py', output], verification)
    print(verification.read_text(), end='')


if __name__ == '__main__':
    main()
