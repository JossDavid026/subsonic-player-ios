# Radio de Subsonic Player para Android

Con una canción abierta, entra en **Reproductor → ⋮ → Radio** y pulsa **Iniciar Radio**. Puedes escuchar la propuesta principal, elegir otra para el siguiente turno o descartar una propuesta antes de que suene. «Saltar canción» actúa sobre la pista actual. «Me gusta en Radio» guarda una preferencia en el dispositivo. La configuración permite combinar varias playlists con **Solo descargadas**. [Pantalla en Android 15](./radio/recomendacion-android.png)

Al detener Radio vuelves a la canción, la posición, el modo de repetición, el shuffle y el estado de reproducción que tenías al iniciarla. Si editas la cola, eliges otra canción desde la biblioteca o cambias el modo de reproducción, el reproductor sale primero de Radio y aplica tu acción sobre la cola manual recuperada. Pausar, reanudar, avanzar y elegir una alternativa desde la estación mantienen la sesión. [Cola recuperada](./radio/cola-restaurada.png)

## Informe por fase

| Fase | Estado y resultado comprobado |
| --- | --- |
| 0 · Auditoría | Entregada antes de modificar código. Inventario, interfaces, almacenamiento existente y riesgos en el [informe de auditoría](./RADIO-AUDITORIA.md). |
| 1 · Núcleo | Implementado. Perfiles parciales y completos sobre SQLite de AutoMix, proyección de Mashup, compatibilidad explicable y distancia simétrica. Pruebas con pares controlados y un banco de tres WAV con perfiles y huellas reales. |
| 2 · Radio funcional | Implementada en móvil. Inicio desde ⋮, principal y hasta dos alternativas, avance natural y recuperación de cola. El recorrido en Android devolvió Pulso al segundo 19, en pausa, con sus dos pistas en orden. |
| 3 · Contexto y preferencias | Implementados. Horario local al minuto, prioridad manual, palabras de playlists, afinidad, rechazos, historial privado y sesión recuperable. Un salto en pausa seguido de «Me gusta» guardó el gusto en la pista recién seleccionada. |
| 4 · Diversidad | Implementada. Las cuatro personalidades cambian prioridades medibles. La novedad compite entre candidatas compatibles, se penalizan repeticiones de artista/álbum y se evalúa una segunda transición acotada. |
| 5 · Anticipación | Implementada. Selección en segundo plano, invalidación de cálculos anteriores, alternativas, objetivos energéticos y contextos editables. En Android se comprobó el reconocimiento de «DIA LLUVIOSO» y la identificación de «sideral» como palabra desconocida en la misma entrada. |
| 6 · Mapa musical | Preparado arquitectónicamente y diferido. La interfaz de distancia simétrica está probada. La visualización, proyección y navegación por vecindades quedan pendientes. |
| 7 · Validación | Resultados y límites en la sección de pruebas. El recorrido de interfaz, el puente nativo recién compilado y el banco de audio se verificaron por separado. |

## Componentes y contratos

