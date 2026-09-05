import { AUTH_API_BASE } from './auth';

export type PlaybackDevice = {
  deviceId: string; name: string; type: string; online: boolean; isActive: boolean;
  state?: { currentSong: { title?: string } | null; isPlaying: boolean };
};

export async function deviceRequest(token: string, path: string, body?: unknown, deviceId?: string, method?: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${AUTH_API_BASE}${path}`, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        ...(deviceId ? { 'X-Device-Id': deviceId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal,
    });
    if (!response.ok) throw new Error(`No se pudo conectar el reproductor (${response.status}).`);
    return response.json();
  } finally { clearTimeout(timer); }
}
