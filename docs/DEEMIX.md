# Descargas de Deezer desde la app (módulo deemix)

## Problema

Añadir música al servidor obligaba a salir de la app: entrar a la interfaz web de
deemix desde un navegador, buscar el álbum, descargarlo a una carpeta cualquiera y
después mover los archivos a mano hasta la biblioteca que lee Navidrome. Para el
teléfono eso significaba, en la práctica, no hacerlo nunca.

La vía obvia —añadir un botón "descargar de Deezer" que hable directamente con
deemix— no sirve por dos razones:

1. **La API de Subsonic es cerrada.** No tiene ningún endpoint para esto y nunca lo
   va a tener, así que no hay forma de colgar la función del servidor de música.
2. **El ARL no puede vivir en el teléfono.** Es una cookie de sesión con acceso
   total a la cuenta de Deezer. Si la app la guarda, queda en el almacenamiento del
   dispositivo y viaja en cada petición.

## Arquitectura

El trabajo sucio ocurre en el servidor. La app sólo pide y observa.

```
app (admin)                    playlist-cloud API                deemix
    │  POST /v1/deemix/jobs           │                             │
    │────────────────────────────────►│  1. valida sesión            │
    │                                 │  2. getUser.view → adminRole │
    │                                 │  3. loginArl (ARL cifrado)   │
    │                                 │─────────────────────────────►│
    │  GET /v1/deemix/jobs (sondeo)   │  4. addToQueue               │
    │◄───────────────────────────────►│  5. sondea getQueue          │
    │                                 │                              ▼
    │                                 │  6. mueve archivos    /mnt/AlmacenPro
    │                                 │  7. startScan.view ──► Navidrome
```

El ARL se guarda cifrado (AES-256-GCM) en la base de datos de la API y **nunca se
devuelve a la app**: el endpoint de estado sólo informa de si existe y de si sigue
siendo válido.

## Contrato real de deemix

Está sin documentar y no es lo que aparenta. Esto se determinó probando contra la
instancia real; conviene no volver a deducirlo:

| Qué | Cómo |
|-----|------|
| Buscar | `GET /api/search/?term=&type=track\|album&start=&nb=` |
| Estado de la cola | `GET /api/getQueue` |
| Ajustes | `GET /api/getSettings` |
| Iniciar sesión | `POST /api/loginArl` `{arl}` → `{status, user}` |
| Encolar | `POST /api/addToQueue` `{url, bitrate}` → `{result, errid}` |
| Quitar de la cola | `POST /api/removeFromQueue` `{uuid}` |

Detalles que costaron tiempo:

- **`addToQueue` sí responde**, y en milisegundos. La primera versión asumió que no
  contestaba (porque el WebSocket emite eventos de progreso) y tiraba la respuesta;
  el resultado era que un rechazo inmediato se manifestaba como un job colgado
  durante un minuto con el mensaje inútil «deemix no registró la descarga».
- El **WebSocket** (`ws://host:6595/`, sobres `{key, data}`) sólo sirve para recibir
  eventos. No hace falta: sondear `getQueue` da la misma información con menos
  piezas móviles.
- El `uuid` de la cola **parece** ser `<tipo>_<id>_<bitrate>`, pero calcularlo es una
  trampa. Ver más abajo.
- Los `errid` mezclan estilos de mayúsculas (`CantStream`, `NotLoggedIn`), así que la
  traducción de errores compara en minúsculas; una mayúscula de más dejaba al usuario
  con un código en bruto en pantalla.
- La sesión va por cookie `connect.sid`; el cliente mantiene su propio tarro.

## No predecir el uuid de la cola

El fallo más caro de todos, porque no perdía descargas: las escondía.

Un enlace de **álbum con una sola pista** (un single) no genera
`album_<idAlbum>_<bitrate>` como cabría esperar, sino `track_<idPista>_<bitrate>`,
con tipo `track`. La primera versión calculaba el uuid por adelantado y esperaba a
que apareciera; como nunca llegaba, el job moría a los 60 s con «deemix no registró
la descarga en su cola».

Pero deemix **sí había descargado el archivo**. Simplemente nadie lo adoptó, así que
el mp3 se quedaba en la raíz del volumen de descargas, fuera de toda biblioteca y
sin que Navidrome llegara a verlo nunca. Un error que reporta fallo y a la vez deja
basura invisible es peor que uno que falla del todo.

La solución es no adivinar: se fotografían las claves de la cola **antes** de
encolar y se adopta la entrada nueva que aparezca, sea cual sea su uuid. Si no
aparece ninguna —deemix puede reutilizar una entrada previa en lugar de crearla— se
busca por el uuid esperado y, en último término, por título.

## No cachear un fallo de red como si fuera una respuesta

El acceso a la sección depende de preguntarle a Navidrome si el usuario es admin.
Como esa consulta se repetiría en cada petición, el resultado se guarda cinco
minutos. El error estaba en guardar **también los fallos**: si Navidrome tardaba de
más una sola vez, ese «no se pudo contactar» quedaba fijado y el usuario perdía el
acceso a toda la sección durante cinco minutos, con Navidrome respondiendo
perfectamente —medido: 200 en 500 ms mientras la API seguía negando el paso.

