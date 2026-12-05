export const AUTH_API_BASE = 'https://playlists.dvguzman.com';
const AUTH_API_TIMEOUT_MS = 8000;

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user' | string;
};

export type JamSession = {
  id: string;
  code: string;
  mode: string;
  cloudFingerprint: string;
  hostEmail: string;
  active: boolean;
  created?: string;
  changed?: string;
};

export type JamMember = {
  userId: string;
  email: string;
  displayName: string;
  role: 'host' | 'listener' | string;
  joinedAt?: string;
  lastSeenAt?: string;
};

export type TvPairingStart = {
  userCode: string;
  deviceCode: string;
  expiresInSeconds: number;
  intervalSeconds: number;
};

export type TvPairingPoll =
  | { status: 'pending' }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'unknown' }
  | { status: 'approved'; token: string; user: AuthUser };

export type DeviceSession = {
  id: string;
  deviceName: string | null;
  deviceKind: 'app' | 'tv' | string;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string;
  current: boolean;
};

export type JamQueue = {
  songs: any[];
  currentSongId?: string | null;
  positionMs?: number;
  isPlaying?: boolean;
  revision: number;
  updatedAt?: string | null;
  updatedByEmail?: string | null;
};

class AuthApiError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Auth API error ${status}: ${body}`);
  }
}

export function isSessionRejected(error: unknown): boolean {
  if (!(error instanceof AuthApiError) || error.status !== 401) return false;
  try {
    const reason = JSON.parse(error.body)?.error;
    return reason === 'unauthorized' || reason === 'session_required';
  } catch {
    return false;
  }
}

async function request(path: string, init: RequestInit = {}, token?: string) {
  const url = `${AUTH_API_BASE.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AUTH_API_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers, signal: controller.signal });
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new Error(`Auth API timeout after ${AUTH_API_TIMEOUT_MS}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new AuthApiError(res.status, txt);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const authApi = {
  async register(email: string, name: string, password: string): Promise<{ token: string; user: AuthUser }> {
    return request('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, name, password }),
    });
  },

  async login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  async me(token: string): Promise<{ user: AuthUser }> {
    return request('/auth/me', { method: 'GET' }, token);
  },

  async logout(token: string): Promise<void> {
    await request('/auth/logout', { method: 'POST' }, token);
  },

  async getNavidromeCredentials(token: string): Promise<{ credentials: { url: string; username: string; password: string; useLegacyAuth?: boolean } | null }> {
    return request('/v1/account/navidrome-credentials', { method: 'GET' }, token);
  },

  async saveNavidromeCredentials(
    token: string,
    config: { url: string; username: string; password: string; useLegacyAuth?: boolean }
  ): Promise<void> {
    await request(
      '/v1/account/navidrome-credentials',
      { method: 'PUT', body: JSON.stringify(config) },
      token
    );
  },

  async deleteNavidromeCredentials(token: string): Promise<void> {
    await request('/v1/account/navidrome-credentials', { method: 'DELETE' }, token);
  },

  /* ---- Emparejamiento de TV por device code ---- */

  /** Lo llama la TV, que todavía no tiene sesión. */
  async startTvPairing(deviceName: string): Promise<TvPairingStart> {
    return request('/tv/pairing/start', {
      method: 'POST',
      body: JSON.stringify({ deviceName }),
    });
  },

  /**
   * Sondeo de la TV. Devuelve `unknown` en vez de lanzar cuando la petición ya
   * no existe, para que el bucle de sondeo trate ese caso como un estado más.
   */
  async pollTvPairing(deviceCode: string): Promise<TvPairingPoll> {
    try {
      return await request('/tv/pairing/poll', {
        method: 'POST',
        body: JSON.stringify({ deviceCode }),
      });
    } catch (error: any) {
      const message = String(error?.message || '');
      if (message.includes('404')) return { status: 'unknown' };
      if (message.includes('429')) return { status: 'expired' };
      throw error;
    }
  },

  /** Lo llama el celular ya autenticado, sobre TLS. */
  async approveTvPairing(token: string, userCode: string): Promise<{ deviceName: string }> {
    return request(
      '/v1/tv/pairing/approve',
      { method: 'POST', body: JSON.stringify({ userCode }) },
      token
    );
  },

  async denyTvPairing(token: string, userCode: string): Promise<void> {
    await request('/v1/tv/pairing/deny', { method: 'POST', body: JSON.stringify({ userCode }) }, token);
  },

  /* ---- Dispositivos vinculados ---- */

  async listSessions(token: string): Promise<{ sessions: DeviceSession[] }> {
    return request('/v1/account/sessions', { method: 'GET' }, token);
  },

  async revokeSession(token: string, sessionId: string): Promise<void> {
    await request(`/v1/account/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }, token);
  },

  /**
   * Emite un token con nombre para un agente —Jarvis— y lo devuelve **una sola
   * vez**.
   *
   * No hay forma de volver a leerlo: el servidor guarda solo su hash. Quien lo
   * pierda revoca la sesión y emite otra, que cuesta dos toques. A cambio, un
   * volcado de la base de datos no abre ninguna sesión.
   *
   * El token que sale de aquí no puede gestionar la cuenta: el servidor le
   * niega todo `/v1/account/*`, incluidas las credenciales de Navidrome y la
   * emisión de más tokens. Puede mandar música y pedir descargas, que es para
   * lo que se emitió.
   */
  async createAgentSession(token: string, name: string): Promise<{ token: string; session: DeviceSession }> {
    return request(
      '/v1/account/sessions',
      { method: 'POST', body: JSON.stringify({ name, kind: 'agent' }) },
      token
    );
  },

  async createJamSession(
    token: string,
    input: { cloudFingerprint: string; displayName?: string; mode?: 'cloud' }
  ): Promise<{ session: JamSession }> {
    return request(
      '/v1/jam/sessions',
      { method: 'POST', body: JSON.stringify(input) },
      token
    );
  },

  async joinJamSession(
    token: string,
    code: string,
    input: { cloudFingerprint: string; displayName?: string }
  ): Promise<{ session: JamSession; members: JamMember[] }> {
    return request(
      `/v1/jam/sessions/${encodeURIComponent(code)}/join`,
      { method: 'POST', body: JSON.stringify(input) },
      token
    );
  },

  async getJamSession(token: string, code: string): Promise<{ session: JamSession; members: JamMember[] }> {
    return request(`/v1/jam/sessions/${encodeURIComponent(code)}`, { method: 'GET' }, token);
  },

  async getJamQueue(token: string, code: string): Promise<{ queue: JamQueue }> {
    return request(`/v1/jam/sessions/${encodeURIComponent(code)}/queue`, { method: 'GET' }, token);
  },

  async setJamQueue(
    token: string,
    code: string,
    payload: { songs: any[]; currentSongId?: string | null; positionMs?: number; isPlaying?: boolean }
  ): Promise<{ queue: JamQueue }> {
    return request(
      `/v1/jam/sessions/${encodeURIComponent(code)}/queue`,
      { method: 'PUT', body: JSON.stringify(payload) },
      token
    );
  },
};