- **Catálogo.** `MashupCatalog` es la puerta tanto de Radio como de Sorpréndeme. Reúne la biblioteca escaneada, listas locales, metadatos del servidor y snapshots descargados. Radio construye un índice temporal de membresías por ID. En el alcance de playlists sólo entran las pistas de la unión seleccionada. «Solo descargadas» exige además la copia del dispositivo. Una URI local se fija al encolar para impedir que la desaparición del archivo provoque un salto a streaming. En modo SAF la identidad de Radio usa la URI, ya que el ID secuencial del escáner puede reasignarse.
- **Perfiles.** `RadioProfiles.get` consulta `MashupNative.cachedProfile`. El ejecutor Kotlin llama al lector JNI de Mashup y a la misma SQLite de AutoMix, que comprueba SHA-256 y versión del analizador. Se proyecta con `toMashupTrack`. Una pista nueva puede participar con metadatos. Después de entregar una recomendación se puede preparar la semilla y una candidata mediante `inspect`. Un Quick válido conserva su rejilla y completa Deep. Un perfil completo se reutiliza. El enriquecimiento tiene cancelación y espera de reintento. En modo offline y solo descargas usa bytes locales.
- **Selección compartida.** `src/features/discovery/selection.ts` contiene la identidad, firma de combinaciones, filtrado de procedencias e importancia de apariciones recientes usados por el planner de Sorpréndeme y Radio. Se comparten también `tempoMatch`, `camelotAffinity`, perfiles y lectura del historial de Mashup por biblioteca. La salida del planner de Mashup es un arreglo de capas. La salida específica de Radio es una continuación de canciones completas.
- **Coordinación.** `useRadio` prepara catálogo y perfiles, liga cada tarea a una sesión y revisión, comprueba elegibilidad y envía sólo la principal a RNTP. Recalcula tras cambios de pista, alcance, preferencias, horario, disponibilidad o playlist observada. La aplicación descarta resultados tardíos. El transporte y el cálculo estadístico tienen ciclos de vida independientes de la pantalla.
- **Reproducción.** `RadioPlayback` captura el estado manual, deja sonar la semilla y añade la siguiente pista al RNTP existente. Smart Crossfade, AutoMix y Dual Deck consumen esa cola con la configuración del reproductor. El respaldo manual se escribe una vez en un documento local para admitir colas grandes. Los cambios de pista y posición usan un registro compacto. Un fallo al restaurar conserva el respaldo para reintentar. Un cambio de cuenta o fuente impide aplicar un respaldo de otra biblioteca.

## Matemática y datos desconocidos

Para ordenar dos canciones se distinguen la compatibilidad de una transición y la distancia descriptiva entre sus perfiles. Los componentes de similitud están en el intervalo de 0 a 1. Los pesos musicales iniciales dan prioridad al tempo y la armonía, seguidos de la energía.

| Dimensión | Peso inicial | Medición |
| --- | ---: | --- |
| Tempo | 0.28 | Se elige el factor 1, ½ o 2 que mejor acerca el cociente de tempos a 1. Con margen configurable M, la similitud es max(0, 1 − ΔBPM/(2M)). La transición exige ΔBPM ≤ M cuando ambos tempos son fiables. M inicial es 18 BPM. La explicación también expresa Δ como porcentaje del tempo de la semilla. |
| Tonalidad | 0.25 | Misma casilla Camelot 1.00, relativa o una casilla adyacente del mismo modo 0.83, dos casillas del mismo modo 0.45, resto 0.10. Se envuelve la rueda entre 12 y 1. |
| Energía | 0.22 | Similitud 1 − diferencia absoluta de actividad. Para una transición se comparan hasta cuatro compases de salida y cuatro de entrada. El contexto y el mapa usan también la media del perfil. Las curvas están normalizadas dentro de cada grabación. |
| Voz | 0.12 | Diferencia absoluta entre las medias de actividad vocal, estimadas en los perfiles. El usuario puede favorecer música instrumental. |
| Estructura | 0.13 | Métrica del compás y proporción de las medianas de duración de frase, cuando hay intervalos suficientes. Métricas distintas dan una similitud de 0.20. |

Para la transición, tempo y tonalidad entran a partir de confianza de análisis 0.55 y su peso se multiplica por la menor confianza del par. Los factores para energía, voz y estructura son 0.42, 0.40 y 0.52. Si hay coincidencia positiva de álbum, artista o género, el respaldo de metadatos tiene peso 0.26 y similitud 0.88, 0.82 o 0.73, respectivamente. Se divide la suma ponderada por la suma de pesos **presentes**. Un dato ausente conserva el valor `null`. Los umbrales de selección con evidencia suficiente son 0.62, 0.54 y 0.46 para más parecido, equilibrado y más variado.

