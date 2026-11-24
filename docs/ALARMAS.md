# Alarmas Android

Implementación revisada el **2026-11-12**. Verificada con Node y TypeScript; **pendientes la compilación Kotlin y las pruebas en teléfono**. Las comprobaciones de fuentes Kotlin en Node validan contratos, no ejecutan Android.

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

Pendientes: iOS, selector de tonos, subida gradual de volumen, sonidos simultáneos y validación de Direct Boot. La concurrencia con acciones manuales del reproductor o comandos remotos ajenos a alarmas puede cambiar la cola; en ese caso se conserva/recupera el tono en lugar de confirmar música ajena.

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
