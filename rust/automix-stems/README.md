# Fase D · Separación offline por canción

En Android de 64 bits, abre **Reproductor → ⋮ → Mejora de sonido → Stems**.
Elige **Descargar con stems** o **Volver a descargar con stems** para optar
por esa canción. Si ya hay una descarga y el teléfono está offline, usa
**Preparar stems del archivo local**. Las transferencias respetan los
ajustes habituales de red. Si se cierra la app durante una transferencia,
la solicitud queda guardada. Al volver, se aprovecha el archivo ya publicado
o se reintenta la transferencia cuando la red lo permite. **Descargar original** y **Volver a descargar
original** usan el mismo flujo de descarga y verificación de audio.

La separación usa todos los núcleos que Android reporta disponibles. Por
defecto la cola espera alimentación. **Modo rápido** permite separar en
batería y ejecuta el trabajo con prioridad normal, lo que puede aumentar
el consumo y la temperatura.

El panel y la notificación muestran la etapa, el porcentaje por canción,
el tiempo estimado y la cola restante. El servicio continúa cuando la app
está minimizada. Al quitarla de recientes o forzar el cierre, la separación
se detiene. Al reabrirla, la cola retoma los bloques confirmados por SHA-256
y aplica el ajuste de carga. La separación también espera a que se pause
la reproducción para reservar los recursos para el audio.

## Ajuste en vivo, comparación y guardado

Con stems preparados, ajusta Voz, Batería, Bajo u Otros entre −6 y +6 dB
en pasos de 1 dB mientras suena la canción. **Silenciar** baja a cero la
contribución de ese stem. Al quitarlo se recuperan sus dB anteriores.
Cada toque actualiza el siguiente búfer PCM disponible de la canción.

**Guardar remezcla** toma los valores de los controles, incluido el silencio,
y escribe el WAV en segundo plano. La siguiente carga emplea ese WAV.
Guardar con los cuatro controles a 0 dB y sin silencios selecciona el original.
**Usar original** vuelve al audio original y desactiva la selección guardada.
La descarga original conserva sus bytes. Una descarga que sustituya el
archivo invalida la selección anterior y puede reutilizar los stems si
coincide el SHA-256.

Para la comparación opcional, pausa y toca **Preparar comparación A/B**.
**Escuchar A/B** reproduce un extracto A → B → A de hasta 12 s con fundidos
de hasta 80 ms entre el original y la remezcla. También puedes guardar desde
ese flujo al terminar la escucha.

La mezcla conserva el residual con
`original + Σ((ganancia_lineal − 1) × stem)`. El silencio aplica ganancia
lineal cero. Los cuatro controles a 0 dB en el original dejan pasar su PCM
intacto. La salida en vivo y el WAV guardado usan la misma mezcla de
los stems, con saturación en el límite del formato PCM. El WAV guardado
es PCM estéreo de 16 bits a 44,1 kHz. Mientras se escucha un ajuste en vivo,
esa canción usa la salida de TrackPlayer sin la transición de AutoMix.
Al avanzar a otra canción o quitar los ajustes, AutoMix puede retomarse.

La caché contiene el original decodificado y cuatro stems float32 por
bloques de 11 s con 10 % de solape. Android puede liberar esa caché bajo
presión de almacenamiento. Tres minutos ocupan aproximadamente 345 MB de
caché y 31,8 MB para el WAV guardado. La evidencia de licencias, el modelo
fijado y los planes alternativos están en [NOTICE](../models/stems/NOTICE.md).

## Verificación en vivo en Android 15 offline

1. Usa una instalación que incluya el puente y el JNI de esta revisión.
   Desactiva Wi-Fi y datos. Elige una canción descargada con voz clara,
   prepara sus stems y espera a que se indique que están listos.
2. Inicia la reproducción y abre **Reproductor → ⋮ → Mejora de sonido → Stems**.
   En la misma frase, baja Voz, súbela, toca **Silenciar Voz** y vuelve a
   tocarlo. Deben oírse los cambios mientras avanza la posición, con la
   misma pista activa. Repite con los otros tres stems y verifica ±6 dB.
