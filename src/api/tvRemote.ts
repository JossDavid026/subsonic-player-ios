import { AUTH_API_BASE } from './auth';

export type TvRemoteAction =
  | { type: 'play' | 'pause' | 'next' | 'previous' }
  | { type: 'volume'; direction: -1 | 1 }
  | { type: 'select'; index: number; queueToken: string };

export type TvRemoteVolume = { source: 'system' | 'player'; level: number; min: number; max: number };
type TvRemoteSong = { title: string; artist: string };

export type TvRemotePlayback = {
  currentSong: TvRemoteSong | null;
  isPlaying: boolean;
  volume: TvRemoteVolume | null;
  currentIndex: number;
  queueToken: string | null;
  queue: (TvRemoteSong & { index: number })[];
};

export type RemoteTelevision = { id: string; name: string; state: TvRemotePlayback | null };
type TvRemoteCommand = { id: string; action: TvRemoteAction; remainingMs: number };
export type TvRemoteReceipt = { id: string; ok: boolean; error?: string };
type TvRemoteResult = { status: 'completed' | 'failed' | 'offline' | 'unconfirmed'; error?: string };

export class TvRemoteError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

async function request<T>(token: string, path: string, method: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  const timeout = setTimeout(abort, 10_000);
  try {
    const response = await fetch(`${AUTH_API_BASE}/v1/tv-remote${path}`, {
      method, signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new TvRemoteError(response.status, payload?.error ?? 'service_unavailable');
    }
    return await response.json() as T;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export const tvRemoteApi = {
  list: (token: string, signal: AbortSignal) => request<{ televisions: RemoteTelevision[] }>(token, '', 'GET', undefined, signal),
  send: (token: string, id: string, action: TvRemoteAction, signal: AbortSignal) =>
    request<TvRemoteResult>(token, `/${encodeURIComponent(id)}/command`, 'POST', action, signal),
  receive: (token: string, receiverId: string, state: TvRemotePlayback, receipt: TvRemoteReceipt | undefined, signal: AbortSignal) =>
    request<{ command: TvRemoteCommand | null }>(token, '/receiver', 'POST', { receiverId, state, receipt }, signal),
  disconnect: (token: string, receiverId: string) => request<{ ok: boolean }>(token, '/receiver', 'DELETE', { receiverId }),
};
