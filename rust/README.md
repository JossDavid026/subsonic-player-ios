# Adaptive AutoMix en Subsonic Player

Adaptive AutoMix es una función de Subsonic Player para Android. El menú ⋮
del reproductor abre sus ajustes. Con AutoMix activado, las pistas locales
pueden pasar a Dual Deck sin cambiar la cola ni la sesión de TrackPlayer.
Adaptive es la personalidad inicial. Elige Suave, DJ, Adaptive o DJ forzado.
El fundido predeterminado dura 6 s.

## Componentes

| Componente | Responsabilidad |
|---|---|
| `automix-core` | Contratos, personalidades, puntuación, cues y motivos de respaldo. |
| `automix-decode` | Symphonia decodifica PCM estéreo por bloques y busca la posición de inicio. |
| `automix-dsp` | Mezcla equal-power, EQ, intercambio de graves, limitador y Signalsmith Stretch. |
| `automix-playback` | Dual Deck, remuestreo, precarga y promoción del siguiente deck. |
| `automix-analyze` | Beat This! small1 con rten, cromagrama, perfiles Krumhansl–Schmuckler y estructura. |
| `automix-store` | SQLite local, huellas SHA-256 y perfiles versionados. |
| `automix-android` | JNI para reproducir, verificar y analizar archivos locales. |
| `android/trackplayer` | Adaptador que controla AudioTrack desde MusicService y recibe llamadas de React Native. |
| `src/features/automix` | Ajustes y preparación de la biblioteca descargada. |

El productor Dual Deck retiene PCM de A y de B por ventanas acotadas.
La mezcla por bloques puede ejecutarse desde un worker y en el render offline
del POC. El adaptador Android escribe por bloques en un AudioTrack en streaming.

## Spike 1 y Spike 2

Desde el repositorio, con Rust estable vía rustup. FFmpeg solo genera los
archivos de prueba.

```bash
cd rust
cargo +stable test --locked --workspace
cargo +stable clippy --locked --workspace --all-targets -- -D warnings

mkdir -p target/poc
ffmpeg -n -f lavfi -i 'aevalsrc=0.4*sin(2*PI*440*t):s=48000:d=4' \
  -ac 1 -c:a pcm_s16le target/poc/tone-a.wav
ffmpeg -n -f lavfi -i 'aevalsrc=0.4*sin(2*PI*880*t):s=48000:d=4' \
  -ac 1 -c:a pcm_s16le target/poc/tone-b.wav

cargo +stable run --locked --release -p automix-decode --example decode -- target/poc/tone-a.wav
cargo +stable run --locked --release -p automix-playback --example dual_deck -- \
  target/poc/tone-a.wav target/poc/tone-b.wav target/poc/mi-prueba.wav 1
```

El render escribe un WAV PCM16 estéreo a 48 kHz. El último argumento es la
duración de cruce en segundos. Usa `0` para un cambio normal. En cada ejecución
elige un nombre de salida nuevo. Para probar con música, pasa dos rutas locales
existentes. Tras descargar las dependencias de Cargo una vez, agrega `--offline`
a los comandos de Cargo para ejecutarlos sin acceso a la red.

| Entrada comprobada | Resultado de `decode` con un bloque de hasta 257 frames |
|---|---|
| WAV PCM16 mono | 192 000 frames a 48 kHz |
| FLAC mono | 192 000 frames a 48 kHz |
| MP3 mono | 176 400 frames a 44,1 kHz |
| AAC-LC ADTS y AAC-LC en M4A | 193 536 frames a 48 kHz en cada archivo, incluido el relleno entregado por el decodificador |
| Archivos reales MP3 y FLAC estéreo | Se decodificaron completos a 44,1 kHz y se remuestrearon para el render |

El contrato de esta fase cubre fuentes mono y estéreo. AAC-LC es el perfil
validado. Otros códecs, perfiles y configuraciones multicanal requieren su
propia verificación antes de habilitarlos en la app. Puedes generar las variantes
de códec a partir del tono de 4 s.

```bash
ffmpeg -n -i target/poc/tone-a.wav -ar 44100 -c:a libmp3lame target/poc/tone-a.mp3
ffmpeg -n -i target/poc/tone-a.wav -c:a flac target/poc/tone-a.flac
ffmpeg -n -i target/poc/tone-a.wav -c:a aac -profile:a aac_low target/poc/tone-a.aac
ffmpeg -n -i target/poc/tone-a.wav -c:a aac -profile:a aac_low target/poc/tone-a.m4a
for input in target/poc/tone-a.{wav,mp3,flac,aac,m4a}; do
  cargo +stable run --locked --release -p automix-decode --example decode -- "$input"
done
```

### Resultado en completa

- Tonos de 4 s a 440 y 880 Hz. B precargó 48 256 frames antes del cruce.
  El WAV contiene 336 000 frames (7 s). El cruce ocupa los frames
  144 000–191 999. RMS de 0,282834 a 0,282835 por ventana de 25 ms,
  frente a 0,282843 esperado. El salto máximo entre muestras, incluyendo
  los bordes del cruce, fue 0,051514 en una escala de −1 a 1. El pico fue
  0,499969, por debajo del límite digital.
