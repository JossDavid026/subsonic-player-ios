# Compilar el APK de release

## Resumen

### Release para teléfono 1.9.2

Ejecuta el comando desde `android/` en Completa. Si las dependencias ya están
instaladas, actualiza el parche de TrackPlayer con
`node rust/android/patch-track-player.cjs` desde la raíz de la copia de teléfono
antes de compilar.

```bash
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export DVGUZMAN_KEYSTORE_PROPERTIES=/home/david/.dvguzman/keystore.properties
./gradlew -Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64 assembleRelease -PapkPorAbi -PreactNativeArchitectures=arm64-v8a,armeabi-v7a
```

El APK ARM64 sale en `app/build/outputs/apk/release/app-arm64-v8a-release.apk`.
El código de versión 37 y el certificado dvguzman permiten instalarlo
encima de 1.9.1 (36). Verifica la versión con `aapt2 dump badging` y la
firma con `apksigner verify --verbose --print-certs` antes de copiarlo a
`app/build/outputs/apk/signed/Subsonic-Player-1.9.2-arm64-dvguzman.apk`.

### Release Android TV 1.9.2

Ejecuta este comando desde la raíz del proyecto en Completa.

```bash
cd android
ANDROID_HOME=/opt/android-sdk CARGO_BUILD_JOBS=4 CARGO_NET_OFFLINE=true \
  ./gradlew :app:assembleRelease -PtvRelease \
  -PreleaseKeystoreProperties=/home/david/.dvguzman/keystore.properties \
  -Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64 --offline --max-workers=2
```

`-PtvRelease` genera el APK universal de Android TV en
`app/build/outputs/apk/release/app-release.apk`. El código de versión 34
actualiza la 1.9.1.1 (33) del mismo paquete y certificado. La entrega firmada
queda en `app/build/outputs/apk/signed/tv-1.9.2/`.
Radio usa el catálogo del servidor y el reproductor transmite el audio por red.
El binario de TV conserva la mejora de sonido en tiempo real y omite los
modelos y el motor de preparación de archivos locales.

### Release 1.6.2: rediseño de Gusanito

APK para teléfonos ARM64, versión `1.6.2`, código Android `12`:

`android/app/build/outputs/apk/signed/Subsonic-Player-1.6.2-arm64-dvguzman.apk`

Compilado con las propiedades de firma de
`/home/david/.dvguzman/keystore.properties`. `apksigner verify` confirma el
mismo certificado dvguzman que la versión 1.6.1. Se comprobó el paquete
`com.subsonic.player`, la arquitectura ARM64 y la presencia de los elementos
del nuevo tablero en el bundle Hermes. TypeScript y las 98 pruebas de la app
pasaron antes de empaquetar.

En un emulador Android 15 x86_64 se verificaron la apertura del juego, la
bienvenida, el inicio, el giro por gesto y la pausa, sin errores de JavaScript
ni cierres nativos. Esta prueba usó una compilación release universal con el
mismo bundle Hermes que el APK ARM64. Las capturas y el informe están en
`android/app/build/outputs/verification/1.6.2/`.

SHA-256 del APK:
`7834883f074e6442a276ace3c2ce6e65e5b5a35ef45a45d8ac090b2b24947b6b`.

### Release 1.3.0 con la firma de dvguzman

```bash
cd android
./gradlew :app:assembleRelease -PapkPorAbi \
  -PreleaseKeystoreProperties=/home/david/.dvguzman/keystore.properties \
  -Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64
```

También puede indicarse el archivo mediante `DVGUZMAN_KEYSTORE_PROPERTIES`.
Se leen `storeFile`, `storePassword`, `keyAlias` y, opcionalmente, `keyPassword`.
Una ruta de keystore relativa se resuelve junto al archivo de propiedades.
Si se solicita una configuración que no existe o está incompleta, el build falla.
Las credenciales permanecen fuera del repositorio.

El resultado para teléfonos de 64 bits es
`android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`.
Para verificar la identidad de firma:

