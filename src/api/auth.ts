const AUTH_API_BASE = 'https://playlists.dvguzman.com';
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

export type JamQueue = {
  songs: any[];
  currentSongId?: string | null;
  positionMs?: number;
  isPlaying?: boolean;
  revision: number;
  updatedAt?: string | null;
  updatedByEmail?: string | null;
};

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
    throw new Error(`Auth API error ${res.status}: ${txt}`);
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

