# Whisper en Android 15 x86_64

El banco requiere ADB, NDK r27b, D8, FFmpeg, un emulador de prueba y una copia verificada del Tiny multilingüe Q5_1. El audio lo aporta el banco local de voz. Usa `speech_es.wav` para reproducir la corrida descrita en el informe.

```bash
export ANDROID_SERIAL=emulator-5570
cd /ruta/a/subsonic-player
SUBSONIC_AUTOMIX_MASHUP=1 rust/android/build-jni.sh /opt/android-sdk/ndk/27.1.12297006 /tmp/mashup-jni x86_64
test/android-mashup/whisper/run.sh /tmp/mashup-jni/x86_64/libautomix_android.so /ruta/a/ggml-tiny-q5_1.bin /ruta/a/speech_es.wav
test/android-mashup/whisper/run.sh /tmp/mashup-jni/x86_64/libautomix_android.so /ruta/a/ggml-tiny-q5_1.bin /ruta/a/speech_es.wav --stems
```

La primera prueba usa el archivo original. La variante `--stems` comprueba el reloj del lector vocal FLAC con el mismo audio de voz anotado. El informe contiene una comparación aparte contra un vocal generado por SCNet.

Para verificar preferencias y arbitraje, compila Kotlin móvil con `:app:compileDebugKotlin -PreactNativeArchitectures=x86_64`. Usa el `kotlin-stdlib` de esa compilación al ejecutar el banco.

```bash
export WHISPER_TEST_KOTLIN_STDLIB=/ruta/a/kotlin-stdlib.jar
test/android-mashup/whisper/run-preparation.sh /tmp/mashup-jni/x86_64/libautomix_android.so /ruta/a/ggml-tiny-q5_1.bin /ruta/a/speech_es.wav
```

Los bancos crean un DEX y usan `app_process` en un directorio temporal del emulador. Preparan el audio y el modelo antes de iniciar el proceso. Tras las pruebas eliminan sus archivos temporales del dispositivo. [Informe de la entrega](../../../docs/MASHUP-WHISPER-IMPLEMENTACION.md)
