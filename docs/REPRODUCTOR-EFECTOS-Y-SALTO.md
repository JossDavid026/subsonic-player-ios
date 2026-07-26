# Mejoras del reproductor: salto rápido, efectos de audio y normalización

Fecha: 23 de julio de 2026

Tres añadidos al reproductor móvil, diseñados con separación de responsabilidades
(SOLID) para no engrosar el ya sobrecargado `playerStore` ni el módulo del
ecualizador:

1. **Salto rápido ±10/30 s** en la línea de tiempo.
2. **Efectos de audio**: realce de graves (*bass boost*) y envolvente (*virtualizer*).
3. **Normalización de volumen** entre canciones vía ReplayGain.

Todo se controla desde el modal de audio (antes "Ecualizador", ahora "Audio"),
que pasó a tener cuatro pestañas: **Presets · AutoEQ · Efectos · Volumen**.

---

## 1. Salto rápido ±10/30 s

Patrón *podcast*: retroceder 10 s, avanzar 30 s. Iconos `replay-10` / `forward-30`
de MaterialIcons.

- Componente reutilizable `SkipControls` en `FullPlayer.tsx` (DRY / SRP): se
  renderiza igual en las tres disposiciones —teléfono, tablet e inmersivo— y solo
  recibe `color` + `onSeekBy(deltaMs)`.
- La lógica de salto (`handleSeekBy`) vive en `FullPlayer` y se apoya en el
  `seekTo` ya existente del `playerStore`, con recorte a `[0, duración]`. No se
  añadió ningún método nuevo al store: el salto es una operación derivada del
  seek absoluto (Single Responsibility — el store sigue exponiendo solo `seekTo`).
- Constantes `SEEK_BACK_MS = 10 000` y `SEEK_FORWARD_MS = 30 000`.

## 2. Efectos de audio (bass boost + envolvente)

Módulo nativo **separado del ecualizador** (`AudioEffectsModule`), respetando el
Principio de Responsabilidad Única: el `EqualizerModule` posee el EQ gráfico de 16
bandas (`DynamicsProcessing`); el nuevo módulo posee los efectos `android.media.audiofx`
independientes.

| Efecto | Clase Android | Rango |
|---|---|---|
| Realce de graves | `BassBoost` | 0–1000 (mapeado desde 0–1) |
| Envolvente | `Virtualizer` | 0–1000 (mapeado desde 0–1) |

- Puente TS `src/services/audioEffectsNative.ts` (hermano de `equalizerNative.ts`):
  degrada a *no-op* si el módulo nativo no existe (iOS o build sin el módulo), así
  el resto del código no necesita guardas de plataforma (Open/Closed).
- UI: pestaña **Efectos** con niveles discretos **Off / Bajo / Medio / Alto**
  (0 / 0.33 / 0.66 / 1), consistentes con los *chips* del resto del modal.
- Estado persistido en `audioFxStore` (`bassBoost`, `virtualizer`). Cada acción
  re-empuja **solo su parte** al motor nativo; al rehidratar se re-aplican con
  `applyEffectsToGraph`.

## 3. Normalización de volumen (ReplayGain)

Iguala el volumen percibido entre canciones usando las etiquetas **ReplayGain**
que expone OpenSubsonic.

- Tipo `ReplayGain` añadido a `Song` (`trackGain`, `albumGain`, `trackPeak`,
  `albumPeak`). El cliente Subsonic ya pasa el JSON del servidor tal cual, así que
  basta con tiparlo.
- El motor es el **volumen de salida del reproductor** (`TrackPlayer.setVolume`),
  que puede bajar de `1.0` pero no subir por encima sin recortar. La ganancia
  ReplayGain se convierte en un **factor lineal de atenuación** `(0, 1]`.
