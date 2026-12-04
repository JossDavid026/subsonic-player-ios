export const widgetDesigns = [
    { id: 'lyrics', name: 'Letras', size: '4 × 3', description: 'Versos adaptables, portada de fondo, progreso y controles de reproducción.' },
    { id: 'artwork_square', name: 'Portada', size: '2 × 3', description: 'Carátula de fondo, progreso y modos de reproducción.' },
    { id: 'vinyl_wide', name: 'Vinilo amplio', size: '4 × 3', description: 'Portada circular con un anillo de progreso.' },
    { id: 'artwork_strip', name: 'Franja', size: '4 × 1', description: 'Carátula panorámica y barra de progreso.' },
    { id: 'album_stack', name: 'Tarjeta vertical', size: '2 × 3', description: 'Portada superior sobre un fondo del color del tema.' },
    { id: 'album_wide', name: 'Tarjeta horizontal', size: '4 × 2', description: 'Portada lateral y controles de volumen al ampliar.' },
    { id: 'album_pill', name: 'Cápsula', size: '2 × 1', description: 'Portada alargada y un botón grande de reproducción.' },
    { id: 'style_a', name: 'Vinilo clásico', size: '4 × 2', description: 'Disco a la izquierda y controles a la derecha.' },
    { id: 'style_b', name: 'Panorámico', size: '4 × 2', description: 'Texto y controles sobre la carátula.' },
    { id: 'style_c', name: 'Tarjeta clásica', size: '4 × 2', description: 'Portada pequeña a la derecha y controles debajo.' },
    { id: 'style_d', name: 'Compacto', size: '4 × 1', description: 'Portada, título y controles en una fila.' },
] as const;

export type WidgetStyle = typeof widgetDesigns[number]['id'];

export function isWidgetStyle(value: unknown): value is WidgetStyle {
    return widgetDesigns.some(design => design.id === value);
}
