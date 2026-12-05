# Control de Android TV desde el celular

Vincula el perfil de Disaylix en la televisión con el QR o código de **Dispositivos** en el celular. Con la misma cuenta en ambos equipos, abre **Control de TV** desde **Dispositivos** o **Dónde escuchar** en el reproductor. Si hay varias televisiones vinculadas, selecciona la que quieres controlar.

El panel muestra la canción y el estado que informa la TV. Permite reproducir, pausar, avanzar, retroceder y elegir entre hasta 30 canciones cercanas a la posición actual de la cola de la TV. Anterior usa el comportamiento habitual del reproductor y puede reiniciar la canción en curso en la primera pulsación. El volumen controla el nivel multimedia de Android TV. Si la salida tiene volumen fijo, el panel indica **Volumen de Disaylix** y ajusta el nivel del reproductor.

## Canal en playlist-cloud

Las rutas usan el middleware Bearer existente. La sesión del celular identifica la cuenta y la sesión creada al vincular el perfil identifica la TV. Las consultas verifican que el destino pertenece a la misma cuenta y que la sesión sigue vigente. Revocar la sesión desde el celular retira esa TV del control.

| Método y ruta | Uso |
| --- | --- |
| `GET /v1/tv-remote` | Lista las televisiones vinculadas de la cuenta. `state: null` indica que el receptor está desconectado. |
| `POST /v1/tv-remote/receiver` | La TV envía `{ receiverId, state, receipt? }` cada 2.5 s. Recibe como máximo una orden y confirma su resultado en el siguiente sondeo inmediato. |
| `POST /v1/tv-remote/:id/command` | El celular envía `{ type }` con `play`, `pause`, `next`, `previous`, `volume` con `direction: -1` o `1`, o `select` con `index` y `queueToken`. La respuesta informa si la TV confirmó, falló, quedó desconectada o no confirmó a tiempo. |
| `DELETE /v1/tv-remote/receiver` | La TV retira el receptor actual mediante `{ receiverId }` al dejar de estar disponible. |

El backend retiene temporalmente una orden por TV. La entrega caduca a los 4 s y la solicitud del celular espera confirmación hasta 8 s. Una orden entregada nunca se devuelve en otro sondeo. Cambiar de perfil, perder la red o reiniciar el receptor invalida las órdenes del receptor anterior. Si se pierde una confirmación, el celular muestra el resultado como incierto y actualiza el estado sin reenviar la orden.

Con el ajuste predeterminado, Disaylix debe estar abierto en la TV. El receptor respeta las opciones de disponibilidad en segundo plano y se retira al cerrar el perfil. Cuando se apaga la TV o se interrumpe la conexión sin aviso, la presencia vence en 9 s desde el último sondeo. Los controles quedan deshabilitados y las órdenes vencidas se descartan. Al volver a conectarse, la TV publica su estado y recibe únicamente órdenes nuevas.

El canal funciona en una sola instancia de playlist-cloud y guarda presencia, cola mostrada y órdenes en memoria. PostgreSQL sigue siendo la fuente de las sesiones vinculadas. Reiniciar la API borra el estado temporal y los siguientes sondeos lo reconstruyen. El canal transporta texto de la canción y controles, sin transmitir audio, credenciales del catálogo ni URLs de streaming.
