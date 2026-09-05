# Reproductor controlado por Jarvis

Avance del 4 de septiembre de 2026.

La aplicación registra un reproductor al iniciar sesión en modo nube y con el
motor de audio preparado. Envía su estado y consume las órdenes de la API:
reproducir, pausar, siguiente, anterior, posición, volumen, aleatorio, encolar
y transferir. Al salir de primer plano o cerrar sesión se desconecta.

En Dispositivos aparece la lista de reproductores, con nombre, disponibilidad
y selección del destino. Se conserva el nombre asignado tras reconectar.
Las sesiones y «Conectar Jarvis» siguen en esa pantalla como controles separados.

## Archivos

- `src/services/DeviceAgent.ts`: ciclo de conexión y ejecución.
- `src/api/devices.ts`: peticiones autenticadas con timeout.
- `src/store/deviceStore.ts`: disponibilidad y último error.
- `src/components/PlaybackDevices.tsx`: lista y acciones.
- `test/device-agent.test.cjs`: pruebas del servicio con reproductor y red falsos.

## Garantías y límites

Una orden caducada no se reproduce. Los ids reclamados se guardan antes del
efecto; repetir una entrega no avanza dos canciones. Si el proceso muere entre
reclamar y ejecutar, el resultado queda interrumpido, sin repetir el efecto.
El fallo de audio se conserva al confirmar para que Jarvis pueda consultarlo.

Mantener la app en primer plano es requisito de esta versión. No se añadió un
servicio Android para recibir órdenes con la aplicación cerrada. La transferencia
conserva la canción y posición, no la cola entera. Quitar un reproductor no revoca
su sesión y puede reaparecer si la aplicación sigue abierta.

## Validación y publicación

`npm run test:remote` comprueba duplicados, caducidad, error de audio y suspensión.
`npx tsc --noEmit` comprueba tipos. La compilación release sigue
[COMPILAR-APK.md](COMPILAR-APK.md).

Se necesita desplegar primero la API de `Servicios/subsonic-player`, instalar el
APK y actualizar Jarvis. La comprobación de audio real sigue pendiente.
El registro central de avances está en
`/srv/projects/Servicios/jarvis/jarvis/docs/avance-integraciones.md`.

Se confirmó además una brecha previa: el emparejamiento de TV por código llama
rutas `/tv/pairing/*` y `/v1/tv/pairing/*` ausentes en esa API. Iniciar sesión
normalmente permite usar el control remoto sin depender de ese emparejamiento.