- MP3 y FLAC locales. El WAV contiene 27 939 306 frames (582,069 s), que
  corresponden a la suma de ambas pistas remuestreadas menos 240 000 frames
  (5 s) de cruce. B precargó 240 144 frames. Las 50 ventanas de 100 ms del
  cruce tuvieron señal, con RMS mínimo de 0,022997 y pico de 0,505951.
  Los saltos en los dos bordes fueron 0,004822 y 0,013275. El WAV se
  renderizó en 2,516 s en este servidor.
- Un MP3 a 44,1 kHz cruzó con un WAV a 48 kHz y entregó los 336 000 frames
  previstos. Un B ausente dejó intacta la duración de A. Con cruce de 0 s, el
  cambio normal concatenó los 384 000 frames esperados.

Las 12 pruebas iniciales cubren PCM por bloques, potencia y continuidad del cruce,
remuestreo en ambos sentidos, EQ, limitador, cambios de cola y fallos de entrada.
Las mediciones corresponden al PCM renderizado. La validación en un dispositivo
de salida y en segundo plano queda para el puente nativo.

## 1. Puente Android

El parche de postinstalación conecta `MusicModule.kt` y `MusicService.kt`
de RNTP 4.1.2 con `AutoMixController`. La cola identifica cada entrada
por el UID de su ventana en ExoPlayer, incluso cuando una canción se repite.

El puente carga A en su posición de reproducción, prepara B, llena
AudioTrack y espera a que su reloj avance antes de bajar el volumen de ExoPlayer.
Ambos comparten el ID de sesión de audio. El reproductor de TrackPlayer retiene
el foco, la notificación, el estado de transporte y la sesión multimedia. Al
promover B, la cola avanza hasta la posición de B que el cruce ya reprodujo.
Dual Deck sigue audible mientras ExoPlayer prepara la salida de B. El
controlador tiene en cuenta el retardo de ambos procesadores PCM y cruza
los volúmenes después de comprobar el avance del transporte y su posición.
El motor reserva hasta un segundo de B después del cruce. Si B es demasiado
corta, acorta el fundido o reproduce su primer bloque al terminar A.
Pausar, buscar, saltar y cambiar la cola invalidan la salida o la precarga
cuando corresponde.

Las URI de archivo y los descriptores seekables de Android pueden entrar
a Dual Deck. Streaming, descriptores incompatibles, repetición de una pista,
velocidad modificada o fallo de precarga continúan por TrackPlayer.

### Compilar y probar

Instala Rust estable y los targets de las ABI que empaquetes. Gradle usa el NDK
configurado por la app, el toolchain C++ del NDK, libclang para Signalsmith y
CMake para compilar libopus.

```bash
# Desde el repositorio, después de npm ci.
bash scripts/patch-track-player.sh
rustup target add --toolchain stable aarch64-linux-android armv7-linux-androideabi \
  i686-linux-android x86_64-linux-android
cd android
./gradlew :app:assembleDebug :app:assembleDebugAndroidTest \
  -PverifyAutoMix -PreactNativeArchitectures=x86_64

adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w \
  com.subsonic.player.test/com.subsonic.player.automix.AutoMixInstrumentation
adb logcat -d -s AutoMix
```

Para ARM64 usa `-PreactNativeArchitectures=arm64-v8a`. En `completa`, si Gradle
toma la ruta JDK de otro equipo, agrega
`-Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64`. La instrumentación
genera tonos locales y puede ejecutarse con Wi-Fi y datos desactivados.
Usa una instancia dedicada del emulador para instalar el APK de prueba.

Para probar también Beatmatched desde el análisis almacenado, genera el fixture
del apartado 2. Después de instalar los APK, copia el fixture al caché de la
app de prueba antes de volver a ejecutar la instrumentación.

```bash
# Desde el directorio android.
adb shell -T 'run-as com.subsonic.player sh -c "cat > cache/automix-rhythm.wav"' \
  < ../rust/target/poc/rhythm-60s.wav
adb shell am instrument -w \
  com.subsonic.player.test/com.subsonic.player.automix.AutoMixInstrumentation
```

En Android 15 API 35 x86_64, con Wi-Fi y datos desactivados, pasó el
cambio de salida con la cola y el token de sesión multimedia intactos.
ExoPlayer y AudioTrack compartieron el ID de sesión de audio. Pasaron pausa,
reanudación, seek, volver a TrackPlayer mientras suena, y el respaldo ante
B ausente. Un fundido de 2 s dejó B en torno a 2,1 s al devolver la salida.
El mismo ensayo verificó el reemplazo atómico con un descriptor ya abierto
y la promoción Beatmatched después de analizar el ritmo local. El arnés
usa MusicService enlazado sin arbitraje activo de foco. Queda validar foco,
bloqueo de pantalla, Bluetooth y continuidad acústica en un equipo físico.