3. Activa el registro de diagnóstico antes de probar el paso anterior.

   ```sh
   adb shell setprop log.tag.LiveStems DEBUG
   adb logcat -v monotonic -s LiveStems:D
   ```

   Cada línea `PCM stems ... afterMs=...` mide desde que Kotlin recibe el
   ajuste hasta que ExoPlayer acepta el primer bloque con ese ajuste.
   Espacia las pulsaciones para medir cada una. Si llegan dos cambios
   antes del mismo bloque, se usa el último. Para estimar la latencia
   audible, graba pantalla y audio del emulador y mide el intervalo
   entre el cambio visible del control y el cambio en la envolvente
   del audio. Usa una nota o frase sostenida y varios ciclos de silencio.
4. Guarda con Voz silenciada y algún otro stem ajustado. Vuelve a cargar
   la canción y comprueba el mismo ajuste. Prueba **Usar original**,
   después **Preparar comparación A/B → Escuchar A/B** con otro ajuste.
   Comprueba que una canción sin stems se reproduce al cambiar de pista.

## Instrumentación del APK en Android 15

Desde `android/`, compila el APK y su instrumentación con un JDK válido.

```sh
./gradlew :app:assembleDebug :app:assembleDebugAndroidTest \
  -PverifyAutoMix -PreactNativeArchitectures=x86_64
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
```

Usa un emulador con Wi-Fi y datos apagados y con alimentación simulada.
La prueba espera que `ConnectivityManager.activeNetwork` sea nulo.
Desde la raíz del repositorio, recorta el tono que ya existe.

```sh
ffmpeg -n -i rust/target/poc/tone-a-60s.wav -t 45 -ar 44100 -ac 2 \
  -c:a pcm_s16le /tmp/subsonic-stems-tone-45s.wav
adb shell -T 'run-as com.subsonic.player sh -c "cat > cache/stems-fixture.wav"' \
  < /tmp/subsonic-stems-tone-45s.wav
adb shell am instrument -w -e verifyStems true \
  com.subsonic.player.test/com.subsonic.player.automix.AutoMixInstrumentation
```

La instrumentación verifica carga del ONNX, separación en el servicio en primer plano,
reutilización por hash entre dos rutas, espera de reproducción, render A/B,
requisito de comparación, guardado y retorno al original. Mide tiempo del
trabajo y `VmHWM` de todo el proceso de la app.

## Banco para teléfono físico

Usa una canción local o el tono de 45 s con ONNX Runtime Android 1.23.2.
El AAR se puede obtener de Maven Central. Con el teléfono desbloqueado y
en reposo antes de la prueba, ejecuta desde la raíz del repositorio con
NDK 27.1.12297006 o el de Gradle. Con ADB por USB puedes usar modo avión.

```sh
rust/android/measure-stems.sh SERIAL "$ANDROID_SDK_ROOT/ndk/27.1.12297006" \
  /ruta/onnxruntime-android-1.23.2.aar /tmp/subsonic-stems-tone-45s.wav \
  /tmp/subsonic-stems-telefono
```

El script ejecuta la preparación nativa con los mismos pesos y runtime,
en procesos nuevos y con cachés vacías. Compara `before` (hasta dos hilos)
con `after` (todos los hilos disponibles en ADB). Desde Android 10 también
prueba `nnapi` con el mismo número de hilos y XNNPACK y CPU como respaldo.
Cada variante tiene tres pasadas de tiempo por defecto. El sexto argumento
permite elegir el número de pasadas. Los archivos de cada pasada contienen
tiempo, RTF (tiempo de proceso dividido entre duración del audio), RSS pico
en KiB y código de salida. `thermal-*.log` muestrea los sensores de Android
cada cinco segundos.

En la app móvil, «Aceleración NNAPI» está activada por defecto. Android 10 o
posterior expone los aceleradores a SCNet. Antes de elegir NNAPI para una
canción, SCNet comprueba que delegó operaciones, valida el primer bloque con
señal frente a CPU con un error absoluto máximo de `1e-6` por muestra y exige
una mejora de al menos 5 % en inferencia. Ante un error, una salida inválida o
una pérdida de velocidad, continúa en CPU, con XNNPACK cuando está disponible.
El panel de Stems muestra el tiempo activo y el motor usado por canción.

