# Auditoría y mejoras de Subsonic Player

Fecha: 22 de julio de 2026

Esta carpeta documenta la revisión técnica realizada sobre la aplicación móvil React Native/Expo. El trabajo respetó los cambios locales que ya existían en el repositorio y se concentró en mejoras aisladas, comprobables y compatibles con la versión actual de Expo.

## Radio móvil

Radio se abre desde el menú del reproductor. El informe reúne arquitectura, reglas musicales, privacidad, gestión de cola, resultados de Android y trabajo diferido. [Radio de Subsonic Player](./RADIO.md) · [Auditoría inicial](./RADIO-AUDITORIA.md)

## Resultado

- Se añadió una única política para normalizar y validar servidores Subsonic/Navidrome.
- Se rechazan URL mal formadas, protocolos ajenos a HTTP(S), credenciales embebidas y URL base con query o fragmento.
- Se avisa visualmente cuando se usa HTTP, porque las credenciales y tokens de Subsonic viajarían sin cifrado.
- Se validan también configuraciones recuperadas desde SecureStore o desde la cuenta, no sólo las escritas en la pantalla.
- Se eliminó la acumulación de temporizadores de scrobbling al saltar canciones rápidamente.
- Alarmas Android (2026-11-12): agenda nativa persistente, recurrencia y reprogramación tras desbloquear después de un reinicio, sesiones identificadas y controles de notificación durante el timbre y la música. Detalle y límites en [ALARMAS.md](./ALARMAS.md).
- La música toma el relevo al comprobar `Playing` y avance de posición; un fallo o la falta de confirmaciones recupera el tono nativo. Hay un WAV original empaquetado y resolución de música local/descargada sin red. Verificado con Node/TypeScript; Kotlin y dispositivo pendientes.
- Guardado y posposición esperan confirmación nativa; música/posposición desactivadas se persisten y Silenciar actúa sobre el sonido de la sesión. Direct Boot, iOS y un límite predeterminado de timbre quedan fuera de esta tanda.
- Se actualizaron dependencias transitivas compatibles mediante el lockfile: el informe pasó de 27 vulnerabilidades (2 críticas, 8 altas) a 16 (0 críticas, 1 alta, 15 moderadas).
- Las pantallas del reproductor se revisaron para funcionar tanto con navegación por gestos como por botones. La cola de reproducción del `FullPlayer` usaba un margen inferior fijo y dejaba los últimos temas ocultos tras la barra de botones del sistema; ahora respeta el safe-area inferior.
- Se portó desde la versión web el ecualizador de 16 bandas + AutoEQ, implementado con un módulo nativo Android (`DynamicsProcessing`, API 28+) al no poder inyectar biquads en el ExoPlayer compilado de RNTP. Detalle en [ECUALIZADOR.md](./ECUALIZADOR.md).
- Se añadieron al reproductor tres mejoras: salto rápido ±10/30 s en la barra de tiempo, efectos de audio (realce de graves y envolvente) y normalización de volumen entre canciones vía ReplayGain. Los efectos usan un módulo nativo propio (`AudioEffectsModule`) separado del ecualizador. Detalle en [REPRODUCTOR-EFECTOS-Y-SALTO.md](./REPRODUCTOR-EFECTOS-Y-SALTO.md).
- Las descargas continúan al salir de la app y muestran su progreso en la barra de notificaciones, con acción de cancelar y resumen final. Se implementó con un servicio en primer plano (`DownloadNotificationService`), que es a la vez lo que impide que Android congele el proceso. Detalle en [DESCARGAS-EN-SEGUNDO-PLANO.md](./DESCARGAS-EN-SEGUNDO-PLANO.md).
- Caché y descargas (2026-11-12): las canciones se descargan a un temporal y solo se publican completas y validadas; una cola única limita las transferencias y da prioridad a lo que pide el usuario; la precarga baja de 25 a 3 canciones; la cuota (2 GB por defecto, configurable) cuenta solo la caché automática; el registro de descargas sale de AsyncStorage; Descargas muestra cuánto ocupa cada cosa y permite «solo Wi-Fi». Verificado con Node/TypeScript; dispositivo pendiente. Detalle y límites en [CACHE-Y-DESCARGAS.md](./CACHE-Y-DESCARGAS.md).
- Los widgets de pantalla de inicio usan la carátula de la canción como fondo (recortada, desenfocada y con las esquinas del sistema) y se rediseñaron los cuatro estilos. El dibujo se hace en la app y viaja al launcher como bitmap, porque RemoteViews no sabe recortar ni desenfocar. Detalle en [WIDGETS.md](./WIDGETS.md).
- Los administradores de Navidrome pueden buscar en Deezer y encolar descargas hacia la biblioteca del servidor sin salir de la app. El ARL se guarda cifrado en el backend y nunca llega al teléfono; el permiso se verifica contra `getUser.view` de Navidrome, no contra el rol local. Detalle en [DEEMIX.md](./DEEMIX.md).
- Se corrigió el parche de `react-native-track-player`, que dejaba sin cubrir una llamada partida en varias líneas y hacía fallar la compilación de Kotlin en cualquier instalación limpia de dependencias. Proceso de generación del APK y escollos conocidos en [COMPILAR-APK.md](./COMPILAR-APK.md).
- La sección de Deezer permite ahora recorrer el catálogo —buscar un artista, ver su discografía y abrir cada álbum con sus pistas— marcando lo que ya está en la biblioteca. Cada vista necesita una sola consulta a Navidrome, no una por álbum. Detalle en [DEEMIX.md](./DEEMIX.md).
- El worker de deemix dejó de predecir el identificador de la cola: un enlace de álbum con una sola pista se encola como `track_*` y no como `album_*`, así que el job moría por tiempo mientras el archivo ya descargado quedaba fuera de toda biblioteca. Ahora se adopta la entrada que deemix cree realmente. Detalle en [DEEMIX.md](./DEEMIX.md).