Con pocos datos puede hacerse una propuesta provisional apoyada en alcance, contexto, historial o audio parcial. Se evalúan las incompatibilidades conocidas y las restricciones estrictas activas. Las candidatas provisionales se ordenan detrás de las que tienen respaldo suficiente. Cada resultado conserva medidas, pesos efectivos antes de normalizar, datos faltantes, confianza en la evidencia y motivos visibles. Esa confianza describe la cobertura del análisis.

## Contexto, preferencias y descubrimiento

Mañana comienza a las 06:00, tarde a las 12:00 y noche a las 19:00 según la zona local del teléfono. Cada franja termina cuando empieza la siguiente, incluso al cruzar medianoche. Se pueden editar horas, objetivo, curva y rango de tempo. La selección manual de momento prevalece durante la sesión. Hay contextos predefinidos editables de carretera nocturna, entrenamiento, concentración, lectura y domingo tranquilo. Se pueden crear otros con energía, voz, géneros, moods, rangos de tempo, claves Camelot, diversidad y descubrimiento.

El diccionario compara palabras y frases completas tras normalizar acentos, espacios y mayúsculas. Una frase puede activar varios objetivos y el usuario puede editarla o eliminarla. La pertenencia a varias playlists se trata como conjunto. El bono semántico se aplica como máximo una vez con el contexto activo. Los objetivos se combinan con evidencia acústica cuando existe. La curva energética interpola tres puntos durante doce transiciones y conserva su último objetivo después. El horizonte considera la energía objetivo de la transición posterior.

Los pesos iniciales de compatibilidad, contexto y preferencia son 0.55, 0.30 y 0.15. Se normalizan los componentes disponibles. Conservadora da más peso a compatibilidad y suavidad. Exploradora amplía el conjunto y el peso de novedad. Nostálgica considera distancia temporal desde la última escucha, señales de recuerdos y energía moderada. Dinámica aumenta la influencia de la trayectoria energética. La exploración usa una variación determinista por sesión, posición y grabación. Hasta 12 candidatas iniciales se comparan con hasta 30 posibles continuaciones. La continuidad aporta hasta 0.07 al resultado de la primera pista.

Radio distingue reproducción efectiva, finalización, escucha parcial, salto, repetición voluntaria, gusto y propuesta descartada. La reproducción completa aporta historial. Sólo gustos y repeticiones aportan refuerzo directo. Se consultan las estadísticas anuales locales del ámbito y los favoritos ya disponibles. La influencia positiva decae con semivida configurable, inicialmente 30 días. La negativa usa como máximo tres días. Para extender un rechazo a canciones similares se exigen dos referencias distintas con evidencia fuerte. El identificador, la huella disponible y el ISRC ayudan a deduplicar grabaciones.

La estación prefiere pistas nuevas en la sesión. Al agotar las compatibles amplía la búsqueda antes de considerar la repetición más antigua. Informa cuando debe repetir y sigue excluyendo la pista actual y los descartes. Con una sola pista no hay continuación válida. La preferencia de artista o álbum es una penalización configurable. La propuesta de horizonte es provisional y no se agrega a la cola.

## Persistencia y privacidad

El ámbito de Radio deriva de cuenta, modo y biblioteca local o servidor/usuario de Navidrome. Ajustes, historial y sesión se guardan por separado en el dispositivo. El corazón del reproductor durante la estación permite poner o quitar el gusto local. El registro privado conserva hasta 512 eventos del último año. La memoria de sesión guarda hasta 512 pistas recientes, 48 decisiones resumidas y la última evaluación de principal y alternativas con pesos, contexto y configuración. Una sesión guardada caduca tras 24 horas de inactividad al reabrir. «Borrar historial» cierra Radio y borra sus señales y sesión de esa biblioteca. Los ajustes se conservan. El historial previo de Sorpréndeme tiene sus propias reglas de retención.

