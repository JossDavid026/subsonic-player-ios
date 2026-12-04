# Whisper Tiny multilingüe Q5_1 para Mashup

Banco local en Completa, 24 de noviembre de 2026. Se midió el CLI de whisper.cpp v1.9.5, revisión `d1be6fde11ac6e0407606b4e42fe72d34add8037`, con el único modelo autorizado, `ggml-tiny-q5_1.bin`. Tamaño de 32 152 673 bytes, SHA-256 `818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7`, idéntico en el host y el emulador. El banco está fuera del repositorio de Subsonic. [CLI v1.9.5](https://github.com/ggml-org/whisper.cpp/tree/v1.9.5) · [Revisión del modelo](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin)

## Resultados

- Se completaron 17 casos en cada plataforma, 24 min 41 s de audio por plataforma. En Android el discurso inglés original y acelerado tuvo 0 % WER, la locución española 54.84 %, la voz cantada de la Marina 33.33 %, el pop español 62.06 % y el rap inglés 32.44 %. Una canción inglesa completa produjo texto vacío. Las voces simultáneas y la locución con eco generaron muchas inserciones. Silencio e instrumental devolvieron cero palabras en ambas plataformas. [Tablas completas](TABLES.md)
- Ambas plataformas reconocieron completos los conteos españoles montados y el primer conteo del audio real de Apollo 8. Del segundo conteo se recuperó `3→0`, con omisión del cuatro. El pop con números dentro de la letra no produjo una secuencia consecutiva de tres números en este ensayo. El caso español ascendente recuperó todas las palabras en Android con un error mediano de inicio de 493 ms.
- La probabilidad de token fue insuficiente como medida de exactitud textual o temporal. Entre palabras con probabilidad mínima de 0.90, 67.8 % coincidieron con la letra en Android y 51.6 % en Linux. En Android, la mediana de inicio de palabras coincidentes con tiempo válido fue de 99 ms en rap, 453 ms en pop español y 1 463 ms en uno de los cantos polifónicos. La medida de frases repetidas encontró 10 de 112 ocurrencias esperadas en Android con la tolerancia declarada y cinco ocurrencias adicionales. La recuperación y la exactitud variaron aun con las mismas entradas.
- Cinco canciones de 193 a 251 s tardaron 50.5 a 87.0 s en Android con dos hilos de CPU, RTF de 0.231 a 0.394, de 0.447 a 0.752 s de CPU por segundo de audio y hasta 254.6 MiB de RSS. El RTF mediano indica unos 62.5 s para 180 s de audio en este emulador. La mezcla de voces y el ruido del lanzamiento superaron el tiempo real. Linux procesó las canciones en 14.1 a 21.8 s, hasta 256.7 MiB, con una estimación mediana de 14.7 s para 180 s.

La evidencia favorece usar las observaciones de Tiny como apoyo. Un conteo candidato debe coincidir con una entrada musical y los tiempos de palabra necesitan un margen para revisar cortes. En la prueba de ventanas independientes de Linux, la selección automática de idioma coincidió en las cuatro entradas, incluida una ventana cantada que siguió sin texto. El experimento de dos ventanas musicales y tres hilos es de alcance exploratorio. No reproduce el recorte, la deduplicación ni los filtros de la integración de Mashup.

DTW requiere apagar Flash Attention en esta revisión. En los 18 aciertos textuales del extracto de *Baila*, la mediana del inicio fue 420 ms con marcas habituales y 253 ms con el punto DTW. El pico fue 105.7 MiB con Flash Attention, 173.8 MiB con Flash Attention apagado y 211.8 MiB con DTW. En el extracto de *Embers* las tres combinaciones devolvieron texto vacío.

## Método

- Linux x86_64 en Intel Core i7-8700, Linux 6.12.117, compilación Release estática con `GGML_NATIVE=ON` y `GGML_OPENMP=OFF`. Android 15 API 35 x86_64, emulador 37.1.11, KVM, cuatro vCPU, RAM configurada en 2 560 MiB, páginas de 4 KiB, compilación de referencia con NDK r27b y API 24. El binario móvil se configuró sin `GGML_NATIVE`, AVX ni OpenMP. El emulador estaba en modo avión, con Wi-Fi apagado y sin ruta IP durante la prueba. Las dos compilaciones se ejecutaron en CPU con dos hilos, idioma de referencia indicado, salida JSON completa y temperatura fija por `-nf`. Cada caso inició su propio proceso y cargó el modelo. El RSS de la CLI incluye el PCM completo, el modelo y su espacio de trabajo.
- El tiempo de reloj incluye carga del modelo, lectura del WAV, inferencia y escritura de JSON. Se excluyen las transferencias ADB y la conversión previa del audio. El host usa `CLOCK_MONOTONIC` y `wait4`, Android usa `toybox time -v`. CPU es la suma de usuario y sistema. RSS máximo se mide en el proceso del CLI. Las comparaciones entre plataformas describen los dos binarios y entornos utilizados. La máquina se compartió con otros trabajos y las diferencias por caso se deben leer como observaciones de esta corrida.
- WER es la distancia de edición por palabras dividida por el número de palabras de referencia. La comparación reduce mayúsculas, puntuación, acento agudo y diéresis, conserva `ñ`, normaliza los nombres de los números del 0 al 20 a dígitos y excluye etiquetas sonoras entre corchetes o paréntesis. Valores mayores a 100 % incluyen inserciones. En los casos sin texto, contamos palabras emitidas y conservamos las etiquetas del CLI en los logs. En la mezcla de voces, el objetivo puntuado es la locución inglesa. El tramo de lanzamiento incluye ruido fuerte y su texto completo quedó sin anotar, por lo que sólo se reporta el volumen de salida y se pueden inspeccionar los bucles en los logs.
- Las cinco canciones Jamendo aportan inicio y fin anotados independientemente por palabra. Para cada coincidencia textual alineada por distancia de edición se mide el intervalo formado por sus tokens con marca válida. Se registra la mediana del error de inicio y fin y el tamaño de la muestra. Las repeticiones se evalúan sobre líneas de al menos tres palabras que aparecen dos veces o más con separación de dos segundos. Se cuentan ocurrencias del texto de referencia dentro de ±750 ms y coincidencias adicionales o sin hora. La medida se limita a frases de texto conocido. El criterio musical de gancho y el planner quedan fuera del CLI. Las palabras del conteo español se colocaron en intervalos conocidos y su actividad se estimó con el 4 % del pico y un mínimo de 180 unidades PCM.
- La confianza textual de una palabra usa el mínimo de sus probabilidades de token. Los intervalos en las tablas comparan esa puntuación con coincidencia observada. Las marcas pueden ser incorrectas incluso si el texto coincide. Las tablas numéricas se generan de los JSON en [TABLES.md](TABLES.md), y [results.json](results.json) conserva también CPU por segundo de audio, factor de tiempo real, MAE, p90, cobertura dentro de 100/250/500 ms y tiempos agrupados por probabilidad textual.

## Corpus y atribuciones

- JFK, muestra distribuida con whisper.cpp, tomada del discurso inaugural de 1961. El caso rápido aplica `atempo=1.45` a esa grabación. El caso de voces simultáneas añade una lectura española desde 1.5 s. [Grabación de JFK](https://commons.wikimedia.org/wiki/File:JFK_inaugural_address.ogg) · [Transcripción de National Archives](https://www.archives.gov/milestone-documents/president-john-f-kennedys-inaugural-address)
- Seis lecturas en español de Common Voice, en orden de filas `6, 9, 12, 17, 38, 41` del espejo `ittailup/common_voice_es`, revisión `bab490522e50615d2621b1d2f3e44cc23a2a1edf`. El caso con efectos aplica un filtro de 280–2 200 Hz y ecos de 180 y 360 ms. [Corpus de Mozilla](https://aclanthology.org/2020.lrec-1.520/) · [Copia de las lecturas](https://huggingface.co/datasets/ittailup/common_voice_es)
- U.S. Navy Band, canto inglés e instrumental, audio de dominio público estadounidense. [Grabación cantada](https://commons.wikimedia.org/wiki/File:%22The_Star-Spangled_Banner%22_-_Solo_vocalist_-_U.S._Navy_Band.oga) · [Grabación instrumental](https://commons.wikimedia.org/wiki/File:Star_Spangled_Banner_instrumental.ogg)
- Apollo 8, grabación de NASA de dominio público estadounidense. El primer clip abarca 0 a 16.3 s, y el segundo abarca 22 a 46 s. El conteo esperado en el clip comprende `15→9` y `4→0`. [Grabación](https://commons.wikimedia.org/wiki/File:Apollo_8_liftoff.ogg) · [Transcripción de NASA](https://www.nasa.gov/podcasts/houston-we-have-a-podcast/apollo-8-part-1/)
- Elxavovel, hablante y grabador de Lingua Libre, licencia CC BY 4.0. Las expresiones aisladas se montaron en orden ascendente y descendente sobre 8 s, con entrada del instrumental a 4.5 s. El ensayo conserva voz humana y el montaje controlado permite medir la respuesta a una secuencia exacta. [Uno](https://commons.wikimedia.org/wiki/File:LL-Q1321_(spa)-Elxavovel-uno.wav) · [Dos](https://commons.wikimedia.org/wiki/File:LL-Q1321_(spa)-Elxavovel-dos.wav) · [Tres](https://commons.wikimedia.org/wiki/File:LL-Q1321_(spa)-Elxavovel-tres.wav) · [Cuatro](https://commons.wikimedia.org/wiki/File:LL-Q1321_(spa)-Elxavovel-cuatro.wav) · [Cinco](https://commons.wikimedia.org/wiki/File:LL-Q1321_(spa)-Elxavovel-cinco.wav) · [Licencia](https://creativecommons.org/licenses/by/4.0/)
- JamendoLyrics, revisión de los archivos entregados por Data Studio `de188c963fd4539bc769b3feb83582e5a9595e36`, con canciones completas y referencias manuales por palabra. Avercage, *Embers*, rock EN, fila EN 0. Jason Miller, *Crowdpleaser*, rap EN, fila EN 5. Alfonso Lugo, *Baila*, pop ES con números dentro de la letra, fila ES 1. Dream Tabù, *Besando Sapos*, indie polifónico ES, fila ES 2. Club Destino, *Pensando en ti*, electrónico polifónico ES, fila ES 3. Los cinco figuran con CC BY-NC-SA en los metadatos. Se usaron sólo en el banco local y se les aplicó remuestreo a 16 kHz mono. [Ficha de anotaciones](https://huggingface.co/datasets/jamendolyrics/jamendolyrics/blob/e9a8a63e7c828a0a7152c46752de5c24ae65de94/README.md) · [Metadatos, pistas y licencias](https://huggingface.co/datasets/jamendolyrics/jamendolyrics/blob/main/JamendoLyrics.csv)

## Reproducción local de las mediciones

Copiar los scripts y `audio.SHA256SUMS` a un directorio de trabajo, que en este banco fue `/tmp/subsonic-whisper-bench`. `fetch-audio.py` obtiene la selección de originales y referencias públicas en `src/` y comprueba las revisiones de los conjuntos, si esos archivos aún no están depositados. La descarga y preparación se repitieron desde un directorio limpio y los 24 WAV coincidieron con sus SHA-256. `runs/` conserva los JSON y logs crudos por plataforma y caso. Se usó FFmpeg 7.1.5 y Python 3.13. `prepare.py` y `prepare-counts.py` convierten y montan las pistas y `run.py` acepta una lista de casos y las variantes `--auto`, `--dtw`, `--fallback`, `--greedy` y `--no-flash`. La secuencia presupone el código fuente del CLI, el binario Android y los pesos verificados en las rutas indicadas.

```bash
cd /tmp/subsonic-whisper-bench
python3 fetch-audio.py # sólo si se necesita obtener las entradas públicas
cp /tmp/subsonic-whisper-source.mcO6T00E/source/samples/jfk.wav audio/jfk.wav
python3 prepare.py
python3 prepare-counts.py
cc -O2 -Wall -Wextra -o measure measure.c
cmake -S /tmp/subsonic-whisper-source.mcO6T00E/source -B linux \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF -DGGML_OPENMP=OFF -DGGML_NATIVE=ON
cmake --build linux --target whisper-cli -j 6
sha256sum -c audio.SHA256SUMS
python3 run.py linux
adb -s emulator-5570 shell 'mkdir -p /data/local/tmp/whisper-bench'
adb -s emulator-5570 push \
  /tmp/subsonic-whisper-source.mcO6T00E/x86_64/bin/whisper-cli \
  /tmp/subsonic-whisper-phase5/ggml-tiny-q5_1.bin /data/local/tmp/whisper-bench/
adb -s emulator-5570 shell 'chmod 755 /data/local/tmp/whisper-bench/whisper-cli'
python3 run.py android
python3 run.py linux --threads 3 --auto --greedy jfk speech_es baila_window embers_window
python3 run.py linux --threads 3 --greedy baila_window embers_window
python3 run.py linux --threads 3 --no-flash --greedy baila_window embers_window
python3 run.py linux --threads 3 --dtw --greedy baila_window embers_window
python3 score.py
python3 report-tables.py
```

## Alcance de las conclusiones

El canto y el rap se validaron sobre mezcla máster. Quedan pendientes las comparaciones de cada canción con su stem vocal real, la confirmación del conteo sobre entradas de música tocadas con una banda, el falso positivo de conteo en una muestra más amplia y la verificación de los eventos con los pulsos del planner. El CLI tampoco cubre la integración de la aplicación, la lectura incremental, la atención al audio durante la reproducción, el comportamiento térmico, el RSS en un teléfono ARM64 o el consumo de batería. Las medidas de Android aquí corresponden a su emulador especificado.
