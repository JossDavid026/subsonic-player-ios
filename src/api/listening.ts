import { AUTH_API_BASE } from './auth';
import type { ListeningBucket, ListeningYear } from '../features/listening/model';

async function request(token: string, path: string, body?: unknown) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${AUTH_API_BASE}/v1/account/listening${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    }).catch(() => {
      throw new Error(controller.signal.aborted
        ? 'El servidor tardó demasiado en responder. Inténtalo de nuevo.'
        : 'No se pudo conectar al servidor de escucha. Revisa tu conexión a Internet y vuelve a intentarlo.');
    });
    if (response.status === 401) throw new Error('La sesión ya no es válida. Vuelve a vincular la TV o inicia sesión de nuevo.');
    if (response.status === 403) throw new Error('El servidor rechazó la sincronización de esta cuenta. Si el problema sigue, contacta a soporte.');
    if (!response.ok) throw new Error(`El servidor no pudo sincronizar tu escucha (${response.status}). Inténtalo de nuevo más tarde.`);
    return await response.json().catch(() => {
      throw new Error('El servidor devolvió una respuesta inválida. Inténtalo de nuevo más tarde.');
    });
  } finally { clearTimeout(timeout); }
}

export const listeningApi = {
  upload: (token: string, buckets: ListeningBucket[]): Promise<{
    accepted: Array<{ id: string; seconds: number; plays: number }>;
    years: Record<string, ListeningYear>;
  }> => request(token, '', { buckets: buckets.map(({ id, day, trackKey, seconds, plays, firstAt, lastAt, song }) => ({
    id, day, trackKey, seconds, plays, firstAt, lastAt,
    song: { id: song.id, title: song.title, artist: song.artist, album: song.album, artistId: song.artistId,
      albumId: song.albumId, genre: song.genre, duration: song.duration,
      coverArt: song.coverArt && !/[:/?\\]/.test(song.coverArt) ? song.coverArt : undefined },
  })) }),
  year: (token: string, year: number): Promise<{ year: number; stats: ListeningYear; availableYears: number[] }> => request(token, `/${year}`),
};