El análisis y el ranking se ejecutan en el dispositivo. Radio no publica favoritos ni actualiza el historial de escucha de Navidrome. En el reproductor se protege también la semilla contra scrobble y registro sincronizable. Conexiones evita publicar metadatos de la estación y se suprimen las publicaciones de cola de Jam y la consulta automática de letras por red para pistas privadas. En modo servidor, las consultas de biblioteca y la obtención de archivos usan las conexiones ya configuradas. Un servidor que sirve un archivo puede observar esa solicitud. La prueba de interfaz se hizo con Wi-Fi y datos móviles apagados.

## Fase 6 diferida

La futura vista podrá obtener los perfiles mediante `RadioProfiles.get`, proyectarlos con `radioFacts` y pasar los pares a `radioMusicalDistance(a,b,settings)`. La función devuelve una distancia simétrica en [0,1] o `null` si no hay dimensiones con peso comparables. Para tempo usa la orientación canónica del par, para energía usa la media de cada perfil. La distancia se renormaliza por las dimensiones disponibles. Al implementar el mapa convendrá indexar por SHA-256, versión de análisis y versión de los pesos. Un cambio de contenido invalidaría las vecindades afectadas. Una proyección 2D/3D podrá distorsionar distancias y deberá presentarse como aproximación. La proyección, el índice de vecinos y las interacciones visuales quedan para esa fase.


## Pruebas y mediciones de la fase 7

| Comprobación | Resultado observado |
| --- | --- |
| Suite JavaScript del repositorio | 281 pruebas de referencia antes de implementar. La suite final pasó 329/329, incluidas 46 específicas de Radio. Cubre servicios y stores de reproducción, caché, descargas, biblioteca, playlists, escucha, alarmas, widgets, Mashup y rutas existentes de TV. |
| Contratos y empaquetado de JS | TypeScript pasó con `--noEmit`. Expo exportó el bundle Android con Hermes, 1,896 módulos. Gradle compiló Kotlin de la variante móvil existente con `:app:compileDebugKotlin`. |
| Rust | 47 pruebas aprobadas en el workspace de audio, entre ellas distancia/planificación de AutoMix, reproducción Dual Deck, códec, caché y separación. La prueba optativa de SCNet en Linux se omite por su requisito de ONNX Runtime con XNNPACK. |
| Compatibilidad acústica | El banco de Radio comprobó el SHA-256 de tres WAV de Mashup y consumió sus perfiles de Beat This!. Desde Pulso, 120 BPM y 12B, la primera fue Síncopa, 115.38 BPM y 2B, con Δ de 3.8% y Δ de energía de salida/entrada de 0.02. La otra candidata fue Melodía, 125 BPM y 5B. Los deltas se verificaron contra las mediciones de los archivos. |
| Android 15, interfaz y cola | En un emulador x86_64 aislado, sin Wi-Fi ni datos, se abrió Radio desde ⋮, se limitó a una playlist descargada, se eligió una alternativa, se observó el avance natural Melodía → Reencuentro → Síncopa y se recuperó la cola anterior en pausa al milisegundo 19,000. También se puso y quitó «Me gusta» de Pulso desde el corazón del reproductor, comprobando ambos estados en el historial local. Al seleccionar la fila manual Síncopa durante Radio, la estación se cerró y Android pasó a reproducir esa canción. Con la app en segundo plano y la pantalla apagada, RNTP continuó Síncopa → Pulso → Melodía y Radio preparó Umbral. Android seguía en estado Asleep al comprobar la segunda transición. El huésped era el APK de desarrollo preexistente, con JS servido por Metro. Este recorrido usó perfiles parciales de metadatos. |
| Android 15, puente móvil nuevo | Kotlin → JNI → SQLite mediante `app_process`. Dos lecturas de Quick coincidieron, completar Deep conservó la rejilla y produjo energía, cambiar un byte sin cambiar la longitud invalidó el resultado y se rechazó el archivo eliminado. El ensayo inicial tardó 7 ms en consultar el WAV local de 1.5 MiB. Al repetir en el segundo emulador se midieron 12 ms. Los dos procesos Java/JNI completos alcanzaron 208 y 161 MiB residentes, respectivamente. |
| Regresión nativa de reproducción | La instrumentación del reproductor ya instalado completó reproducción normal, cola y sesión, transferencia a Dual Deck, pausa, reanudación, búsqueda, promoción tras crossfade, rollback, precarga fallida y sustitución atómica. Confirmó sincronización de tempo. |
| Separación SCNet | En el segundo emulador, el binario existente del proyecto con el modelo int8 y ONNX Runtime 1.23.2 realizó una inferencia nueva sobre el WAV de 8 s. Entregó 1/1 bloques en 9.179 s. El máximo residente de ese proceso de separación fue 1,459,276 KiB. La instrumentación de la aplicación preparó cinco bloques en 33.766 s, reutilizó la caché de la copia, esperó a liberar la reproducción y comprobó el A/B y la conservación del original. La comparación duró 14.066 s. La corrida aprobada se hizo tras inicializar la caché de la aplicación antes de colocar el WAV de prueba. Radio prescinde de la inferencia de stems para ordenar canciones. |
| Transporte, interrupciones y privacidad | Las pruebas de integración verifican pausa, repetición, inicio frío y cola nativa viva, alternativa persistida, intervención manual, cambios de cuenta, alcance o playlist, y descarte de resultados tardíos. Se recuperaron 1,600 pistas de una instantánea mayor de 2 MB. Un archivo descargado eliminado no dio lugar a un intento de streaming. Las pruebas interceptan scrobble, grabación de escucha, letras y latidos de Conexiones. |
| Worker Android | Con 24, 48, 128 y 500 perfiles, incluidos acentos y emoji, las cuatro selecciones coincidieron con el evaluador síncrono. Se midieron 43.30, 45.85, 126.27 y 546.73 ms respectivamente en el emulador. En la pantalla real con tres candidatas, 37 ms de ranking y 215 ms hasta preparar la recomendación. En el recorrido final del corazón, el último cálculo de cuatro candidatas tardó 7 ms en ordenar y 194 ms de principio a fin. |
| Modo cooperativo | Si el worker está ocupado o indisponible se calcula por tramos con el mismo criterio. Una pasada fría de cuatro candidatas registró 442 ms en total, 60 ms de ranking y un tramo máximo de 21.13 ms. Otra, con tres candidatas, registró 317 ms, 8 ms y 1.62 ms respectivamente. |

