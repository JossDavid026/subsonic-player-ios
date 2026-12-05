# Alarmas en Android y iOS

Implementación Android revisada el **2026-11-12**. La revisión usó Node, TypeScript y comprobaciones estáticas del contrato Kotlin. Quedaron pendientes la compilación Kotlin de esa revisión y las pruebas en teléfono.

## Agenda y migración

- `AlarmRepository` conserva un documento versionado (`AlarmAgenda`, versión 1) con definiciones, próximas fechas, posposiciones y sesiones de timbre. Las escrituras relevantes usan `commit()` y un bloqueo compartido con el programador.
- `AlarmScheduler` calcula fechas según la hora local y los días domingo–sábado. Recurrentes: el receptor programa la siguiente antes de iniciar el servicio. Únicas: quedan consumidas al dispararse, aunque se detengan desde la notificación. Detener no vuelve a calcular la recurrencia.
- Las identidades de `PendingIntent` usan URI con el ID completo y un tipo separado para alarma regular, posposición, apertura y acciones. Ya no dependen del hash reducido que podía colisionar.
- Al abrir la app se espera **solo la hidratación de alarmas** para importar AsyncStorage (`alarm-storage-v2`); la migración no espera las comprobaciones de red del arranque. Antes de hidratar se puede mostrar y detener la sesión nativa, pero no se escribe una lista vacía sobre las definiciones guardadas.
- La importación ocurre una vez, conserva datos nativos ya existentes y cancela las identidades antiguas después de confirmar la nueva agenda. En adelante, la agenda nativa manda al reconciliar: una única consumida o una alarma borrada no reaparecen por una copia JS atrasada. Un disparo legado anterior a la primera apertura conserva el tono nativo mientras se recupera su definición.
- Cada apertura y retorno al primer plano reprograma las definiciones nativas habilitadas. `BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED` y la recuperación del permiso exacto también reconcilian. Estos receptores **solo programan AlarmManager**, sin arrancar servicios. Una ocurrencia vencida durante un reinicio se programa para entrega inmediata al recuperar la agenda; un cambio explícito de hora/zona recalcula la siguiente hora local.
- **Hay que abrir una vez esta versión para migrar las definiciones antiguas.** No existe forma de reconstruir desde Kotlin una lista que todavía vive únicamente en AsyncStorage.

