# Mejoras del reproductor: salto rápido, efectos de audio y normalización

Fecha: 23 de julio de 2026

Tres añadidos al reproductor móvil, diseñados con separación de responsabilidades
(SOLID) para no engrosar el ya sobrecargado `playerStore` ni el módulo del
ecualizador:

1. **Salto rápido ±10/30 s** en el menú de opciones.
2. **Efectos de audio**: realce de graves (*bass boost*) y envolvente (*virtualizer*).
3. **Normalización de volumen** entre canciones vía ReplayGain.

Todo se controla desde el modal de audio (antes "Ecualizador", ahora "Audio"),
con las pestañas **Barras · Presets · AutoEQ · Efectos · Volumen**.

## Ecualizador gráfico y letras (15 de septiembre de 2026)

En **Reproductor → ⋮ → Ecualizador → Barras** hay 16 controles verticales de
25 Hz a 20 kHz, ajustables entre −12 y +12 dB en pasos de 0,5 dB. Se pueden
arrastrar, tocar o ajustar con accesibilidad. El panel desplaza las frecuencias
horizontalmente en teléfonos pequeños. **Poner a cero** restaura todas las bandas.
Los ajustes se guardan; mover una barra activa el modo manual y conserva Presets,
AutoEQ, Efectos y Volumen como opciones separadas.

Las ganancias manuales se envían directamente a `DynamicsProcessing`. Antes,
la conversión paramétrica sumaba también las bandas vecinas. La conversión sigue
usándose para AutoEQ. El efecto se vincula a la sesión de TrackPlayer, en lugar
de la mezcla global de Android, y se recrea al cambiar de sesión conservando
las ganancias y el estado activado. Requiere Android 9 y soporte del efecto.

`scripts/patch-audio-session.cjs`, ejecutado por el postinstall existente, amplía
el puente RNTP con `getAudioSessionId`. Usa el getter protegido de ExoPlayer en
KotlinAudio 2.1.0; su firma debe revisarse al actualizar esa dependencia. ProGuard
conserva ese getter. El acceso falla de forma controlada si no está disponible.

### Letras

El reproductor y el widget comparten `lyricsStore`, incluso con el reproductor
cerrado. Las respuestas tardías de otra canción se descartan. Los tiempos se
siguen sin el adelanto fijo de un segundo que se aplicaba anteriormente.