## Verificación ejecutada

Las funciones añadidas en septiembre de 2026, sus pruebas y el contrato de
sincronización se documentan en [Resumen anual y gusanito](./RESUMEN-ANUAL-Y-GUSANITO.md).

```text
npx tsc --noEmit                  correcto
./gradlew :app:compileDebugKotlin correcto
npm audit --omit=dev              16 pendientes: 0 críticas, 1 alta, 15 moderadas
```

En la auditoría inicial no había suite automatizada. Ahora `node --test test/*.test.cjs`
cubre servicios, stores, letras, audio, widgets, control remoto, resumen anual y
gusanito; `npm run test:recap` ejecuta los casos de estas dos últimas funciones.

## Riesgos pendientes

1. Las 16 alertas restantes pertenecen principalmente a la cadena de herramientas Expo. `npm audit` propone Expo 57, un cambio mayor desde Expo 54; no se aplicó automáticamente para evitar romper los proyectos nativos.
2. El protocolo Subsonic incluye autenticación en la URL de streaming y portada. HTTPS debe ser obligatorio fuera de redes locales confiables y las URL nunca deben registrarse completas.
3. La caché musical no distingue servidor ni cuenta: dos servidores con el mismo id de canción comparten archivo. La caché de portadas no posee todavía cuota; se limpia a mano desde Descargas.
4. `playerStore.ts` concentra reproducción, persistencia, historial, widgets, precarga y scrobbling. Funciona, pero sigue siendo el principal punto de deuda arquitectónica.
5. Varias pantallas grandes usan `ScrollView` con colecciones renderizadas mediante `map`. En Home los conjuntos están acotados; Search debería migrarse a listas virtualizadas si crece el número de resultados.

## Siguiente iteración propuesta

