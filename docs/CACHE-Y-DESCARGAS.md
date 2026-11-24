# Caché de audio y descargas

Fecha: 12 de noviembre de 2026

Cómo se guarda la música en el teléfono, qué garantiza y qué no. Sustituye la
descripción anterior de la caché (índice LRU con límite fijo de 1 GB y
comprobación por tamaño). La parte de notificación y servicio en primer plano
sigue en [DESCARGAS-EN-SEGUNDO-PLANO.md](./DESCARGAS-EN-SEGUNDO-PLANO.md).

## Qué fallaba

- **Canciones cortadas.** La descarga se escribía directamente en el archivo
  definitivo y se daba por buena si pesaba más de 64 KiB. Si Android mataba la
  app a media descarga, el trozo quedaba ahí y se reproducía después como si
  estuviera completo. Una página de error de más de 64 KiB también pasaba, y un
  audio corto legítimo no.
- **Cancelar no cancelaba.** La transferencia nativa seguía hasta el final y el
  seguimiento se borraba antes, así que el parcial se volvía reproducible. Saltar
  de pista podía tumbar una descarga pedida a mano de esa misma canción.
- **Precarga sin freno.** El «límite de 4» esperaba a que cada descarga
  *empezara*, no a que terminara: al iniciar una lista arrancaban 25 a la vez.
- **Índice frágil.** Cada alta, acceso o borrado releía y reescribía el array
  completo sin exclusión; dos descargas que terminaban juntas se pisaban.
- **Registro en un solo valor de AsyncStorage**, reescrito por cada canción.
  Android no puede leer filas de más de ~2 MB: con una biblioteca descargada
  grande el registro dejaba de leerse y las descargas aparecían vacías.
- **Cuota mal contada.** Las descargas del usuario contaban para el límite de la
  caché automática; con más de 1 GB descargado, todo lo cacheado al reproducir se
  borraba enseguida.

## Reglas del diseño

1. **Un archivo en `music_cache/` está completo.** Se descarga a
   `music_cache/.tmp/<nombre>.<único>.part` y solo se mueve a su nombre
   definitivo después de validarlo. Si el proceso muere, queda un temporal, que
   se borra en el siguiente arranque.
2. **Una sola cola de descargas** con límite global.
3. **El índice vive en memoria** con un único escritor.
4. **La cuota solo cuenta la caché automática.**

## Piezas

| Archivo | Responsabilidad |
| --- | --- |
| `src/services/audioDownload.ts` | Transporte (progreso, cancelación real, cabeceras) y validación pura de lo recibido. |
| `src/services/cacheIndex.ts` | Índice en memoria, guardado agrupado y en serie. |
| `src/services/CacheManager.ts` | Arranque, cola, publicación atómica, cuota y carátulas. |
| `src/services/documentStorage.ts` | Documentos JSON grandes en archivo, con puntero en AsyncStorage. |
| `src/store/downloadStore.ts` | Qué pidió el usuario: registros, cola de playlists, pausas y reanudación. |

`audioDownload.ts` es el único que conoce la API legacy de `expo-file-system`
(`createDownloadResumable`). La API nueva (`File.downloadFileAsync`) no informa
de bytes ni se puede cancelar. Si Expo retira la legacy, se cambia ese módulo.

## Validación de una descarga

Antes de publicar un temporal se comprueba, en este orden:

1. Estado HTTP 200. Un 5xx, 408 o 429 se reintenta; un 4xx no.
2. `Content-Type` que no sea texto, JSON, XML o un manifiesto HLS/DASH.
3. Si el servidor anuncia `Content-Length`, el archivo mide exactamente eso.
4. Los primeros bytes no son texto (`<`, `{`, `[`, `#EXT`). Subsonic responde sus
   errores con HTTP 200 y cuerpo XML o JSON.
5. Tamaño mínimo de 256 bytes.

Hasta dos reintentos con espera de 1,5 s y 5 s, cancelables. Una respuesta que
no va a cambiar (permiso denegado, error en texto) no se reintenta. El motivo del
último fallo queda disponible para el diagnóstico de la pantalla de Descargas.

