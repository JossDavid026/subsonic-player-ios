# Compilar el APK de release

## Resumen

```bash
npm install                       # el postinstall parchea react-native-track-player
cd android
./gradlew assembleRelease
# → android/app/build/outputs/apk/release/app-release.apk
```

El APK sale firmado con el keystore de **debug**, porque `android/app/build.gradle`
usa `signingConfig signingConfigs.debug` también en `release`. Para instalar por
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

El APK de release pesa unos **104 MB** porque incluye las cuatro ABIs:
`arm64-v8a`, `armeabi-v7a`, `x86` y `x86_64`. Las dos últimas sólo sirven para
emuladores.

Si el tamaño molesta, se pueden generar APKs por arquitectura añadiendo a
`android/app/build.gradle`:

```groovy
android {
    splits {
        abi {
            enable true
            reset()
            include 'arm64-v8a', 'armeabi-v7a'
            universalApk false
        }
    }
}
```

Cada APK baja a ~35 MB, a cambio de tener que elegir el correcto al instalar.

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

**`strings` corta en los acentos.** Sólo extrae secuencias ASCII, así que buscar
«Artista, canción o álbum» devuelve cero aunque el texto esté: se parte en «Artista,
canci», «n o » y «lbum». Hay que buscar fragmentos ASCII puros, y mejor aún
identificadores de código (`openArtist`, `browseBack`) que sobreviven intactos.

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
