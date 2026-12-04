# Revisión de seguridad y memoria

> Segunda pasada (24 de julio de 2026) en [VULNERABILIDADES.md](./VULNERABILIDADES.md):
> emparejamiento con la TV, sal de autenticación Subsonic, path traversal en la
> caché y endurecimiento del manifiesto Android.

## Seguridad

### Corregido

- Dependencias transitivas compatibles actualizadas en `package-lock.json`.
- Validación consistente para configuración local, segura y remota.
- Rechazo de esquemas peligrosos o accidentales como `file:`, `javascript:` y URL con credenciales embebidas.
- Rechazo de query y fragmentos en la URL base para impedir composiciones ambiguas con endpoints REST.
- Advertencia visible para HTTP sin cifrado.
- Las credenciales del servidor ya se conservaban en Expo SecureStore; se mantuvo esa decisión.

### Pendiente

- Actualizar Expo para resolver la cadena residual de auditoría. No usar `npm audit fix --force` sin plan de migración y pruebas nativas.
- Revisar la API de playlists que almacena credenciales Navidrome: cifrado en reposo, rotación, revocación, rate limiting y logs deben validarse en el backend.
- Evitar telemetría o crash reports que incluyan URL de streaming, pues contienen parámetros de autenticación Subsonic.
- Considerar desactivar autenticación legacy por defecto de forma permanente; transmite una contraseña reversible aunque esté codificada en hexadecimal.

## Memoria y recursos

### Observaciones

- La caché de audio usa un índice LRU en memoria con un único escritor, una cola de descargas con límite global y cancelación real de la transferencia. Diseño actual en [CACHE-Y-DESCARGAS.md](./CACHE-Y-DESCARGAS.md) (revisado el 2026-11-12: la comprobación anterior por tamaño daba por válidas descargas cortadas y el `AbortController` no llegaba al transporte).
- La cuota (2 GB por defecto, configurable) cuenta solo la caché automática. Las descargas elegidas por el usuario están protegidas y quedan fuera de esa suma de forma intencional.
- Un trabajo de descarga sigue registrado hasta que la transferencia nativa termina, también al cancelar.
- Los listeners de red y AppState se desuscriben en el cleanup de `App`.
- Los listeners nativos del reproductor se adjuntan una sola vez mediante guardia global.
- Se corrigió el temporizador acumulable de scrobbling. Otros timers relevantes ya se reutilizan o cancelan.

### Medición recomendada

1. Perfil de 20 minutos con una biblioteca de al menos 10 000 canciones.
2. Recorrer Home, Biblioteca, Búsqueda, reproductor completo y cambiar 100 pistas.
3. Comparar heap JS tras forzar GC al inicio y al final; revisar crecimiento retenido en imágenes y arrays de cola.
4. Medir memoria nativa durante precarga con colas largas y durante descarga de FLAC.
5. Verificar que abandonar pantallas libera imágenes y que la caché de `expo-image` no crece sin estabilizarse.

No se afirma una cifra de consumo porque este entorno no ejecuta un dispositivo ni un profiler nativo; la revisión fue estática y de ciclos de vida.
