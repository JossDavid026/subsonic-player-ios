# Widgets de pantalla de inicio

Actualizado: 15 de septiembre de 2026 · Subsonic Player 1.5.0

## Diseños y uso

En **Ajustes → Temas → Widgets** hay once diseños. La selección se guarda y
se aplica a todas las instancias, incluso con la reproducción pausada. Las
miniaturas muestran la portada actual; sin música se usa un marcador de posición.

Para añadirlo: mantener pulsado el escritorio de Android → Widgets → Subsonic
Player. El tamaño en celdas es orientativo: depende del launcher.

Las imágenes de `ejemplos/` son referencias visuales. Sus seis formatos se
implementan con layouts nativos, iconos vectoriales y la carátula de cada canción.
No se incluyen las canciones ni las portadas de las referencias.

| Identificador | Nombre | Tamaño orientativo | Diseño |
| --- | --- | --- | --- |
| `lyrics` | Letras | 4 × 3 | Portada de fondo, versos adaptables, progreso y controles |
| `artwork_square` | Portada | 2 × 3 | Portada de fondo, controles centrados, repetir, aleatorio y progreso |
| `vinyl_wide` | Vinilo amplio | 4 × 3 | Portada circular a la derecha con anillo de progreso |
| `artwork_strip` | Franja | 4 × 1 | Portada panorámica, controles y barra de progreso |
| `album_stack` | Tarjeta vertical | 2 × 3 | Portada superior alargada, texto centrado y controles |
| `album_wide` | Tarjeta horizontal | 4 × 2 | Portada lateral, controles y volumen al ampliar |
| `album_pill` | Cápsula | 2 × 1 | Portada alargada y botón grande de reproducción |
| `style_a` | Vinilo clásico | 4 × 2 | Portada circular a la izquierda |
| `style_b` | Panorámico | 4 × 2 | Texto y controles sobre la carátula |
| `style_c` | Tarjeta clásica | 4 × 2 | Portada pequeña a la derecha |
| `style_d` | Compacto | 4 × 1 | Portada, texto y controles en una fila |

Los seis diseños de ejemplos usan el color del tema sobre una superficie oscura.
El acento se aclara para mantener legibles el texto y los controles. Letras usa
la portada como fondo, texto blanco, un velo negro del 65 % y un degradado inferior.
Sin portada muestra una superficie oscura derivada del tema. Las miniaturas del
selector reflejan este diseño.

### Al redimensionar

Los formatos nuevos se adaptan al espacio disponible:

- Por debajo de 156 dp de alto, las tarjetas pasan a cápsula.
- Un vinilo amplio de menos de 184 dp de alto pasa a franja; si es estrecho,
  pasa a portada cuadrada.
- Una portada cuadrada de menos de 176 dp de alto pasa a franja. Repetir y
  aleatorio se muestran desde 224 dp de alto.
- La franja oculta el texto por debajo de 280 dp de ancho y conserva la
  descripción accesible de la canción.
- El volumen aparece en la tarjeta horizontal desde 396 dp de ancho.
- Letras usa una fila compacta sólo por debajo de 136 dp de alto; con texto del
  sistema ampliado más de 1,3 veces, el límite pasa a 176 dp. Conserva varias
  líneas y pausa; desde 300 dp de ancho también permite pasar a la siguiente pista.
- En Letras, el formato completo muestra título, anterior, pausa y siguiente.
  Desde 272 dp de ancho añade aleatorio y repetir; desde 384 dp añade volumen.
  Con escala de texto normal, la portada pequeña y el artista aparecen desde
  160 dp de alto, el progreso desde 168 dp, la línea siguiente desde 248 dp y el
  estado de la letra desde 300 dp. Estos elementos secundarios se ocultan antes
  cuando el texto del sistema está ampliado, para dejar espacio al verso.

