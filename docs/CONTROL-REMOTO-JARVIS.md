# Reproductor controlado por Jarvis

Actualizado el 10 de septiembre de 2026.

La aplicación registra un reproductor al iniciar sesión en modo nube y con el
motor de audio preparado. Envía su estado y consume las órdenes de la API:
reproducir, pausar, siguiente, anterior, posición, volumen, aleatorio, encolar,
transferir y `probe`. Esta última no modifica el audio: sirve para la prueba de
conexión de la pantalla y confirma todo el recorrido servidor → app → ACK.

La pantalla ahora se llama **Conexiones** y separa cinco responsabilidades: este
reproductor, Jarvis, otras salidas, vinculación avanzada de TV y sesiones con
acceso. Muestra la última actividad y orden, permite probar la conexión y ofrece
tres políticas persistentes:

- **Solo al abrir:** se desconecta al abandonar la app.
- **Al reproducir:** Android la mantiene disponible mientras hay audio sonando.
- **Siempre:** un servicio Android en primer plano mantiene el proceso visible
  mediante una notificación persistente.

En iOS y web solo se ofrece disponibilidad con la app abierta. Crear un token de
Jarvis se presenta como «Token creado», no como prueba de que el asistente esté
conectado. Los errores al consultar sesiones se muestran expresamente. La prueba
de conexión devuelve su resultado en la propia tarjeta y espera hasta 6,5 segundos
después del envío, para cubrir un ciclo de sondeo cuando no hay WebSocket.

La lista «Dónde escuchar» incluye este dispositivo para poder traer la música
de vuelta. También está disponible desde el reproductor. Distingue selección de
destino, transferencia confirmada, fallo y confirmación pendiente.

## Actividad y batería (2026-11-12)

Con WebSocket conectado el agente envía un latido HTTP cada 30 s y consulta
órdenes únicamente al recibir `command`. Usa directamente `device_list` y
`device_state`; abrir Conexiones actualiza la lista por HTTP. El backend de
`Servicios/subsonic-player/playlist-cloud/api` declara 60 s de presencia y verifica
sus sockets con ping/pong cada 15 s; el checkout móvil también declara 60 s.

Si el socket se pierde, las órdenes vuelven al sondeo de 5 s. Los fallos HTTP
aplican esperas de 5, 10, 20, 40 y hasta 60 s; una conexión recuperada restablece
la frecuencia normal. La prueba de 6,5 s cubre el fallback sano, no una red caída
con espera progresiva. Al perder elegibilidad se cancelan todos los timers del
agente. Los diagnósticos no escriben `availabilityMode` en AsyncStorage.

Una hora simulada estable pasa de 2.160 peticiones periódicas a 120 latidos con
socket, sin GET periódicos de órdenes o dispositivos. Se excluyen registro,
tickets de reconexión, cambios de reproducción y ACK. Sin socket se conservan
720 GET de órdenes por hora. Estas cifras cuentan trabajo, no porcentaje de batería.

Jam conserva su sincronización de audio en segundo plano cuando está activada.
La sesión manual sólo conecta con pantalla enfocada y app activa. Su socket
recibe las colas; el respaldo consulta sesión y cola cada 30 s con socket y
15 s sin él (240/480 GET por hora, frente a 3.600). Una cola pausada sin cambios
no se vuelve a publicar; editarla, mover la posición o reanudar sí la publica.

## Archivos

- `src/services/DeviceAgent.ts`: ciclo de conexión y ejecución.
- `src/api/devices.ts`: peticiones autenticadas con timeout.
- `src/store/deviceStore.ts`: política persistente, diagnóstico y último error.
- `src/components/PlaybackDevices.tsx`: lista y acciones.
- `src/services/RemotePlaybackAvailability.ts`: sincroniza la política con Android.
- `src/services/RemotePlaybackTask.ts`: tarea Headless JS ligada al servicio nativo.
- `android/.../remote/RemotePlaybackService.kt`: servicio visible en primer plano.
- `test/device-agent.test.cjs`: pruebas del servicio con reproductor y red falsos.

## Garantías y límites

Una orden caducada no se reproduce. Los ids reclamados se guardan antes del
efecto; repetir una entrega no avanza dos canciones. Si el proceso muere entre
reclamar y ejecutar, el resultado queda interrumpido, sin repetir el efecto.
El fallo de audio se conserva al confirmar para que Jarvis pueda consultarlo.
El resultado se persiste antes de intentar el heartbeat inmediato y el ACK.
Perder la red después de ejecutar no transforma un éxito en fallo. Una pausa
confirma su resultado aunque termine la disponibilidad «Al reproducir». La prueba
`probe` conserva también los errores de audio previos. El WebSocket
usa un ticket opaco de un solo uso y 60 segundos; el token de sesión anual ya no
viaja en la URL del cliente actualizado.

Android no permite que una app vuelva a funcionar después de que el usuario la
fuerza a detener. La notificación por sí sola no mantiene los temporizadores de
React Native: ahora el servicio posee una tarea Headless JS que comparte un único
consumidor con la pantalla. Al detenerse libera esa tarea; los cambios rápidos de
modo se serializan. El servicio es `START_NOT_STICKY`: si el proceso muere no se
promete un arranque sin cuenta ni motor de audio inicializados. Hay que volver a
abrir la aplicación después de una terminación del proceso o «Forzar detención».
El comportamiento al quitar de recientes depende del fabricante. Además, el
sistema puede restringir servicios al aplicar ahorro de batería agresivo.
La transferencia conserva canción y posición, no la cola
entera. Quitar un reproductor no revoca su sesión y puede reaparecer si la app
sigue autenticada.

## Validación y publicación

`npm run test:remote` comprueba duplicados, caducidad, `probe`, pérdida de red tras
ejecutar, cierre de sesión durante una orden, pausa en segundo plano, consumidor
compartido y vida de la tarea Android.
`npx tsc --noEmit` comprueba tipos. La compilación release sigue
[COMPILAR-APK.md](COMPILAR-APK.md).

Se necesita desplegar primero la API de `Servicios/subsonic-player`, instalar el
APK y actualizar Jarvis. La comprobación de audio real sigue pendiente.
El registro central de avances está en
`/srv/projects/Servicios/jarvis/jarvis/docs/avance-integraciones.md`.

Se confirmó además una brecha previa: el emparejamiento de TV por código llama
rutas `/tv/pairing/*` y `/v1/tv/pairing/*` ausentes en esa API. Iniciar sesión
normalmente permite usar el control remoto sin depender de ese emparejamiento.