Un fallo de red no contesta a la pregunta que se estaba haciendo; sólo dice que no
se pudo preguntar. Ahora caduca en diez segundos, y sólo las respuestas
concluyentes —es admin, no lo es, no hay credenciales— mantienen los cinco minutos.

Es el mismo patrón que el `AbortError` que daba jobs por fallidos: tratar un
tropiezo momentáneo como un veredicto.

## «Existe» no es lo mismo que «sirve»

La tarjeta para pegar el ARL se mostraba sólo cuando el estado decía que **no
había** ninguno guardado. Parecía correcto: puesto uno, el formulario sobra.

No lo es, porque el ARL caduca sin dejar de existir. En cuanto la sesión de Deezer
se cayó, deemix empezó a contestar «no tiene sesión de Deezer activa; vuelve a
guardar el ARL» y el usuario se encontró con que **la app no tenía dónde pegarlo**:
el estado seguía diciendo `hasArl: true`, así que el único campo capaz de arreglarlo
estaba oculto precisamente por la condición que el fallo hacía cierta. El endpoint
de borrado (`DELETE /v1/deemix/arl`) existía en el cliente desde el principio, pero
ninguna pantalla lo llamaba.

Ahora la tarjeta está siempre: con ARL guardado muestra la cuenta y ofrece
**Cambiar** y **Quitar**; el ARL compartido del servidor sólo se puede reemplazar,
no borrar. La regla general es que un indicador de presencia no debe gobernar el
acceso a la única acción que repara la ausencia de validez.

## Decisiones y alternativas descartadas

**No se tocan los ajustes globales de deemix.** La opción evidente para dirigir cada
descarga a su biblioteca era cambiar `downloadLocation` antes de cada job. Se
descartó: es estado global compartido, y quien esté usando la interfaz web de deemix
en ese momento se lleva las descargas a una carpeta que no eligió. En su lugar el
worker lee las rutas reales del campo `files[]` del job terminado y mueve **sólo
esas**. Las descargas que otras personas hagan por su cuenta quedan intactas.

**El movimiento respeta los álbumes ajenos.** Se mueven los directorios de álbum del
job, no la carpeta del artista, porque ahí pueden convivir álbumes de otras
descargas. La carátula del artista, que vive un nivel más arriba, se mueve archivo
por archivo. Un fichero que cuelgue directamente de la raíz de descargas se trata
como suelto: mover ese directorio arrastraría material ajeno.

**Las calidades las dicta la cuenta, no el usuario.** Deezer rechaza con
`CantStream` cualquier calidad por encima del plan contratado. El login devuelve
`can_stream_hq` y `can_stream_lossless`, así que la API ofrece únicamente las
opciones viables y rechaza el resto al encolar, no un minuto más tarde. Con cuenta
gratuita eso deja sólo MP3 128.

**El permiso lo decide Navidrome.** El rol local de la app (`app_users.role`) no se
usa para esto: se consulta `getUser.view` contra el Navidrome del propio usuario y
se exige `adminRole`. Un rol guardado en la base de datos de la app es más fácil de
manipular que la fuente de la verdad.

**Los jobs viven en PostgreSQL.** Podían haber sido estado en memoria del worker,
pero así sobreviven a un reinicio de la API, se ven desde cualquier dispositivo y
dejan historial de errores. Al arrancar, los que quedaron a medias se marcan como
fallidos en vez de quedar colgados para siempre.

**Un job cada vez.** El servidor de deemix tiene una sola sesión de Deezer: dos
descargas en paralelo con ARL distintos se pisarían. El worker los serializa.

## Importar playlists de Spotify

Ya disponible en móvil, con dos acciones sobre el mismo CSV de Exportify:

- **Descargar faltantes**: resuelve cada fila contra Deezer y encola lo que no esté
  en la biblioteca.
- **Crear playlist**: arma la lista en Navidrome con las canciones que ya tienes, sin
  descargar nada. Se rellena por lotes de 100 porque 500 identificadores no caben en
  la query de `createPlaylist`.

Los CSV de Exportify **no traen ISRC**, que sería el identificador común entre
Spotify y Deezer. Hay que decidir por título, artista y duración, y la duración es
lo que sostiene el invento: descarta versiones en vivo, remixes y covers ajenos.

Precisión medida sobre listas reales (muestras de 40):

| Lista | Resueltas | Sin encontrar |
|-------|-----------|---------------|
| Secular, 416 temas | 98 % | 2 % |
| Alabanzas, 516 temas | 85 % | 15 % |

Cero falsos positivos en 80 casos. Ante la duda **no descarga**: la fila sale en el
informe final para buscarla a mano. El hueco del 15 % en música cristiana en español
es cobertura del catálogo de Deezer, no fallo del emparejado.

Dos reglas que salieron de los datos y no del diseño:

- Si el título es exacto y la duración cuadra a menos de 2 s, el nombre del artista
  deja de decidir. Sin esto, «Usted» de **PXNDX** no encontraba la misma grabación
  publicada en Deezer como **Panda**: la banda se renombró.
