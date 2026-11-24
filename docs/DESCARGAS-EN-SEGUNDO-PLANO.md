# Descargas en segundo plano con notificación de progreso

> Actualizado el 12 de noviembre de 2026: la descarga ya informa de bytes, se
> cancela al momento y se retoma al reabrir la app. Cómo se guardan los archivos,
> la cola y la cuota están en [CACHE-Y-DESCARGAS.md](./CACHE-Y-DESCARGAS.md).

## Problema

El bucle de descarga vive en JavaScript (`src/store/downloadStore.ts`): recorre las
canciones, llama a `CacheManager.downloadSong` y va guardando el índice en
AsyncStorage. Mientras la app está visible eso funciona, pero al salir de ella
Android deja de tener motivos para mantener vivo el proceso: el sistema congela o
mata la app y la descarga se queda a medias, sin ningún aviso. El usuario sólo
descubría el corte al volver a abrir la pantalla de Descargas.

Un `setTimeout` o un simple `AppState` no arreglan esto. En Android la única forma
soportada de decir "sigo trabajando, no me mates" es un **servicio en primer
plano**, y un servicio en primer plano obliga —por diseño de la plataforma— a
mostrar una notificación. Las dos cosas que pedía la mejora, seguir descargando
fuera de la app y ver el progreso, se resuelven con la misma pieza.

## Flujo implementado

1. El usuario lanza la descarga de una canción o de una playlist desde la app.
2. `downloadStore` llama a `showDownloadNotification(...)` con el estado actual.
3. `DownloadNotificationModule` arranca `DownloadNotificationService` en primer
   plano (`foregroundServiceType="dataSync"`).
4. El servicio publica la notificación persistente. Mientras esté activa, el
   proceso —y con él el contexto JS y el bucle de descarga— sigue vivo aunque la
   app esté en segundo plano o fuera de la pantalla.
5. Cada canción completada vuelve a llamar al servicio y **actualiza** la misma
   notificación (`setOnlyAlertOnce`, sin sonido ni vibración).
6. Al terminar, el servicio se retira y deja un aviso descartable con el resumen
   (`3 de 20 canciones`, errores incluidos).

### Reparto de responsabilidades

| Pieza | Responsabilidad |
| --- | --- |
| `downloadStore` | Decide *qué* se descarga y cuál es el estado. |
| `downloadNotifications.ts` | Traduce ese estado a llamadas nativas; no-op en iOS/web. |
| `DownloadNotificationModule` | Puente y política de arranque/plan B. |
| `DownloadNotificationService` | Construye y mantiene la notificación; mantiene vivo el proceso. |

El store no sabe qué es un canal de notificación y el servicio no sabe qué es una
playlist. Añadir más adelante otro tipo de descarga (un álbum, una sincronización
automática) no toca el código nativo.

## Detalles que no son evidentes

### Un solo reconciliador, no llamadas sueltas

Cada punto que cambia `currentDownload` o `playlistDownloadProgress` llama a
`syncDownloadNotification()`, que lee el estado y decide qué mostrar. La
alternativa —un `show()` al empezar y un `hide()` al terminar en cada sitio— tiene
un fallo real: si el usuario descarga una canción suelta mientras baja una
playlist, el `hide()` de la canción borraría la notificación de la playlist, que
sigue en curso. Con el reconciliador la playlist manda mientras exista, porque es
la que tiene progreso real que enseñar.

### Barra determinada sólo cuando hay algo que contar

Las playlists muestran `n/total` sobre el número de canciones, y el texto añade
el porcentaje de la canción en curso. Una canción suelta muestra barra
determinada con «3.2 MB de 8.5 MB» cuando el servidor anuncia el tamaño; si no lo
anuncia (por ejemplo, al transcodificar) la barra es indeterminada y solo se
muestran los megabytes recibidos. Inventar un porcentaje sería peor que no
mostrarlo. La notificación se actualiza como mucho una vez por segundo.

### Cancelar corta la canción en curso

El botón **Cancelar** de la notificación emite el evento
`DownloadNotificationCancelRequested` a JS, que entra por el mismo
`cancelPlaylistDownload()` que el botón de la app: una sola ruta de cancelación.
La transferencia de la canción en curso se corta en la capa nativa, su temporal
se borra y las playlists que esperaban turno también se cancelan. Si no hay
contexto JS vivo cuando llega el toque, el servicio se limita a retirarse solo.

### Plan B cuando Android bloquea el arranque

Desde Android 12 una app en segundo plano no puede arrancar un servicio en primer
plano (`ForegroundServiceStartNotAllowedException`). Puede ocurrir con la
sincronización automática de playlists. En ese caso el módulo captura la
excepción y publica una notificación normal con el mismo contenido: se pierde la
protección del proceso, pero no el aviso al usuario.

### Notificaciones huérfanas

Si el sistema mata el proceso, la notificación puede sobrevivir mostrando un
progreso congelado. `loadDownloads()` la retira al arrancar, cuando por definición
todavía no hay nada descargando.

## Archivos

```text
android/app/src/main/java/com/subsonic/player/download/
  DownloadNotificationService.kt   servicio foreground + construcción de la notificación
  DownloadNotificationModule.kt    puente JS ↔ servicio, emisión del evento de cancelación
  DownloadNotificationPackage.kt   registro del módulo
src/services/downloadNotifications.ts   wrapper tipado, no-op fuera de Android
src/store/downloadStore.ts              syncDownloadNotification() y puntos de llamada
```

Cambios de configuración:

- `AndroidManifest.xml`: permiso `FOREGROUND_SERVICE_DATA_SYNC` y declaración del
  servicio con `android:foregroundServiceType="dataSync"`.
- `app.json`: el mismo permiso, para que un `prebuild` futuro no lo pierda.
- `MainApplication.kt`: alta de `DownloadNotificationPackage`.
- Canal `subsonic_downloads_v1`, importancia baja, sin sonido ni vibración: es
  información de fondo, no una alerta.

## Casos que deben probarse en dispositivo real

- Descargar una playlist larga y salir de la app; volver al cabo de varios
  minutos y comprobar que siguió y que la notificación avanzó.
- Descargar con la pantalla apagada.
- Cancelar desde la notificación y desde la app; comprobar que el conteo de
  canciones ya guardadas es coherente en ambos casos.
- Denegar `POST_NOTIFICATIONS`: la descarga debe seguir funcionando en segundo
  plano aunque no se vea la notificación.
- Matar la app desde recientes durante una descarga y volver a abrirla: no debe
  quedar ninguna notificación de progreso congelada.
- Descargar una canción suelta mientras baja una playlist.

## Limitaciones conocidas

1. Android 15 limita los servicios `dataSync` a unas 6 horas diarias acumuladas.
   Es de sobra para descargas normales; no lo es para volcar una biblioteca
   entera de una sentada.
2. El progreso por bytes depende de que el servidor envíe `Content-Length`; sin
   él solo se conocen los bytes recibidos.
3. La descarga sigue viviendo en JS. Un `WorkManager` nativo sobreviviría incluso
   al cierre del proceso, pero obligaría a duplicar en Kotlin la lógica de caché,
   validación e índice que hoy está en `CacheManager`. Lo que queda a medias se
   retoma al reabrir la app.
4. Sólo Android. En iOS haría falta `URLSession` en modo background, que es un
   diseño distinto y no comparte esta implementación.