Las pasadas `*-profile` se ejecutan por separado. En cada `profile-*.json`,
los eventos `Node` con `args.provider` indican si el kernel se ejecutó en
NNAPI, XNNPACK o el proveedor CPU. El banco solicita `NNAPI_FLAG_CPU_DISABLED`
y mantiene desactivada la relajación a FP16. Para atribuir trabajo a un
acelerador, verifica qué controlador eligió Android. Los controladores de
ejemplo ejecutan en CPU y Android puede usar `nnapi-reference`. El banco mide
la separación nativa y la escritura de bloques usando el proveedor solicitado.

La prueba con tonos mide ejecución y recursos. La escucha con canciones
ya descargadas en el teléfono queda a cargo del usuario. El criterio de
la investigación para adoptar el modelo es RTF < 2 y RAM pico < 1,5 GB
en teléfono real. Si SCNet falla ahí, el plan B es UVR Voc_FT con
ONNX Runtime para voz e instrumental y crédito a UVR.

## Resultado en el emulador

Android 15 (API 35), `sdk_gphone64_x86_64`, cuatro vCPU, 2 531 956 KiB
de RAM del invitado. Host Intel Core i7-8700. Modo avión, Wi-Fi y datos
apagados. SCNet int8 con ORT 1.23.2, dos hilos, XNNPACK prioritario y
kernels CPU de respaldo. El arena de CPU y el patrón de memoria se
desactivaron después de observar presión de memoria con la primera
configuración. Cada pasada reconstruyó los cinco bloques.

| Pasada | Tiempo | RTF | RSS pico |
|---|---:|---:|---:|
| 1 | 34,088 s | 0,758 | 1 548 588 KiB |
| 2 | 27,853 s | 0,619 | 1 547 772 KiB |
| 3 | 28,146 s | 0,625 | 1 547 944 KiB |

Las tres pasadas terminaron con código 0. Pico máximo 1,48 GiB. El HAL
simulado registró 30,8 °C, batería simulada a 25,0 °C y estado térmico 0.
Estos valores no describen el calentamiento de un teléfono físico.

El primer intento usó ORT 1.22.0. Completó los cinco bloques y abortó al
finalizar el ejecutable con `FORTIFY: pthread_mutex_lock called on a
destroyed mutex` (`SIGABRT` en `__cxa_finalize` de `libonnxruntime.so`).
El fallo de salida no se reprodujo al pasar a ORT 1.23.2.

Después de validar ORT, la carga directa del mismo ONNX con rten 0.24.0 en
el host devolvió `in node "_ai": graph error: initializer has unsupported
data type FLOAT16`. Se mantuvo ORT.

En Android, la cancelación de ONNX Runtime es cooperativa. El puente la
solicita al iniciar la salida y el kernel que ya está en ejecución puede
tardar en devolver el control.

La instrumentación completa devolvió código −1 (resultado OK de Android).
Separó cinco bloques, reutilizó el SHA-256 en una copia, comprobó la espera
al iniciar audio y reprodujo el extracto A/B. Guardó un WAV distinto del
original, validó el requisito de escuchar antes de guardar y volvió a
resolver el original con sus bytes intactos. La prueba fuerza el despacho
del render tras validar la pausa para evitar el retardo variable de
JobScheduler de la versión anterior en el dispositivo de prueba.

Para la separación dentro de la app se observaron 34,866 s y
1 512 648 KiB de RSS pico en la primera ejecución. La repetición durante
el ensamblado completo, con presión de memoria y cerca de 1,35 GiB de
swap del proceso invitado, tomó 231,855 s y registró 1 461 236 KiB de RSS
pico. El RTF de esas ejecuciones del trabajo fue 0,775 y 5,152,
respectivamente. La tabla de tres pasadas corresponde al banco nativo
independiente. En el emulador el WAV completo conservó los 45 s y el
extracto tuvo 12 s. La escucha de calidad queda pendiente en el teléfono.

El APK de prueba, firmado con la clave de depuración de Android, está en
`rust/target/stems-validation/subsonic-player-stems.apk`
(189 818 441 bytes, ARM64 y x86_64).
Contiene `libonnxruntime.so` de 19 347 616 bytes para ARM64 y
23 181 616 bytes para x86_64.

La compilación firmada arrancó en Android 15 en modo avión y mostró la
pantalla de inicio sin conexión. La comparación se verificó con la
instrumentación y el tono local.
