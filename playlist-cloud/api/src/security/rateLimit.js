/**
 * Límite de tasa por ventana fija.
 *
 * Antes sólo `/auth/login` contaba intentos. Todo lo demás —registro de
 * cuentas, subida de portadas, escritura de playlists, comandos a dispositivos—
 * era ilimitado, y estas rutas están publicadas en internet a través del túnel.
 * El registro sin límite es especialmente caro: `scryptSync` bloquea el event
 * loop, así que un bucle de altas es a la vez spam de cuentas y DoS de CPU.
 *
 * Una sola implementación reutilizable, en vez de repetir contadores por ruta:
 * las reglas cambian en un archivo y no hay forma de que una ruta nueva quede
 * accidentalmente sin protección, que es como quedaron las anteriores.
 *
 * El estado vive en memoria. Basta para una sola instancia como ésta; si algún
 * día se replica el contenedor habrá que moverlo a Postgres o Redis, y por eso
 * la interfaz no expone el Map.
 */

import { getClientIp } from './clientIp.js';

const buckets = new Map();
const MAX_TRACKED_KEYS = 50_000;

function prune(now) {
  for (const [key, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
}

/**
 * @returns {boolean} true si la petición excede el límite y debe rechazarse.
 */
export function consume(key, { windowMs, max }) {
  const now = Date.now();

  // Cota dura de memoria: un atacante que rote identificadores no debe poder
  // hacer crecer el Map sin fin. Se purga lo caducado y, si aun así no cabe,
  // se vacía por completo (perder contadores es preferible a agotar la RAM).
  if (buckets.size > MAX_TRACKED_KEYS) {
    prune(now);
    if (buckets.size > MAX_TRACKED_KEYS) buckets.clear();
  }

  const existing = buckets.get(key);
  if (!existing || now > existing.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  existing.count += 1;
  return existing.count > max;
}

export function reset(key) {
  buckets.delete(key);
}

/** Clave por IP para una familia de peticiones ("login", "register"…). */
export function ipKey(req, scope) {
  return `${scope}|${getClientIp(req)}`;
}

/**
 * Middleware listo para montar. `keyFn` permite acotar por algo más específico
 * que la IP (usuario autenticado, por ejemplo) donde tenga sentido.
 */
export function rateLimiter({ scope, windowMs, max, keyFn }) {
  return (req, res, next) => {
    const key = keyFn ? `${scope}|${keyFn(req)}` : ipKey(req, scope);
    if (consume(key, { windowMs, max })) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'too_many_requests' });
    }
    return next();
  };
}

export const WINDOWS = {
  // Login y aprobación de emparejamiento: pocos intentos, ventana larga.
  AUTH: { windowMs: 5 * 60 * 1000, max: 10 },
  // Alta de cuenta: cara en CPU y sin razón para repetirse.
  REGISTER: { windowMs: 60 * 60 * 1000, max: 5 },
  // La TV sondea cada 3 s durante 10 min; el techo deja margen a reintentos.
  PAIRING_POLL: { windowMs: 60 * 1000, max: 60 },
  PAIRING_START: { windowMs: 10 * 60 * 1000, max: 20 },
  // Techo general de la API para una app normal; alto para no estorbar.
  API: { windowMs: 60 * 1000, max: 300 },
  // Subidas: cada portada acaba como data URI dentro de Postgres.
  UPLOAD: { windowMs: 60 * 60 * 1000, max: 60 },
};