- Exportify escribe la cadena literal `"undefined"` cuando el playlist no son
  canciones (audiolibros, podcasts). Sin filtrarla, el sistema buscaba en Deezer la
  palabra «undefined» una vez por fila.

Antes de encolar se comprueba con `search3` si la canción ya está en la biblioteca.
En una lista propia eso salta la mayoría: de un recorte de 8 filas, 7 ya estaban.

Resultado real reconstruyendo las dos listas con la biblioteca ya poblada:
MIS ALABANZAS 455 de 516, Chambilla 375 de 416.

## Navegar el catálogo

Además de buscar canciones y álbumes se puede buscar **artistas**, entrar a su
discografía y abrir cada álbum con su lista de pistas, descargando el álbum entero
o canciones sueltas.

deemix no expone endpoints de artista ni de álbum —sólo búsqueda—, así que la
discografía y el tracklist salen de la API pública de Deezer.

Lo que hace útil la navegación es que **marca lo que ya tienes**. Consultar Navidrome
álbum por álbum sería inviable (Mägo de Oz tiene 60 en Deezer), así que basta una
consulta por vista: `search3` con `albumCount` alto para la discografía, y `getAlbum`
para las pistas. La discografía de 59 álbumes tarda 1.1 s.

En móvil, el botón físico de atrás sube un nivel del catálogo antes de abandonar la
pantalla: sin eso, salir de un álbum cerraba toda la sección.

## Particularidades de la versión móvil

Lo que cambia respecto a la web no es la lógica, sino el entorno:

- **El sondeo se suspende en segundo plano.** Las descargas corren en el servidor;
  seguir preguntando desde el teléfono mientras la app no está visible sólo gasta
  batería y datos. `AppState` corta el temporizador al salir y lo reanuda al volver.
  Desde el 2026-11-12 también se exige foco de pantalla. Cada suspensión o reinicio
  invalida el ciclo anterior: una respuesta tardía no consulta importaciones ni
  programa otro timeout. Las descargas del servidor continúan. En una hora
  simulada, los 180 sondeos en reposo o 1.440 con trabajos activos pasan a cero
  fuera de primer plano; con pantalla activa se conserva la frecuencia.
- **`FlatList` en vez de lista completa**, con los controles como cabecera y la cola
  como pie, para no renderizar resultados fuera de pantalla.
- **`KeyboardAvoidingView`** y `Keyboard.dismiss()` al buscar o guardar el ARL: el
  campo del ARL queda tapado por el teclado en pantallas cortas.
- **Safe area** en la cabecera y áreas táctiles de 40 px mínimo con `hitSlop`.
- **Deslizar para refrescar** revalida estado y cola de una vez.

## Archivos

| Archivo | Responsabilidad |
|---------|-----------------|
| `src/api/deemix.ts` | Cliente HTTP del módulo. Sin estado ni dependencias de plataforma. |
| `src/store/deemixStore.ts` | Estado, preferencias persistidas y sondeo consciente de `AppState`. |
| `src/screens/DeemixScreen.tsx` | Interfaz: alta del ARL, destino, calidad, búsqueda y cola. |

El backend vive en `/srv/projects/Servicios/subsonic-player`, **bajo control de
versiones con Git**: `playlist-cloud/api/src/deemix.js` (módulo y worker) y
`deemix-match.js` (emparejado del CSV, funciones puras). La copia de `Personales/playlist-cloud` no es la API activa.

## Limitaciones conocidas

- **El ARL caduca** (meses, o al cambiar la contraseña de Deezer o cerrar sesiones).
  Cuando ocurre hay que pegarlo de nuevo desde la tarjeta «Cuenta de Deezer».
- **No se descargan artistas completos**; hay que elegir álbumes o canciones.
- **Sin notificación al terminar.** Si la app está cerrada, el usuario se entera al
  volver a abrirla. La infraestructura de notificaciones de
  [DESCARGAS-EN-SEGUNDO-PLANO.md](DESCARGAS-EN-SEGUNDO-PLANO.md) es para descargas
  locales al dispositivo, no para jobs del servidor.
- **Los archivos existentes no se sobrescriben** (`overwriteFile: 'n'` en deemix):
  volver a pedir algo ya descargado termina sin mover nada y el job lo indica.

## Recuperación del acceso (2026-11-06)

La comprobación de permisos se ejecuta desde el navegador raíz tanto en teléfono
como en web. Antes dependía de Inicio o de la barra lateral de escritorio: en la
web móvil podía no ejecutarse, y un error temporal se guardaba como una denegación
durante toda la sesión.

Los errores de red y los fallos transitorios de Navidrome se reintentan a los
15 segundos con la app visible. Volver al primer plano, recuperar la conexión y
refrescar Inicio también vuelven a comprobar el acceso. Una respuesta antigua no
puede sobrescribir la sesión de otra cuenta y las solicitudes simultáneas se
comparten. El servidor sigue exigiendo el permiso de administrador en cada operación.

La regresión se verifica con `node --test test/deemix-access.test.cjs`: recuperación
tras timeout, permiso denegado, cambio de cuenta, deduplicación, modo local y red.