### Medir continuidad del relevo

Para contrastar el PCM de salida, inicia un emulador dedicado con
`QEMU_AUDIO_DRV=wav` y `QEMU_WAV_PATH` apuntando a un archivo escribible en el
host. Desactiva Wi-Fi y datos, y comprueba que `dumpsys connectivity` indica
que no hay red predeterminada. Usa dos WAV locales con señal sostenida durante
el final de A y el inicio de B. Repite Suave, DJ, Adaptive y DJ forzado con
ambas pistas analizadas y con una copia de B de distinto hash sin analizar.
Comprueba `Promoción`, `Retorno a TrackPlayer` y posibles underruns en
`adb logcat -s AutoMix`. Con DJ forzado, repite sin análisis y con el fundido
de respaldo a 0 s para ejercitar el cambio normal del Dual Deck.

Mide en el WAV la racha más larga donde ambos canales están por debajo de
−72 dBFS alrededor del relevo. La grabación QEMU estéreo a 44,1 kHz cuenta
44,1 tramas por milisegundo, con una muestra por canal en cada trama. Usa
originales con señal durante esa ventana para distinguir silencio de fuente
y dropout. Las pruebas de Rust comprueban también que el PCM coincide con
la posición de B alrededor de la promoción, incluidos los stems activos.

## 2. Análisis offline y SQLite

Quick decodifica una sola vez y estima BPM y confianza por regularidad de
los intervalos del beatgrid. Beat This! **small1** obtiene beats y downbeats.
El modelo ONNX de 10 555 592 bytes y su frontend mel de 270 742 bytes se
empaquetan como assets. El runtime rten opera sobre segmentos con 10 s útiles,
hasta 14 s con contexto, para limitar el crecimiento de RAM. La tonalidad se
estima por cromagrama y correlación Krumhansl–Schmuckler, con etiqueta Camelot.

Deep usa las mediciones de esa misma decodificación. Guarda intro, outro,
frases y candidatos, con energía, graves y actividad vocal aproximada por
compás. La actividad vocal usa la energía en banda media del canal central como
indicador. Cada curva ocupa un byte por compás. Los perfiles guardan SHA-256,
tamaño, fecha, versión, estado y confianza. Cambiar los bytes o la versión
invalida el perfil para ese archivo. Quick se puede recuperar si se interrumpe
la fase Deep. Los archivos largos que superan 15 min mantienen Smart Crossfade.

```bash
cd rust
mkdir -p target/poc
python3 automix-analyze/examples/rhythm_fixture.py target/poc/rhythm-60s.wav
cargo +stable build --locked --release -p automix-analyze --example analyze
RTEN_NUM_THREADS=2 target/release/examples/analyze target/poc/rhythm-60s.wav
```

La herramienta imprime el tiempo desde la carga del modelo, segundos por
minuto y el pico RSS del proceso (`VmHWM`). Para medir en Android, compila
el mismo ejemplo con el linker Clang de la ABI del NDK, copia el ejecutable,
el WAV y ambos ONNX a un directorio privado de prueba de `adb shell` y
ejecuta `RTEN_NUM_THREADS=2 ./analyze rhythm-60s.wav .`.

| Entorno y entrada | Segundos por minuto de audio | Pico RSS |
|---|---:|---:|
| completa, i7-8700, ritmo sintético de 60 s | 1,91 | 147,8 MiB |
| Android 15 API 35, emulador x86_64, ritmo sintético de 60 s | 6,68 | 145,8 MiB |
| Android 15 API 35, emulador x86_64, tono sostenido de 60 s | 12,84 | 148,1 MiB |

El ritmo de prueba produjo 120 BPM, confianza 1,00, E mayor (12B), 120 beats
y 37 downbeats frente a 30 acentos de compás en el fixture. El tono
sostenido quedó para Smart Crossfade. Son mediciones del binario de análisis
con dos hilos de inferencia. Quedan por medir el proceso completo de la app,
ARM64 físico, consumo de batería y exactitud en música de distintos géneros.

### Modelos y dependencias