En el banco de Node 20.19.2 se rotaron ventanas de 32 perfiles de 80 compases sobre un índice de 10,000 IDs. Tras diez calentamientos, las 70 ventanas dieron principal y dos alternativas. En 2,240 evaluaciones, la mediana del ranking fue 1.898 ms, el percentil 95 fue 5.905 ms y el máximo 7.022 ms. El mayor lote serializado ocupó 201 KiB y el proceso completo de Node alcanzó 149 MiB residentes. La medición excluye red, lectura de bytes y creación de perfiles. El consumo incremental de batería y RAM de Radio en un teléfono físico sigue sin medirse.

El catálogo usa ventanas de 20, 32 o 48 candidatas según los ajustes y el buscador amplía el recorrido si falta música nueva compatible. En bibliotecas remotas se parte de una muestra de hasta 96 canciones del servidor más las descargas. Al agotarse, la enumeración completa pagina por álbum. La consulta de pertenencia semántica también puede necesitar una petición por playlist en el servidor. Un conjunto muy restrictivo, archivos SAF grandes o almacenamiento lento pueden aumentar el tiempo hasta la primera recomendación. La caché de proyecciones completas en RAM tiene un máximo de 96. La copia de argumentos al worker y la validación SHA-256 tienen un coste incluso cuando el perfil ya existe.

### Cómo repetir las comprobaciones

Desde la raíz del proyecto, con las dependencias existentes y el SDK Android configurado:

