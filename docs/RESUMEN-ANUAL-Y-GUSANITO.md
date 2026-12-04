# Resumen anual y gusanito

Versión 1.6.0 (Android, código 10). Septiembre de 2026.

Actualización del juego: 1.6.1 (código 11).

Rediseño visual del juego: 1.6.2 (código 12).

## Dónde encontrarlos

- **Inicio → Tu año en música:** avance del año, minutos, canciones, artistas,
  géneros disponibles y actividad por mes. Permite compartir un resumen de texto.
- El **1 de diciembre** la tarjeta presenta el resumen anual. Los datos de
  diciembre siguen sumando hasta cerrar el año; durante enero se destaca el año
  anterior. El selector conserva acceso a los años registrados.
- **Playlist → Cómete la playlist:** juego con las canciones de esa lista. Cada
  portada comida inicia la canción correspondiente y hace crecer el gusanito.

## Qué se registra

El registro comienza con esta actualización. Cuenta el avance real de audio:
pausas, cargas y saltos de posición no generan minutos. Una reproducción entra
en las favoritas después de 30 segundos o la mitad de una canción de menos de un
minuto. Las escuchas más breves sí aportan su tiempo real.

El servicio de TrackPlayer registra también con la pantalla bloqueada. Guarda
lotes de unos diez segundos y descarga lo pendiente al pausar, cambiar de pista
o pasar a segundo plano. Un cierre abrupto puede perder la fracción todavía no
guardada. El cambio de medianoche reparte el tiempo entre los días locales, también
cuando cambia el año.

Las estadísticas antiguas estimaban la duración completa al iniciar una pista.
Se conservan para las recomendaciones históricas de Inicio, pero no se incorporan
como minutos reales de un año.

## Cuenta y sincronización

Todos los dispositivos con esta versión de la app y la misma cuenta suman al
mismo resumen. Incluye la reproducción de la app Android en móvil y TV. No recoge
escuchas hechas desde otros clientes de Navidrome ni desde el cliente web separado.
Sin cuenta, el historial permanece en el dispositivo; iniciar sesión no importa
automáticamente el historial de invitado a una cuenta.

El teléfono guarda pendientes sin conexión y reintenta al recuperarla, al volver
a la app y aproximadamente cada minuto mientras se escucha. El resumen también
permite actualizar manualmente. Cambiar de cuenta cambia el archivo de historial;
una respuesta tardía no puede reemplazar los datos de la cuenta nueva.

Desde el 2026-11-12, el reintento periódico sólo tiene timer cuando quedan lotes
pendientes y hay cuenta/red. En reposo no consulta el resumen ni reescribe el
diario: una hora simulada elimina los 60 GET y 60 guardados vacíos anteriores.
Abrir el resumen, volver a la app o actualizar manualmente sí pide datos remotos.
La subida reutiliza los años que devuelve el servidor y confirma los lotes junto
con esos agregados, sin un GET posterior por cada envío. `flush()` conserva la
última revisión encolada y evita serializar o escribir otra vez el mismo diario.
**El lote local sigue siendo de diez segundos**; no cambia la durabilidad.

Cada lote representa una canción en un día y contiene un UUID persistente y
contadores acumulativos. El servidor aplica el máximo recibido a ese UUID; un
reintento tras perder una respuesta no añade otra escucha. Los dispositivos usan
UUID distintos y sus totales se agregan por canción y año. El cliente confirma
los lotes y cambia el resumen remoto juntos, después de que termine todo el envío.
Lo escuchado durante una sincronización queda pendiente para la siguiente.

El diario se escribe en archivos privados del directorio de documentos, con un
puntero pequeño en AsyncStorage. Esto evita su límite de tamaño por fila. Se
termina el archivo nuevo antes de cambiar el puntero y retirar el anterior.

### API

`playlist-cloud/api/src/listening.js` añade una tabla `listening_buckets`, sin
cambiar datos ni tablas existentes, y dos rutas que requieren sesión de la app:

| Ruta | Función |
| --- | --- |
| `POST /v1/account/listening` | Recibe entre 1 y 100 contadores, devuelve acuses y los años afectados. |
| `GET /v1/account/listening/:year` | Devuelve agregados de ese año y los años disponibles de la cuenta. |

El usuario se obtiene del token validado, nunca de `ownerKey` ni de un identificador
enviado en el cuerpo. Se valida el lote completo antes de escribir, y un conflicto
de identidad revierte la transacción. Sólo se suben metadatos musicales: no se
envían rutas locales, credenciales ni URL de portadas.

El servicio activo se ejecuta desde
`/srv/projects/Servicios/subsonic-player/playlist-cloud`. Para esta entrega se
preparó una imagen a partir del código que estaba ejecutándose, añadiendo sólo
el módulo de escuchas y su registro en `server.js`. Así se conserva el resto del
servicio aunque su checkout tenga cambios pendientes. La imagen previa queda
etiquetada como `subsonic-playlist-api:before-recap-20260915` para poder revertir.

## Reglas del juego

Se juega deslizando sobre el tablero; los giros se detectan durante el movimiento,
sin esperar a levantar el dedo. Se puede dibujar más de una esquina con el mismo
gesto: el motor guarda dos giros y aplica uno por casilla. Las diagonales ambiguas
y los movimientos de menos de 12 dp no giran. El tablero captura el gesto para
evitar que el desplazamiento de la pantalla lo interrumpa.

**Mostrar flechas** permite usar los cuatro botones como alternativa. Hay pausa,
reinicio y velocidad tranquila. Al salir de la app se pausa la partida;
la canción puede seguir sonando mediante el reproductor habitual.

Cada bocado reproduce la canción desde la mitad de su duración conocida. No se
afirma que sea el estribillo o la parte más escuchada: no tenemos esos datos. La
posición se establece antes de comenzar a sonar, mediante una cola de una sola
pista que evita adelantar canciones que todavía no se han comido. El cambio usa
`setQueue` en lugar de `reset`, cuya implementación Android añade 300 ms de espera.

Al abrir el juego y después de cada bocado se precargan la canción de la portada
actual y las dos siguientes, con un máximo de dos descargas simultáneas. Se reutilizan los
archivos locales y descargados, y se muestra cuántas canciones están listas.
Esta precarga explícita también funciona con datos móviles. Al cerrar se descartan
los trabajos pendientes; las descargas compartidas que ya estaban en curso pueden
terminar en la caché habitual de 1 GB. No se descarga la playlist completa.

Los archivos en descarga no se sirven como archivos locales ni se borran por
parecer incompletos. Esto importa especialmente al saltar a la mitad: en Android
el archivo de destino puede existir mucho antes de terminar la descarga. Si la
comida llega antes de terminar la precarga, se puede recurrir al streaming; en ese
caso el tiempo de respuesta depende de la conexión y del servidor.

Las canciones aparecen en el orden mostrado en la playlist. Sin conexión se usan
las canciones disponibles que muestra esa pantalla. El juego no edita la lista.
Una partida se completa después de comer todas las canciones; chocar con una
pared o el cuerpo permite comenzar otra vez. En listas muy largas, la cola alcanza
un máximo del 60 % del tablero para que siga siendo posible terminar la lista.

El modal adapta tablero y controles a pantallas estrechas y horizontales. Con
texto grande, la tarjeta de inicio o pausa sale del tablero para no quedar cortada.
El fallo al cargar una canción se muestra sin detener la partida.

### Diseño del juego

El tablero tiene un marco de consola, una cuadrícula con puntos, un contador de
bocados y una barra de progreso de la playlist. La cabeza indica la dirección con
los ojos, los segmentos están unidos y las portadas comidas forman el cuerpo.
La siguiente portada se distingue por un borde cálido y un halo suave; el marcador
reacciona a cada bocado. Las animaciones decorativas respetan movimiento reducido.