No se valida el formato de audio concreto: rechazar por una firma desconocida
dejaría sin descargar formatos poco comunes. Tampoco hay suma de verificación,
porque Subsonic no la ofrece.

## Cola de descargas

- Como mucho **3 transferencias** a la vez; de ellas, **2 de caché automática**.
- Dos prioridades. `user`: descargas pedidas y precarga del gusanito. `auto`:
  lo que se guarda al reproducir. Lo del usuario pasa delante.
- Las peticiones de la misma canción comparten un solo trabajo. Si una precarga
  ya está en curso y el usuario pide esa canción, el trabajo pasa a ser suyo.
- `cancelDownload(id)` solo cancela caché automática. Para cancelar algo pedido
  por el usuario hace falta `{ force: true }` (quitar la descarga, cancelar la
  playlist).
- Un trabajo cancelado sigue registrado hasta que la transferencia nativa
  termina de cortarse. Una petición nueva de la misma canción espera a eso.
- Como mucho **6 trabajos automáticos en espera**; lo que llegue de más se
  descarta. Al cambiar de lista de reproducción se vacía esa espera.

El reproductor precarga las **3 canciones siguientes** (antes 25) y repone la
ventana en cada cambio de pista. No hay caché automática con datos móviles,
conexiones de pago ni mala señal.

## Cuota y desalojo

- La cuota de la caché automática es configurable en Descargas: 500 MB, 1 GB,
  **2 GB (por defecto)**, 5 GB o sin límite.
- Al superarla se borra primero lo que hace más tiempo que no se escucha.
- Las descargas del usuario están protegidas: ni se borran ni cuentan.
- No se desaloja nada hasta que `downloadStore` ha cargado cuáles son las
  descargas, para no borrar una por no saber todavía que lo es.
- Si un archivo no se puede borrar, sigue en el índice: la cuenta no miente.

## Arranque

`CacheManager.init()` se ejecuta una vez:

1. Borra `music_cache/.tmp/`.
2. Carga el índice.
3. **Verificación única** del contenido heredado (ver abajo).
4. Reconcilia índice y disco: quita entradas sin archivo y adopta archivos
   completos sin anotar. Deja en memoria un mapa nombre → tamaño.

A partir de ahí, saber si una canción está en local es una consulta en memoria.
Antes eran hasta 13 comprobaciones en disco por canción, y validar las descargas
al arrancar recorría el disco dos veces por cada una.

### Verificación única de lo heredado

Los archivos escritos por versiones anteriores podían ser descargas cortadas. La
primera vez que arranca esta versión:

- Se **conserva** un archivo si su tamaño coincide con uno registrado al terminar
  su descarga: el del índice de caché o el del registro de descargas de cualquier
  cuenta.
- Se **borra** el resto. Es caché que se vuelve a bajar sola, o una descarga cuyo
  archivo no coincide con lo registrado; esas aparecen en Diagnóstico con un
  botón para repetirlas.
- Si el índice o los registros **no se pueden leer**, no se borra nada, se sigue
  con la regla antigua del tamaño y se reintenta en el siguiente arranque.

La marca `@music_cache_layout = 3` evita repetirla.

## Registro de descargas

- Las canciones y las playlists descargadas se guardan como documentos en
  `app_documents/`, por cuenta. En AsyncStorage solo queda un puntero. Se escribe
  un archivo nuevo completo y después se cambia el puntero, igual que el diario
  de escuchas.
- Las claves antiguas (`@downloaded_songs:<cuenta>`,
  `@downloaded_playlists:<cuenta>`) se migran en la primera carga y se retiran
  solo cuando el documento ya está escrito.
- Los guardados se agrupan: una playlist de 500 canciones ya no son 500
  reescrituras del registro completo.
- Cada canción guarda cómo llegó (`via: 'song' | 'playlist'`). Los registros
  anteriores no lo tienen y se tratan como pedidos sueltos.
- `loadDownloads()` lee una sola vez por cuenta; las llamadas repetidas
  (arranque, sesión, alarmas) no vuelven a leer.

## Descarga de playlists

- Las playlists se descargan **de una en una**; las demás esperan turno. Pedir
  otra vez una que ya está en curso no lanza otro bucle.
