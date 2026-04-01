import type { ServerConfig } from '../types';

function normalizeUrl(url: string): string {
  const trimmed = String(url || '').trim().toLowerCase();
  const noTrail = trimmed.replace(/\/+$/, '');
  try {
    const parsed = new URL(noTrail);
    return `${parsed.hostname}:${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return noTrail;
  }
}

// Lightweight deterministic hash for matching "same cloud" between clients.
// Not cryptographic; used only for equality checks.
function fnv1a32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function computeCloudFingerprint(config: Pick<ServerConfig, 'url' | 'username'>): string {
  // "Same cloud" means same Navidrome server instance, regardless of app username.
  const basis = normalizeUrl(config.url);
  return fnv1a32(basis);
}
