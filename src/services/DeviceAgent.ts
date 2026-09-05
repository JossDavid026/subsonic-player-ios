import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AUTH_API_BASE } from '../api/auth';
import { deviceRequest } from '../api/devices';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { usePlayerStore } from '../store/playerStore';
import { useDeviceStore } from '../store/deviceStore';
import type { Song } from '../types';

type Command = { id: string; command: string; expiresAt: string; payload: {
  songs?: Song[]; currentSong?: Song; positionMs?: number; isPlaying?: boolean; volume?: number; enabled?: boolean;
} };

async function execute(command: Command) {
  const store = usePlayerStore.getState();
  const p = command.payload;
  store.clearError();
  switch (command.command) {
    case 'play': if (!store.player.isPlaying) await store.togglePlay(); break;
    case 'pause': if (store.player.isPlaying) await store.togglePlay(); break;
    case 'next': await store.playNext(); break;
    case 'previous': await store.playPrevious(); break;
    case 'volume': store.setVolume(p.volume!); break;
    case 'seek': await store.seekTo(p.positionMs!); break;
    case 'shuffle': if (store.player.shuffleMode !== p.enabled) store.toggleShuffle(); break;
    case 'playNow':
      if (!p.songs?.length) throw new Error('La orden no contiene canciones.');
      await store.playSong(p.songs[0], p.songs); break;
    case 'enqueue':
      for (const song of p.songs || []) store.addToQueue(song); break;
    case 'transfer':
      if (p.currentSong) {
        await store.playSong(p.currentSong, [p.currentSong]);
        await usePlayerStore.getState().seekTo(p.positionMs || 0);
        if (!p.isPlaying && usePlayerStore.getState().player.isPlaying) await usePlayerStore.getState().togglePlay();
      }
      break;
    default: throw new Error('Orden de reproducción desconocida.');
  }
  const error = usePlayerStore.getState().player.lastError;
  if (error) throw new Error(error);
}

/** One serialized consumer; WebSocket only wakes the polling loop so commands cannot race. */
export function startDeviceAgent() {
  let disposed = false;
  let foreground = AppState.currentState === 'active';
  let session = '';
  let busy = false;
  let socket: WebSocket | null = null;
  let deviceId = '';
  let completed: Record<string, { ok: boolean; error?: string }> = {};
  let loaded = false;
  let registered = false;
  let nextSocketAttempt = 0;

  function eligible() {
    const config = useConfigStore.getState();
    return !disposed && foreground && config.appMode === 'cloud' && config.isConfigured &&
      useAuthStore.getState().isReady && usePlayerStore.getState().isTrackPlayerReady;
  }
  function close() {
    socket?.close(); socket = null; registered = false;
    useDeviceStore.setState({ connected: false });
  }
  async function tick() {
    // Tabs share their device id and ACK journal. Serialize them as one consumer.
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request('subsonic-device-agent', { ifAvailable: true }, async lock => {
        if (lock) await tickWithLock();
      });
      return;
    }
    await tickWithLock();
  }
  async function tickWithLock() {
    if (busy) return;
    const token = useAuthStore.getState().token;
    if (!eligible() || !token) { close(); session = ''; return; }
    busy = true;
    const identity = `${token}:${useConfigStore.getState().getCloudFingerprint()}`;
    const current = () => eligible() && useAuthStore.getState().token === token &&
      `${token}:${useConfigStore.getState().getCloudFingerprint()}` === identity;
    try {
      if (!loaded) {
        deviceId = await AsyncStorage.getItem('remote_playback_device_id') || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        await AsyncStorage.setItem('remote_playback_device_id', deviceId);
        const saved = JSON.parse(await AsyncStorage.getItem('remote_playback_completed') || '{}');
        completed = Array.isArray(saved) ? Object.fromEntries(saved.map(id => [id, { ok: false, error: 'Resultado anterior no disponible.' }])) : saved;
        loaded = true;
      }
      if (!current()) return;
      if (session !== identity) { close(); session = identity; }
      if (!registered) {
        await deviceRequest(token, '/v1/devices/register', {
          deviceId, name: Platform.OS === 'web' ? 'Computadora' : Platform.isTV ? 'Televisión' : 'Celular',
          type: Platform.OS === 'web' ? 'computer' : Platform.isTV ? 'tv' : 'phone', platform: Platform.OS,
          capabilities: { remotePlayback: true, cloudFingerprint: useConfigStore.getState().getCloudFingerprint() },
        });
        registered = true;
      }
      if (!current()) return;
      const player = usePlayerStore.getState().player;
      await deviceRequest(token, `/v1/devices/${deviceId}/heartbeat`, { state: {
        currentSong: player.currentSong, positionMs: player.position, isPlaying: player.isPlaying,
      } });
      const { commands } = await deviceRequest(token, '/v1/devices/commands', undefined, deviceId);
      if (Platform.OS === 'web') {
        const saved = JSON.parse(await AsyncStorage.getItem('remote_playback_completed') || '{}');
        if (!Array.isArray(saved)) completed = saved;
      }
      for (const command of commands as Command[]) {
        if (!current()) return;
        if (!completed[command.id]) {
          // Persist the claim before the effect: a crash cannot play Next twice.
          completed[command.id] = { ok: false, error: 'La ejecución se interrumpió antes de confirmarse.' };
          completed = Object.fromEntries(Object.entries(completed).slice(-500));
          await AsyncStorage.setItem('remote_playback_completed', JSON.stringify(completed));
          if (new Date(command.expiresAt).getTime() > Date.now()) {
            try { await execute(command); completed[command.id] = { ok: true }; }
            catch (error) {
              completed[command.id] = { ok: false, error: String((error as Error).message) };
              useDeviceStore.setState({ error: completed[command.id].error });
            }
          } else completed[command.id] = { ok: false, error: 'La orden caducó.' };
          await AsyncStorage.setItem('remote_playback_completed', JSON.stringify(completed));
        }
        if (!current()) return;
        await deviceRequest(token, `/v1/devices/commands/${command.id}/ack`, completed[command.id], deviceId);
      }
      if (!current()) return;
      const { devices } = await deviceRequest(token, '/v1/devices');
      useDeviceStore.setState({ deviceId, connected: true, devices,
        ...(useDeviceStore.getState().error === 'Control remoto sin conexión. Se reintentará.' ? { error: null } : {}) });
      if (!socket && Date.now() >= nextSocketAttempt) {
        nextSocketAttempt = Date.now() + 15_000;
        const ws = new WebSocket(`${AUTH_API_BASE.replace(/^http/, 'ws')}/ws/devices?token=${encodeURIComponent(token)}`);
        socket = ws;
        ws.onopen = () => {
          if (!current()) { ws.close(); return; }
          ws.send(JSON.stringify({ type: 'identify', deviceId }));
        };
        ws.onmessage = () => { void tick(); };
        ws.onclose = () => { if (socket === ws) socket = null; };
        ws.onerror = () => ws.close();
      }
    } catch {
      close();
      useDeviceStore.setState({ connected: false, error: 'Control remoto sin conexión. Se reintentará.' });
    } finally { busy = false; }
  }
  const timer = setInterval(() => { void tick(); }, 5000);
  const stateSubscription = AppState.addEventListener('change', state => {
    foreground = state === 'active';
    if (!foreground) close();
    void tick();
  });
  const unsubscribe = useAuthStore.subscribe(() => { close(); void tick(); });
  void tick();
  return () => { disposed = true; clearInterval(timer); stateSubscription.remove(); unsubscribe(); close(); };
}
