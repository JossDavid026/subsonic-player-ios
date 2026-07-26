# Widgets de pantalla de inicio

Fecha: 24 de julio de 2026

## Punto de partida

Los cuatro estilos de widget compartían un mismo defecto: la carátula era una
miniatura pequeña sobre un fondo plano gris y el resto del widget quedaba vacío.
Además había tres problemas concretos:

1. **No se usaba la portada como fondo.** Era lo que se pedía, y RemoteViews no
   permite hacerlo con XML: no sabe recortar en círculo, redondear esquinas ni
   desenfocar.
2. **El proveedor pintaba el contenedor transparente** (`setBackgroundColor` a
   `TRANSPARENT` sobre `widget_container`), así que el fondo del layout no se
   veía nunca.
3. **El selector de estilo parecía roto.** El estilo sólo viajaba al widget
   dentro de `updateWidget`, que se llama desde eventos de reproducción; al
   elegirlo en Ajustes sin música sonando, el widget no se repintaba.

## Cómo funciona ahora

```
playerStore ──updateWidget(title, artist, isPlaying, coverUrl, accent, style)──┐
widgetStore ──setStyle(style)──────────────────────────────────────────────────┤
                                                                               ▼
                                                                        WidgetModule
                                            (descarga la portada, la reescala a ≤512 px
                                             y la guarda en widget_cover_src.png)
                                                                               │
                                                                               ▼
                                                                   MusicWidgetProvider
                                              (lee el tamaño real de cada instancia y
                                               genera fondo + miniatura con WidgetArtwork)
                                                                               │
                                                              setImageViewBitmap ▼
                                                                           Launcher
```

### Reparto de responsabilidades

| Pieza | De qué se ocupa |
| --- | --- |
| `WidgetModule.kt` | Puente con JS. Descarga o lee la portada, la reescala y la guarda **sin recortar**. No sabe nada de estilos ni de tamaños. |
| `WidgetArtwork.kt` | Todo el dibujo: recorte por proporción, desenfoque, velo, degradado, máscara circular y cuadrada redondeada. |
| `MusicWidgetProvider.kt` | Decide qué se pinta: elige layout, pregunta al launcher el tamaño de **esa** instancia y encarga los bitmaps a la medida. |
| `res/layout/widget_music_style_*.xml` | Estructura y colores por defecto (los que se ven cuando todavía no hay portada). |

El recorte no se hace en el módulo a propósito: la forma depende del estilo
elegido y el tamaño del fondo depende de cuánto haya estirado el usuario ese
widget concreto. Ninguna de las dos cosas se conoce en el momento de la
descarga, y hay que rehacerlas al redimensionar (`onAppWidgetOptionsChanged`).

## Decisiones que no son obvias

**El desenfoque es una reducción seguida de una ampliación.** Se reduce el
bitmap entre 3 y 8 veces y se vuelve a ampliar con filtrado bilineal. No es un
gaussiano real, pero para un fondo es indistinguible. La alternativa era
RenderScript (obsoleto desde API 31) o `RenderEffect` (API 31+ y sólo aplicable
a vistas reales, no a RemoteViews).

**El fondo se limita a 90 000 píxeles.** Los bitmaps de un widget viajan al
launcher por Binder y la transacción entera no llega a 1 MB. 90 000 px en
ARGB_8888 son unos 360 KB, que deja sitio para la miniatura. Como la imagen va
desenfocada, la pérdida de resolución no se nota.

**Las esquinas redondeadas van pintadas en el bitmap.** RemoteViews no puede
recortar una `ImageView` a un `outline`. El radio se toma de
`android.R.dimen.system_app_widget_background_radius` en API 31+, que es
exactamente con el que el sistema recorta el widget: cualquier otro valor deja
asomar una esquina de imagen fuera del contenedor.

**Los colores sólo se fuerzan cuando hay portada.** Sin imagen, el widget deja
los colores del XML (`res/color/` y `res/color-v31/`, que en Android 12+ se
resuelven con los colores dinámicos del sistema) para que el launcher los pinte
con el tema de la pantalla de inicio, no con el tema oscuro forzado de la app.
Con imagen se impone texto blanco y chips oscuros bajo los botones, que es lo
único legible sobre cualquier carátula.