```bash
/opt/android-sdk/build-tools/36.0.0/apksigner verify --print-certs \
  app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

La huella SHA-256 del certificado dvguzman es
`6baa7a10ad01290c88b4fd18c0aba558afad7ba2edc24fbf8da1b2703cbbf528`.
Android no permite actualizar una instalación firmada con debug usando esta
firma diferente. La versión nativa y Expo se incrementan a **1.3.0 (4)**.
El APK `signed/Subsonic-1.2.0-1397075-arm64-firmado.apk` ya usa esta misma
firma y `versionCode=3`, por lo que se conserva su compatibilidad de actualización.

### Compilación local sin configurar una firma

```bash
npm install                       # el postinstall parchea react-native-track-player
cd android
./gradlew assembleRelease
# → android/app/build/outputs/apk/release/app-release.apk
```

Sin indicar propiedades de firma, el APK sale firmado con el keystore de
**debug**, como en las versiones anteriores. Para instalar por
sideload en los dispositivos de casa es suficiente y permite actualizar encima de
una instalación previa sin desinstalar. Si algún día se publica en una tienda hará
falta un keystore propio.

## Escollo 1: el JDK está fijado en gradle.properties

`android/gradle.properties` incluye:

```properties
org.gradle.java.home=/usr/lib/jvm/java-17-openjdk
```

En una máquina donde esa ruta no existe, Gradle aborta antes de compilar nada:

```
Value '/usr/lib/jvm/java-17-openjdk' given for org.gradle.java.home
Gradle property is invalid (Java home supplied is invalid)
```

El archivo está versionado, así que **no conviene editarlo** para adaptarlo a una
máquina concreta: rompería a las demás. Se sobreescribe por línea de comandos, que
tiene prioridad sobre `gradle.properties`:

```bash
./gradlew assembleRelease -Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64
```

El proyecto compila sin problemas con JDK 21 (AGP 8.x y Kotlin 2.x lo admiten).

## Escollo 2: el parche de react-native-track-player era incompleto

`scripts/patch-track-player.sh` corre en el `postinstall` y arregla una
incompatibilidad de la librería con Kotlin 2.x: varios `Arguments.fromBundle(...)`
reciben un `Bundle?` donde se espera un `Bundle` no nulo.

El script usa `sed`, que trabaja **línea a línea**, y sus dos reglas originales
buscaban la llamada completa en una sola línea. Pero en `getActiveTrack` la llamada
viene partida, con el argumento solo en su propia línea:

```kotlin
else Arguments.fromBundle(
    musicService.tracks[musicService.getCurrentTrackIndex()].originalItem
)
```

Ninguna regla lo alcanzaba, así que esa ocurrencia quedaba sin parchear y la
compilación fallaba precisamente con el error que el script dice arreglar:

```
e: MusicModule.kt:588:17 Argument type mismatch:
   actual type is 'Bundle?', but 'Bundle' was expected
