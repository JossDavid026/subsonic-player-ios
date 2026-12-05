# Control de Android TV desde el celular

Vincula el perfil de Disaylix en la televisión con el QR o código de **Dispositivos** en el celular. Con la misma cuenta en ambos equipos, abre **Control de TV** desde **Dispositivos** o **Dónde escuchar**. Si hay varias televisiones, selecciona la que quieres controlar.

El panel permite reproducir, pausar, avanzar, retroceder y elegir entre hasta 30 canciones cercanas a la posición actual de la cola. Anterior respeta el comportamiento del reproductor y puede reiniciar la canción en curso en la primera pulsación. El volumen ajusta el nivel multimedia de Android TV y usa el nivel de Disaylix si la salida tiene volumen fijo.

## Canal de dispositivos

Usa la API de playlists en producción y la sesión de cada dispositivo. La TV se registra con las capacidades de cola, volumen y protocolo 2. Publica el estado y consume las órdenes mediante el mismo agente que usa el teléfono. Revocar la sesión de TV también retira su dispositivo.

| Método y ruta | Uso |
| --- | --- |
| `GET /v1/devices` | Lista dispositivos de la cuenta, presencia y estado. |
| `PUT /v1/devices/:deviceId/queue` | La TV publica su cola y recibe una revisión. |
| `POST /v1/devices/:deviceId/command` | El celular envía `{ command, payload }` y recibe el identificador de la orden. |
| `GET /v1/devices/commands` | La TV consulta las órdenes de su sesión. WebSocket avisa de nuevas órdenes y se usa sondeo cuando se desconecta. |
| `POST /v1/devices/commands/:id/ack` | La TV confirma la ejecución o el fallo. |
| `GET /v1/devices/commands/:id` | El celular consulta el resultado de la orden. |

Para saltar a una canción, el panel obtiene la cola por `GET /v1/devices/:deviceId/queue` y envía `queueJump` con `index` y `revision`. La TV rechaza la selección si la cola cambió. El agente conserva la confirmación en almacenamiento local para que una reconexión no ejecute dos veces la misma orden.

Con el ajuste predeterminado, Disaylix debe estar abierto en la TV. El canal usa una ventana de presencia de 60 s y una caducidad de órdenes de 120 s. Si el celular no recibe la confirmación a tiempo, muestra el resultado como incierto y actualiza el estado sin reenviar la orden. En Radio privada la TV oculta la canción y la cola y rechaza las órdenes de reproducción remota.