La bienvenida utiliza las portadas de la propia lista. Pausa, derrota, victoria y
lista vacía tienen mensajes y acciones específicos. La ficha musical destaca la
canción que sigue y muestra el último bocado después de comer. El acento conserva
el color del tema; el campo mantiene un fondo oscuro para asegurar el contraste.

Pausa, reinicio y la opción **Flechas** quedan junto al campo. El selector **Ritmo**
permite elegir Clásico o Tranquilo fuera de una partida activa. Mostrar las flechas
no cambia el tamaño del tablero. En horizontal, la cabecera y los controles pasan
a la columna derecha; con texto grande, los mensajes salen del campo. En la vista
web, espacio permite iniciar, pausar o continuar cuando el foco está fuera de un
botón, y las flechas del teclado siguen controlando los giros.

## Verificación

```bash
npm run test:recap
npm run test:snake
npx tsc --noEmit
node --test test/*.test.cjs
```

Los casos cubren tiempo real, pausas, saltos, repetición, cambio de año, eventos
del servicio en segundo plano, persistencia interrumpida, reintentos, fallos de
lotes, cambio de cuenta y crecimiento, colisiones y final del juego. Los casos
del juego también cubren gestos continuos, dos giros rápidos, descargas limitadas,
reintentos, archivos parciales y posicionamiento del audio antes de reproducir.

La API se prueba con una instancia desechable de PostgreSQL, nunca con usuarios
o escuchas ficticias en producción:

```bash
INTEGRATION_DATABASE_URL=postgresql://postgres@127.0.0.1:32768/recap_test \
LISTENING_TEST_API_ROOT=/tmp/subsonic-recap-api-build \
node --test playlist-cloud/api/test/listening.test.js
```

El puerto y la ruta de ese ejemplo corresponden al entorno aislado de esta
entrega; deben ajustarse al preparar otro. El test comprueba autenticación,
separación entre cuentas, agregación de dispositivos, idempotencia, años,
transacciones y escrituras simultáneas.

La vista previa con los componentes reales recorrió una playlist de cuatro
canciones, verificó cuatro solicitudes de reproducción y siete segmentos al
final. Se revisaron 320 y 375 px, horizontal, estados vacíos y la apertura del
resumen en diciembre. La vista previa usa adaptadores de audio simulados;
la escucha de audio en un teléfono físico requiere la prueba del APK instalado.

Para 1.6.1 pasaron 98 pruebas de la app y TypeScript. En la vista previa se
completaron cuatro canciones utilizando sólo eventos táctiles; cada solicitud
de reproducción apuntó a la mitad de la pista. En un emulador Android con el APK
release se probaron dos bocados seguidos mediante gestos continuos, con archivos
locales de 60 segundos: la sesión multimedia confirmó `PLAYING` en el segundo 30
para ambas canciones. No hubo errores de JavaScript ni cierres nativos en ese
recorrido. La precarga, sus límites y el tratamiento de archivos incompletos
también tienen pruebas automatizadas.

El rediseño del 20 de septiembre se revisó con TypeScript y las 17 pruebas de
`npm run test:snake`. La vista previa recorrió una partida completa de cuatro
canciones, con siete segmentos finales y solicitudes de audio en la mitad de
cada pista. También se comprobaron dos giros con un solo gesto táctil, pausa,
320 px de ancho, orientación horizontal, lista vacía, nombres largos, temas
claros y oscuros y el diseño con escala de texto ampliada. Con movimiento
reducido, el halo permaneció inmóvil. Estas comprobaciones visuales usan los
componentes reales con adaptadores de audio de prueba; no sustituyen una prueba
del APK en el dispositivo.

Para 1.6.2 pasaron las 98 pruebas de la app y TypeScript. La comprobación en
un emulador Android 15 cubrió la apertura, bienvenida, inicio, giro táctil y
pausa del nuevo diseño, sin errores de JavaScript ni cierres nativos. Se usó
un release universal compatible con x86_64; su bundle Hermes es idéntico al
del APK ARM64 firmado entregado. Las capturas y el informe de firma están en
`android/app/build/outputs/verification/1.6.2/`.