```sh
node --test --test-concurrency=3 test/*.test.cjs
./node_modules/.bin/tsc --noEmit
cargo +stable test --offline --manifest-path rust/Cargo.toml --workspace
node test/radio-benchmark.cjs
node test/radio-audio.cjs rust/target/mashup-validation/e2e
(cd android && ./gradlew --offline :app:compileDebugKotlin)
CI=1 EXPO_OFFLINE=1 ./node_modules/.bin/expo export --platform android --output-dir /tmp/subsonic-radio-js
```

El ensayo acústico requiere los tres WAV y sus JSON. Se pueden regenerar con el [banco de audio de Mashup](../test/mashup-audio/README.md). Para el puente, usar un emulador dedicado con la aplicación ya instalada y una biblioteca JNI x86_64 del proyecto:

```sh
ANDROID_SERIAL=emulator-5582 bash test/android-mashup/run.sh --radio \
  rust/target/mashup-validation/mobile/x86_64/libautomix_android.so \
  rust/target/mashup-validation/pending-fixture
```

### Archivos de esta intervención

| Tipo | Archivos |
| --- | --- |
| Nuevos · dominio compartido y Radio | `src/features/discovery/selection.ts`. Dentro de `src/features/radio/`: `identity.ts`, `catalog.ts`, `profiles.ts`, `compatibility.ts`, `engine.ts`, `context.ts`, `settings.ts`, `memory.ts`, `runtime.ts`, `playback.ts`, `RadioControls.tsx`, `RadioScreen.tsx` y `RadioPreferences.tsx`. |
| Nuevos · verificación | `test/radio-context.test.cjs`, `test/radio-engine.test.cjs`, `test/radio-engine-worker.test.cjs`, `test/radio-playback.test.cjs`, `test/radio-profiles.test.cjs`, `test/radio-session.test.cjs`, `test/radio-audio.cjs`, `test/radio-benchmark.cjs` y `test/android-mashup/RadioProfileCheck.java`. |
| Adaptados · catálogo y análisis | `src/api/subsonic.ts`, `src/api/subsonicClient.ts`, `src/features/mashup/catalog.ts`, `music.ts`, `native.ts`, `planner.ts` y `types.ts` del mismo directorio, y `android/app/src/mobile/java/com/subsonic/player/mashup/MashupModule.kt`. |
| Adaptados · integración | `App.tsx`, `src/components/FullPlayer.tsx`, `src/store/playerStore.ts`, `src/store/alarmStore.ts`, `src/store/lyricsStore.ts`, `src/services/PlaybackService.ts`, `src/services/ListeningRecorder.ts`, `src/services/DeviceAgent.ts` y `src/screens/JamScreen.tsx`. |
| Adaptados · pruebas | `test/mashup-catalog.test.cjs`, `test/android-mashup/MashupBridgeCheck.java` y `test/android-mashup/run.sh`. |
| Documentación | Auditoría de fase 0, este informe, entrada en `docs/README.md` y capturas en `docs/radio/`. |

## Límites y pendientes

- **Implementado y verificado** en los recorridos anteriores. El ranking de producción usa un runtime dedicado de Reanimated en Android móvil. El respaldo cooperativo tiene comprobaciones de cancelación entre tramos. La tabla de normalización Unicode se prepara en el runtime habitual de React Native porque Hermes puede necesitar JNI para normalizar texto.
- **Validación parcial en hardware**. Se verificaron audio, puente, ranking, interfaz y cola en los bancos y emuladores descritos. Quedan la escucha subjetiva con una biblioteca real y la medición en un teléfono ARM físico con pantalla apagada durante una sesión larga. Las pruebas de red usan catálogos controlados y la ruta offline se probó en Android. Esta corrida no midió una biblioteca Navidrome de producción ni hizo captura de tráfico en un teléfono.
- **Preparado arquitectónicamente**. La distancia reutilizable y su prueba de simetría son la entrega del mapa en esta fase. **Pendientes** la visualización de la fase 6 y la construcción posterior del APK móvil. El trabajo se hizo en el árbol existente, sin commit, cambios de variante de Android TV ni generación de APK.
