/**
 * Quién es el cliente, para efectos de límite de tasa.
 *
 * La versión anterior leía `X-Forwarded-For` directamente:
 *
 *   const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0];
 *
 * Esa cabecera la escribe el cliente. Cualquiera podía mandar una distinta en
 * cada petición y el contador de intentos de login nunca llegaba al límite —
 * el rate limiting era decorativo—. Peor: como la clave era `ip|email`, con IP
 * falsa también se podía disparar el bloqueo de cuenta ajena a voluntad.
 *
 * Aquí el único origen de verdad es `req.ip`, que Express calcula recortando
 * exactamente `trust proxy` saltos desde el final de la cadena, es decir, la
 * dirección que escribió *nuestro* proxy y no la que envió el cliente.
 *
 * Con cloudflared como único ingreso, `CF-Connecting-IP` es más preciso, pero
 * sólo se acepta cuando se declara explícitamente que el borde es Cloudflare:
 * confiar en ella sin esa garantía reintroduce el mismo agujero.
 */

const TRUST_CLOUDFLARE = String(process.env.TRUST_CLOUDFLARE_HEADERS || '') === '1';

export function getClientIp(req) {
  if (TRUST_CLOUDFLARE) {
    const cf = String(req.headers['cf-connecting-ip'] || '').trim();
    if (cf) return cf;
  }
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

export const trustsCloudflareHeaders = TRUST_CLOUDFLARE;
