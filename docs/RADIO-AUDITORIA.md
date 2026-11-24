# Radio móvil · informe de fase 0

Auditoría del árbol de trabajo de Completa, 24 de noviembre de 2026. Se inspeccionaron el proyecto Expo/React Native, los fuentes móviles Android, el workspace Rust, los servicios de biblioteca y las pruebas. El checkout contiene cambios previos de móvil y TV. Las interfaces descritas corresponden a este checkout.

| Área | Evidencia y decisión |
| --- | --- |
| Análisis | Beat This! small1, mel, análisis rápido/profundo y perfiles por compás viven en rust/automix-analyze, rust/automix-core y rust/automix-store. El puente móvil MashupNative.readProfile comprueba SHA-256, tamaño y versión en la SQLite de AutoMix. inspect también puede completar un perfil pendiente y preparar uno ausente. Radio necesita consultar el perfil parcial antes de cualquier trabajo costoso. |
| Coordenadas | mashup/music.ts expone toMashupTrack, tempoMatch, camelotAffinity y measureWindow. Conserva desconocidos, normaliza curvas de bytes, interpreta frases, pulsos, intro/outro y actividad vocal. La detección estructural es estimada. Los stems son opcionales para Radio. |
| Descubrimiento | mashup/planner.ts acota propuestas, filtra por procedencia y huella, y penaliza apariciones recientes. Su salida actual es un arreglo multipista. Se compartirán las primitivas de selección y las reglas de afinidad con Sorpréndeme. Radio debe puntuar continuaciones de canciones completas y conservar evidencia aun con datos parciales. |
| Historial de descubrimiento | mashup/history.ts conserva 128 propuestas durante 90 días en AsyncStorage por catalogScope. Se reutilizará la lectura de propuestas para la novedad. Las señales privadas propias de Radio necesitan borrado independiente. |
| Biblioteca y playlists | MashupCatalog, libraryStore, localPlaylistStore y la fachada subsonicApi resuelven medios locales, playlists por cuenta y snapshots descargados. Existe acceso a álbumes, artistas y lotes de canciones. La enumeración completa actual puede hacer una petición por artista y álbum. Radio debe amortizar el índice durante la sesión y acotar los análisis por transición. |
| Descargas | downloadStore y CacheManager validan archivos. Una playlist descargada puede estar incompleta. Solo descargadas exige comprobar cada candidata incluso si pertenece a un snapshot. Los paths que devuelve Navidrome no identifican un archivo del teléfono. |
| Preferencias | Song.starred, personalLibraryStore, listeningStatsStore y playerStore contienen señales de favorito, recuentos o escucha con distintos ámbitos. Los buckets de escucha incluyen la fuente, los recuentos globales por ID pueden mezclar servidores. El diario de escucha existente puede sincronizarse. Las decisiones y reacciones de Radio requieren almacenamiento local aislado del envío. |
| Cola y transiciones | playerStore coordina RNTP, cola lógica, carga incremental, shuffle con ventana y repetición. PlaybackService atiende eventos incluso en segundo plano. En este árbol no hay marcas de cola manual de otros checkouts. Las entradas de Radio necesitan identificación de propietario, revisión de resultados tardíos y una política de intervención. Smart Crossfade y Dual Deck ya consumen la cola RNTP. |
| Privacidad | ListeningRecorder recoge eventos nativos, playerStore puede enviar scrobbles, DeviceAgent publica la pista y JamScreen puede publicar la cola. La protección tiene que estar en estos recorridos, incluida la recuperación, además del almacenamiento local del recomendador. |
| Interfaz y plataforma | FullPlayer ya expone el menú ⋮ y el flujo de Mashup. MobileNavigator presenta el reproductor completo. Los controles temáticos y la barrera Android móvil son reutilizables. El puente Mashup se compila desde android/app/src/mobile en la variante móvil. |
| Pruebas | node:test y test/helpers/load-typescript.cjs prueban stores y planners con adaptadores controlados. Hay suites Rust para análisis, cache, separación y Dual Deck, pruebas de Kotlin y banco Android por app_process. Las pruebas nativas disponibles requieren SDK, toolchain y/o dispositivo. |

## Integración prevista

1. Exponer lectura de SQLite desde el puente Mashup móvil y compartir los componentes de compatibilidad/descubrimiento. Definir una distancia reproducible con cobertura de datos y pruebas sintéticas.
2. Integrar la continuación en RNTP, mantener una instantánea recuperable y dar prioridad a cambios manuales. La pantalla usará el servicio aun después de cerrarse.
3. Añadir contexto local, señales decaídas, afinidad, memoria por cuenta/fuente y borrado. Mantener el momento manual en la sesión.
4. Incorporar personalidades, diversidad e inspección de un segundo paso con un presupuesto explícito.
5. Preparar anticipadamente principal y alternativas. Aplicar el diccionario, los contextos editables y las curvas energéticas desde la misma evaluación.
6. Reservar la API de distancia para un futuro mapa. El índice de proyección y su visualización se difieren.
7. Medir el motor, comprobar los recorridos de cola y privacidad y ejecutar regresiones disponibles sin empaquetar ni modificar la build de TV.

Riesgos principales: cambiar de cuenta con trabajo pendiente, archivos reemplazados con el mismo ID, listeners duplicados, un resultado tardío sobre una cola editada, perfiles incompletos interpretados como cercanía y transmisión indirecta por los servicios existentes. Los cambios previstos se concentran en src/features/radio, adaptadores de Mashup, playerStore, servicios de reproducción/publicación, FullPlayer, pruebas y documentación.