- Se consultan primero las letras incrustadas o archivos LRC del servidor por
  [`getLyricsBySongId`](https://opensubsonic.netlify.app/docs/endpoints/getlyricsbysongid/).
- Si no existen, se consulta [LRCLIB](https://lrclib.net/docs). La búsqueda admite
  créditos separados por “•”, remasterizaciones, acentos y puntuación, exigiendo
  coincidencia de título y artista. Las grabaciones con duración muy distinta se
  rechazan; una diferencia de más de seis segundos impide usar sus tiempos.
- Si LRCLIB falla o no encuentra la canción, se consulta
  [lyrics.ovh](https://github.com/NTag/lyrics.ovh#api) como proveedor independiente.
  Sus letras se muestran como texto sin sincronización en el reproductor y el widget.
- LRC admite marcas sin fracciones, marcas múltiples, offset y líneas vacías.
  Una sola línea con tiempo cero se reconoce como sincronizada.
- Las consultas LRCLIB se serializan con 250 ms de separación y respetan
  `Retry-After`. Un fallo de red se distingue de un resultado inexistente.
- La caché distingue servidor, cuenta, metadatos y duración. Las letras planas
  se revalidan después de un día y las sincronizadas después de 30 días. Se leen
  las copias del formato anterior y se renuevan al disponer de red. **Actualizar
  letra** conserva la copia disponible si falla la consulta.

En la revisión en vivo, “Abba Padre (Live)” pasó de fallo de coincidencia a 50
líneas sincronizadas; también se comprobaron una letra plana y otra sincronizada.
Se observaron tiempos de espera intermitentes del proveedor: la app no puede
garantizar su disponibilidad ni que todas las canciones estén en su catálogo.

Validación: `npm run test:audio-lyrics`, TypeScript y la instrumentación Android.
Esta última crea dos sesiones de audio y comprueba 16 bandas, ganancias
independientes y desactivación/reactivación en el motor real de Android.

### Recuperación ante HTTP 520 (1.4.1)

“11 Besos” de Morat existe en LRCLIB, con duración de 119 segundos y 26 marcas
sincronizadas. Un [HTTP 520](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-520/)
indica una respuesta inesperada del servidor de origen; no demuestra que falte
la letra. La versión 1.4.0 no reintentaba la consulta y descartaba la búsqueda
por palabras si fallaba la búsqueda estructurada.

La versión 1.4.1 permite **un reintento adicional por canción**, después de
800 ms, para fallos de red o HTTP 5xx. El presupuesto se comparte entre la consulta
exacta y las dos búsquedas: como máximo hay cuatro peticiones, cada una con
tiempo límite de seis segundos. Un error temporal en una búsqueda permite probar
la siguiente. Los HTTP 404 siguen significando que no hay coincidencia; los otros
errores permanentes no se reintentan. Los HTTP 429 y 5xx con `Retry-After` detienen
la búsqueda y respetan el plazo del proveedor. Se conserva la caché existente si
el fallo persiste.

Las pruebas de esa versión reproducían recuperación tras 520, búsqueda alternativa,
desconexión, fallo persistente, límite de intentos, caché y pausas del servidor.
La caída completa de LRCLIB todavía dejaba sin letras a quien no tuviera una copia
guardada o letras en Navidrome, lo que motivó el respaldo de la versión siguiente.

### Proveedor de respaldo independiente (1.4.2)

El orden de consulta es **copia guardada vigente → Navidrome/Subsonic → LRCLIB →
lyrics.ovh**. Este último ofrece `GET /v1/{artist}/{title}` sin clave y entrega
texto, sin tiempos ni datos de duración. Se consulta con título limpio y artista
principal, codificados por separado en la URL; la interfaz identifica el proveedor
y no activa seguimiento de versos para esa respuesta.

Ante un error de red, tiempo agotado, respuesta inválida o HTTP distinto de 404,
se pasa al respaldo desde el primer fallo de LRCLIB. Esto reemplaza el reintento
de 1.4.1 para evitar esperar varias consultas al mismo servicio caído. Si LRCLIB
responde sin coincidencias, se conservan las búsquedas estructurada y por palabras
antes de usar el respaldo. Una letra válida ya obtenida no se pierde si falla
la búsqueda de una versión sincronizada.

`LyricsProviderClient` mantiene colas independientes, seis segundos de límite por
petición y 250 ms de separación. Tras un fallo pausa ese proveedor 30 segundos;
para HTTP 429 o 5xx con `Retry-After` respeta el plazo indicado (60 segundos si no
es válido). La pausa de un servicio no detiene al otro. Las peticiones concurrentes
del widget y la pantalla siguen compartiendo el resultado de la misma canción.

La letra de respaldo se guarda para uso sin conexión. **Actualizar letra** vuelve
a intentar los proveedores y puede recuperar la versión sincronizada cuando
LRCLIB se restablezca. Un resultado plano nunca reemplaza una copia sincronizada
ya guardada. Si todos fallan, se conserva la caché; sin caché, se informa el error
de los proveedores. Un resultado inexistente o vacío no se guarda.

Validación en vivo del servicio con “11 Besos” de Morat: se simuló HTTP 520 solo
para LRCLIB y se consultó realmente lyrics.ovh; respondió HTTP 200 con texto y la
misma letra pudo recuperarse sin red. Las pruebas automáticas cubren además 403,
429, 503, desconexión, cancelación por tiempo límite, pausas independientes,
recuperación del proveedor principal, caché y respuestas compartidas.

### Identificación del cliente Android (1.4.3)

El error persistente se reprodujo al consultar la misma URL de “11 Besos” desde
la misma conexión, cambiando únicamente `User-Agent`:

| Identificación enviada | Resultado observado |
| --- | --- |
| `okhttp/4.9.2` (cabecera genérica reproducida desde el servidor) | HTTP 520 y `Retry-After: 60` |
| `okhttp/4.12.0` (cliente real del emulador Android) | HTTP 520 y `Retry-After: 60` |
| `SubsonicPlayer/1.4.3 (+https://github.com/DavidGC026/subsonic-player)` | HTTP 200, 26 líneas sincronizadas |

Esto apunta a un filtro por identificación del cliente. No se dispone de los
registros internos de LRCLIB para confirmar la regla exacta. El mantenedor
[documenta bloqueos de identificadores genéricos](https://github.com/tranxuanthang/lrclib/discussions/91)
en otros clientes. Las pruebas anteriores desde el servidor no reproducían el
identificador que OkHttp añade a las peticiones de Android.

`LyricsProviderClient` envía ahora la identidad real de la aplicación, su versión
tomada de `app.json` y la URL del proyecto. Mantiene las pausas, límites de tiempo
y el proveedor de respaldo. No necesita cambios en las cuentas ni en Navidrome.

Las copias planas de lyrics.ovh anteriores a este cambio se conservan para uso
sin conexión, pero se revalidan al disponer de red. `lookupRevision` en el registro
de caché evita repetir esta migración; las letras sincronizadas existentes mantienen
su vigencia. La prueba en vivo del servicio confirmó la mejora automática de una
copia plana antigua a las 26 líneas sincronizadas de LRCLIB y su posterior lectura
sin red. TypeScript y las 61 pruebas automatizadas pasan.

La instrumentación dispone de un diagnóstico de red optativo con el cliente
OkHttp real de React Native, sin imprimir las letras ni ejecutarse en la suite
habitual de widgets:

```bash
adb shell am instrument -w -e lyricsNetwork true \
  com.subsonic.player.test/com.subsonic.player.widget.WidgetRenderInstrumentation
```

Resultado en Android: identificador genérico, HTTP 520; identificación de la app,
HTTP 200 en 212 ms y 26 líneas sincronizadas. La prueba abre la actividad para que
Android permita la red al proceso instrumentado.

---

## 1. Salto rápido ±10/30 s

Patrón *podcast*: retroceder 10 s, avanzar 30 s. Tras la revisión visual del 10
de septiembre, estas acciones viven en el menú `⋮`: la línea de tiempo conserva
solo posición y duración y los controles principales vuelven a tener una jerarquía
propia de música.

- Dos filas accesibles del menú llaman a la misma operación derivada en teléfono
  y tablet. La vista inmersiva mantiene el transporte musical mínimo.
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
- `src/components/FullPlayer.tsx`: `handleSeekBy` y acciones del menú.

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
