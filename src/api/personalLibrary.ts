import { AUTH_API_BASE } from './auth';
import type { Album, Artist, Playlist, Song } from '../types';

export interface LibraryConnection {
  token: string;
  server: string;
  username: string;
  key: string;
}

export interface LibrarySelections {
  songs: Song[];
  albums: Album[];
  artists: Artist[];
}

export type SelectionKind = keyof LibrarySelections;
export type LibraryPlaylist = Playlist & { ownedByAccount?: boolean; catalogOnly?: true };
export interface LibraryPlaylists {
  playlists: LibraryPlaylist[];
  shared: LibraryPlaylist[];
}

export class LibraryUnavailable extends Error {}
export class LibraryRequestError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export async function requestPersonalLibrary<T>(
  connection: LibraryConnection,
  path = '',
  method = 'GET',
  body?: object,
): Promise<T> {
  const scope = new URLSearchParams({ server: connection.server, username: connection.username });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${AUTH_API_BASE}/v1/library/personal${path}?${scope}`, {
      method,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: controller.signal,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 204) return undefined as T;
    const json = await response.json().catch(() => undefined);
    if (response.status === 404 && !json) throw new LibraryUnavailable();
    if (!response.ok || !json) throw new LibraryRequestError(json?.error || 'library_unreachable');
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}
