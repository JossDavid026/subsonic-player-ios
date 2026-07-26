/**
 * Where plain HTTP is acceptable.
 *
 * Android 9+ blocks cleartext by default, and the app needs it: a self-hosted
 * Navidrome on the LAN usually has no certificate. The platform switch is
 * all-or-nothing for our case — a network security config can only name
 * individual domains or IP literals, never the private CIDR ranges a user's
 * router might hand out — so cleartext is enabled at the platform level and the
 * real restriction lives here: `http://` is accepted only towards hosts that
 * cannot leave the local network.
 *
 * This is the single place that decides it, so the validator, any future
 * download path and the docs cannot drift apart on what "local" means.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIPv4(hostname: string): number[] | null {
  const match = IPV4.exec(hostname);
  if (!match) return null;
  const octets = match.slice(1, 5).map((part) => Number(part));
  return octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? octets : null;
}

/** RFC 1918, loopback, link-local and CGNAT — none of these route to the internet. */
export function isPrivateIPv4(hostname: string): boolean {
  const octets = parseIPv4(hostname);
  if (!octets) return false;
  const [a, b] = octets;

  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * True when the host is unreachable from outside the local network, so an
 * unencrypted request cannot be read by an arbitrary third party on the way.
 */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  // mDNS: navidrome.local y similares sólo existen dentro de la LAN.
  if (host.endsWith('.local') || host.endsWith('.home.arpa') || host.endsWith('.internal')) return true;

  if (isPrivateIPv4(host)) return true;

  // IPv6: ::1 (loopback), fc00::/7 (unique local), fe80::/10 (link-local).
  if (host === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;

  return false;
}
