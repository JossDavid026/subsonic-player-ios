# Implementación del análisis lingüístico de Mashup

El [diseño aprobado](MASHUP-WHISPER-DISENO.md) y el SPEC rigen esta entrega de Android móvil. La implementación de Radio precede a este trabajo. Rápida y Detallada son calidades de planificación. Manual, Automático y Automático Profesional siguen siendo modos de composición.

## Fase 3 · Plan

| Entrega | Archivos e interfaces |
| --- | --- |
| Evidencia y planificación | `src/features/mashup/linguistics.ts`, `types.ts`, `planner.ts` y `arrangement.ts`. Reutilizar anclas, compases, puntuación, fades y evaluación de conflictos. Aplicar evidencia a Sorpréndeme después de elegir el grupo. |
| Sesión y experiencia móvil | `MashupWorkspace.tsx`, `MashupEditor.tsx`, `session.ts`, `native.ts`, controles de configuración y lectura LRC específicos de Mashup. Usar el catálogo de audio existente, el parser de letras y el endpoint Subsonic. |
| Cola y gestión de modelo | Extender la integración móvil de `MashupModule.kt` y `MashupPreview.kt`, con gestor privado de Tiny, adaptador de `PreparationService` y arbitraje de operaciones pesadas. |
| Persistencia e inferencia | Nueva operación de notas en `rust/automix-store`, adaptador JNI de `rust/automix-android` y enlace opcional en `rust/android`. Reutilizar resolución de fuentes locales, huella del original, StemReader y decodificación. Fijar whisper.cpp v1.9.5 y su licencia MIT. El único modelo autorizado es Tiny multilingüe Q5_1, externo al binario. |
| Pruebas y entrega | Casos en `test/`, comprobación Android sin APK, medidas con audio de referencia y un informe de Fases 4–6 con estado por funcionalidad. |

Los riesgos que se verificarán primero son la identidad de las grabaciones, los falsos positivos sobre música, la precisión de las marcas, la cancelación al iniciar audio y la compatibilidad de la biblioteca móvil. La validación incluye las cuatro combinaciones de controles, LRC por línea, caché y reanudación, cortes y conflictos, y regresiones de Mashup, Radio, AutoMix, Dual Deck, stems, reproducción y biblioteca.

## Fase 4 · Arquitectura y uso

En **Reproductor → ⋮ → AutoMix → Mashup**, **Rápida** usa el presupuesto de búsqueda habitual de cada modo. **Detallada** amplía anclas, ventanas, longitudes y arreglos. Evalúa el cruce de voces en intervalos más cortos y tiene en cuenta los fundidos y la automatización. Ambas calidades pueden usar notas musicales y vocales. Las ediciones explícitas conservan los tiempos elegidos.

**Con Whisper** empieza apagado. Al encenderlo, **Bajo demanda** permite encolar una canción desde el resultado. **Automático al preparar** encola las pistas de la composición que carecen de notas vocales suficientes y espera carga, memoria disponible y silencio. La descarga del único modelo requiere confirmación en la interfaz. El gestor comprueba espacio, tamaño y SHA-256, muestra progreso, permite cancelar y publica el archivo comprobado por renombrado en almacenamiento privado. Borrar el modelo conserva las notas obtenidas.

La preparación de audio usa el catálogo de Mashup y sus descargas, archivos locales y descriptores SAF. La cola móvil reutiliza `PreparationService`. Un trabajo por canción cede al render, al análisis musical necesario para la composición y a las demás preparaciones que pueden ejecutarse. El inicio de la reproducción y de la previsualización activa la cancelación. Las ventanas confirmadas quedan disponibles para reanudar. Los perfiles ligeros de Radio tienen su propio lector. Si hace falta obtener audio o LRC del servidor Subsonic configurado, esa parte depende de la conexión. El reconocimiento y el análisis de texto se ejecutan localmente.