- Cancelar corta la canción en curso al momento.
- **Pendientes.** La lista de playlists sin terminar se guarda en
  `@download_pending:<cuenta>`. Al reabrir la app se retoman solas si la red no es
  de datos móviles ni de pago; con datos móviles hay que pulsar «Reanudar ahora».
- **Pausas.** Si se va la red a media playlist, queda en pausa en lugar de llenar
  el diagnóstico de errores. Con «Descargar solo con Wi-Fi» activo, se pausa al
  pasar a datos y se retoma sola al volver el Wi-Fi.
- No se bloquea de antemano por «sin internet»: un servidor en la red local
  funciona aunque el teléfono no tenga salida a internet.
- Quitar una playlist ofrece liberar su audio. Solo se borra lo que entró con esa
  playlist y que no usa otra playlist descargada; lo pedido aparte se queda.
- Las letras se marcan como disponibles sin conexión solo si quedaron guardadas.
  La opción vale también para canciones sueltas y completa las que ya estaban
  descargadas al repetir la descarga.

## Posición de reproducción

El guardado de la sesión se reprogramaba con cada evento de progreso (uno por
segundo), así que nunca se ejecutaba mientras sonaba la música: tras un cierre
abrupto se volvía a la posición del último cambio de pista o pausa. Ahora hay un
punto de control de la posición cada 15 s en una clave pequeña aparte
(`playback_position_v1`); la cola completa se sigue guardando solo cuando cambia.

## Pruebas

```bash
npm run test:cache
# test/cache-playback.test.cjs   2
# test/cache-download.test.cjs  24
# test/download-store.test.cjs  16
```

Usan un sistema de archivos, un transporte y un AsyncStorage simulados en memoria
(`test/fake-storage.cjs`). Las transferencias no terminan solas: la prueba decide
cuándo llegan bytes, cuándo acaban y con qué respuesta.

## Qué probar en el teléfono

Nada de esto se ha ejecutado en un dispositivo.

1. **Actualizar encima de la versión anterior** con descargas existentes: deben
   seguir todas en la lista y reproducirse sin red. Si alguna aparece en
   Diagnóstico como incompleta, repetirla.
2. Descargar una canción grande y **cerrar la app a la mitad**; reabrir sin red:
   la canción no debe aparecer como descargada ni reproducirse cortada.
3. Descargar una canción mientras suena y **saltar de pista varias veces**: la
   descarga debe terminar.
4. Playlist larga: progreso por canción y porcentaje en la notificación;
   **Cancelar** corta al momento.
5. Poner modo avión a media playlist y quitarlo: queda en pausa y se retoma.
6. Activar «Descargar solo con Wi-Fi», pasar a datos móviles y volver al Wi-Fi.
7. Iniciar una lista larga y cambiarla pronto: no deben quedar decenas de
   descargas en curso.
8. En Descargas → Almacenamiento: los tamaños tienen sentido, «Limpiar» la caché
   automática no borra descargas, y bajar el límite libera espacio.
9. Cerrar la app a la fuerza a media canción y reabrir: la posición recuperada no
   debe distar más de unos 15 s.

## Límites conocidos

- **Las descargas siguen viviendo en JavaScript.** El servicio en primer plano
  mantiene vivo el proceso, pero si Android lo mata, la descarga se corta y se
  retoma al reabrir la app. Un descargador nativo (WorkManager) queda fuera.
- **No se reanuda a mitad de archivo.** Una canción interrumpida empieza de
  nuevo; hacerlo con `Range` exige validar que el archivo del servidor no cambió.
- **La caché no distingue servidor ni cuenta.** Dos servidores con el mismo id de
  canción comparten archivo, y «Eliminar todas» borra el audio de todas las
  cuentas. Es la etapa pendiente.
- **No se detecta que el servidor reemplazó una canción** conservando su id.
- La cola nativa no cambia a la copia local cuando termina una precarga: si se
  pierde la red, una pista que se encoló con URL remota puede fallar.
- Las carátulas no tienen cuota; se pueden limpiar a mano desde Descargas.
- Volver a una versión anterior de la app no ve el registro de descargas nuevo
  (los archivos de audio siguen en el teléfono).
