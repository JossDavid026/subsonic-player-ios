# Banco de audio de Mashup

Ejecuta el banco opcional con Python 3, Node.js con las dependencias del proyecto instaladas, FFmpeg, Rust estable, un compilador C/C++ con libclang, CMake y las dependencias de Cargo en caché. El analizador usa los modelos Beat This! de `rust/models`. Puedes indicar otro directorio local con `--models`.

```sh
python3 /ruta/a/subsonic-player/test/mashup-audio/run.py
```

El banco genera tres WAV rítmicos y sus componentes separados, analiza las fuentes con Beat This!, pasa los perfiles al planner Profesional y adapta únicamente las rutas antes de renderizar la primera propuesta. Comprueba la duración del WAV en muestras, la conservación de las tres fuentes y la concordancia de los picos y RMS con el PCM. FFmpeg mide el pico entre muestras y el nivel de tres bandas. Los tiempos y el pico de memoria de cada proceso quedan en los registros. La memoria nativa se lee de `/proc/self/status` cuando está disponible.

Para separar las fuentes con SCNet usa una biblioteca local ONNX Runtime 1.23.x o posterior con XNNPACK y `stems/scnet.int8.onnx` en el directorio de modelos. Un error del runtime queda en el registro de la fuente afectada.

```sh
python3 /ruta/a/subsonic-player/test/mashup-audio/run.py \
  --models /ruta/a/modelos \
  --scnet-runtime /ruta/a/libonnxruntime.so
```

Para ahorrar el tiempo de síntesis, `--reuse-fixtures /ruta/a/banco-anterior` usa los tres WAV y el directorio `known-stems` de un banco anterior como entradas de lectura. Beat This!, el planner, el render y la verificación se ejecutan en cada corrida.

Cada corrida guarda las fuentes, perfiles, plan, `professional.wav`, `verification.json` y registros en un directorio nuevo `rust/target/mashup-validation/e2e-run-*`. `stem-sources.json` identifica si el banco usó los componentes sintéticos conocidos o SCNet.
