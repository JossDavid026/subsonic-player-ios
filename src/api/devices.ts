import { AUTH_API_BASE } from './auth';

export type PlaybackDevice = {
  deviceId: string; name: string; type: string; platform?: string; online: boolean; isActive: boolean;
  lastSeenAt?: string | null;
  state?: { currentSong: { title?: string; artist?: string } | null; isPlaying: boolean; updatedAt?: string | null } | null;
};

export type DeviceCommandStatus = {
  id: string;
  command: string;
  status: 'pending' | 'completed' | 'failed' | 'expired';
  result: { ok: boolean; error?: string } | null;
};

export async function deviceRequest(token: string, path: string, body?: unknown, deviceId?: string, method?: string, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${AUTH_API_BASE}${path}`, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        ...(deviceId ? { 'X-Device-Id': deviceId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal,
    });
    if (!response.ok) throw new Error(`No se pudo conectar el reproductor (${response.status}).`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

export async function createDeviceWsTicket(token: string): Promise<string> {
  const result = await deviceRequest(token, '/v1/devices/ws-ticket', {});
  if (!result?.ticket) throw new Error('El servidor no devolvió un ticket WebSocket.');
  return String(result.ticket);
}

/** Covers at least one 5-second polling cycle when WebSocket is unavailable. */
export async function waitForDeviceCommand(token: string, id: string, timeoutMs = 6500): Promise<DeviceCommandStatus> {
  const deadline = Date.now() + timeoutMs;
  let status: DeviceCommandStatus = { id, command: '', status: 'pending', result: null };
  while (Date.now() < deadline) {
    try {
      status = await deviceRequest(token, `/v1/devices/commands/${encodeURIComponent(id)}`,
        undefined, undefined, undefined, Math.max(1, Math.min(1200, deadline - Date.now())));
    } catch {
      // The command was accepted. A missing confirmation is not an audio failure.
      return status;
    }
    if (status.status !== 'pending') return status;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
  }
  return status;
}

export async function probePlaybackDevice(token: string, targetDeviceId: string): Promise<DeviceCommandStatus> {
  const { id } = await deviceRequest(
    token,
    `/v1/devices/${encodeURIComponent(targetDeviceId)}/command`,
    { command: 'probe', payload: {} },
  );
  return waitForDeviceCommand(token, id);
}