El verso usa el espacio restante y se ajusta entre 12 y 28 sp (12–20 sp en formato
compacto) con el autoajuste nativo de Android 8 o posterior. Se permiten hasta
ocho líneas, seis en compacto. Los casos extremos conservan elipsis y una
descripción accesible con el texto; tocar el fondo abre la app.

El mínimo de redimensionado es 180 × 68 dp. Los controles nuevos tienen áreas
táctiles de al menos 48 dp. Se construyen vistas para ambas orientaciones,
siguiendo las opciones de tamaño que proporciona Android:
[layouts flexibles de widgets](https://developer.android.com/develop/ui/views/appwidgets/layouts).

## Reproducción y sincronización

Desde el 2026-11-12 el módulo informa cuántos widgets hay, si usan letras y si
la pantalla está encendida. JS descubre ese estado una vez al iniciar y al volver
a primer plano; los demás cambios llegan por eventos nativos. Sin widgets o con
pantalla apagada, los avances no cruzan el puente ni buscan portadas o letras
para el launcher. Al añadir un widget o encender la pantalla se publica el estado
actual, incluso en pausa; no se espera a cambiar de canción.

La deduplicación del porcentaje sucede antes del puente y antes de escribir
SharedPreferences. Una hora simulada sin widgets elimina las 3.600 publicaciones
de progreso; una pista de una hora con widget requiere 100 cambios de porcentaje
(hasta 101 incluyendo el final), además de metadatos y cambios de modos.

Las letras se cargan por demanda del reproductor visible o del widget de letras.
El reproductor sólo consulta posición a 250 ms cuando muestra letras sincronizadas,
está reproduciendo y la app está activa. En pausa, cola, vista inmersiva, sin letra
sincronizada o en segundo plano elimina hasta 14.400 consultas nativas por hora;
los seeks en pausa usan el estado local. El progreso del servicio de audio conserva
`progressUpdateEventInterval: 1`, necesario para escuchas y temporizador de sueño.


`playerStore`, `themeStore` y `widgetStore` → `WidgetPlayback.ts` →
`WidgetModule.kt` → `MusicWidgetProvider.kt` → launcher.

- **Metadatos y portada:** se publican al cambiar de pista, imagen, estado,
  tema o estilo. Pausar no vuelve a descargar una portada ya guardada.
- **Progreso y modos:** viajan por `updatePlayback`; el launcher recibe una
  actualización parcial al cambiar el porcentaje entero o repetir/aleatorio.
  No se reconstruyen los fondos en cada avance.
- **Controles:** las acciones se envían al estado de reproducción de Subsonic.
  Anterior mantiene el comportamiento de reiniciar o retroceder del reproductor.
  Repetir alterna desactivado → cola → canción → desactivado.
- **Volumen:** ajusta el volumen multimedia del dispositivo.
- **Letras:** `lyricsStore` y `WidgetLyrics.ts` publican el verso según la posición
  real, también al avanzar o retroceder. `updateLyrics` actualiza texto y progreso;
  conserva los bitmaps de portada enviados al launcher. Las letras planas muestran un fragmento estático
  identificado como “Sin sincronización”. Se distinguen carga, error e instrumental.
- **Sin proceso activo:** tocar un control abre la app. No se envían teclas
  multimedia a otra aplicación que pueda estar reproduciendo audio.

### Archivos principales

| Archivo | Responsabilidad |
| --- | --- |
| `src/widgets/designs.ts` | Catálogo, nombres, tamaños y validación de estilos persistidos |
| `src/components/WidgetPicker.tsx` | Selección accesible y guía para añadir widgets |
| `src/components/WidgetPreview.tsx` | Miniaturas específicas de cada diseño |
| `src/services/WidgetPlayback.ts` | Evitar publicaciones de metadatos repetidas |
| `WidgetModule.kt` | Estado nativo, controles y caché de portada |
| `ExampleWidgetRenderer.kt` | Tamaños, apariencia y actualizaciones de los seis diseños nuevos |
| `WidgetArtwork.kt` | Recortes, fondos, botones y progreso dibujados en bitmaps |
| `LyricsWidgetRenderer.kt` | Versos adaptables, portada, progreso y controles del widget de letras |

Los archivos Kotlin están en
`android/app/src/main/java/com/subsonic/player/widget/`.

## Decisiones de implementación

Las formas y los fondos se dibujan antes de enviarlos a `RemoteViews`, porque
el launcher no admite vistas personalizadas. Los fondos y recortes se limitan a
90 000 píxeles por bitmap; los botones usan 96 × 96 y el anillo 192 × 192.
El radio se ajusta a la reducción del bitmap para conservar las esquinas.

El desenfoque se calcula sobre ese bitmap con tres pasadas separables de filtro
de caja. Sustituye la reducción adicional seguida de ampliación que producía
bloques visibles. El coste es lineal en píxeles y se aplica a los fondos que
solicitan desenfoque, incluidos los cuatro diseños clásicos. Las miniaturas
permanecen nítidas. El fondo se compone sobre negro si la portada tiene transparencia.

La descarga de portada usa un ejecutor y un identificador de generación. Una
descarga antigua no puede reemplazar la imagen de una pista nueva. Cada trabajo
escribe un temporal y sólo publica el archivo si sigue correspondiendo a la
canción actual. Se admiten archivos, URI `content://` y HTTP(S), con tiempos
máximos de conexión y lectura de cinco segundos.

Se corrigieron los recursos `widget_surface` y `widget_primary` de `res/color`
y `res/color-v31`: usaban una etiqueta `color` inválida para un archivo de color
independiente. AAPT los compilaba, pero al inflarlos Android lanzaba
`Resources.NotFoundException`. Ahora usan selectores válidos. El color de texto
base tampoco depende de recursos del sistema introducidos después de API 24.

Los controles de cada diseño se actualizan sólo si existen en su layout. La
cápsula, por ejemplo, sólo declara el botón de reproducción. Esto evita errores
`RemoteViews.ActionException` al cambiar de estilo o tamaño.

Los metadatos usan `maxLines=1` y elipsis; los versos permiten varias líneas.
`singleLine` habilitaba un área horizontal
de desplazamiento muy ancha que podía dejar el texto centrado fuera del widget;
se comprobó la posición del texto en las capturas nativas y en la instrumentación.

## Verificación

```bash
npm run test:widgets
npm run test:audio-lyrics
npx tsc --noEmit
cd android
./gradlew :app:connectedDebugAndroidTest \
  -Dorg.gradle.java.home=/usr/lib/jvm/java-21-openjdk-amd64
```

`WidgetRenderInstrumentation` infla y actualiza las vistas de los siete diseños
con once tamaños, con/sin portada y dos escalas de texto: **308 combinaciones**.
Comprueba tamaños táctiles, límites, acciones y la descripción de reproducir/pausar.
En Letras también comprueba que un verso largo cabe en tamaños habituales,
que las actualizaciones parciales cambian texto y modos y que conservan el fondo.
También guarda capturas nativas en `files/widget-review` del almacenamiento
externo de la app de prueba. No introduce dependencias nuevas en producción.

El selector se revisó a 320 y 375 px, en horizontal y sin portada, incluyendo
la persistencia de la selección y los estados accesibles. La vista previa en
navegador usa datos de prueba; los layouts Android se verifican en el emulador.

## Límites

- Los widgets de escritorio sólo están implementados en Android.
- Las letras avanzan mientras hay una sesión de reproducción activa. Las letras
  disponibles dependen del servidor, LRCLIB o lyrics.ovh (letra plana); se reutilizan las copias guardadas.
- El anillo y la barra muestran progreso; no se arrastran para buscar una posición.
- Si falla la descarga se muestra el marcador, no la portada de otra pista.
- El fondo se regenera al recibir el tamaño final del launcher, no en cada
  fotograma del arrastre.
- Los controles de los cuatro diseños clásicos mantienen sus tamaños originales.
