# Análisis lingüístico de Mashup para Android móvil

Auditoría y diseño propuesto en Completa, 24 de noviembre de 2026. La implementación del alcance acordado de Modo Radio quedó documentada antes de esta auditoría. El mapa musical y el empaquetado móvil quedaron diferidos en esa entrega. [Informe de Radio](./RADIO.md#límites-y-pendientes)

## Auditoría

| Área | Contrato existente e implicación |
| --- | --- |
| Configuración y edición | `MashupWorkspace` administra Manual, Automático, Automático Profesional y el flujo separado de Sorpréndeme. `MashupEditor` edita tiempos de origen, duración, posición de destino y stems. Su conversión entre origen y mezcla sirve también para los marcadores vocales. [Workspace](../src/features/mashup/MashupWorkspace.tsx) · [Editor](../src/features/mashup/MashupEditor.tsx) |
| Planner | `planSearch` acota las anclas, alinea pulsos y compases, elige stems y construye propuestas. `evaluateMashup` valida y puntúa ritmo, armonía, densidad y solapamiento vocal. `discoverMashupAsync` elige grupos usando música y procedencia. `MashupSession.surprise` ya replantea el grupo tras preparar los stems. [Planner](../src/features/mashup/planner.ts) · [Evaluación](../src/features/mashup/arrangement.ts) · [Sesión](../src/features/mashup/session.ts) |
| Identidad y notas musicales | El puente obtiene `TrackAnalysis` en `automix.sqlite3`. `SqliteStore` verifica SHA-256, tamaño y versión. Radio usa `cachedProfile` para lectura ligera y `inspect` para completar material que falta. Cualquier consulta lingüística debe tener su propio método del puente. [SQLite](../rust/automix-store/src/lib.rs) · [Puente](../android/app/src/mobile/java/com/subsonic/player/mashup/MashupModule.kt) · [Radio](../src/features/radio/profiles.ts) |
| Archivos | `MashupCatalog` resuelve descargas, caché temporal y archivos `file` o `content` mediante SAF. Las fuentes remotas pueden requerir acceso al servidor musical para obtener el audio. `RustAutoMix.withLocalPath` conserva abierto el descriptor durante la lectura. [Catálogo](../src/features/mashup/catalog.ts) · [Resolución nativa](../rust/android/trackplayer/com/doublesymmetry/trackplayer/automix/RustAutoMix.kt) |
| SCNet | `StemLibrary` localiza stems preparados y verifica su integridad. `StemReader` admite bloques f32 históricos y FLAC/Opus. El renderer ya reconstruye la contribución de voz sobre el reloj del original. La inferencia lingüística puede reutilizar un vocal válido o leer el original. [Biblioteca de stems](../android/app/src/main/java/com/subsonic/player/stems/StemLibrary.kt) · [Lector](../rust/automix-stems/src/mix.rs) · [Renderer](../rust/mashup-render/src/clip.rs) |
| Letras | El parser actual devuelve tiempos por línea y descarta marcas enriquecidas dentro de la línea. `getLyricsBySongId` entrega datos del servidor musical configurado. `LyricsService` mantiene una caché por metadatos y su ruta general de red puede consultar proveedores externos. Los datos reutilizados necesitan verificar procedencia y grabación. Actualmente no hay descubrimiento nativo de archivos `.lrc` vecinos en SAF. [Parser](../src/services/lyrics.ts) · [Servicio de letras](../src/services/LyricsService.ts) · [Subsonic](../src/api/subsonicClient.ts) |
| Recursos | `PreparationService` serializa las operaciones de su cola y usa carga eléctrica y actividad de audio para decidir cuándo prepararlas. El executor de `MashupModule` y el lector de perfiles de Radio son independientes. Hace falta arbitrar la inferencia con el render y abortarla si inicia audio. [Cola](../android/app/src/main/java/com/subsonic/player/stems/PreparationService.kt) · [Señal de reproducción](../android/app/src/main/java/com/subsonic/player/stems/StemAudio.kt) |

## Motor y modelo candidatos

**whisper.cpp v1.9.5, Tiny multilingüe Q5_1.** La versión propuesta es `d1be6fde11ac6e0407606b4e42fe72d34add8037`. El motor tiene interfaz C, compilación NDK de referencia y licencia MIT. Los pesos multilingües cubren inglés y español y también usan MIT. Los pesos quedan fuera del binario y se instalan por autorización explícita. [Versión](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.5) · [Android](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/examples/whisper.android/README.md) · [Licencia del motor](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/LICENSE) · [Licencia de los pesos](https://github.com/openai/whisper#license)

| Modelo multilingüe | Tamaño en disco | Decisión de evaluación |
| --- | ---: | --- |
| Tiny Q5_1 | 32,152,673 bytes (30.7 MiB) | Primera prueba en Android. |
| Tiny Q8_0 | 43,537,433 bytes (41.5 MiB) | Comprobar si la cuantización explica un fallo de Tiny Q5_1, si se autoriza. |
| Base Q5_1 | 59,707,625 bytes (56.9 MiB) | Evaluar después de Tiny si las pruebas en canto justifican otra descarga. |

La ficha del motor da referencias generales de unos 273 MB para Tiny y 388 MB para Base. La RAM máxima, el uso de CPU, la duración y la precisión de la variante cuantizada quedan por medir con audio. La ficha del modelo describe resultados de voz y registra el riesgo de reconocer texto ausente en el audio. La evaluación de canto debe medirlo explícitamente. [Metadatos de los pesos](https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main) · [Memoria y cuantización](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/README.md#memory-usage) · [Ficha de Whisper](https://github.com/openai/whisper/blob/main/model-card.md) · [Banco de letras cantadas Jam-ALT](https://audioshake.github.io/jam-alt/)

Tiny Q5_1 se fijaría a la revisión de pesos `5359861c739e955e79d9a303bcbc70fb988958b1`, SHA-256 `818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7`. La descarga muestra tamaño y espacio disponible, escribe un temporal privado, observa cancelación, valida tamaño y SHA-256 y publica por renombrado. La interfaz permite quitar el modelo. La aplicación sólo conecta al origen de pesos cuando el usuario solicita la descarga. [Metadatos del archivo](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin)

| Alternativa | Evaluación |
| --- | --- |
| Sherpa-ONNX | Ofrece Whisper local para Android y marcas por token. Implica integrar otro adaptador, gestionar encoder y decoder en archivos separados y verificar la confianza que expone. Queda como alternativa si el enlace nativo de whisper.cpp falla. [Configuración oficial](https://k2-fsa.github.io/sherpa/onnx/c-api/html/structsherpa__onnx_1_1cxx_1_1OfflineWhisperModelConfig.html) |
| Whisper de ejemplo en ONNX Runtime | El proyecto ya incluye ORT para SCNet. El ejemplo móvil demuestra texto local con Whisper. El contrato mostrado requeriría trabajo adicional para extraer marcas y confianza útiles para el planner. [Ejemplo oficial](https://github.com/microsoft/onnxruntime-inference-examples/tree/main/mobile/examples/whisper/local/android) |
| Vosk | Tiene modelos móviles pequeños y marcas por palabra. Sus modelos son específicos por idioma y requerirían evaluar el canto y el contenido bilingüe con otro conjunto de pesos. [Modelos](https://alphacephei.com/vosk/models) |

El CLI oficial compiló fuera del repositorio en `arm64-v8a` y `x86_64` para API 24 con el NDK r27b. `llvm-readelf` confirmó el intérprete de Android y segmentos de carga alineados a 16 KiB en los dos ejecutables. El binario `x86_64` ejecutó `--help` mediante ADB en Android 15 y devolvió la opción de alineación DTW. El paquete de fuentes traía binarios de prueba del proveedor que se descartaron antes de compilar. El puente de producción, la ejecución en ARM64 y la inferencia tienen pruebas pendientes. Se propone habilitar las dos ABI compiladas y conservar el camino musical y LRC en las demás. [Requisitos de alineación de Android](https://developer.android.com/guide/practices/page-sizes#compile-r27)

## Diseño

### Controles y flujo

1. Agregar **Calidad de planificación** con **Rápida** y **Detallada**. Mantener los modos de composición y la elección manual de la base. Rápida conserva los límites de exploración actuales de cada modo y usa las notas disponibles. Detallada amplía las anclas, ventanas y arreglos candidatos, aplica un análisis de solapamiento más fino y funciona también con música sola.
2. Agregar **Con Whisper** con valor inicial desactivado. Al activarlo, el comportamiento inicial es **Bajo demanda**. El usuario puede habilitar **Automático al preparar recursos**. El ajuste de calidad no cambia ese permiso. Con Whisper apagado se conservan las sugerencias LRC y se cancelan trabajos de reconocimiento pendientes o activos.
3. La planificación consulta información ya preparada. Con Whisper activo, lee primero transcripciones válidas, después LRC confiable y, si falta evidencia necesaria, deja la pista disponible para análisis según el permiso. Durante la creación la cola de voz se mantiene independiente del resultado del planner. Al terminar un análisis, el usuario puede actualizar las sugerencias o volver a planificar con la misma selección y base.
4. Aprovechar LRC local asociado a la grabación, incluido un archivo seleccionado explícitamente cuando SAF impida ver sus vecinos. Para audio remoto, volver a usar resultados confiables del servidor configurado y su endpoint existente. Los metadatos del caché deben acreditar fuente y versión de grabación. Las consultas de Mashup usan explícitamente la ruta local o Subsonic.
5. Aplicar los datos lingüísticos a Sorpréndeme después de que el algoritmo existente fija cada grupo viable. Cada alternativa debe usar su propio conjunto y base. La preparación automática se limita al grupo que el usuario está preparando.

### Almacenamiento y procesamiento

- Añadir registros lingüísticos en la SQLite de notas musicales. Conservar el formato `TrackAnalysis` existente. Usar SHA-256 y tamaño del original, ámbito de biblioteca, origen y revisión de la observación. Para Whisper registrar modelo, versión del motor, origen del PCM y cobertura. Para LRC registrar procedencia y digest. Versionar el detector de eventos de forma independiente para recalcularlo a partir de evidencia válida.
- Registrar `pendiente`, `procesando`, `parcial`, `listo`, `cancelado` y `error`, además de cobertura, idioma, tiempos y fecha. Confirmar sólo ventanas completas y huella válida. Reanudar tramos faltantes y deduplicar solapes en la escala de la fuente. Ausencia de observaciones en un tramo sin cobertura queda como información desconocida. Guardar en proyectos referencias y sugerencias necesarias para editar. Los proyectos antiguos siguen siendo legibles con el contrato opcional.
- Dar a la cola de preparación existente una tarea opcional registrada sólo desde móvil. Elegir una canción a la vez. La modalidad automática espera carga y ausencia de reproducción. La solicitud explícita puede avanzar fuera de carga si hay margen de RAM. Usar el arbitraje de operaciones pesadas y la señal de inicio de reproducción del servicio, además de una señal de la previsualización de Mashup. Liberar o aplazar el trabajo al iniciar audio y comprobar cancelación durante cada etapa, incluida la inferencia. Aislar las lecturas ligeras de Radio.
- Validar los stems contra el original. Preferir el vocal ya preparado. Si falta, leer el original con los decodificadores del proyecto. Enviar al motor ventanas de PCM mono a 16 kHz y mantener memoria acotada. La inferencia no requiere preparar SCNet. Incluir versión y método del lector al asociar la evidencia a la grabación.
- Empezar con marcas experimentales por token y agrupar en palabras al recibir intervalos válidos. Preservar el texto Unicode, el reloj del audio y las marcas de segmento disponibles. Comparar con DTW únicamente si se requiere más precisión. DTW aporta un punto de alineación por token, depende de la configuración de atención y su workspace de referencia es de 128 MiB. [Campos y callbacks](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/include/whisper.h) · [Workspace de DTW](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/src/whisper.cpp#L9178-L9192)

### Evidencia, planner y editor

- Representar línea, segmento y palabra con precisión explícita. Conservar confianza textual y temporal por separado. Una palabra bien reconocida puede tener tiempo impreciso. Las líneas LRC sólo aportan su propio tiempo. La confianza del evento reporta evidencia de estructura y agrega las observaciones pertinentes con umbrales por tipo de evento.
- Detectar secuencias consecutivas ascendentes y descendentes en español e inglés, con números escritos o en dígitos y remates como «go» o «ya». Exigir evidencia musical adicional antes de sugerir un conteo como entrada. Evaluar aislamiento de la secuencia, separación entre números, pulsos observados y cambio vocal o musical cercano. Los números integrados en una letra conservan menor puntuación estructural.
- Conservar principios y finales de frase cuando hay evidencia de pausas o de límites de segmento. Detectar como posibles ganchos las repeticiones separadas de frases informativas, corroboradas con compás, región musical y patrón de actividad o energía. En Detallada se pueden comparar coincidencias aproximadas acotadas. Proponer llamada y respuesta a partir de huecos vocales corroborados y frases de pistas diferentes. La evidencia disponible no identifica a cada cantante.
- Puntuar los eventos sobre las anclas y duraciones que ya considera el planner. Para un conteo con anacrusa, considerar un compás seguro anterior que incluya el conteo. Usar márgenes sobre tiempos estimados y penalizar cortes dentro de palabras cuando los intervalos sean confiables. Con evidencia insuficiente, mantener la evaluación musical habitual. Una propuesta debe cumplir tempo, armonía, ritmo y número de capas. En Detallada, ponderar también fades y automatización al comparar la coincidencia de voces proyectadas al tiempo de la composición.
- Agregar marcadores de conteo, gancho y frase en la pista correspondiente y mostrar palabras y confianza en el detalle. Usar los controles existentes para aplicar un inicio o final, corregir o ignorar un punto y previsualizar la mezcla. Si hay evidencia de un corte problemático, mostrar una advertencia y la alternativa musical. Las ediciones explícitas conservan los tiempos que eligió el usuario.

## Plan de archivos

| Área | Archivos previstos |
| --- | --- |
| Dominio y UI | Ampliar `src/features/mashup/types.ts`, `native.ts`, `planner.ts`, `arrangement.ts`, `session.ts`, `MashupWorkspace.tsx` y `MashupEditor.tsx`. Incorporar módulo puro de evidencia y detección dentro de `src/features/mashup`. Usar los componentes temáticos existentes. |
| Android | Extender el puente en `android/app/src/mobile/java/com/subsonic/player/mashup` y añadir ahí el gestor de descarga y el adaptador de cola. Registrar sólo desde móvil. Extender el punto de despacho de `PreparationService` para tomar esta clase de tarea si está registrada. Mantener las reglas vigentes de Stems y AutoMix. |
| Rust y dependencia | Extensión de notas en `rust/automix-store`. Adaptador bajo la compilación móvil de `rust/automix-android`, con decodificación y stems reutilizados. Incorporar la dependencia C/C++ fijada con licencia y enlazarla sólo a Android móvil. Verificar configuración de página de 16 KiB y carga real con D8 y `app_process`. |
| Pruebas y documentación | Casos deterministas de datos y planner bajo `test/`, banco de voz al lado del banco de Mashup y prueba de puente en `test/android-mashup/`. Informe posterior en `docs/` con medidas y resultados por criterio de aceptación. |

Los riesgos principales son falsos positivos sobre música, errores de alineación en rap o voces superpuestas, marcas LRC de otra grabación, audio reemplazado con el mismo ID, desactivación mientras trabaja el motor y contención con audio o SCNet. Los estados de cobertura, validación de identidad, límites de recursos y pruebas de cancelación forman parte de la implementación propuesta.

## Validación

| Grupo | Evidencia prevista |
| --- | --- |
| Configuración y preparación | Cuatro combinaciones, independencia respecto al modo de composición, descarga cancelada o corrupta, modelo ausente, trabajo rechazado al desactivar, pausa por inicio de audio y restauración tras cancelar o cambiar de cuenta. Verificar que crear una mezcla continúa con análisis pendiente. |
| Voz real | Anotar locución y canto en ambos idiomas, rap, voces superpuestas, efectos, conteos positivos y números dentro de una letra, silencio e instrumental. Comparar original y stem vocal cuando estén disponibles. Medir WER, precisión y cobertura de conteos/ganchos, errores de inicio y fin por palabra y falsos positivos. Mantener audio y texto de referencia en el banco local. |
| LRC, confianza y caché | LRC por línea, offsets, formato inválido, letra de otra versión, palabras de baja confianza, reutilización, reemplazo del mismo tamaño, reanudación parcial, reanálisis de eventos y coexistencia con perfiles anteriores. |
| Planner y editor | Compases, cortes de palabra, un conteo justo antes de un drop, ganchos repetidos con distinto contexto, solapamiento a distinta velocidad, edición manual, reproducción previa, arreglo alternativo musical, proyectos guardados y selección idéntica de Sorpréndeme. |
| Recursos y regresión | Tiempo real y CPU por segundo de audio, RSS máximo, picos durante reproducción y estimación de batería sólo si se puede medir. Ejecutar suites Mashup, Radio, AutoMix, Dual Deck, SCNet, reproducción y biblioteca. Usar banco nativo con Android 15 y un teléfono ARM64 cuando esté disponible. |

### Evidencia disponible y pendientes

| Entrega | Estado |
| --- | --- |
| Auditoría y plan | Documentados en este archivo. |
| Compatibilidad nativa preliminar | Compilación Android `arm64-v8a` y `x86_64` verificada. Arranque del CLI comprobado en Android 15 `x86_64`. |
| Pruebas de referencia del checkout | JavaScript 329 aprobadas, TypeScript sin errores, Rust 47 aprobadas y una prueba optativa de SCNet omitida. Estos resultados corresponden al código existente. |
| Tiny con audio real y medición de recursos | Pendiente de descarga autorizada. |
| Código de producción, editor, cola, caché y validación de la nueva función | Pendientes de aprobación del diseño y de las pruebas de inferencia. |
