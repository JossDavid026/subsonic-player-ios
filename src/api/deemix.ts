import { AUTH_API_BASE } from './auth';

const DEEMIX_API_TIMEOUT_MS = 20000;

export type DeemixLibrary = { id: string; name: string };
export type DeemixBitrate = { value: number; label: string };

export type DeemixStatus = {
  allowed: boolean;
  reason?: string;
  deemixOnline?: boolean;
  hasArl?: boolean;
  arlSource?: 'user' | 'shared' | 'none';
  deezerUser?: string | null;
  bitrates?: DeemixBitrate[];
  libraries?: DeemixLibrary[];
};

export type DeemixSearchType = 'track' | 'album' | 'artist';

export type DeemixResult = {
  id: string;
  link: string;
  title: string;
  artist: string;
  album: string;
  cover: string | null;
  duration: number;
  explicit: boolean;
  trackCount: number;
};

export type DeemixArtist = {
  id: string;
  link: string;
  name: string;
  picture: string | null;
  albumCount: number;
  fans: number;
};

export type DeemixAlbumSummary = {
  id: string;
  link: string;
  title: string;
  cover: string | null;
  year: string | null;
  recordType: string | null;
  trackCount: number;
  explicit: boolean;
  /** Si un álbum equivalente ya está en la biblioteca de Navidrome. */
  inLibrary: boolean;
};

export type DeemixAlbumTrack = {
  id: string;
  link: string;
  position: number;
  title: string;
  artist: string;
  duration: number;
  explicit: boolean;
  inLibrary: boolean;
};

export type DeemixAlbumDetail = {
  album: {
    id: string;
    link: string;
    title: string;
    artist: string;
    artistId: string | null;
    cover: string | null;
    year: string | null;
    recordType: string | null;
    duration: number;
  };
  tracks: DeemixAlbumTrack[];
  ownedCount: number;
};

export type DeemixJobStatus =
  | 'queued'
  | 'downloading'
  | 'moving'
  | 'scanning'
  | 'completed'
  | 'failed'
  | 'canceled';

export type DeemixJob = {
  id: string;
  url: string;
  type: string;
  title: string;
  artist: string;
  cover: string | null;
  libraryId: string;
  libraryName: string;
  bitrate: number;
  status: DeemixJobStatus;
  progress: number;
  movedFiles: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type DeemixImport = {
  id: string;
  name: string;
  status: 'checking' | 'resolving' | 'downloading' | 'scanning' | 'verifying' | 'publishing' | 'done' | 'failed';
  playlistId: string | null;
  total: number;
  discarded: number;
  checked: number;
  found: number;
  candidates: number;
  awaitingIndex: number;
  downloads: number;
  downloadsFinished: number;
  missing: number;
  missingPreview?: CsvReportTrack[];
  duplicates?: number;
  ambiguous: number;
  serviceErrors: number;
  error: string | null;
};

export type CsvReportTrack = {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  isrc?: string;
  reason: string;
};

export type CsvImportReport = {
  missing: CsvReportTrack[];
  ambiguous: CsvReportTrack[];
  serviceErrors: CsvReportTrack[];
};

export function isImportActive(item: DeemixImport) {
  return item.status !== 'done' && item.status !== 'failed';
}

export class DeemixApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

async function request(path: string, token: string, init: RequestInit = {}) {
  const url = `${AUTH_API_BASE.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  const controller = new AbortController();
  const signal = init.signal;
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort);
  const timeoutId = setTimeout(() => controller.abort(), DEEMIX_API_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: controller.signal,
    });
  } catch (error: any) {
    if (error?.name === 'AbortError' && !signal?.aborted) throw new Error('Tiempo de espera agotado');
    throw error;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', abort);
  }

  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) code = String(body.error);
    } catch {
      /* respuesta sin cuerpo JSON */
    }
    throw new DeemixApiError(code, res.status);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const deemixApi = {
  status(token: string): Promise<DeemixStatus> {
    return request('/v1/deemix/status', token, { method: 'GET' });
  },

  search(token: string, term: string, type: DeemixSearchType): Promise<{ type: string; results: DeemixResult[] }> {
    const query = new URLSearchParams({ q: term, type });
    return request(`/v1/deemix/search?${query.toString()}`, token, { method: 'GET' });
  },

  searchArtists(token: string, term: string): Promise<{ results: DeemixArtist[] }> {
    const query = new URLSearchParams({ q: term, type: 'artist' });
    return request(`/v1/deemix/search?${query.toString()}`, token, { method: 'GET' });
  },

  artistAlbums(
    token: string,
    id: string
  ): Promise<{ artist: DeemixArtist; albums: DeemixAlbumSummary[]; ownedCount: number }> {
    return request(`/v1/deemix/artists/${encodeURIComponent(id)}/albums`, token, { method: 'GET' });
  },

  album(token: string, id: string): Promise<DeemixAlbumDetail> {
    return request(`/v1/deemix/albums/${encodeURIComponent(id)}`, token, { method: 'GET' });
  },

  saveArl(token: string, arl: string): Promise<{ ok: boolean; deezerUser: string | null }> {
    return request('/v1/deemix/arl', token, { method: 'PUT', body: JSON.stringify({ arl }) });
  },

  deleteArl(token: string): Promise<void> {
    return request('/v1/deemix/arl', token, { method: 'DELETE' });
  },

  createJob(
    token: string,
    payload: { url: string; libraryId: string; bitrate: number; title?: string; artist?: string; cover?: string | null }
  ): Promise<{ job: DeemixJob }> {
    return request('/v1/deemix/jobs', token, { method: 'POST', body: JSON.stringify(payload) });
  },

  listJobs(token: string): Promise<{ jobs: DeemixJob[] }> {
    return request('/v1/deemix/jobs', token, { method: 'GET' });
  },

  cancelJob(token: string, id: string): Promise<{ ok: boolean }> {
    return request(`/v1/deemix/jobs/${encodeURIComponent(id)}/cancel`, token, { method: 'POST' });
  },

  clearFinished(token: string): Promise<{ ok: boolean }> {
    return request('/v1/deemix/jobs', token, { method: 'DELETE' });
  },

  createImport(
    token: string,
    payload: { name: string; csv: string; libraryId?: string; bitrate: number; importId?: string },
    signal?: AbortSignal,
  ): Promise<{ import: DeemixImport }> {
    return request('/v1/library/playlist-imports', token, { method: 'POST', body: JSON.stringify(payload), signal });
  },

  listImports(token: string): Promise<{ imports: DeemixImport[] }> {
    return request('/v1/library/playlist-imports', token, { method: 'GET' });
  },

  getImport(token: string, id: string): Promise<DeemixImport & { report: CsvImportReport }> {
    return request(`/v1/library/playlist-imports/${encodeURIComponent(id)}`, token, { method: 'GET' });
  },

  retryImport(token: string, id: string): Promise<{ id: string }> {
    return request(`/v1/library/playlist-imports/${encodeURIComponent(id)}/retry`, token, { method: 'POST' });
  },

  cancelImport(token: string, id: string, pendingUpload: boolean): Promise<{ id: string; canceled: true }> {
    return request(`/v1/library/playlist-imports/${encodeURIComponent(id)}/cancel`, token, {
      method: 'POST',
      body: JSON.stringify({ pendingUpload }),
    });
  },
};

export const DEEMIX_ACTIVE_STATUSES: DeemixJobStatus[] = ['queued', 'downloading', 'moving', 'scanning'];

export function isJobActive(job: DeemixJob): boolean {
  return DEEMIX_ACTIVE_STATUSES.includes(job.status);
}