- Migrar Expo 54 a una versión soportada siguiendo la guía oficial y volver a ejecutar compilaciones Android/iOS.
- Extraer de `playerStore` interfaces `PlaybackGateway`, `PlaybackSessionRepository`, `ScrobbleScheduler` y `QueuePrefetchService`.
- Separar la caché de audio por servidor y cuenta, y añadir una cuota LRU para portadas.
- Incorporar Vitest/Jest para `ServerConfigService`, deduplicación de playlists y reducers de cola.
- Virtualizar resultados de búsqueda y medir memoria con Android Studio Profiler/Xcode Instruments en bibliotecas grandes.

Más detalle sobre decisiones SOLID y seguridad: [ARQUITECTURA.md](./ARQUITECTURA.md) y [SEGURIDAD_Y_MEMORIA.md](./SEGURIDAD_Y_MEMORIA.md).

La segunda revisión de vulnerabilidades (vinculación con la TV, autenticación Subsonic, escritura en disco y endurecimiento Android) está en [VULNERABILIDADES.md](./VULNERABILIDADES.md).

El diseño y los casos de prueba manual de alarmas están en [ALARMAS.md](./ALARMAS.md).

## Temas DVG y Somnia (2026-11-06)

Disponibles en Apariencia → Temas, con los mismos identificadores `dvg` y
`somnia` en web y Android. Se incorporan al restaurar preferencias sin cambiar
el tema elegido ni borrar temas importados.

- **DVG:** paleta oficial de `/srv/projects/Personales/dvguzman-brand/SKILL.md`: carbón `#0C0B0A`, vino `#18090A`, carmín `#A61B24`, oro `#E7C66A` y crema `#FFF7E6`. Los controles usan oro para conservar el contraste con los textos oscuros de los controles existentes; el carmín se mantiene en los bordes y la familia de superficies.
- **Somnia:** paleta original de `/root/somnia/web/public/arte/somnia/paleta.css`: fondo `#02010E`, superficie `#040322`, violeta `#C188FC`, lavanda `#CCA3FB`, oro `#C69875` y cian `#00DAF8`. El cian distingue las letras activas. El proyecto Somnia sólo se consultó como referencia.

Las definiciones están en `src/store/identityThemes.ts` de cada cliente. Las
pruebas de restauración y contraste se ejecutan con
`node --test test/identity-themes.test.cjs`.

Los assets están en `assets/identity/{dvg,somnia}`: fondos vertical/horizontal WebP, emblemas originales, 28 controles SVG y dos indicadores del deslizador. El fondo DVG viene de DVG OS; Somnia conserva su emblema y usa dos fondos nuevos creados con ImageGen integrado. Los originales y los prompts completos se conservan en `sources/`; `manifest.json` registra procedencia y SHA-256. Sólo 36 archivos de ejecución se empaquetan, aproximadamente 0.5 MB por cliente. `node --test test/identity-assets.test.cjs` verifica referencias, orientación y controles contrastantes.

La versión Android 1.6.4 (código 14) conserva la firma dvguzman y permite actualizar encima. El acceso Deemix queda visible con una cuenta guardada; si falta la sesión, abre el inicio de sesión existente.

### Corrección del fondo DVG (2026-11-06)

DVG usa el **castillo medieval original de DVG OS**, con luna, antorchas y estandartes, de `marca/assets/login/castillo-2560x1440.png` (SHA256 `fc4a1b7cb8a412907e5096acf2b5fbe7a5ba8cea66013289272291c8bd25ee7e`). Sustituye la selección equivocada del fondo abstracto. La obra se conserva intacta en `assets/identity/dvg/sources/dvgos-castillo.png` y se convierte a WebP para ambas orientaciones. Android1.6.5/code15 conserva la firma de actualización.

La tarea Android de bundle declara los WebP/SVG como entradas: Gradle antes consideraba el bundle actualizado al cambiar sólo imágenes y empaquetaba el fondo antiguo. La verificación final compara hashes de los assets reales dentro de la APK.
