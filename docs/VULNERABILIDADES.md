# Revisión de vulnerabilidades — 24 de julio de 2026

Segunda pasada de seguridad, posterior a la de [SEGURIDAD_Y_MEMORIA.md](./SEGURIDAD_Y_MEMORIA.md).
Aquella se centró en la validación de la configuración del servidor; ésta revisa
el canal de vinculación con la TV, la autenticación Subsonic, la escritura en
disco y el endurecimiento de la app Android.

El trabajo se hizo en tres rondas. La primera endureció el canal LAN existente; la
segunda lo **eliminó** y lo sustituyó por un flujo *device code* contra la API de
la cuenta, que es lo que cierra de verdad los hallazgos 1 a 3. Se documentan las
dos porque la primera explica por qué la segunda era necesaria.

La tercera ronda audita el **backend desplegado** (`playlist-cloud`), que es lo
que queda expuesto a internet a través del túnel de Cloudflare. Está al final,
en [Tercera ronda](#tercera-ronda--auditoría-del-backend-desplegado), y contiene
los dos hallazgos más graves de toda la revisión.

---

## 1. Exfiltración de credenciales dirigida por código QR — **crítica**

**Dónde:** `src/screens/DevicesScreen.tsx`

**Qué pasaba.** El QR escaneado controlaba por completo el destino:

```ts
const tvUrl = `http://${parsed.ip}:${parsed.port}/auth`;
await fetch(tvUrl, { method: 'POST', body: JSON.stringify({ url, username, password, ... }) });
```

No había validación de `ip`, ni confirmación del usuario, ni cifrado. Bastaba con
mostrar un QR —en un cartel, una web, una captura reenviada— para que la app
enviara la URL, el usuario y la **contraseña en claro** del servidor Navidrome a
cualquier host de internet. El único requisito era que la víctima abriera
«Vincular TV» y apuntara la cámara.

**Corrección (ronda 1).** `TvPairingService.parseOffer()` limitó el destino a
IPv4 privadas y al puerto permitido, con confirmación explícita y tiempo límite.

**Corrección definitiva (ronda 2).** El QR ya no nombra ningún destino. Sólo
lleva un código de emparejamiento:

```json
{ "action": "subsonic_tv_pair_v3", "code": "K7M2PQ84" }
```

El celular no envía nada a ese código: llama a `POST /v1/tv/pairing/approve` en
**su propia API, por TLS y con su sesión**. Un QR manipulado, en el peor de los
casos, aprueba el emparejamiento de una televisión ajena —que el usuario ve
inmediatamente en la lista de dispositivos y puede revocar— pero **no puede
desviar credenciales a ninguna parte**, porque el destino de la petición ya no
depende de lo escaneado. La contraseña de Navidrome nunca sale del celular.

## 2. Servidor de vinculación sin autenticar en la red local — **alta**

**Dónde:** `android/app/src/main/java/com/subsonic/player/tv/TvAuthModule.kt`,
`src/screens/tv/TVConnectScreen.tsx`

**Qué pasaba.** La TV abría un socket en el puerto 4533 y guardaba como propia
cualquier configuración que llegara. El QR no llevaba ningún secreto
(`{ip, port, action}`), de modo que **cualquier equipo de la red Wi-Fi** podía
apuntar la televisión a un servidor Subsonic controlado por un atacante: toda la
navegación y reproducción posterior pasaría por él, y las credenciales
plantadas quedarían guardadas en SecureStore como legítimas.

Además el payload recibido se guardaba sin pasar por `ServerConfigService`, es
decir, sin ninguna de las reglas de URL que sí se aplican al alta manual.

**Corrección (ronda 1).** Código de un solo uso comparado con `timingSafeEqual`,
validación del payload por `ServerConfigService` y cierre del socket al terminar.

**Corrección definitiva (ronda 2).** **Se eliminó el servidor.**
`TvAuthModule.kt` está borrado y `TvPackage` ya no registra ningún módulo nativo
(conserva sólo `TVFocusableViewManager`, que es UI). La televisión no escucha en
ningún puerto, así que la superficie de ataque desde la Wi-Fi es cero. El sentido
del flujo se invirtió: ahora es la TV la que sale hacia la API.

## 3. Denegación de servicio por `Content-Length` no acotado — **alta**

**Dónde:** `TvAuthModule.kt`

**Qué pasaba.**

```kotlin
val charArray = CharArray(contentLength)   // contentLength lo elige el cliente
```

Un `Content-Length: 2000000000` reservaba varios GB y tumbaba la app. Cualquier
dispositivo de la red podía provocarlo con una petición. Junto a eso:

- `reader.read(...)` se asumía completo; una lectura parcial dejaba basura del
  buffer dentro del cuerpo entregado al parser;
- los clientes se atendían **en serie dentro del bucle de `accept`** y sin
  tiempo límite, así que una conexión que no enviara nada bloqueaba el
  emparejamiento indefinidamente (slow-loris).

**Corrección (ronda 1).** Límites de cuerpo, cabeceras y tiempo; hilo por
cliente; filtro de origen site-local.

**Corrección definitiva (ronda 2).** El archivo ya no existe. El servidor que
había que acotar desapareció con él.

## 4. Sal de autenticación Subsonic débil y reutilizada — **media**

**Dónde:** `src/api/subsonicClient.ts`

**Qué pasaba.**

```ts
private generateSalt(): string {
  return Math.random().toString(36).substring(2, 15);
}
```

El token Subsonic es `md5(contraseña + sal)`, así que la sal es lo único que
impide precomputar ese hash. `Math.random()` no es un generador criptográfico y
el resultado se truncaba a unos pocos caracteres base36. Además la sal se
generaba **una sola vez** por `setConfig` y se reutilizaba en todas las
peticiones de la sesión.

**Corrección.**

- `src/utils/secureRandom.ts` (nuevo) es la única fuente de aleatoriedad
  sensible. Usa **`expo-crypto`** (`Crypto.getRandomBytes`, el CSPRNG del
  sistema); Hermes no expone WebCrypto, así que sin ese módulo no había ninguna
  fuente fuerte disponible. Queda una ruta de respaldo por si la llamada nativa
  falla, marcada con `usedInsecureFallback()` para que sea detectable en vez de
  silenciosa.
- Sal de 16 bytes (32 hex) frente a los ~11 caracteres anteriores.
- Sal **nueva en cada llamada a la API**.
- Las URL de stream y portada conservan una sal estable por sesión a propósito:
  son la clave de caché de `expo-image` y de TrackPlayer, y rotarlas invalidaría
  la caché en cada render sin aportar seguridad (Subsonic no expira tokens, así
  que una URL capturada vale lo mismo con sal fija que con sal rotatoria).

## 5. Path traversal en los nombres de fichero de la caché — **media**

**Dónde:** `src/services/CacheManager.ts`

**Qué pasaba.**

```ts
function getFileName(songId: string, extension: string): string {
    return extension ? `${songId}.${extension}` : songId;
}
```

`song.id`, `song.suffix` y `coverArtId` los elige el servidor remoto. Un
Navidrome hostil o comprometido podía responder con
`id: "../../databases/RKStorage"` y hacer que las lecturas, escrituras y
**borrados** de este módulo salieran del directorio de caché. Que el servidor
sea el del propio usuario no lo convierte en entrada confiable.

Llamaba la atención que `sanitizePlaylistCoverId` ya existía: la regla se conocía
pero se aplicaba sólo a un identificador de tres.

**Corrección.** `src/utils/pathSafety.ts` (nuevo) define `sanitizePathToken` y
`sanitizeExtension`, y los tres identificadores pasan ahora por ahí.
`sanitizePlaylistCoverId` delega en la función común en lugar de repetir el regex.

## 6. Copia de seguridad de datos de la app habilitada — **baja**

**Dónde:** `app.json`, `AndroidManifest.xml`

`android:allowBackup="true"` (valor por defecto) permite extraer el contenido de
la app por los mecanismos de backup del sistema. SecureStore está respaldado por
el Keystore y no se descifra fuera del dispositivo, pero AsyncStorage —sesión de
usuario, índice de descargas, biblioteca— sí sale en claro.

Se puso `allowBackup: false` en `app.json` (fuente de verdad, porque `android/`
lo regenera `expo prebuild`) y también en el manifiesto ya generado.

## 7. HTTP bloqueado en release y sin límite de destino — **media**

**Dónde:** `AndroidManifest.xml`, `src/services/ServerConfigService.ts`

**Qué pasaba.** Sólo los manifiestos de *debug* declaraban
`usesCleartextTraffic`. Desde Android 9 el valor por defecto es `false`, así que
en un build de release **cualquier servidor `http://` fallaba** — y como el
validador aceptaba `http:` sin restricción, la app permitía configurar un
servidor de internet al que la contraseña Subsonic viajaría legible.

Es decir, los dos errores posibles a la vez: bloqueado donde hacía falta
(Navidrome doméstico sin certificado) y permitido donde no (internet).

**Corrección.** Se separó la capacidad de la política.

- **Capacidad:** `expo-build-properties` con `android.usesCleartextTraffic: true`
  en `app.json`, de modo que sobreviva a `expo prebuild` en lugar de ser un
  parche manual sobre `android/`.
- **Política:** `src/utils/networkPolicy.ts` (nuevo) define
  `isLocalNetworkHost()` —RFC1918, loopback, link-local, CGNAT, ULA IPv6,
  `.local`, `.home.arpa`— y `ServerConfigService.validate()` **rechaza `http://`
  hacia cualquier host que no sea local**, con aviso (no error) cuando sí lo es.

Un `network_security_config.xml` habría sido más elegante, pero no sirve: sólo
admite dominios e IP literales, **no rangos CIDR**, y el servidor del usuario
puede estar en cualquier dirección que reparta su router. Por eso el límite se
aplica en la validación, que sí puede razonar sobre rangos.

---

## El nuevo emparejamiento de TV (flujo *device code*)

Sustituye por completo al handshake LAN. Sigue el patrón de RFC 8628, el mismo
que usan las apps de TV de los servicios de streaming.

```
TV                          API (playlists.dvguzman.com)          Celular
 |-- POST /tv/pairing/start ------->|
 |<-- {userCode, deviceCode} -------|
 | muestra userCode + QR            |
 |-- POST /tv/pairing/poll -------->|   (cada 3 s)
 |<-- {status: "pending"} ----------|
 |                                  |<-- POST /v1/tv/pairing/approve  (TLS + sesión)
 |-- POST /tv/pairing/poll -------->|      {userCode}
 |<-- {status:"approved", token} ---|
 | guarda token → GET /v1/account/navidrome-credentials
```

Las propiedades que importan:

- **La contraseña de Navidrome no cruza la red local.** La TV recibe un *token de
  sesión propio* y con él pide la configuración a la API por TLS.
- **`userCode` es público; `deviceCode` es el secreto.** El código corto que se
  ve en pantalla sólo sirve para que el celular identifique *qué* solicitud
  aprobar; el token se entrega únicamente a quien posee el `deviceCode`, que
  nunca se muestra ni se imprime en el QR. Alfabeto sin caracteres ambiguos
  (`0/O`, `1/I`), 8 posiciones ≈ 40 bits.
- **Sólo una cuenta autenticada aprueba.** El endpoint de aprobación exige sesión
  y está limitado por tasa por usuario.
- **Caducidad y un solo uso.** 10 minutos, máximo 400 sondeos, y el canje es
  atómico (`UPDATE ... WHERE redeemed_at IS NULL`): un `deviceCode` filtrado
  después del canje no vale nada.
- **Revocable.** Es lo que pedía el punto 2 de «Pendiente» de la ronda 1. Cada
  sesión guarda `device_name`, `device_kind` y `last_seen_at`;
  `GET /v1/account/sessions` las lista y `DELETE /v1/account/sessions/:id` marca
  `revoked_at`, que `getSessionUserByToken` comprueba en cada petición. La
  pantalla **Dispositivos** del celular muestra la lista y permite revocar.

### Cambios en el backend (`playlist-cloud/api/src/server.js`)

- Tabla `tv_pairing_requests` (código, hash del `deviceCode`, aprobador,
  caducidad, contador de sondeos).
- Columnas nuevas en `user_sessions`: `device_name`, `device_kind`,
  `last_seen_at`, `revoked_at`.
- Endpoints: `POST /tv/pairing/start`, `POST /tv/pairing/poll` (sin autenticar,
  son la TV antes de tener sesión), `POST /v1/tv/pairing/approve`,
  `POST /v1/tv/pairing/deny`, `GET /v1/account/sessions`,
  `DELETE /v1/account/sessions/:id`.
- El `deviceCode` se guarda **hasheado**, igual que ya se hacía con los tokens de
  sesión: una lectura de la base de datos no permite reclamar tokens.

La migración es automática: `ensureSchema()` usa `CREATE TABLE IF NOT EXISTS` y
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, y corre al arrancar. **Basta con
redesplegar el backend**; no hace falta tocar la base de datos a mano.

---

## Decisiones SOLID

El criterio fue el mismo que guio `ServerConfigService` en la revisión anterior:
**una regla de seguridad, un módulo, todos los puntos de entrada obligados a
pasar por él**. Una regla duplicada en dos pantallas es una regla que acabará
divergiendo, y en seguridad esa divergencia es el agujero.

- **Responsabilidad única.** `TvPairingService` quedó reducido a lo único que le
  corresponde ahora: qué forma tiene un código válido y cómo se codifica en el
  QR. Ya no sabe de red, porque ya no hay red que conocer. `networkPolicy`
  responde «¿es local este host?» y nada más; `pathSafety`, «¿es seguro este
  nombre de fichero?»; `secureRandom`, «dame bytes impredecibles».
- **Inversión de dependencias.** Los dos extremos del handshake dependen del
  mismo módulo de política en vez de reimplementar cada uno su validación —que
  es justo lo que permitía que el lado TV aceptara lo que el lado celular ni
  comprobaba—. `ServerConfigService` pide `isLocalNetworkHost` sin saber cómo se
  decide.
- **Abierto/cerrado.** Cambiar la longitud del código, añadir un rango de red
  aceptado o sustituir el generador aleatorio se hace en un archivo, sin tocar
  pantallas ni backend.
- **No se repite la regla.** `sanitizePlaylistCoverId` delega en `pathSafety`;
  `TVConnectScreen` dejó de normalizar la URL por su cuenta y delega en
  `ServerConfigService` a través de `saveConfig`; el predicado de red privada
  vive en un solo sitio en vez de en el servicio de emparejamiento *y* en el
  validador.

## Archivos tocados

| Archivo | Cambio |
|---|---|
| `src/utils/secureRandom.ts` | Nuevo. Aleatoriedad vía `expo-crypto` y comparación en tiempo constante. |
| `src/utils/pathSafety.ts` | Nuevo. Normalización de identificadores que llegan al sistema de archivos. |
| `src/utils/networkPolicy.ts` | Nuevo. Define qué host cuenta como local para permitir HTTP. |
| `src/services/TvPairingService.ts` | Reescrito. Sólo política del código; sin destino ni transporte. |
| `src/services/ServerConfigService.ts` | HTTP restringido a la red local. |
| `src/screens/DevicesScreen.tsx` | Reescrito. Aprobación por TLS + lista de dispositivos con revocación. |
| `src/screens/tv/TVConnectScreen.tsx` | Reescrito. Flujo device code con sondeo, estados y reintento. |
| `src/api/auth.ts` | Endpoints de emparejamiento y de sesiones. |
| `src/store/authStore.ts` | `loginWithDeviceToken()`: adopta la sesión emitida a la TV. |
| `src/api/subsonicClient.ts` | Sal fuerte y rotatoria; sal estable sólo para URL cacheables. |
| `src/services/CacheManager.ts` | Identificadores del servidor normalizados antes de tocar disco. |
| `playlist-cloud/api/src/server.js` | Tablas, endpoints y revocación del emparejamiento. |
| `android/.../tv/TvAuthModule.kt` | **Eliminado.** |
| `android/.../tv/TvPackage.kt` | Ya no registra módulos nativos; conserva el view manager. |
| `app.json`, `AndroidManifest.xml` | `allowBackup` deshabilitado; `usesCleartextTraffic` vía `expo-build-properties`. |
| `playlist-cloud/api/src/security/httpGuards.js` | **Nuevo.** `asyncRoutes`, cabeceras de seguridad, `isUuid`. |
| `playlist-cloud/api/src/security/rateLimit.js` | **Nuevo.** Límite de tasa por ventana, ventanas declaradas en un sitio. |
| `playlist-cloud/api/src/security/clientIp.js` | **Nuevo.** IP del cliente no falsificable. |
| `playlist-cloud/api/src/server.js` | Deniega por defecto en `/v1`; Basic en tiempo constante; límites; pool acotado. |
| `playlist-cloud/docker-compose.yml` | Puertos a `127.0.0.1`; `read_only`; `no-new-privileges`. |
| `playlist-cloud/api/Dockerfile` | `npm ci --ignore-scripts`; `USER node`. |

## Verificación

```text
./node_modules/.bin/tsc --noEmit                   correcto (0 errores)
node --check playlist-cloud/api/src/server.js      correcto
npx expo prebuild --platform android               correcto
./gradlew :app:assembleDebug                       BUILD SUCCESSFUL (6m 30s)
```

`expo prebuild` revirtió `versionCode` a 1 al regenerar `build.gradle`; se fijó
`android.versionCode: 3` en `app.json` para que no vuelva a perderse.

Queda **sin probar en dispositivo**: el emparejamiento real celular ↔ TV requiere
desplegar antes el backend con los endpoints nuevos.

---

# Tercera ronda — auditoría del backend desplegado

Alcance: `playlist-cloud` en el servidor `completa`, publicado en
`playlists.dvguzman.com`. Es la parte del sistema realmente accesible desde
internet, así que los fallos aquí no requieren estar en la red local.

## Nota previa: el repositorio y el servidor habían divergido

El `server.js` desplegado tenía 1967 líneas y una familia entera de endpoints
(`/v1/devices/*`, tablas `devices` / `device_states` / `device_commands` y el
WebSocket `/ws/devices`) que **no existían en el repositorio**. Desplegar la
copia del repo habría borrado esa funcionalidad.

Se reconcilió al revés de lo habitual: se tomó **el desplegado como base** y se
le volvieron a aplicar encima los endpoints de emparejamiento de la segunda
ronda más el endurecimiento de ésta. Conviene comprobar antes de desplegar que
no ha vuelto a haber ediciones en caliente sobre el servidor.

## 8. La API caía entera con una sola petición — **crítica**

Express 4 **no captura los rechazos de un handler `async`**. Un `throw` dentro de
una ruta `async` no llega al manejador de errores: se convierte en
`unhandledRejection` y, con el comportamiento por defecto de Node desde la v15,
**termina el proceso**. La petición además se quedaba colgada hasta que el
cliente expiraba.

Había alrededor de cuarenta rutas `async` con `await pool.query(...)` sin
proteger. Bastaba con pedir una playlist cuyo id no fuera un UUID: Postgres
devuelve `22P02`, el rechazo sube sin capturar y el contenedor muere. Como el
compose usa `restart: unless-stopped`, repetir la petición en bucle mantiene el
servicio permanentemente fuera de línea. Denegación de servicio remota, de una
sola petición y **sin autenticar** en varias rutas.

Reproducido en local contra una copia del servidor; **no se lanzó contra
producción** a propósito.

**Corrección** — `api/src/security/httpGuards.js`:

- `asyncRoutes(app)` envuelve `app.get/post/put/patch/delete/all/use` de una vez,
  de modo que cualquier rechazo va a `next(err)`. Se conserva la aridad 4 de los
  manejadores de error, o Express deja de reconocerlos.
- `app.param('id', ...)` rechaza con 404 lo que no sea un UUID antes de tocar la
  base de datos, y `app.param('index', ...)` exige un entero.
- `process.on('unhandledRejection' | 'uncaughtException')` registra y **no
  termina**, como última red para lo que se escape de una ruta (temporizadores,
  el pool, los WebSockets).

Envolver el router de una vez es lo que impide que la corrección dependa de
acordarse de poner `try/catch` en cada ruta nueva.

## 9. Cualquiera podía leer y escribir los datos de otro usuario — **crítica**

El middleware de `/v1` tenía esto:

```js
if (!PLAYLIST_API_USERNAME || !PLAYLIST_API_PASSWORD) {
  return next();          // ← sin identidad ninguna
}
```

Si esas variables faltaban o estaban vacías, la petición **seguía adelante sin
usuario**. Y todas las rutas de debajo caen entonces en el parámetro
`ownerKey` que manda el propio cliente:

```js
const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || '');
```

Es decir: `GET /v1/playlists?ownerKey=alguien@ejemplo.com` devolvía las playlists
de esa persona a quien las pidiera. Lo mismo para escribir, borrar, favoritos y
artistas seguidos. Un IDOR completo sobre todas las cuentas, sin autenticación.

Además el Basic auth de servicio se comparaba con `!==`, que corta en el primer
byte distinto, no tenía límite de intentos, y el valor por defecto del compose
era `change_me`.

**Corrección** — el middleware **deniega por defecto**: sin sesión válida y sin
Basic correcto se responde 401, nunca `next()`. La comparación pasa a
`crypto.timingSafeEqual`, y `change_me` se rechaza de forma explícita con un
aviso en el log, para que un despliegue sin configurar no quede abierto en
silencio.

## 10. El límite de intentos era decorativo, y servía para bloquear cuentas ajenas — **alta**

```js
const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
if (xff) return xff;
```

`X-Forwarded-For` la escribe el cliente. Mandando una distinta en cada petición,
el contador de intentos de login nunca llegaba al límite. Peor: la clave del
contador era `ip|email`, y el servidor bloquea la cuenta tras
`ACCOUNT_LOCK_THRESHOLD = 5` fallos — así que con IPs falsas se podía **dejar
fuera a cualquier usuario a voluntad** conociendo sólo su correo.

**Corrección** — `api/src/security/clientIp.js`: la única fuente es `req.ip`, que
Express calcula recortando exactamente `trust proxy` saltos desde el final de la
cadena, o sea la dirección que escribió *nuestro* proxy. `CF-Connecting-IP` se
acepta sólo si se declara `TRUST_CLOUDFLARE_HEADERS=1`; confiar en ella sin esa
garantía reintroduce el mismo agujero.

## 11. Rutas sin límite de tasa — **media**

Sólo `/auth/login` contaba intentos. Sin límite quedaban:

- `/auth/register`, que llama a `scryptSync` — **bloquea el event loop**, así que
  un bucle de altas es a la vez spam de cuentas y una denegación de servicio de
  CPU contra toda la API;
- la subida de portadas, hasta 25 MB cada una, guardadas como *data URI* dentro
  de Postgres (~33 % más al codificar en base64) y sin cuota por usuario: llenar
  el disco de la base de datos era cuestión de un bucle;
- todas las rutas de `/v1`;
- el `upgrade` de WebSocket, que hace al menos una consulta antes de rechazar.

**Corrección** — `api/src/security/rateLimit.js`, una sola implementación
reutilizable con las ventanas declaradas en un único sitio (`WINDOWS`). El
estado vive en memoria, con cota dura de 50 000 claves para que rotar
identificadores no haga crecer el mapa sin fin; si algún día se replica el
contenedor habrá que moverlo a Postgres o Redis, y por eso la interfaz no expone
el `Map`.

## 12. Sin cabeceras de seguridad, y el pool sin cota — **media / baja**

La API no emitía `X-Content-Type-Options`, `X-Frame-Options`, CSP,
`Referrer-Policy` ni `Cache-Control: no-store` (respuestas con datos de cuenta
podían acabar en cachés intermedias), y anunciaba `X-Powered-By: Express`.
`CORS_ORIGIN=*` hacía que `origin: true` reflejara cualquier `Origin`.

El `Pool` de `pg` no tenía `max`, así que una ráfaga de peticiones abría
conexiones hasta agotar `max_connections` y dejar sin base de datos al resto del
servidor; tampoco tenía oyente de `error`, y un fallo en una conexión ociosa era
excepción no capturada.

**Corrección** — `securityHeaders` en `httpGuards.js`,
`app.disable('x-powered-by')`, lista de orígenes separada por comas (se mantiene
el reflejo con `*` pero avisando al arrancar, para no romper al cliente web),
`credentials: false` — la API se autentica con Bearer, no con cookies —, y el
pool con `max`, tiempos de espera y oyente de `error`.

## 13. Contenedor como root y dependencias sin fijar — **baja**

El `Dockerfile` corría como root y usaba `npm install` (no `npm ci`) sin
`--ignore-scripts`: una versión nueva y comprometida de una dependencia entraba
sola en el siguiente build, y sus `postinstall` se ejecutaban durante la
construcción.

En `docker-compose.yml`, Postgres y la API se publicaban en `0.0.0.0`. Esto es
importante: **Docker evalúa su cadena `DOCKER-USER` antes que UFW**, así que las
reglas del cortafuegos no cerraban esos puertos. Desde internet no eran
alcanzables (el túnel es el único ingreso), pero sí desde toda la red local.

**Corrección** — `npm ci --omit=dev --ignore-scripts`, `USER node`,
`read_only: true` con `tmpfs` para `/tmp`, `no-new-privileges`, y los puertos
atados a `127.0.0.1`.

## Exposición de red: el túnel está bien

Se comprobó desde fuera: de los puertos 3010, 55432, 55433, 5432, 4533 y 8096,
**ninguno responde desde internet**; sólo el 80 está abierto en la IP pública.
`/etc/cloudflared/config.yml` mapea nombres de host explícitos a `localhost`, con
`http_status:404` como regla final y sin túneles TCP.

Tenías razón en que el acceso no era el problema principal. El problema estaba en
el código de la aplicación, y por eso los hallazgos 8 y 9 son los más graves de
toda la revisión: llegaban a través de ese túnel perfectamente configurado.

## 14. Dos Adminer publicados en internet — **alta** — *corregido*

`adminer.dvguzman.com` y `calendar-db.dvguzman.com` devolvían su formulario de
login con HTTP 200 desde cualquier parte. Un panel de administración de base de
datos abierto al mundo sólo lo protege la contraseña de Postgres, y Adminer da
ejecución de SQL arbitrario sobre las bases de Nextcloud, Immich y el calendario.

**Corrección aplicada en el servidor** (`completa`), siguiendo el patrón que ya
usaban `biblia-adminer` y `subsonic-playlist-adminer`: **acceso sólo por
Tailscale**.

1. Se eliminaron las dos entradas del `ingress` de `/etc/cloudflared/config.yml`.
   Ahora caen en el `http_status:404` final. Copia previa en
   `/etc/cloudflared/config.yml.bak-<fecha>`.
2. Los contenedores se reataron de `127.0.0.1` a la IP de Tailscale del host
   (`100.101.44.113`) en `/root/adminer/docker-compose.yml` y
   `/opt/calendar-web/docker-compose.adminer.yml`, con copia `.bak-<fecha>` de
   cada uno, y se recrearon.

Comprobado después:

```text
https://adminer.dvguzman.com/        -> 404 (catch-all del túnel, sin content-type)
https://calendar-db.dvguzman.com/    -> 404 (idem)
https://playlists.dvguzman.com/health-> 200 {"ok":true}   (control: sigue vivo)
http://100.101.44.113:55881/         -> 200 (por Tailscale)
http://100.101.44.113:55880/         -> 200 (por Tailscale)
```

Dos cosas que quedan anotadas:

- Los registros DNS de ambos subdominios siguen apuntando al túnel. Ya no llevan
  a ninguna parte, pero conviene borrarlos para no dejar CNAME colgando.
- Atar un puerto a la IP de Tailscale hace que el contenedor **no arranque si
  `tailscaled` aún no ha levantado la interfaz**. Es el precio del patrón, y ya
  lo pagaban los otros dos Adminer; si algún día un contenedor no sube tras
  reiniciar el servidor, es por esto y basta con `docker compose up -d`.

## Verificación de la tercera ronda

Como no hay Postgres en local, se arrancó el `server.js` real con un doble del
módulo `pg` (vía `module.register`) y se comprobó el cableado de verdad:

```text
node --check playlist-cloud/api/src/server.js       correcto

/v1 sin credenciales                    -> 401   (antes: pasaba sin identidad)
cabeceras nosniff / DENY, sin x-powered-by  -> presentes
rechazo async en una ruta               -> 500   (antes: mataba el proceso)
petición siguiente tras ese fallo       -> 401   (el proceso sigue vivo)
6.ª alta seguida en /auth/register      -> 429   (antes: ilimitado)
```

## Pendiente

1. **Desplegar el backend.** Hasta que `playlists.dvguzman.com` sirva
   `/tv/pairing/*`, la pantalla de la TV mostrará «No se pudo contactar con el
   servicio de vinculación». El esquema se migra solo al arrancar.

   Al desplegar, revisar antes que el `.env` del servidor tenga
   `PLAYLIST_API_PASSWORD` distinto de `change_me` (si no, el Basic auth queda
   deshabilitado a propósito) y decidir `TRUST_CLOUDFLARE_HEADERS=1` si el túnel
   es el único ingreso — sin eso, el límite de tasa ve una sola IP para todos.
2. **Probar en dispositivo real** el flujo completo: TV genera código, celular
   aprueba, TV carga biblioteca, celular revoca y la TV pierde el acceso.
3. **Borrar los registros DNS** de `adminer.dvguzman.com` y
   `calendar-db.dvguzman.com`, que siguen apuntando al túnel sin destino.
4. **Autenticación legacy** (`p=enc:<hex>`) sigue enviando la contraseña de forma
   reversible. Ya estaba anotado; conviene desactivarla por defecto.
5. **Rotación de `CREDENTIALS_ENC_KEY`.** El cifrado en reposo está, pero no hay
   procedimiento de rotación ni se ha auditado que las credenciales no acaben en
   los logs.
6. **Cuota de almacenamiento por usuario.** El límite de tasa acota el ritmo de
   subida de portadas, no el total acumulado.
7. **Sin pruebas automatizadas.** `TvPairingService`, `pathSafety`,
   `networkPolicy` y `secureRandom` son funciones puras: son el mejor punto para
   empezar una suite (códigos malformados, ids con `../`, hosts públicos con
   `http://`, rangos IP frontera como `172.15`/`172.16`/`172.31`/`172.32`).
