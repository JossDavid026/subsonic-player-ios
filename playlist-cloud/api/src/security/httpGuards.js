/**
 * Protecciones de transporte HTTP que faltaban por completo.
 *
 * Contiene tres cosas que no tienen que ver entre sí salvo en que las tres
 * envuelven al router y ninguna debe decidirse ruta por ruta:
 *
 *  1. `asyncRoutes` — el fallo más grave que había en el servidor.
 *  2. `securityHeaders` — cabeceras que la API no emitía.
 *  3. `isUuid` — validación previa a consultar Postgres.
 */

/**
 * Express 4 **no captura los rechazos de un handler `async`**. Un `throw`
 * dentro de una ruta async no llega al manejador de errores: se convierte en un
 * unhandledRejection y, con el valor por defecto de Node desde la v15, **mata
 * el proceso**. La petición además queda colgada hasta que el cliente expira.
 *
 * El servidor tenía ~40 rutas `async` con `await pool.query(...)` sin proteger.
 * Bastaba una consulta que fallara para tumbar la API; por ejemplo un id que no
 * fuera UUID hacía que Postgres devolviera 22P02 y el contenedor se reiniciaba.
 * Es un DoS remoto de una sola petición, sin autenticación en varias rutas.
 *
 * Envolver `app.get/post/...` de una vez es lo que evita que la corrección
 * dependa de acordarse de poner try/catch en cada ruta nueva.
 */
export function asyncRoutes(app) {
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'all', 'use'];

  for (const method of methods) {
    const original = app[method].bind(app);
    app[method] = (...args) =>
      original(...args.map((arg) => (typeof arg === 'function' ? wrapHandler(arg) : arg)));
  }
  return app;
}

function wrapHandler(handler) {
  // Los manejadores de error de Express se distinguen por aridad 4; hay que
  // conservarla o dejan de reconocerse como tales.
  if (handler.length === 4) {
    return (err, req, res, next) => {
      try {
        return Promise.resolve(handler(err, req, res, next)).catch(next);
      } catch (e) {
        return next(e);
      }
    };
  }
  return (req, res, next) => {
    try {
      return Promise.resolve(handler(req, res, next)).catch(next);
    } catch (e) {
      return next(e);
    }
  };
}

/**
 * La API responde JSON a una app nativa, así que no necesita casi nada del
 * navegador. Se cierra todo lo que no usa.
 */
export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  // El túnel termina TLS en Cloudflare; HSTS impide que un cliente acepte una
  // degradación a http en la parte pública del trayecto.
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // Respuestas con datos de cuenta jamás deben quedar en cachés intermedias.
  res.setHeader('Cache-Control', 'no-store');
  next();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Postgres lanza 22P02 ante un UUID mal formado. Con `asyncRoutes` eso ya sólo
 * sería un 500, pero un 404 limpio es la respuesta correcta y ahorra el viaje
 * a la base de datos: comprobar antes es defensa en profundidad, no adorno.
 */
export function isUuid(value) {
  return UUID_RE.test(String(value || ''));
}
