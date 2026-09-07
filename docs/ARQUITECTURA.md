# Decisiones de arquitectura y SOLID

## Servicio de configuración

Se creó `src/services/ServerConfigService.ts` como una política pura y reutilizable. Antes, la pantalla normalizaba la URL y el store confiaba en configuraciones restauradas. Esto producía reglas distintas según el origen del dato.

- **Responsabilidad única:** la pantalla captura y presenta; el store orquesta persistencia; el servicio valida y normaliza.
- **Abierto/cerrado:** nuevas reglas (host permitido, HTTPS obligatorio o puertos) pueden añadirse al servicio sin duplicarlas en cada consumidor.
- **Sustitución e interfaces:** el resultado `ServerConfigValidation` siempre expone la misma forma y evita excepciones para errores esperables de entrada.
- **Segregación:** el consumidor recibe sólo `config`, `error` y `warning`; no depende de detalles de almacenamiento o red.
- **Inversión de dependencias:** queda como siguiente paso inyectar esta política y un gateway de red en el store. En esta iteración se evitó una reescritura amplia sobre archivos con cambios locales existentes.

## Ciclo de vida del reproductor

El temporizador de scrobbling anterior no tenía propietario explícito: cada cambio de pista creaba otro timeout. Ahora existe un único `pendingScrobbleTimeout`; cambiar de pista cancela el anterior y cambiar de modo también lo libera. Esto reduce trabajo retenido, solicitudes obsoletas y cierres capturados en memoria.

## Safe-area del reproductor (gestos y botones)

Lo único que distingue la navegación por gestos de la de botones en Android es el tamaño del inset inferior: pequeño con la barra de gestos y ~48px con los tres botones. Todo contenido anclado al fondo debe reservar `useSafeAreaInsets().bottom` para no quedar tapado por la barra del sistema.

Al revisar las vistas del reproductor, `MiniPlayer`, `LyricsModal` y las vistas portrait/tablet e inmersiva de `FullPlayer` ya calculaban ese margen (`Math.max(insets.bottom, 16)` o equivalente). La excepción era la **vista de cola** del `FullPlayer`: su `DraggableFlatList` solo aplicaba un `paddingBottom: 16` fijo, suficiente en modo gestos por casualidad, pero insuficiente en modo botones, donde los últimos temas quedaban ocultos.

La corrección añade `contentContainerStyle={{ paddingBottom: bottomPadding + 16 }}` a la lista, reutilizando el `bottomPadding` (`Math.max(insets.bottom, 16)`) que el componente ya calculaba. El inset superior del encabezado (`paddingTop` de la barra de estado) es idéntico en ambos modos, así que no forma parte de este ajuste.

## Alcance deliberado

No se hizo una separación completa de `playerStore` porque es una refactorización de alto riesgo que necesita pruebas de reproducción nativa. El orden recomendado es extraer primero adaptadores sin cambiar conducta, cubrirlos con pruebas y después adelgazar el store.

## Interfaz y conservación de temas

`src/theme/chrome.ts` deriva bordes, superficies de navegación y el color de texto de los botones a partir del tema activo. El contraste sobre el acento se calcula por luminancia: el rojo necesita controles blancos y los acentos claros de StarryNight necesitan controles negros. Los fondos, efectos y recursos de cada diseño siguen definidos en `themeStore`; el texto secundario de Sky se aclara para que se lea sobre sus superficies oscuras.

`ScreenHeader` unifica la jerarquía y respeta el margen superior del sistema. En horizontal reduce su altura para dejar espacio a la biblioteca. Las cuadrículas calculan el tamaño de las portadas con el ancho útil; las listas de canciones conservan la virtualización y miden sus filas, en lugar de asumir alturas fijas que fallan al aumentar el texto.

La barra de pestañas reserva su espacio también en los temas transparentes. Cuando aparece el minirreproductor, este se encarga del margen inferior del sistema para evitar reservarlo dos veces. Los controles de reproducción y favoritos son áreas independientes, de modo que pulsarlos no abre otra vista.

El selector muestra primero los temas y después los ajustes del widget. Sus vistas previas usan los fondos existentes y estrellas estáticas para evitar ejecutar una animación por cada tema instalado.