**Todos los estilos comparten los mismos ids.** `widget_backdrop`,
`widget_cover`, `widget_title`, `widget_artist` y los tres botones existen en
los cuatro layouts. Si el proveedor toca un id que no está en el layout elegido,
RemoteViews lanza `ActionException` y el widget se queda en «Error al cargar el
widget». El estilo B no usa miniatura, pero declara `widget_cover` oculta en vez
de omitirla.

## Los cuatro estilos

| Estilo | Aspecto | Fondo |
| --- | --- | --- |
| A · Vinilo | Miniatura circular de 78 dp a la izquierda, texto y controles a la derecha | Carátula muy desenfocada (÷8) y oscurecida |
| B · Portada a sangre | La carátula ocupa el widget entero; texto y controles abajo | Carátula suave (÷3) con degradado inferior fuerte |
| C · Tarjeta | Texto a la izquierda, portada cuadrada redondeada de 64 dp a la derecha | Carátula muy desenfocada |
| D · Píldora | Formato bajo: portada de 46 dp, texto y controles compactos | Carátula muy desenfocada |

Si el usuario no ha elegido estilo, cada instancia toma uno según
`appWidgetId % 4`, como ya hacía antes.

## Ficheros

**Nuevos**

- `android/app/src/main/java/com/subsonic/player/widget/WidgetArtwork.kt`
- `android/app/src/main/res/drawable/ic_widget_play.xml`, `ic_widget_pause.xml`,
  `ic_widget_prev.xml`, `ic_widget_next.xml`
- `android/app/src/main/res/drawable/widget_chip_on_art.xml`,
  `widget_chip_flat.xml`, `widget_play_button.xml`,
  `widget_cover_placeholder.xml`, `widget_cover_placeholder_round.xml`

**Modificados**

- `android/app/src/main/java/com/subsonic/player/widget/MusicWidgetProvider.kt`
  — reescrito: render por instancia, fondo con carátula, `setStyle`,
  `onAppWidgetOptionsChanged`, eliminado el contenedor transparente.
- `android/app/src/main/java/com/subsonic/player/widget/WidgetModule.kt`
  — guarda la portada original en `widget_cover_src.png` (escritura en temporal
  y renombrado, porque el proveedor puede estar leyendo la anterior) y añade
  `setStyle`.
- `android/app/src/main/res/layout/widget_music_style_a|b|c|d.xml` — reescritos
  sobre `FrameLayout` con `widget_backdrop` al fondo.
- `android/app/src/main/res/values/colors.xml` — dos colores nuevos,
  `widget_on_surface_variant` y `widget_control_chip`. Los otros tres
  (`widget_surface`, `widget_on_surface`, `widget_primary`) **no** se declaran
  aquí: ya existen en `res/color/` y declararlos otra vez es un recurso
  duplicado y un error de compilación.
- `android/app/src/main/res/xml/widget_music_info.xml` — `minHeight` sube de
  40 dp a 60 dp y se añaden `targetCell`, `maxResize`, `previewLayout` y
  descripción.
- `android/app/src/main/res/values/strings.xml` — `widget_music_description`.
- `src/store/widgetStore.ts` — al cambiar de estilo llama a
  `WidgetModule.setStyle` para repintar en el acto.

## Casos de prueba manual

1. Añadir un widget sin haber reproducido nada: se ve el marcador de posición,
   sin fondo de imagen y con los colores del sistema.
2. Reproducir una canción con portada: el fondo pasa a ser la carátula
   desenfocada y el texto se vuelve blanco.
3. Cambiar de canción: fondo y miniatura cambian a la vez, sin quedarse con la
   portada anterior.
4. Redimensionar el widget a lo ancho y a lo alto: el fondo se regenera con la
   nueva proporción y no aparece estirado.
5. Cambiar el estilo en Ajustes → Temas con la música parada: el widget cambia
   inmediatamente.
6. Reproducir una canción sin portada tras otra que sí la tenía: el fondo
   desaparece en vez de quedarse con la imagen anterior.
7. Probar en tema claro y oscuro del sistema, y en Android 12+ con colores
   dinámicos activos.

## Limitaciones conocidas

- La portada se descarga en un hilo suelto dentro de `WidgetModule`. Si la red
  falla, el widget se queda sin fondo (no con el de la canción anterior), que es
  el comportamiento menos confuso.
- El desenfoque se recalcula al redimensionar, no de forma continua durante el
  arrastre: el launcher sólo notifica el tamaño final.
- Antes de Android 12 el botón de reproducción no se puede tintar con el acento
  del tema (RemoteViews no expone `setBackgroundTintList`); se queda con el
  color estático del drawable.