- Cálculo (`audioFxStore.normalizationFactorFor`, función pura y testeable):
  `ganancia_dB = preamp + (modo === 'álbum' ? albumGain : trackGain)`;
  `factor = 10^(ganancia_dB / 20)`, recortado a `[MIN_NORMALIZATION_FACTOR, 1]`.
  Las ganancias positivas (pista más silenciosa que la referencia) se recortan a
  `1` porque el volumen no puede pasar de plena escala.
- El `playerStore` guarda `normalizationFactor` y lo combina con el volumen manual
  del usuario: `volumen_efectivo = volumen_usuario * factor` (acción
  `applyEffectiveVolume`). Se re-aplica al cambiar de pista, al mover el slider de
  volumen y al cambiar cualquier ajuste de normalización.
- Enganche al ciclo de reproducción: el `playerStore`, en el evento
  `PlaybackActiveTrackChanged`, llama a `useAudioFxStore.getState().applyNormalization(song)`.
  Así funciona también en segundo plano / pantalla de bloqueo, no solo con el
  `FullPlayer` montado. El store de FX **no** importa al `playerStore` (se evita el
  ciclo): usa un callback registrado (`registerNormalizationListener`), de modo que
  la dependencia va en un solo sentido (Dependency Inversion).
- UI: pestaña **Volumen** con interruptor, referencia **Por pista / Por álbum** y
  *stepper* de preamplificación (0–15 dB, por defecto 0).

### Por qué atenuación y no realce

La primera versión usó el `LoudnessEnhancer` (solo **realza**, no atenúa). La
biblioteca de este usuario tiene ~99 % de pistas con ReplayGain **negativo**
(masters muy altos que hay que **bajar**), así que el realce las recortaba todas a
0 dB y la normalización no hacía nada. La atenuación sobre el volumen de salida sí
puede bajar el techo, que es lo que esta biblioteca necesita. Si el volumen general
queda demasiado bajo se sube el preamp (a costa de menos margen). Requiere que el
servidor OpenSubsonic envíe ReplayGain; si no lo envía, el factor queda en `1` para
esa pista (no se inventa ganancia).

---

## Piezas nuevas o modificadas

**Nativo (Kotlin)**
- `android/app/src/main/java/com/subsonic/player/audiofx/AudioEffectsModule.kt` (nuevo)
- `android/app/src/main/java/com/subsonic/player/audiofx/AudioEffectsPackage.kt` (nuevo)
- `MainApplication.kt`: registro de `AudioEffectsPackage`.
- Reutiliza el permiso `MODIFY_AUDIO_SETTINGS` ya presente para el EQ.

**TypeScript**
- `src/services/audioEffectsNative.ts` (nuevo): puente bass/virtualizer/loudness.
- `src/store/audioFxStore.ts`: estado y acciones de efectos + normalización; `partialize`
  para persistir solo los ajustes (no la canción en curso).
- `src/store/playerStore.ts`: llamada a `applyNormalization` en el cambio de pista.
- `src/types/index.ts`: interfaz `ReplayGain` y campo `Song.replayGain`.
- `src/components/EqualizerModal.tsx`: pestañas **Efectos** y **Volumen** (scroll
  horizontal de pestañas), título del modal → "Audio".
- `src/components/FullPlayer.tsx`: `SkipControls` + `handleSeekBy` en las tres vistas.

## Limitaciones y notas

- **Requiere recompilar el binario Android** (nuevo módulo nativo). El puente TS
  degrada a no-op mientras no exista.
- Los efectos y la normalización se enganchan a la **sesión de audio 0** (mezcla de
  salida global), igual que el ecualizador, porque el `audioSessionId` del ExoPlayer
  de RNTP no es accesible desde JS. En algunos dispositivos los efectos sobre la
  sesión 0 pueden no aplicarse.
- La velocidad de reproducción (0.5×–2×) quedó fuera de esta tanda (no seleccionada).

## Verificación

- `npx tsc --noEmit`: correcto (0 errores).
- Compilación Android (`assembleRelease`) e instalación por adb en dispositivo real
  (Samsung SM-S721B) para validar la parte nativa.
