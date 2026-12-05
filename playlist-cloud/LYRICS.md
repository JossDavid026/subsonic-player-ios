# Letras por cuenta

La API guarda una letra propia por grabación y cuenta. Los clientes leen primero
esa letra y luego consultan las fuentes habituales. El servidor crea
`user_song_lyrics` al arrancar, después de crear la tabla de cuentas.

| Método | Ruta | Resultado |
| --- | --- | --- |
| GET | `/v1/account/lyrics/:trackKey` | `200` con `{"lyrics":null}` si falta la letra, o con el registro guardado. |
| PUT | `/v1/account/lyrics/:trackKey` | `200` con la letra guardada y su revisión. |

Ambas rutas requieren `Authorization: Bearer <token>`. En producción, la sesión
vinculada de TV puede leer las letras de la cuenta y la sesión del teléfono
puede leerlas y editarlas. `trackKey` son 32 caracteres
hexadecimales (MD5 del arreglo JSON con la URL base de Subsonic normalizada y el
ID de la canción). Los dispositivos deben usar la misma cuenta y la misma URL
base de Subsonic. La URL se reduce al origen y la ruta sin barras finales.

El cuerpo de PUT pide el formato (`lrc` o `plain`), el texto (hasta 64 000
caracteres, sin NUL), el origen (`manual` o `whisper`) y la revisión conocida
(`0` al crear).

```json
{
  "format": "lrc",
  "content": "[00:03.200]Primer verso\n[00:10.500]Segundo verso",
  "origin": "manual",
  "expectedRevision": 0
}
```

El registro devuelto contiene `format`, `content`, `origin` y `revision`.
Si otra edición ya se guardó, PUT devuelve `409` con `error: "lyrics_conflict"`
y la revisión actual. Repetir una petición cuya letra ya quedó guardada
devuelve el registro vigente. Un cuerpo inválido devuelve `400`.

Android e iOS pueden escribir, pegar o generar un borrador LRC con Whisper
Tiny Q5_1. El guardado de una pista de Subsonic requiere conexión. Tras
confirmarlo, la app conserva una copia para leer offline. TV lee la letra de la
misma cuenta al abrirla, al actualizarla y periódicamente mientras la muestra.
Las letras de archivos importados en modo local se guardan en el dispositivo.