- [Beat This! MIT, incluido el modelo publicado](https://github.com/CPJKU/beat_this#license).
  [Exportación small1 ONNX de beat-this-rs v1.1.0](https://github.com/danigb/beat-this-rs/tree/1ae768e78f1ad83b0ed3886241dc29ffde853c40/models),
  con aviso MIT en [models/Beat-This-LICENSE](models/Beat-This-LICENSE).
- SHA-256 del modelo `a5f8d39d989f31859454ba27afe61c5317ca95e4d9373e6853e5361b8937172f`.
  SHA-256 de mel `fdd59e65c515331308e4c8841edf99972deca646bdf6197744c2a5b7755e3de9`.
- [Symphonia 0.6.1, MPL-2.0](https://github.com/pdeljanov/Symphonia/releases/tag/v0.6.1)
  se mantiene como dependencia upstream sin cambios, conforme al diseño.
  Rubato, Signalsmith Stretch, rten y las dependencias nuevas usan licencias
  permisivas. SQLite se enlaza desde rusqlite en destinos nativos.

## 3. Preparación de biblioteca y recuperación

1. Abre **Reproductor → ⋮ → AutoMix**. Activa **Mezcla automática**.
2. En **Biblioteca descargada**, pulsa **Preparar biblioteca** para analizar
   los archivos disponibles. La verificación y el análisis leen el original
   en el dispositivo. Las descargas nuevas entran en cola si AutoMix está activo.
3. El interruptor **Modo rápido** permite procesar en batería con los núcleos
   disponibles. Por defecto se usan hasta dos hilos de inferencia y la cola
   espera alimentación. Los dos ajustes usan los mismos modelos.
4. El panel y la notificación muestran la etapa, el porcentaje por canción,
   el tiempo estimado y cuántas canciones quedan. Android continúa la
   preparación en primer plano mientras la app está minimizada.
5. Quitar la app de recientes o forzar el cierre detiene la preparación.
   Al volver a abrirla, la cola pendiente vuelve a aplicar las condiciones
   de carga. Cada segmento de beats terminado y cada perfil se identifican
   por SHA-256 y versión del analizador. SQLite conserva los perfiles
   completos. **Pausar preparación** mantiene la cola pausada hasta pulsar
   **Continuar preparación**.

Para probar la publicación verificada que se usa al volver a descargar
desde Stems, ejecuta `node --test test/download-store.test.cjs` desde
el repositorio. La prueba simula un fallo y coteja el archivo y su registro.

## 4. Planner y mezcla

Adaptive y DJ buscan ventanas de 32, 16 y 8 beats en el outro de A y en
la intro de B. Los extremos son downbeats. Los términos vocal y de graves
se calculan dentro de la ventana de cada pista y aportan al score de modo
independiente. Entre pistas se comparan solo tempo y tono. Los pesos son 0,30
tempo, 0,25 armónico, 0,25 vocal y 0,20 graves. El umbral es 0,55 y el
límite de ajuste de tempo es ±8 %. DJ favorece ventanas más largas.

Signalsmith estira la ventana de B preservando el tono. El DSP cruza las
ganancias, automatiza EQ e intercambia graves alrededor del centro. Un plan
inviable usa fundido equal-power. Los motivos son `bpm_drift_excessive`,
`downbeat_starvation`, `low_confidence`, `no_window_fit` y `no_analysis`.
Sin ventana de fundido, la cola hace el cambio normal. Suave privilegia
fundidos discretos y su duración puede aumentar hasta dos segundos.

### DJ forzado

Elige **Reproductor → ⋮ → AutoMix → DJ forzado** y activa **Mezcla
automática**. Pon dos pistas descargadas y preparadas en la cola. El planner
usa el ritmo detectado aunque falte el análisis profundo, la confianza
sea baja o las tonalidades choquen. Si falta el BPM estimado, usa la mediana
del intervalo entre beats. Elige los puntos a partir de los
beats y downbeats de cada pista. Prefiere el intro de la entrante y un
punto cercano al final del outro de la saliente.

- Durante el cruce, Signalsmith ajusta la velocidad de la entrante según
  la relación BPM de A / BPM de B, con un límite de **0,50×–2,00×** y
  conservando el tono.
  Si A tiene 120 BPM y B tiene 90, aplica 1,33×. Si A tiene 210 BPM y B
  tiene 70, aplica 2× y B alcanza 140 BPM. En ese caso ambos ritmos parten
  de los puntos alineados y se separan conforme avanza el cruce.
- El intercambio de graves ocurre alrededor del centro. Si las tonalidades
  chocan o faltan, la EQ reduce el solapamiento en medios. La disonancia
  puede seguir oyéndose. Después del cruce, B continúa a su tempo original
  desde la posición ya reproducida. Con ajustes fuertes, los últimos 20 ms
  unen la forma de onda estirada con la original.
- El cruce necesita al menos 0,5 s de salida y 50 ms de B para continuar.
  El motor limita cada ventana de PCM a 32 s. Smart Crossfade toma el
  relevo si falta un perfil (`no_analysis`), faltan beats o downbeats
  utilizables (`downbeat_starvation`), el audio disponible no alcanza
  (`no_window_fit`) o falla la preparación del audio (`processing_failed`).
  **Fundido de respaldo** controla ese relevo. Con 0 s, el cruce DJ sigue
  activo y ante un fallo la cola avanza con el cambio normal.
- Si falta el perfil de una descarga anterior, usa **Preparar biblioteca**.
  Ahí la app ofrece volver a descargar el archivo y analizarlo en el
  dispositivo, siguiendo el flujo del apartado 3.

### Prueba de DJ forzado en Android 15

Instala los APK de depuración e instrumentación como en el apartado 1.
Desde la raíz del repositorio, prepara los dos ritmos sintéticos locales.

```bash
mkdir -p rust/target/poc
python3 rust/automix-analyze/examples/rhythm_fixture.py rust/target/poc/rhythm-60s.wav
python3 rust/automix-analyze/examples/rhythm_fixture.py rust/target/poc/rhythm-dj-incompatible.wav --bpm 90 --semitones 6
adb shell -T 'run-as com.subsonic.player sh -c "cat > cache/automix-rhythm.wav"' \
  < rust/target/poc/rhythm-60s.wav
adb shell -T 'run-as com.subsonic.player sh -c "cat > cache/automix-rhythm-incompatible.wav"' \
  < rust/target/poc/rhythm-dj-incompatible.wav
adb shell svc wifi disable
adb shell svc data disable
adb shell am instrument -w -e verifyForcedDj true \
  com.subsonic.player.test/com.subsonic.player.automix.AutoMixInstrumentation
```

La prueba comprueba que Android carece de una red activa. Reproduce el mismo
par con Adaptive y con DJ forzado. Exige Smart Crossfade con motivo
`bpm_drift_excessive` en Adaptive y Beatmatched con un ajuste cercano a 1,33×
en DJ forzado. Comprueba que la cola y la sesión multimedia siguen activas
y que AudioTrack devuelve B a TrackPlayer en la posición correspondiente.
Una segunda lectura del mismo renderer JNI comprueba que todos los bloques
completos del cruce contienen señal y que las muestras quedan bajo el
límite digital.

### Pruebas del core

```bash
cd rust
cargo +stable test --locked --workspace
cargo +stable clippy --locked --workspace --all-targets -- -D warnings
cargo +stable check --locked --target wasm32-unknown-unknown --workspace
```

## 5. Alcance de la validación

La interfaz y la salida de esta fase son para Android. La transferencia
usa los endpoints existentes de Subsonic. Con los archivos locales, se
pueden reproducir y mezclar las pistas y finalizar los análisis pendientes
con Wi-Fi y datos desactivados. El workspace pasó 21 pruebas Rust, 242
pruebas JS, Clippy, TypeScript, exportación Expo y compilación de tipos
para `wasm32-unknown-unknown`.

## 6. Mejora de sonido y espacialización

Abre **Reproductor → ⋮ → Mejora de sonido** en Android. El ajuste se puede
usar con una sola pista y durante Dual Deck. Empieza apagado. **Mejora**
activa denoise espectral suave, declipping, normalización en vivo y
limitador. **Espacial** controla el procesamiento estéreo.

| Modo | Efecto |
|---|---|
| Off | Imagen estéreo original. Con Mejora apagada se entrega el PCM original. |
| Suave | Crossfeed de graves para el paneo duro, ensanchamiento moderado en agudos y reflexiones cortas de 11, 19 y 31 ms sobre la señal lateral. El Mid de esta etapa se conserva al sumar a mono. |
| Inmersivo | Cinco fuentes virtuales a ±30°, ±110° y 0°. Usa audífonos. Conserva graves directos y atenúa progresivamente la contribución HRTF hacia los agudos. Requiere los tres bancos HRTF incorporados en la compilación. |

**A/B/C.** Activa Mejora o un modo espacial y alterna durante el mismo
fragmento. La ruta PCM compatible mantiene un retardo fijo de 512 muestras
desde el inicio, también con Mejora apagada y Espacial en Off. El retardo
es de 10,67 ms a 48 kHz y 11,61 ms a 44,1 kHz. Los cambios A/B/C funden
durante 25 ms entre señales alineadas. Ambas salidas vacían las últimas
512 muestras al finalizar la ruta.

- **A · Original** copia el PCM que recibe el procesador, bit a bit, después
  del fundido. Cambiar el modo o el perfil mantiene seleccionada la posición.
- **B · Con efectos** reproduce los efectos seleccionados. Con Mejora
  encendida, normaliza a −23 LUFS.
- **C · Con efectos, mismo volumen** usa los mismos efectos con ganancia
  calculada a partir de la sonoridad de A. El panel indica si el
  limitador protege los picos. La selección se conserva en la sesión de
  reproducción y B sigue como posición inicial.

En Inmersivo, elige KEMAR, KU100 o CIPIC desde el mismo panel. KEMAR es el
perfil inicial y la app guarda la última selección. Inmersivo se puede
usar con el interruptor Mejora apagado.

La normalización usa filtros K, ventanas de 400 ms con paso de 100 ms,
compuertas absoluta de −70 LUFS y relativa de −10 LU, y un objetivo de
−23 LUFS con ganancia entre −24 y +6 dB. Se adapta mientras se reproduce y reinicia la medición al cambiar de pista en TrackPlayer.
C mide A y la señal con efectos antes del limitador sobre el mismo
intervalo. Usa A hasta disponer de una ventana válida de 400 ms. A partir
de ahí calcula la compensación con la sonoridad integrada.
El declipper aplica hasta cuatro iteraciones de proyección dispersa y
requiere picos planos cerca de escala completa.
El denoise puede atenuar como máximo 0,27 dB por bin a partir de 8 kHz.
En Suave, el crossfeed actúa sobre la señal lateral con un pasa-bajos
de 700 Hz y los reflejos cortos también se limitan a esa señal. En Inmersivo,
la escena HRTF se aplica al estéreo de entrada. La diferencia entre la
escena y la señal directa pasa por dos filtros de primer orden a 2,2 kHz
antes de mezclarse. B y C usan la misma señal con efectos y cada rama aplica
una ganancia de banda completa y un limitador de picos enlazado en estéreo.
El limitador existente trabaja sobre picos de muestra. Referencias
[EBU R 128](https://tech.ebu.ch/publications/r128/),
[guía EBU Tech 3343](https://tech.ebu.ch/docs/tech/tech3343.pdf) y
[A-SPADE](https://arxiv.org/abs/1807.03612).

MusicService inserta un procesador PCM antes del procesamiento de velocidad
de ExoPlayer 2.19.0 y aplica el mismo DSP en el AudioTrack de Dual Deck.
ExoPlayer mantiene su frecuencia de entrada. Dual Deck usa su conversión a
48 kHz antes del DSP, con los mismos parámetros en todas las posiciones.
El remuestreo de HRTF convierte únicamente los impulsos a la frecuencia de
entrada. El ecualizador del usuario, ReplayGain y los efectos de sesión de
Android actúan sobre la salida común según sus propios ajustes.
Una configuración incompatible pasa directo. Si falla JNI, se entrega el
búfer original y se desactiva la mejora hasta cambiar un ajuste. La cola,
el reloj de reproducción y la sesión multimedia los conserva MusicService.

### Límite de pérdida de agudos

Con la salida estable, la regresión Rust exige una pérdida máxima de
2 dB para cada tono entre 8,25 y 20 kHz, con el tono de 1 kHz como referencia
de nivel. Prueba B y C con señales Mid, Side y paneo duro a 44,1 y 48 kHz,
incluidos los tres perfiles HRTF. En la validación de PCM también se exige
que la fracción de energía por encima de 8 kHz, respecto de la energía total
de ambos canales, caiga como máximo 1,5 dB en música y tonos. Así la
salvaguarda mide el timbre aunque B baje la ganancia para llegar a −23 LUFS.

### Diagnóstico de la APK 1.8.1

Al encender la mejora, la versión anterior fundía el PCM directo con
una copia retrasada 512 muestras durante 25 ms. Con un tono de
12 046,875 Hz a 48 kHz, las copias llegaban en oposición de fase. Los
128 frames centrales del fundido perdían 24,25 dB en A. Después del
fundido, A ya era exacta. El retardo fijo elimina el fundido entre dos
instantes. El panel anterior también volvía a B al cambiar de modo o
perfil.

En Suave, la normalización de B bajaba la música fuerte cerca de 15 dB
en toda la banda. Inmersivo añadía cancelaciones al combinar el estéreo
directo con varias respuestas HRTF completas. En la prueba de tonos, la
peor caída relativa a 1 kHz fue de 15,5 dB con CIPIC. El crossfeed pasa-bajos
actuaba sobre la diferencia L−R, el denoise estaba limitado a 0,92 dB por
bin y la EQ restaba hasta 0,25 dB en la zona alta. Se redujeron el crossfeed
y los reflejos de Suave, se retiró ese recorte fijo de EQ y se protegió
la banda alta tanto en el denoise como en el mezclador HRTF.

Android 15 API 35 sin red. Se capturó PCM16 por JNI, con el motor anterior
y el corregido, usando tres variantes de tonos estéreo a 48 kHz y un
fragmento musical FLAC a 44,1 kHz. Se alinearon las muestras con A, se
midió desde el segundo 2 y se sumó la potencia espectral de ambos canales
con ventanas Hann de 4096 muestras. El nivel se midió con EBU R 128.

| Modo | Agudos de B antes → después, ajustados por nivel | Agudos de C antes → después, ajustados por nivel | LUFS-I A / B / C después |
|---|---:|---:|---:|
| Off con Mejora | −0,17 → +0,01 dB | −0,19 → −0,01 dB | −8,0 / −23,0 / −8,1 |
| Suave | +0,15 → +0,23 dB | +0,13 → +0,21 dB | −8,0 / −23,0 / −8,1 |
| Inmersivo KEMAR | −2,56 → +0,98 dB | −2,57 → +0,96 dB | −8,0 / −23,0 / −8,1 |
| Inmersivo KU100 | −3,20 → +0,46 dB | −3,20 → +0,42 dB | −8,0 / −23,0 / −8,1 |
| Inmersivo CIPIC | −2,04 → +1,16 dB | −2,04 → +1,13 dB | −8,0 / −23,0 / −8,1 |

La peor pérdida tras el cambio fue de 1,64 dB en un tono y de 0,26 dB
en la energía relativa total por encima de 8 kHz. Las capturas de A
coincidieron bit a bit tras desplazar 512 muestras y hubo cero muestras
a escala completa en A, B y C. El pico verdadero máximo estimado fue
de +0,5 dBTP en C con KU100. El limitador trabaja a nivel de muestra.
La prueba de MusicService verificó cambios A/B/C en Suave e Inmersivo
con la pista, el avance y la sesión de audio conservados, además del
paso a Dual Deck. Falta comprobar el timbre en la salida física del teléfono.

La instrumentación admite `-e comparisonPcmOnly true -e comparisonPcmRate 44100`.
Lee `cache/comparison/input.pcm` en la app de pruebas y escribe
`cache/comparison/{off,soft,kemar,ku100,cipic}-{A,B,C}.pcm` en el mismo
directorio. La tabla completa, los PCM capturados y el arnés de medición
de esta prueba están en `rust/target/enhancement-clarity/`.

### Bancos HRTF

El conversor offline selecciona cinco direcciones por perfil y conserva
el retardo relativo entre ambos oídos. Escribe 256 coeficientes `f32`
little-endian por oído y dirección a 48 kHz. Cargo incorpora los archivos
locales y habilita Inmersivo cuando están los tres. Cada banco ocupa
10 240 bytes, 30 720 bytes en total por ABI (0,03072 MB).

| Banco incorporado | Datos de origen | Licencia y atribución |
|---|---|---|
| [kemar.f32le](automix-dsp/hrtf/kemar.f32le) | `compact.zip`, WAV estéreo PCM16 a 44,1 kHz, ±30°, ±110° y 0°. [MIT Media Lab](https://sound.media.mit.edu/resources/KEMAR.html) | © 1994 MIT Media Laboratory. Uso autorizado con cita a Bill Gardner y Keith Martin. [Aviso original](models/hrtf/MIT-KEMAR.txt) |
| [ku100.f32le](automix-dsp/hrtf/ku100.f32le) | `D1_48K_24bit_256tap_FIR_SOFA.sofa`, dentro de `D1_HRIR_SOFA.zip`, ±30°, ±110° y 0°. [SADIE II V2-2](https://zenodo.org/records/12092466) | © 2018 University of York. AudioLab, Cal Armstrong, Lewis Thresh y Gavin Kearney. [Apache 2.0](models/hrtf/SADIE-II-APACHE-2.0.txt) |
| [cipic.f32le](automix-dsp/hrtf/cipic.f32le) | `subject_003/hrir_final.mat`, sujeto humano, rejilla interaural, ±30°, ±115° y 0°. [Archivo original conservado en el espejo](https://github.com/amini-allight/cipic-hrtf-database/blob/7664a1a4fa1ab6b3e14502d1c28fa43a653e5a7f/standard_hrir_database/subject_003/hrir_final.mat) | © 2001 The Regents of the University of California. Permiso de reproducción y uso con el aviso original. V. R. Algazi, R. O. Duda, D. M. Thompson y C. Avendano. [Aviso original](models/hrtf/CIPIC.txt) |

El artículo de CIPIC describe el conjunto como de dominio público. El
archivo distribuido incluye el aviso de Regents, con permiso de uso y
reproducción para cualquier propósito. Para un producto comercial, Regents
solicita enviar un reconocimiento por escrito a la dirección del aviso.
[Artículo de CIPIC](https://escholarship.org/uc/item/3d10j9jw)

El APK incluye los avisos, el texto Apache 2.0 y las transformaciones de
cada banco en `assets/hrtf/`. El panel muestra los créditos breves al
activar Inmersivo. [Créditos y cambios](models/hrtf/NOTICE.txt)

El motor usa [fft-convolver 0.4.0 (MIT)](https://github.com/neodsp/fft-convolver),
con su licencia en [models/fft-convolver-LICENSE-MIT](models/fft-convolver-LICENSE-MIT).
La Fase A compila con `--no-default-features`. Con NumPy, SciPy y h5py
instalados, ejecuta la conversión desde la raíz del repositorio.

```bash
python3 rust/automix-dsp/hrtf/prepare.py \
  --kemar /ruta/local/compact.zip \
  --ku100 /ruta/local/D1_48K_24bit_256tap_FIR_SOFA.sofa \
  --cipic /ruta/local/subject_003/hrir_final.mat
```

SHA-256 de las fuentes usadas.

```text
0bcd69f8e8760cf8eacff4a89594ceca7d44fb94f28ecf0bf19970003bbfb3e0  compact.zip
9af7cb19531e52fb7ae8ec92621e6ab62b1d5fe584b3742be36699a0ddb0ccd4  D1_48K_24bit_256tap_FIR_SOFA.sofa
d058bcac7015220ce5f335b02ad1ca2660e2d218202d42cb9edd28487fd75b48  subject_003/hrir_final.mat
```

### Verificación sin red en Android 15

Compila e instala los APK de depuración e instrumentación con
`-PverifyAutoMix -PreactNativeArchitectures=x86_64` como en el apartado 1.
Usa el tono local que ya existe para preparar un FLAC con paneo duro.

```bash
ffmpeg -n -i rust/target/poc/tone-a-60s.wav \
  -af 'pan=stereo|c0=c0|c1=0*c0' -c:a flac /tmp/tono-dsp.flac
adb shell -T 'run-as com.subsonic.player sh -c "cat > cache/enhancement-stereo.flac"' \
  < /tmp/tono-dsp.flac
adb shell svc wifi disable
adb shell svc data disable
adb shell am instrument -w -e verifySoundEnhancement true \
  com.subsonic.player.test/com.subsonic.player.automix.AutoMixInstrumentation
```

Para la prueba manual sin Metro, compila `:app:assembleRelease` con
`-PreactNativeArchitectures=x86_64` en el emulador o `arm64-v8a` en un
teléfono compatible. El APK con JavaScript embebido permite abrir el FLAC
desde **Biblioteca → Descargas** y comparar los perfiles durante la
reproducción sin red. En el emulador se verificaron KEMAR como perfil
inicial, las tres opciones, A/B y la persistencia de CIPIC al reabrir la
app.

La instrumentación pasó en API 35 x86_64 con el tono de paneo duro y con
un fragmento de un FLAC musical local, estéreo de 16 bits a 44,1 kHz.
Comprobó los tres perfiles durante la reproducción en ExoPlayer, la salida
Dual Deck, la cola y la sesión al alternar A/B, el apagado en marcha y el
respaldo JNI ante un búfer inválido. Un tono por JNI produjo PCM distinto
para cada perfil y recuperó el canal derecho silencioso al pasar a A.
La revisión de los bancos confirmó que el máximo del impulso llega entre
12 y 29 muestras antes al oído cercano en las direcciones laterales.

Queda la escucha con audífonos. Con **Mejora** apagada, selecciona
**Inmersivo** y compara A y C en el mismo fragmento después de tres
segundos de reproducción. En cada perfil, registra si la escena sale de
la cabeza y si el timbre del FLAC sigue siendo aceptable. El criterio
perceptual exige externalización en al menos dos perfiles y conservar la
calidad del FLAC. Las comprobaciones automáticas cubren la señal digital.

### Costo medido antes del ajuste de claridad

Android 15 API 35 x86_64 sin red. El ejemplo Rust en release procesó
180 s de PCM estéreo a 48 kHz en bloques de 1 024 muestras por canal,
con un presupuesto de 21,33 ms por bloque. La CPU es tiempo del hilo
respecto a la duración del audio. El heap es el pico adicional del DSP.
El RSS incluye el arnés y el PCM de entrada. La medición cubre el núcleo
DSP y excluye decodificación, JNI y los búferes de salida de Android.

| Configuración | CPU de un núcleo | p99 por bloque | Heap adicional | RSS pico |
|---|---:|---:|---:|---:|
| Off y Mejora apagada | <0,01 % | 0,002 ms | 0 B | 10,75 MiB |
| Inmersivo KEMAR | 0,74 % | 0,314 ms | 269,4 KiB | 11,50 MiB |
| Inmersivo KU100 | 0,69 % | 0,246 ms | 269,4 KiB | 11,88 MiB |
| Inmersivo CIPIC | 0,68 % | 0,195 ms | 269,4 KiB | 11,75 MiB |
| Mejora + Inmersivo KEMAR | 1,33 % | 0,544 ms | 269,4 KiB | 11,63 MiB |
| Mejora + Inmersivo KU100 | 1,24 % | 0,337 ms | 269,4 KiB | 11,75 MiB |
| Mejora + Inmersivo CIPIC | 1,24 % | 0,325 ms | 269,4 KiB | 11,75 MiB |

El pico de un impulso en A y B llegó 512 muestras después de la entrada
en los tres perfiles, con Mejora encendida o apagada. Son 10,67 ms a
48 kHz y 11,61 ms a 44,1 kHz. La fila de Off mide la ruta anterior al retardo
fijo. Los tres bancos suman
30 720 bytes de coeficientes dentro de `libautomix_android.so` por ABI.

Para repetir el benchmark en este servidor, genera PCM desde el mismo FLAC
y ejecuta lo siguiente desde la raíz del repositorio. También admite
`ku100`, `cipic`, `off`, `enhance`, `soft` y `clipped`. Quita
`--spatial-only` para medir el perfil con Mejora activada.

```bash
ffmpeg -n -i /tmp/tono-dsp.flac -t 12 -f s16le /tmp/tono-dsp.pcm
cargo +stable run --manifest-path rust/Cargo.toml --locked --release \
  -p automix-dsp --example enhancement_cost -- kemar /tmp/tono-dsp.pcm --spatial-only
```

## 7. Separación de stems

La [Fase D](automix-stems/README.md) documenta la cola offline por canción,
la comparación A/B y el banco de pruebas de Android.