**whisper.cpp v1.9.5** se eligió por el puente C estable, su compilación con NDK, licencia MIT y reconocimiento multilingüe con tiempos por token. El código CPU se enlaza estáticamente en la biblioteca móvil existente en ARM64 y x86_64. El build usa CMake, Rust y el NDK del proyecto. Las variantes móviles de 32 bits pueden usar LRC. La selección de funciones de TV excluye Mashup y Whisper. El modelo Tiny multilingüe Q5_1 ocupa 32 152 673 bytes (30,7 MiB). Los pesos se distribuyen por separado de la aplicación. [Fuente fijada del motor](https://github.com/ggml-org/whisper.cpp/tree/d1be6fde11ac6e0407606b4e42fe72d34add8037) · [Modelo autorizado](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin)

El lector toma un vocal SCNet validado cuando existe, o el original con el decodificador del proyecto. Convierte a mono de 16 kHz y pasa ventanas centrales de 20 s con hasta 3 s de contexto a cada lado. El adaptador conserva un idioma detectado y proyecta los tokens válidos a palabras. Mantiene los tiempos de segmento cuando sólo hay evidencia de segmento. El cálculo de tiempo experimental y la confianza textual se guardan por separado.

`automix.sqlite3` incorpora `voice_jobs`, `voice_windows`, `voice_lrc` y `voice_events`. La huella SHA-256, la longitud y el ámbito separan originales y bibliotecas. Las observaciones tienen revisión, fecha, modelo, motor y lector. Cada ventana guarda cobertura, idioma y observaciones en una transacción. El detector tiene una revisión independiente. Los eventos derivados se guardan por fuente, digest de evidencia, revisión y calidad al consumir las notas. La instantánea también lleva la identidad del perfil musical. La decisión del planner se recalcula con el perfil vigente y memoriza eventos por pista durante la búsqueda. Las revisiones antiguas pueden coexistir con las actuales.

Mashup prioriza el LRC asociado a la grabación y reutiliza tiempos fiables de la transcripción guardada cuando falta el LRC. Apagar **Con Whisper** detiene el reconocimiento nuevo. Las marcas ya guardadas siguen disponibles para cortar. Se usa LRC vecino para rutas locales, selección explícita para documentos SAF y el endpoint existente del servidor configurado. Se comprueban duración y metadatos cuando están presentes y se registra procedencia y revisión en SQLite. Las líneas sólo conservan su propio inicio. Si faltan palabras o el LRC es insuficiente, el análisis bajo demanda sigue disponible. Tras preparar voz, **Actualizar puntos de voz** conserva las capas. **Replanificar estas canciones** conserva la base y el grupo de la propuesta seleccionada. Los proyectos guardados conservan las observaciones usadas y admiten los documentos anteriores.

### Detección y planner

| Evidencia | Criterio y uso |
| --- | --- |
| Conteos | Secuencias ascendentes o descendentes en español e inglés, números escritos o dígitos y remates. Se consideran el aislamiento, pulsos y estructura antes de sugerir un punto. Puede elegirse un compás anterior que incluya la anacrusa. |
| Posibles ganchos | Frases informativas repetidas en lugares distintos, con fase de compás, sección y actividad vocal o energía compatibles. Detallada permite una sustitución textual acotada al comparar frases. |
| Frases, cortes y cruces | Los límites con evidencia apoyan la entrada o salida. Los intervalos fiables añaden una penalización por corte interior de palabra. El editor muestra el aviso y ofrece un pulso cercano cuando está disponible. Las ventanas con cobertura pueden corroborar turnos entre pistas, sin identificar cantantes. |
| Confianza | El texto usa probabilidades de los tokens. El tiempo estima la validez del intervalo con las señales que expone el motor. El evento usa además contexto musical. Los tres valores se conservan en el editor y se aplican umbrales por tipo de evidencia. |
| Seguridad musical | El mismo planner sigue comparando tempo, rejilla, armonía, actividad vocal, energía, densidad y capacidad de capas. Cuando la evidencia vocal es insuficiente, queda el criterio musical. Sorpréndeme fija el grupo con la selección musical existente y sólo entonces consulta sus notas vocales. |

El editor dibuja marcadores en cada capa audible con voz. En **Ver puntos y palabras** se puede seleccionar una sugerencia, revisar su evidencia, aplicar entrada o salida, ignorarla, usar una sección musical o escribir los tiempos directamente. La escucha usa el recorrido existente de render y previsualización.

### Archivos creados y modificados

| Área | Archivos |
| --- | --- |
| Dominio y sesión | Nuevos `linguistics.ts` y `languageSources.ts`. Cambios en `types.ts`, `planner.ts`, `arrangement.ts`, `native.ts`, `catalog.ts` y `session.ts`, bajo `src/features/mashup/`. |
| Controles | Nuevo `MashupLanguageControls.tsx`. Cambios en `MashupWorkspace.tsx` y `MashupEditor.tsx`. |
| Android móvil | Nuevos `WhisperModel.kt` y `WhisperPreparation.kt`. Cambios en `MashupModule.kt` y `MashupPreview.kt`. La cola compartida incorpora un despacho opcional en `PreparationService.kt` y una señal de pausa en `StemAudio.kt`. |
| Rust y C++ | Nuevos `build.rs`, `voice_evidence.rs`, `whisper.rs`, `whisper_jni.rs`, `whisper/inference.rs` y `whisper/` en `automix-android`. Nuevo `automix-store/src/voice.rs`. Cambios en los módulos de entrada de ambos crates, `automix-android/Cargo.toml`, `Cargo.lock`, `android/automix.gradle` y `android/build-jni.sh` dentro de `rust/`. `automix-stems/src/{lib,mix,storage}.rs` exponen un lector vocal del material ya separado. `tsconfig.json` excluye el directorio generado de Cargo, donde CMake emite archivos de dependencias con extensión `.ts`. |
| Pruebas y guías | Nuevos `test/mashup-linguistics.test.cjs`, `test/mashup-lrc.test.cjs`, `test/mashup-whisper-audio/` y `test/android-mashup/whisper/`. Ampliación de `test/mashup-session.test.cjs`, `test/android-mashup/run.sh` y `test/android-mashup/MashupBridgeCheck.java`. Esta guía y el recorrido de `MASHUP.md`. |

## Fase 5 · Validación

### Reconocimiento con audio real

El banco ejecutó 17 casos con 24 min 41 s de audio por plataforma. El CLI usó dos hilos e idioma de referencia. Android 15 x86_64 estaba en modo avión, sin Wi-Fi y sin ruta IP durante inferencia. Las medidas del adaptador de producción se hicieron por separado con detección de idioma y ventanas. [Método, hashes y fuentes](../test/mashup-whisper-audio/INFORME.md) · [Tablas completas](../test/mashup-whisper-audio/TABLES.md)

| Muestra | Resultado en Android 15 x86_64 |
| --- | --- |
| Locución inglesa y versión acelerada a 1,45× | 0 % WER en ambas. |
| Locución española agrupada | 54,84 % WER. |
| Conteos | Ambos montajes de voz humana en español recuperaron la secuencia completa. El conteo natural inglés de Apollo 8 recuperó 15→9 y 3→0, con un número omitido en el segundo tramo. El canto de control con números, el silencio y el instrumental no produjeron secuencias consecutivas. |
| Canto y rap | 33,33 % WER en el canto de U.S. Navy, 62,06 % en el pop en español, 32,44 % en el rap y hasta 83,33 % en canto español polifónico. El caso de rock inglés *Embers* produjo texto vacío. |
| Voces, efectos y silencios | La mezcla de habla inglesa y española y la muestra española con filtro y eco causaron numerosas inserciones. El silencio y el instrumental dieron cero palabras. El ruido de lanzamiento produjo 154 palabras sin referencia léxica para puntuarlas. |
| Alineación por palabra | Entre aciertos textuales con tiempos, la mediana de error de inicio fue 99 ms en rap, 453 ms en pop español y 1,463 s en uno de los cantos polifónicos. El conteo ascendente ES tuvo 493 ms de mediana y el descendente 112 ms. Una confianza textual de token de al menos 0,90 coincidió con la referencia en 350 de 516 palabras emitidas (67,8 %). |
| Repeticiones | En el rap se recuperaron 8 de 40 ocurrencias de frases repetidas dentro de ±750 ms. En pop español y rock inglés se recuperaron 0 de 12 y 0 de 14. La búsqueda de ganchos usa además notas musicales y se probó con controles de frase única, palabras comunes y contexto desfavorable. |

Se comparó un extracto de 28 s de *Baila* (45–73 s) contra su vocal separado con SCNet int8 y ONNX Runtime 1.23.2 en Android 15. SCNet produjo los tres bloques en 18,94 s. El lector vocal de producción exportó esos bloques para puntuar ambos PCM con el mismo CLI en Linux. WER pasó de 58,33 % en el original a 66,67 % en el vocal, sobre 12 palabras de referencia. Los inicios de las palabras exactas pasaron de 327 ms de mediana en el original (5 aciertos) a 187 ms en el vocal (4 aciertos). Es una comparación de un extracto. [Medidas agregadas](../test/mashup-whisper-audio/scnet-comparison.json)

La comprobación exploratoria de DTW en Linux redujo el error mediano de inicio del fragmento de *Baila* de 420 ms a 253 ms con 18 aciertos. El pico del CLI creció de 105,7 MiB con Flash Attention a 211,8 MiB con DTW. El fragmento de *Embers* siguió vacío. Se mantuvo la alineación experimental por token en producción por el coste y el alcance limitado de la mejora.

### Tiempo, memoria y CPU

| Entorno | Tiempo y memoria |
| --- | --- |
| Android 15 x86_64, CLI, dos hilos | Cinco canciones de 193 a 251 s, 50,5 a 87,0 s por canción, RTF 0,231 a 0,394, 0,447 a 0,752 segundos de CPU por segundo de audio y RSS pico de hasta 254,6 MiB. La mediana del RTF da una estimación de 62,5 s para 180 s. |
| Linux x86_64, CLI, dos hilos | Las mismas canciones tardaron 14,1 a 21,8 s, RTF 0,058 a 0,113, 0,113 a 0,215 segundos CPU por segundo de audio y pico de hasta 256,6 MiB. |
| Android 15 x86_64, JNI de producción | 36 s de voz humana española sobre un vocal FLAC de prueba. 54 palabras, cuatro segmentos, 10,865 s para cancelar, reanudar y comprobar el resultado, con RSS pico de 233 MiB en `app_process`. El pico incluye el banco y el runtime. |

La estimación por canción corresponde al emulador y al corpus. Batería, temperatura, rendimiento sostenido e inferencia en un teléfono ARM64 quedan sin medir.

### Pruebas funcionales de la entrega

| Prueba | Resultado |
| --- | --- |
| Configuración | Cuatro combinaciones con el mismo grupo y base. En Android la calidad persistió al cambiar Whisper, Con Whisper apagado rechazó descargas y altas de trabajos, Bajo demanda rechazó altas automáticas, el modo automático exigió carga y la cola deduplicó por grabación. El cambio de biblioteca bloqueó el ámbito anterior. |
| Caché y preparación | Android probó cancelación durante inferencia, recuperación de una ventana confirmada, reutilización, rechazo de SHA incorrecto y del audio reemplazado por bytes del mismo tamaño, aislamiento de LRC Unicode, caducidad por evidencia nueva y versión de detector. Una previsualización activada durante inferencia devolvió la tarea a espera. También se probaron persistencia de ajustes y eliminación del modelo en Android. |
| Semántica y planner | Conteos en ambos idiomas, ganchos apoyados por contexto, ausencia de ganchos en controles, confianza por separado, cortes por palabra, LRC por línea, evidencias parciales, detección de llamada y respuesta, alternativa musical y selección de Sorpréndeme preservada. |
| Regresiones JS y Rust | 341 pruebas Node aprobadas. 48 pruebas Rust aprobadas y una prueba SCNet optativa excluida de esa suite. Las suites abarcaron Mashup, Radio, AutoMix, Dual Deck, stems, reproducción y biblioteca. TypeScript pasó y Metro exportó el bundle Hermes. |
| Regresión de audio | Banco de Mashup con tres perfiles, cuatro clips y WAV estéreo de 48 s. Pico de −10,5 dBTP y cero muestras saturadas. En Android, el puente React Native abrió LRC con Whisper apagado y pasó la prueba de notas, render con stems, previsualización y biblioteca de proyectos. Radio conservó la rejilla Quick al completar Deep, descartó bytes modificados y produjo recomendaciones a partir de los perfiles medidos. |
| Compatibilidad | Compilaron Kotlin móvil, el objetivo de Gradle `:app:compileAutoMix` móvil x86_64 y las cuatro ABI nativas móviles. ARM64 y x86_64 tienen segmentos ELF de 16 KiB. La matriz comprobó por estructura la exclusión de Mashup y Whisper en TV. No se ejecutó la build de TV. |

El banco Android usa D8 y `app_process`. Los comandos están en [test/android-mashup/whisper](../test/android-mashup/whisper/). La prueba de cola usó en su directorio temporal una copia del único modelo previamente verificado. El banco de regresión de React Native cargó dependencias de un APK existente en el emulador desechable. La descarga HTTPS en la app y su cancelación aún requieren prueba integrada en el dispositivo. El checkout conservó sus cambios preexistentes. El HEAD permaneció en `69a6060` y los APK existentes conservaron sus fechas.

## Fase 6 · Estado por funcionalidad

| Funcionalidad | Estado |
| --- | --- |
| Rápida y Detallada independientes de Manual, Automático y Automático Profesional | Implementada. Cuatro combinaciones comprobadas en sesión y persistencia nativa comprobada. |
| Con Whisper, Bajo demanda, Automático al preparar y administración de Tiny | Implementada. Pendiente prueba visual de la pantalla y de una descarga desde la app en un teléfono. |
| Inferencia local, elección de lector, reuso de ventanas y caché por huella | Implementada. Verificada en Android x86_64 sin red. ARM64 compilado. |
| LRC local, selección SAF y servidor configurado | Implementada. Pruebas de parser, procedencia, grabación y SQLite. Pendiente recorrido con un proveedor SAF real y un servidor real conectado. |
| Marcas de palabra y confianza | Parcialmente implementada en alcance acústico. Hay marcas cuando el token lo permite y evidencia de segmento como respaldo. Las medidas varían por grabación y los intervalos son estimados. |
| Conteos, ganchos, frases y llamada y respuesta | Implementada como heurísticas con evidencia textual y musical. La recuperación de ganchos cantados es baja con Tiny en el banco. Falta validar más arreglos con canto real y compases anotados. |
| Planner y Sorpréndeme | Implementada. La selección original se conserva y las sugerencias se incorporan a la búsqueda del arreglo. |
| Editor multicanal | Implementada. Compilación y pruebas de dominio completas. Pendiente recorrido visual de marcadores, selección y controles nuevos en un móvil con la versión integrada. |
| Recursos y reproducción | Implementada con verificación de arbitraje, pausa y recuperación en Android 15 x86_64. Consumo de batería y comportamiento en teléfonos físicos pendientes. |
| Validación física y publicación | Pendiente. La fase termina con fuentes, notas y pruebas. |
