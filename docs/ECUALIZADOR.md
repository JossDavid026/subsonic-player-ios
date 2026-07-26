# Ecualizador de 16 bandas + AutoEQ (móvil)

Fecha: 23 de julio de 2026

Portación a la app móvil del ecualizador que ya existía en la versión web (originado en *Monochrome*): 16 bandas paramétricas por frecuencias ISO, presets y corrección por auriculares **AutoEQ**.

## Diferencia clave respecto a la web

La web aplica una cascada viva de 16 `BiquadFilterNode` (Web Audio API) sobre el `<audio>`. En móvil eso **no es posible**: `react-native-track-player` construye su ExoPlayer a través de la dependencia **compilada `kotlinaudio`**, que no expone ningún punto para insertar `AudioProcessor` propios y no es parcheable como sí lo es `MusicModule.kt`. Forkear/republicar `kotlinaudio` se descartó por frágil.

## Motor elegido: DynamicsProcessing (API 28+)

Se usa `android.media.audiofx.DynamicsProcessing` como EQ gráfico real de 16 bandas enganchado a la salida de audio, sin tocar ExoPlayer.

| Modo | Fidelidad |
|---|---|
| Presets / manual | **Exacta** — 16 bandas en las mismas frecuencias ISO (25 Hz…20 kHz); la ganancia por banda se aplica 1:1 |
| AutoEQ | **Misma curva, muestreada a 16 puntos** — se corre el motor AutoEQ portado (matemática idéntica a la web, con Q arbitrario) y se muestrea la respuesta de magnitud combinada de sus bandas paramétricas en las 16 frecuencias ISO |

Es genuinamente 16 bandas + AutoEQ: el manual queda idéntico y AutoEQ produce la misma corrección audible, expresada como EQ gráfico denso en vez de biquads vivos. Es el techo de fidelidad alcanzable a través de RNTP.

## Piezas

**TypeScript**
- `src/services/eqPresets.ts`, `autoEqData.ts`, `autoEqEngine.ts`, `autoEqImporter.ts`: portados verbatim de la web (datos + matemática pura + descarga de perfiles AutoEQ vía `fetch`/`AsyncStorage`, ya compatibles con RN).
- `src/services/equalizerNative.ts`: puente al módulo nativo. Sustituye a `audioGraph.ts` de la web. Convierte bandas paramétricas → 16 ganancias fijas con `calculateBiquadResponse` (muestreo de la respuesta combinada) y expone `setEqBands`, `setEqEnabled`, `isEqSupported`.
- `src/store/audioFxStore.ts`: store zustand persistido (`subsonic-audio-fx`). Igual que la web pero sin las partes de visualizer (fuera de alcance) y apuntando al puente nativo. Re-aplica el estado al hidratar.
- `src/components/EqualizerModal.tsx`: hoja inferior con pestañas **Presets** y **AutoEQ**. A diferencia de la web, AutoEQ **sí** se habilita en nativo. Respeta el safe-area inferior (gestos/botones).
- `src/components/FullPlayer.tsx`: botón `options` en el encabezado (resaltado cuando el EQ está activo) + render del modal.

**Nativo (Kotlin)**
- `android/app/src/main/java/com/subsonic/player/equalizer/EqualizerModule.kt`: gestiona `DynamicsProcessing`. Métodos `isSupported`, `setBands(freqs, gains)`, `setEnabled`, `release`. Gate en API 28; todo envuelto en try/catch con degradación silenciosa.
- `EqualizerPackage.kt` + registro en `MainApplication.kt`.
- Permiso `MODIFY_AUDIO_SETTINGS` en el manifest.

## Limitaciones y notas

- **Requiere recompilar el binario Android** (nuevo módulo nativo); no basta recargar Metro. Mientras el módulo no exista, el puente TS degrada a no-op.
- **API 28+ (Android 9)**. En versiones anteriores el EQ queda inactivo (`isSupported` = false).
- El efecto se engancha a la **sesión de audio 0 (mezcla de salida global)** porque el `audioSessionId` del ExoPlayer de RNTP no es accesible desde JS. En algunos dispositivos los efectos sobre la sesión 0 pueden no aplicarse; si se detecta, la vía sería exponer el session id del reproductor (requeriría parchear `kotlinaudio`).
- No incluye la línea de tiempo con forma de onda de la web (decidido fuera de alcance).
- El mismo modal ("Audio") aloja además efectos y normalización de volumen, con su propio módulo nativo (`AudioEffectsModule`). Ver [REPRODUCTOR-EFECTOS-Y-SALTO.md](./REPRODUCTOR-EFECTOS-Y-SALTO.md).

## Verificación

- `npx tsc --noEmit`: correcto (0 errores).
- La parte nativa Kotlin necesita una compilación Android en dispositivo/emulador para verificarse (no ejecutada en este entorno).