Las alarmas regulares y las posposiciones usan `setAlarmClock`; su `showIntent` abre `MainActivity` sin enviar el disparo. Es el contrato documentado por Android para [alarmas exactas](https://developer.android.com/develop/background-work/services/alarms) y [AlarmClockInfo](https://developer.android.com/reference/android/app/AlarmManager.AlarmClockInfo).

## Timbre y relevo musical

1. El receptor valida la ocurrencia, la registra con un UUID de sesión y arranca `AlarmRingingService`. La lectura JS es no destructiva y contiene una copia de las opciones; no necesita que el store ya esté hidratado.
2. El servicio publica su notificación, reproduce en `USAGE_ALARM` y aplica vibración si está habilitada. Primero intenta el tono del sistema; los errores síncronos, los errores de MediaPlayer y una preparación que exceda tres segundos llevan al WAV empaquetado. Si este también falla, se reintenta y se conserva la vibración configurada. Preparación asíncrona: los botones no esperan a `prepare()`.
3. JS cancela el temporizador de sueño con `cancelTimer()`. En modo local resuelve `song.path`; en cloud consulta metadatos descargados y `CacheManager.getLocalUri`. Si no hay red o falla la consulta remota, solo intenta los archivos descargados que siguen disponibles. Si no encuentra música, permanece el tono.
4. Cada tarea y cada orden al reproductor verifica que la sesión siga activa. Las mutaciones y la restauración musical normal comparten una exclusión; detener invalida inmediatamente la tarea y envía pausa después de cualquier orden ya enviada. Los lotes pendientes también se cancelan.
5. El relevo requiere `Playing`, la pista identificada con esa sesión, volumen del reproductor mayor que cero y avance de posición entre muestras. Android comprueba además que el volumen multimedia del sistema no esté en cero. No se modifica el volumen global.
6. Se apaga **solo el tono** al entregar la música. El servicio sigue en primer plano con Detener y, si corresponde, Posponer. Errores, fin de cola, pausa o posición estancada recuperan el tono. Cada comprobación de avance renueva un plazo nativo de ocho segundos: si JS se suspende o falla, el servicio recupera el respaldo al vencer ese plazo (revisión cada segundo).
7. La solicitud de foco corresponde al tono; se libera antes de que TrackPlayer tome el audio. La protección de CPU dura la sesión, se renueva antes de vencer y se libera al detener, posponer o destruir el servicio. El servicio es `START_STICKY` y reconstruye el tono de la sesión persistida si Android lo recrea. Esto no garantiza que un fabricante reinicie siempre un proceso terminado.

`res/raw/alarm_fallback.wav` es un tono original sintetizado, PCM mono de 16 bits, 22 050 Hz y dos segundos. Su generador reproducible está en `test/alarm-fallback.test.cjs`:

```bash
node test/alarm-fallback.test.cjs --write
```

## Acciones y estado visible

- Guardar, editar y activar esperan la confirmación nativa. Un fallo no confirma la nueva configuración; activar falla con el interruptor apagado y un aviso. Al editar una alarma ya programada, se conserva la configuración anterior si Android rechaza el reemplazo. Los fallos de reconciliación quedan visibles y se reintentan al volver a abrir la app/recuperar el permiso.
- Posponer desde pantalla y notificación usa el mismo programador. Si no se puede confirmar y guardar la posposición, el timbre permanece activo. La recurrencia regular y la posposición tienen operaciones independientes.
- La notificación de próxima alarma selecciona la menor fecha confirmada entre todas las alarmas y posposiciones; cancelar una no borra el aviso de las demás. La lista muestra esa fecha real y «Sonará en 7 h 20 min».
- «Música de alarma» se persiste; apagada deja solo el tono nativo. «Posponer» desactivado también retira la acción de la notificación. «Silenciar alarma» silencia tono, vibración y el reproductor de esa sesión; se reinicia para cada ocurrencia.
- Detener desde la notificación invalida la sesión nativa y emite `AlarmSessionChanged`. JS pausa su cola y confirma con `acknowledgeStop`. Si no confirma en un segundo, se usa el camino existente de `KEYCODE_MEDIA_PAUSE` mediante AudioManager. **No hay enlace al MusicBinder ni clases internas de TrackPlayer.** El comportamiento de ese respaldo depende del encaminamiento de MediaSession y necesita prueba con JS suspendido; no se promete que detenga cualquier reproductor externo.
- El overlay y `KEEP_SCREEN_ON` se sincronizan por un broadcast nativo, además de la reconciliación JS, y se limpian al terminar/destruir. Las acciones antiguas contienen su ID de sesión y no pueden terminar una nueva.
- Solo hay una sesión audible. Si llega B mientras suena A, B queda en la cola nativa y se atiende al terminar/posponer A. Editar, desactivar o borrar una definición cambia su agenda futura; las ocurrencias ya disparadas conservan su sesión hasta usar sus controles. No se mezclan dos reproductores de alarma.
- `maxRingMinutes` está soportado con **0 = sin límite**, tanto en JS como en la definición nativa. No se añadió selector ni se eligió un límite distinto: corresponde decidirlo a David.

## Límites y verificación pendiente

**Direct Boot queda fuera.** Se usa almacenamiento protegido por credenciales; no hay `directBootAware` ni `LOCKED_BOOT_COMPLETED`. Después de reiniciar debe ocurrir el primer desbloqueo para recuperar la agenda. Tampoco se promete despertar con el teléfono apagado, tras Forzar detención, con permisos revocados o con el volumen de alarmas silenciado.

El proyecto obtiene `minSdk 24` y `compileSdk/targetSdk 36` del catálogo Expo/React Native usado por `android/build.gradle` y `android/app/build.gradle`. Las APIs posteriores al mínimo están protegidas por comprobaciones de versión. No se ejecutó Gradle ni se añadió infraestructura JVM. Un prebuild limpio conserva los permisos declarados en `app.json`, pero hay que conservar también los módulos y registros nativos personalizados ya usados por el proyecto.

Esa revisión de Android dejó pendientes el selector de tonos, la subida gradual de volumen, los sonidos simultáneos y la validación de Direct Boot. Si las acciones manuales o remotas del reproductor cambian la cola durante una alarma, se conserva o se recupera el tono.

Pruebas automatizadas:

```bash
node --test test/alarm-*.test.cjs test/cache-playback.test.cjs
./node_modules/.bin/tsc --noEmit --incremental false
```

- Casos JS: fechas y DST, hidratación/migración, programación rechazada, sesiones y eventos atrasados, detener/posponer durante cada etapa asíncrona, cancelación de lotes, relevo con avance real, fallo/fin/estancamiento, música local/descargada, temporizador y silencio.
- Contratos de fuentes nativas: agenda/recurrencia, receptores, identidad, apertura segura, posposición, recursos, fallback, controles y limpieza. **No sustituyen compilar Kotlin ni ejecutar servicios Android.**

Pruebas de David, en orden de importancia:

1. Alarma cercana con pantalla apagada y app fuera de recientes; detener y posponer durante carga lenta y después del relevo. Confirmar que la música nunca reaparece. Repetir con JS suspendido para comprobar el respaldo MEDIA_PAUSE.
2. Diaria detenida desde notificación, muerte del proceso y reapertura: comprobar próxima ocurrencia. Única: comprobar que se muestra consumida. Actualizar con alarmas antiguas, abrir una vez y verificar que no suenan duplicadas.
3. Reiniciar, **desbloquear una vez** y no abrir la app; verificar hora y recurrencia. Cambiar zona/hora y actualizar APK; abrir el acceso «próxima alarma» del sistema sin dispararla.
4. Posponer 1, 5 y 30 minutos desde ambas rutas con Doze/ahorro. Revocar permiso exacto y repetir: el intento fallido debe conservar el timbre.
5. Sin red: archivo local, playlist descargada parcialmente, descarga eliminada y playlist remota sin copia. Comprobar tono de respaldo ante cualquier fallo y al terminar la cola.
6. Volumen multimedia cero, tono del sistema inaccesible, silencio/DND, Bluetooth y auriculares. Verificar foco, el WAV empaquetado y la recuperación al pausar/bloquear JS durante música.
7. A sonando mientras se modifica B; B disparada en espera; botones de una sesión antigua. Verificar que Detener no afecta la siguiente sesión y que la pantalla deja de mantenerse encendida.
8. Música/posposición desactivadas, Silenciar durante tono y durante música, temporizador de sueño activo y permisos de notificación/pantalla completa. Verificar el límite solo si se configura un `maxRingMinutes` distinto de cero.

## Descargas y temporizador

El temporizador ya usa `AlarmManager` y una notificación con cronómetro descendente nativo, por lo que el tiempo continúa mostrándose aunque JavaScript se suspenda. La siguiente mejora debe agregar una acción segura de cancelar sincronizada con el store.

Las descargas actuales informan progreso por canción/playlist mientras JavaScript vive, pero no son todavía un trabajo nativo reanudable. Para notificaciones de bytes realmente en tiempo real y continuidad tras cerrar la app, la solución correcta es un `ForegroundService`/WorkManager con cola persistida, reintentos, restricciones Wi-Fi, pausa/reanudación y puente de eventos; no conviene fingir esa garantía con un simple aviso desde JS.

## Alarma musical de iOS mediante Atajos

En **Inicio → Alarmas**, elige una playlist de Subsonic, espera a que termine la preparación, activa **Alarma activa** y decide si quieres mezclar las pistas. La primera activación muestra la guía. Puedes volver a abrirla con **Ayuda para usar Atajos**. Los avisos locales existentes se encuentran bajo **Avisos por notificación**. En iOS 16 se usa la agenda de avisos locales.

### Configurar y probar el horario

1. Pulsa **Configurar hora en Atajos**. Si Atajos abre su pantalla principal, entra en **Automatización** y pulsa **+** o la opción para crear una automatización personal.
2. Elige **Hora del día** y ajusta la hora y la frecuencia. Selecciona **Ejecutar inmediatamente**. En una interfaz con **Preguntar antes de ejecutar**, desactiva esa opción.
3. Pulsa **Siguiente**, elige una automatización vacía, agrega **Reproducir alarma de Subsonic** y pulsa **Listo**. La app aparece en Atajos como **Disaylix**.
4. Prueba con ▶ en el editor si está disponible. También puedes ejecutar el atajo de reproducción desde la sección de Disaylix en la pestaña **Atajos**. Usa **Detener alarma de Subsonic** para terminar la prueba.
5. Programa otra prueba unos minutos más adelante con la pantalla bloqueada y el iPhone desbloqueado al menos una vez desde el último reinicio. Usa una playlist de dos pistas o más para verificar el avance después de la primera. Repite en modo avión tras preparar los archivos. Comprueba el orden original, el aleatorio, detener y que apagar **Alarma activa** deje en silencio el siguiente disparo.

Atajos guarda el horario en el dispositivo. Para cambiarlo, edita esa automatización. Para borrarla, desliza su fila hacia la izquierda y pulsa **Eliminar**. Tras reinstalar, abre Disaylix, prepara y activa la playlist, y comprueba que Atajos sigue resolviendo la acción. [Crear una automatización personal](https://support.apple.com/es-es/guide/shortcuts/-apdfbdbd7123/ios), [Automatización sin confirmación en iOS 18](https://support.apple.com/es-es/guide/shortcuts/apd602971e63/8.0/ios/18.0).

### Compatibilidad revisada

| Pieza | Disponibilidad y alcance |
| --- | --- |
| Workflow | `macos-15`, Xcode 16.4 con SDK de iOS 18.5, Release ARM64 para iPhoneOS y compilación sin firma. El target de la app mantiene iOS 16.0. [Notas de Xcode 16.4](https://developer.apple.com/documentation/xcode-release-notes/xcode-16_4-release-notes) |
| `AppIntent` y `AppShortcutsProvider` | Disponibles desde iOS 16. Los dos atajos de esta función se exponen juntos desde iOS 17. [App Intents](https://developer.apple.com/documentation/appintents/appintent), [AppShortcutsProvider](https://developer.apple.com/documentation/appintents/appshortcutsprovider) |
| `AudioPlaybackIntent` | Disponible desde iOS 17 en la interfaz Swift del SDK de iOS 18.5. El intent de reproducción pertenece al target de la app, cuyo proceso mantiene la cola de audio. [AudioPlaybackIntent](https://developer.apple.com/documentation/appintents/audioplaybackintent), [Ejecución de Playback Intents en el proceso de la app](https://developer.apple.com/documentation/widgetkit/adding-interactivity-to-widgets-and-live-activities) |
| Audio en segundo plano | `Info.plist` ya declara `UIBackgroundModes = [audio]`. `AVAudioSession` usa `.playback`, `.default` y una sesión activa durante la reproducción. El modo permite que continúe el audio al bloquearse la pantalla. [Categoría playback](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playback) |
| Enlace a Atajos | `shortcuts://create-automation` se ha reportado en iOS 18, pero Apple documenta el esquema para abrir la aplicación y para atajos individuales. El botón intenta ese enlace al editor, después `shortcuts://` si iOS rechaza la apertura. La guía manual sirve aunque Atajos abra otra pantalla o no esté instalado. El usuario crea la automatización. [Esquemas públicos de Atajos](https://support.apple.com/en-ie/guide/shortcuts/apda283236d7/ios), [Reporte del enlace al editor](https://www.reddit.com/r/shortcuts/comments/1fdkqaj) |
| AlarmKit | Disponible desde iOS 26. En iOS 18, el disparador musical es una automatización personal y la vía anterior usa notificaciones del sistema. [AlarmKit](https://developer.apple.com/documentation/alarmkit) |

### Persistencia, descargas y reproducción

- `AlarmModule` conecta la interfaz existente con `AlarmConfigStore`. `UserDefaults.standard` conserva `subsonic_alarm_enabled`, `subsonic_alarm_playlist_files`, `subsonic_alarm_shuffle` y los datos de la playlist seleccionada. La configuración empieza desactivada y en el orden original. Ambos intents viven en el mismo target de aplicación.
- La interfaz usa los servicios de Subsonic, `CacheManager` y, sin conexión, la lista de canciones de una playlist registrada como descargada. Las descargas y la caché musical comparten `Documents/music_cache` en iOS. La preparación obtiene una copia dedicada en `Library/Application Support/SubsonicAudio/AlarmPlaylist`. Sus rutas son relativas al contenedor actual. Los archivos admiten lectura después del primer desbloqueo y quedan fuera de la copia de seguridad. [Protección hasta la primera autenticación](https://developer.apple.com/documentation/foundation/fileprotectiontype/completeuntilfirstuserauthentication).
- La preparación reutiliza audio verificado, respeta la preferencia de descarga por Wi-Fi y usa la conversión existente a WAV para contenido Ogg, incluido Opus. Mantén la app abierta hasta que termine. Se omiten pistas que falten o que AVFoundation no pueda leer. La pantalla muestra cuántas pistas están listas. Una actualización sin pistas utilizables conserva la selección previa. Las versiones antiguas se limpian en la siguiente preparación o al quitar la playlist. Borrar la caché normal deja disponible la copia de la alarma.
- `PlaySubsonicAlarmIntent` consulta si la alarma está activa y pide a `AlarmAudioManager` que valide los archivos y arranque la cola local. El gestor aplica el modo aleatorio si se solicita, pausa TrackPlayer y mantiene una cola hasta que termine la playlist. Reanuda tras una interrupción si iOS lo permite y libera la sesión al terminar, al desactivar la alarma o al recibir `StopSubsonicAlarmIntent`. Si el usuario inicia música normal, TrackPlayer recupera la sesión de audio.

### Límites y comprobaciones en iPhone

La política `.alwaysAllowed` permite que los dos intents se ejecuten con el teléfono bloqueado. Atajos y iOS deciden si entregan el disparo y si pueden activar la sesión de audio. Una sesión activa puede continuar con la pantalla bloqueada. Una llamada, un cambio de ruta o la terminación de la app pueden afectar la reproducción. El sonido sale por la ruta multimedia seleccionada y depende de su volumen. La prueba con el teléfono bloqueado, tras un arranque en frío y después de firmar con SideStore sigue pendiente. [Autenticación de App Intents](https://developer.apple.com/documentation/appintents/intentauthenticationpolicy/alwaysallowed), [Interrupciones de audio](https://developer.apple.com/documentation/avfaudio/handling-audio-interruptions).

Esta entrega incluye una revisión estática. Para probarla físicamente, ejecuta **iOS IPA sin firma** desde GitHub Actions sobre la rama que contenga el código. Descarga **SubsonicPlayer-iOS-unsigned**, descomprime el artefacto y abre `SubsonicPlayer-unsigned.ipa` desde **SideStore → My Apps → +**, con LocalDevVPN conectado. Abre Disaylix una vez para que iOS pueda registrar las acciones, y sigue la prueba de horario descrita arriba. [Guía del workflow y SideStore](IOS-GITHUB-ACTIONS.md).
