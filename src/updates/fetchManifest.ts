import { fetch } from 'expo/fetch';
import { httpsURL, manifestURL } from './manifest';

const redirects = new Set([301, 302, 303, 307, 308]);
const maximumManifestBytes = 256 * 1024;

export async function fetchManifest(signal: AbortSignal): Promise<unknown> {
  let url = manifestURL;
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(url, {
      redirect: 'manual',
      credentials: 'omit',
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal,
    });
    if (redirects.has(response.status)) {
      const location = response.headers.get('Location');
      await response.body?.cancel();
      if (!location) throw new Error('Redirección del manifiesto incompleta.');
      url = httpsURL(location, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Manifiesto no disponible.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let json = '';
    let size = 0;
    try {
      for (;;) {
        const bytes = await reader.read();
        if (bytes.done) return JSON.parse(json + decoder.decode());
        size += bytes.value.byteLength;
        if (size > maximumManifestBytes) throw new Error('El manifiesto excede el tamaño admitido.');
        json += decoder.decode(bytes.value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  throw new Error('Demasiadas redirecciones del manifiesto.');
}