> Task :react-native-track-player:compileReleaseKotlin FAILED
```

Se añadió una tercera regla que ataca el argumento aislado:

```bash
sed -i -E 's/^([[:space:]]*)(musicService\.tracks\[[^]]*\]\.originalItem)$/\1\2 ?: android.os.Bundle()/' "$MUSIC_MODULE"
```

El ancla `$` al final es lo que la hace **idempotente**: una línea ya corregida
termina en `android.os.Bundle()`, no en `.originalItem`, así que una segunda pasada
no la vuelve a tocar. Verificado ejecutando el script dos veces seguidas.

Era un fallo latente: cualquier instalación limpia de dependencias, en cualquier
máquina, fallaba igual. Sólo salió a la luz al compilar en un entorno sin
`node_modules` previo.

## Tamaño del APK

El APK de release pesa unos **102 MB** porque incluye las cuatro ABIs:
`arm64-v8a`, `armeabi-v7a`, `x86` y `x86_64`. Las dos últimas sólo sirven para
emuladores.

Para sacar uno por arquitectura hay una bandera:

```bash
./gradlew assembleRelease -PapkPorAbi
# → app-arm64-v8a-release.apk    47 MiB
# → app-armeabi-v7a-release.apk  41 MiB
```

`arm64-v8a` es cualquier teléfono desde 2015; `armeabi-v7a` sólo hace falta para
aparatos viejos de 32 bits. El corte está detrás de una propiedad, y no siempre
activo, porque cambia el nombre y el número de los artefactos y obliga a elegir el
correcto al instalar.

### `reactNativeArchitectures` no sirve para adelgazar el APK

La vía que parece obvia —`gradle.properties` ya documenta
`-PreactNativeArchitectures=arm64-v8a`— **no reduce el tamaño**: el build termina
igual de bien y el APK sigue trayendo las cuatro carpetas de `lib/`. Medido: 102 MB
con y sin la propiedad.

Esa propiedad sólo gobierna las bibliotecas que **se compilan** desde fuente (el
núcleo de React Native). Lo que llena el APK son las `.so` que llegan ya compiladas
dentro de los AAR de Expo y de las demás dependencias, y a ésas no las mira. Quien
las descarta es `splits.abi`, que actúa al empaquetar y no al compilar.

La comprobación es directa, y conviene hacerla antes de dar por bueno un recorte:

```bash
unzip -l app-release.apk | grep 'lib/' | awk -F/ '{print $2}' | sort -u
```

## Verificar el resultado

```bash
apksigner verify --print-certs app-release.apk   # firma
aapt2 dump badging app-release.apk | head -3     # paquete, versión, SDK
```

### Comprobar que el APK trae el código que crees

Un build puede tardar dos minutos y anunciar «827 up-to-date», lo que da la falsa
impresión de que reutilizó un bundle viejo. Para salir de dudas hay que mirar dentro
de `assets/index.android.bundle`, y ahí conviene saber dos cosas:

**No es JavaScript, es bytecode Hermes.** Un `grep` directo no encuentra las cadenas
aunque estén; hay que pasar por `strings`:

```bash
unzip -p app-release.apk assets/index.android.bundle > /tmp/bundle
file /tmp/bundle          # → Hermes JavaScript bytecode
strings -n 3 /tmp/bundle | grep -cF "openArtist"
```

**Hermes guarda cada cadena en ASCII o en UTF-16, y `strings` sólo ve la
primera.** No es que la cadena se parta en los acentos: si lleva **un solo**
carácter no ASCII, se almacena entera en UTF-16 y desaparece completa del
`strings` normal, también los trozos que sí son ASCII. Buscar fragmentos puros no
sirve de nada.

Medido sobre el mismo bundle:

| Cadena | `strings` | `strings -e l` |
|---|---|---|
| `Artista, canci` (de «Artista, canción o álbum») | 0 | 1 |
| `Conectar Jarvis` (sin acentos) | 1 | 0 |

Los dos modos se excluyen, así que hay dos maneras de buscar bien:

```bash
strings -n 3 /tmp/bundle | grep -cF "openArtist"        # identificadores y texto sin acentos
strings -e l -n 3 /tmp/bundle | grep -cF "canción"      # cualquier texto con acentos
```

Lo más seguro sigue siendo buscar **identificadores de código**
(`openArtist`, `browseBack`, `createAgentSession`): son ASCII por definición y
sobreviven intactos, así que el modo normal basta.

Conviene rematar con un **control negativo**: una cadena inventada que debe dar 0.
Si también da 0 una que sí existe, el método está mal, no el APK.

Si el APK no cambió realmente, el `sha256sum` sale idéntico al anterior: es la forma
más rápida de confirmar que no había nada nuevo que compilar.

La versión sale de `android/app/build.gradle` (`versionCode`, `versionName`) y debe
coincidir con `app.json`. Ojo: la `version` de `package.json` va por su cuenta y no
se usa para el APK.


## Build del control remoto — 4 de septiembre de 2026

Se compiló `assembleRelease` con JDK 21, incluyendo el agente de dispositivos y
la pantalla de reproductores. `apksigner verify` correcto; paquete
`com.subsonic.player`, versión `1.2.0`, código `3`, tamaño aproximado 104 MiB.

SHA-256 del APK generado:
`c47506ed51bda16a8797e3288d340bd12140e821cdb455e41daa3203b2a88b39`

No se instaló en un aparato durante esta revisión. Para que el control remoto
funcione es necesario actualizar antes la API. Ver
[Control remoto de Jarvis](CONTROL-REMOTO-JARVIS.md).

### Corrección de Deemix 1.6.3 (2026-11-06)

APK ARM64, `versionCode=13`, firmado con el mismo certificado dvguzman de 1.6.2:

`android/app/build/outputs/apk/signed/Subsonic-Player-1.6.3-arm64-dvguzman.apk`

SHA-256: `e35b675b83184295f71a6c0683adddfc5170edee808232871dcd4f46ab537e10`.

Recupera el acceso a Deezer tras fallos de conexión y vuelve a comprobar el permiso
al recuperar red, entrar en primer plano o refrescar Inicio. Nueve pruebas de acceso
y TypeScript móvil correctos; compilación release y firma verificadas. Se instala
encima de la versión anterior. El APK incluye también los cambios locales previos
de la copia de completa, conservados sin incorporarlos a los commits de esta corrección.
