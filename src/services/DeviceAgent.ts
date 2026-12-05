import { AppState, NativeModules, Platform } from 'react-native';
import { accountStorage as AsyncStorage } from './tvAccountStorage';
import { isTelevision } from './television';
import { AUTH_API_BASE } from '../api/auth';
import { createDeviceWsTicket, DeviceRequestError, deviceRequest } from '../api/devices';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { usePlayerStore } from '../store/playerStore';
import { useDeviceStore } from '../store/deviceStore';
import type { Song } from '../types';

type Command = { id: string; command: string; expiresAt: string; payload: {
  songs?: Song[]; currentSong?: Song; positionMs?: number; isPlaying?: boolean; volume?: number; enabled?: boolean;
  mode?: 'none' | 'all' | 'one'; index?: number; songId?: string; from?: number; to?: number; revision?: number;
} };

const tvVolume = isTelevision ? NativeModules?.TVRemoteVolume as {
  getVolume: () => Promise<{ min: number; max: number; level: number } | null>;
  setVolume: (volume: number) => Promise<boolean>;
} | undefined : undefined;

type PublishedQueue = { queue: Song[] | null; index: number; revision: number };

async function execute(command: Command, publishedQueue: PublishedQueue | null) {
  // Connectivity checks must preserve playback errors as well as playback state.
  if (command.command === 'probe') return;
  const store = usePlayerStore.getState();
  if (isTelevision && store.player.radioPrivate) throw new Error('El control remoto está pausado en la TV.');
  const p = command.payload;
  store.clearError();
  switch (command.command) {
    case 'play':
      if (isTelevision) {
        await store.ensureNativeQueueSynced();
        await store.playFromPlaybackService();
      } else if (!store.player.isPlaying) await store.togglePlay();
      break;
    case 'pause':
      if (isTelevision) await store.pauseFromPlaybackService();
      else if (store.player.isPlaying) await store.togglePlay();
      break;
    case 'next': await store.playNext(); break;
    case 'previous': await store.playPrevious(); break;
    case 'volume':
      if (!await tvVolume?.setVolume(p.volume!)) store.setVolume(p.volume!);
      break;
    case 'seek': await store.seekTo(p.positionMs!); break;
    case 'shuffle': if (store.player.shuffleMode !== p.enabled) store.toggleShuffle(); break;
    case 'repeat': store.setRepeatMode(p.mode!); break;
    case 'playNow':
      if (!p.songs?.length) throw new Error('La orden no contiene canciones.');
      await store.playSong(p.songs[p.index ?? 0], p.songs); break;
    case 'enqueue':
      for (const song of p.songs || []) store.addToQueue(song); break;
    case 'playNext':
      for (const song of [...(p.songs ?? [])].reverse()) store.addNext(song);
      break;
    case 'queueJump':
      if (p.revision !== undefined && (publishedQueue?.revision !== p.revision || publishedQueue.queue !== store.player.queue)) {
        throw new Error('La cola cambió en la TV. Vuelve a elegir una canción.');
      }
      await store.playQueueIndex(p.index!);
      break;
    case 'queueRemove':
      if (store.player.queue[p.index!]?.id !== p.songId) throw new Error('La canción ya no está en esa posición.');
      store.removeFromQueue(p.index!);
      break;
    case 'queueMove':
      if (store.player.queue[p.from!]?.id !== p.songId) throw new Error('La canción ya no está en esa posición.');
      await store.reorderQueue(p.from!, p.to!);
      break;
    case 'queueClear':
      await store.stopFromPlaybackService();
      store.setQueue([]);
      break;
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

let sharedAgent: { stop: () => void; users: number } | null = null;
const newDeviceId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

/** The visible app and Android task must never run competing consumers. */
export function startDeviceAgent(): () => void {
  if (!sharedAgent) sharedAgent = { stop: createDeviceAgent(), users: 0 };
  const agent = sharedAgent;
  agent.users += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    agent.users -= 1;
    if (agent.users === 0) {
      agent.stop();
      if (sharedAgent === agent) sharedAgent = null;
    }
  };
}

/** One serialized consumer; socket notifications and fallback share the ACK journal. */
function createDeviceAgent() {
  let disposed = false;
  let foreground = AppState.currentState === 'active';
  let session = '';
  let busy = false;
  let socket: WebSocket | null = null;
  let deviceId = '';
  let completed: Record<string, { ok: boolean; error?: string }> = {};
  let loaded = false;
  let registered = false;
  let publishedQueue: PublishedQueue | null = null;
  let nextSocketAttempt = 0;
  let socketReady = false;
  let nextHeartbeat = 0;
  let nextCommands = 0;
  let retryAt = 0;
  let failures = 0;
  let commandsPending = true;
  let listPending = true;
  let rerun = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancelTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function schedule() {
    cancelTimer();
    if (!eligible() || !useAuthStore.getState().token) { close(); return; }
    const due = Math.max(retryAt, Math.min(
      nextHeartbeat,
      commandsPending || listPending || rerun ? Date.now() : Infinity,
      socketReady ? Infinity : nextCommands,
      socketReady ? Infinity : nextSocketAttempt,
    ));
    timer = setTimeout(() => { timer = null; void tick(); }, Math.max(0, due - Date.now()));
  }

  function eligible() {
    const config = useConfigStore.getState();
    const availabilityMode = useDeviceStore.getState().availabilityMode;
    const { player } = usePlayerStore.getState();
    const backgroundAllowed = Platform.OS === 'android' && (!isTelevision || useDeviceStore.getState().backgroundServiceActive) && (
      availabilityMode === 'always'
      || (availabilityMode === 'playback' && player.isPlaying && !player.radioPrivate)
    );
    return !disposed && (foreground || backgroundAllowed) && config.appMode === 'cloud' && config.isConfigured &&
      useAuthStore.getState().isReady && usePlayerStore.getState().isTrackPlayerReady;
  }
  function close() {
    const previous = socket;
    socket = null; socketReady = false; registered = false;
    previous?.close();
    if (useDeviceStore.getState().connected) useDeviceStore.setState({ connected: false });
  }
  async function tick() {
    cancelTimer();
    if (!eligible() || !useAuthStore.getState().token) { close(); session = ''; return; }
    if (busy) { rerun = true; return; }
    if (Date.now() < retryAt) { schedule(); return; }
    // Tabs share their device id and ACK journal. Serialize them as one consumer.
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request('subsonic-device-agent', { ifAvailable: true }, async lock => {
        if (lock) await tickWithLock();
        else {
          retryAt = Date.now() + 5000;
          schedule();
        }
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
    rerun = false;
    const identity = `${token}:${useConfigStore.getState().getCloudFingerprint()}`;
    const sameSession = () => !disposed && useAuthStore.getState().token === token &&
      `${token}:${useConfigStore.getState().getCloudFingerprint()}` === identity;
    const current = () => eligible() && sameSession();
    try {
      if (!loaded) {
        deviceId = await AsyncStorage.getItem('remote_playback_device_id') || newDeviceId();
        await AsyncStorage.setItem('remote_playback_device_id', deviceId);
        const saved = JSON.parse(await AsyncStorage.getItem('remote_playback_completed') || '{}');
        completed = Array.isArray(saved) ? Object.fromEntries(saved.map(id => [id, { ok: false, error: 'Resultado anterior no disponible.' }])) : saved;
        loaded = true;
      }
      if (!current()) return;
      if (session !== identity) {
        close(); session = identity;
        publishedQueue = null;
        nextHeartbeat = 0; nextCommands = 0; nextSocketAttempt = 0;
        commandsPending = true; listPending = true;
      }
      if (!registered) {
        const register = () => deviceRequest(token, '/v1/devices/register', {
          deviceId, name: Platform.OS === 'web' ? 'Computadora' : isTelevision ? 'Televisión' : 'Celular',
          type: Platform.OS === 'web' ? 'computer' : isTelevision ? 'tv' : 'phone', platform: Platform.OS,
          capabilities: {
            remotePlayback: true,
            cloudFingerprint: useConfigStore.getState().getCloudFingerprint(),
            ...(isTelevision ? { protocol: 2, queue: true, volume: true } : {}),
          },
        });
        try {
          await register();
        } catch (error) {
          if (!isTelevision || !(error instanceof DeviceRequestError) || error.code !== 'device_session_mismatch' || !current()) throw error;
          deviceId = newDeviceId();
          publishedQueue = null;
          await AsyncStorage.setItem('remote_playback_device_id', deviceId);
          if (!current()) return;
          await register();
        }
        registered = true;
      }
      if (!current()) return;
      if (Date.now() >= nextHeartbeat) {
        await sendHeartbeat(token, current);
        nextHeartbeat = Date.now() + 30_000; // Backend presence window: 60 seconds.
      }
      if (!current()) return;
      const fetchCommands = commandsPending || (!socketReady && Date.now() >= nextCommands);
      commandsPending = false;
      const { commands } = fetchCommands
        ? await deviceRequest(token, '/v1/devices/commands', undefined, deviceId)
        : { commands: [] };
      if (fetchCommands) nextCommands = Date.now() + 5000;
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
          if (!current()) return;
          if (new Date(command.expiresAt).getTime() > Date.now()) {
            try {
              await execute(command, publishedQueue);
              completed[command.id] = { ok: true };
              if (sameSession()) useDeviceStore.setState({
                error: null,
                lastCommand: { command: command.command, at: Date.now(), ok: true },
              });
            }
            catch (error) {
              completed[command.id] = { ok: false, error: String((error as Error).message) };
              if (sameSession()) useDeviceStore.setState({
                error: completed[command.id].error,
                lastCommand: { command: command.command, at: Date.now(), ok: false, error: completed[command.id].error },
              });
            }
          } else completed[command.id] = { ok: false, error: 'La orden caducó.' };
          await AsyncStorage.setItem('remote_playback_completed', JSON.stringify(completed));
        }
        // A pause may end background eligibility, but its ACK still belongs to
        // this session. Network failures cannot overwrite a persisted audio result.
        if (!sameSession()) return;
        await sendHeartbeat(token, sameSession).catch(() => undefined);
        if (!sameSession()) return;
        await deviceRequest(token, `/v1/devices/commands/${command.id}/ack`, completed[command.id], deviceId);
      }
      if (!current()) return;
      if (listPending) {
        const { devices } = await deviceRequest(token, '/v1/devices');
        if (!current()) return;
        listPending = false;
        useDeviceStore.setState({ devices });
      }
      if (!current()) return;
      useDeviceStore.setState({ deviceId, connected: true,
        ...(useDeviceStore.getState().error === 'Control remoto sin conexión. Se reintentará.' ? { error: null } : {}) });
      // A connection stuck in CONNECTING must not prevent fallback/reconnection.
      if (socket && !socketReady && Date.now() >= nextSocketAttempt) {
        const stale = socket; socket = null; stale.close();
      }
      if (!socket && Date.now() >= nextSocketAttempt) {
        nextSocketAttempt = Date.now() + 15_000;
        try {
          const ticket = await createDeviceWsTicket(token);
          if (!current()) return;
          const ws = new WebSocket(`${AUTH_API_BASE.replace(/^http/, 'ws')}/ws/devices?ticket=${encodeURIComponent(ticket)}`);
          socket = ws;
          ws.onopen = () => {
            if (!current() || socket !== ws) { ws.close(); return; }
            socketReady = true;
            ws.send(JSON.stringify({ type: 'identify', deviceId }));
            schedule();
          };
          ws.onmessage = event => {
            if (!current() || socket !== ws) return;
            try {
              const message = JSON.parse(String(event.data));
              if (message.type === 'command') {
                commandsPending = true;
                void tick();
              } else if (message.type === 'device_list' && Array.isArray(message.devices)) {
                useDeviceStore.setState({ devices: message.devices });
              } else if (message.type === 'device_state') {
                useDeviceStore.setState({ devices: useDeviceStore.getState().devices.map(device =>
                  device.deviceId === message.deviceId ? { ...device, state: message.state } : device) });
              }
            } catch { /* Ignore malformed notifications. */ }
          };
          ws.onclose = () => {
            if (socket !== ws) return;
            socket = null; socketReady = false; commandsPending = true;
            void tick();
          };
          ws.onerror = () => ws.close();
        } catch {
          // Polling remains available while an older server is being upgraded.
        }
      }
      failures = 0; retryAt = 0;
    } catch {
      if (!sameSession()) return;
      close();
      commandsPending = true;
      retryAt = Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(failures++, 4));
      useDeviceStore.setState({ connected: false, error: 'Control remoto sin conexión. Se reintentará.' });
    } finally { busy = false; schedule(); }
  }
  async function sendHeartbeat(token: string, current: () => boolean) {
    const systemVolume = await tvVolume?.getVolume().catch(() => null);
    if (!current()) return;
    const player = usePlayerStore.getState().player;
    let tvState;
    if (isTelevision) {
      const queue = !player.radioPrivate && player.queue.length <= 1000 &&
        player.queue.every(song => !/^local-/i.test(song.id)) ? player.queue : null;
      const index = queue?.length ? player.currentIndex : 0;
      if (!publishedQueue || publishedQueue.queue !== queue || publishedQueue.index !== index) {
        const songs = queue?.map(({ id, title, artist, album, duration, coverArt }) => ({ id, title, artist, album, duration, coverArt })) ?? [];
        const { revision } = await deviceRequest(token, `/v1/devices/${deviceId}/queue`, { songs, index }, deviceId, 'PUT');
        if (!current()) return;
        publishedQueue = { queue, index, revision };
      }
      tvState = {
        volume: systemVolume && systemVolume.max > systemVolume.min
          ? (systemVolume.level - systemVolume.min) / (systemVolume.max - systemVolume.min)
          : player.volume,
        durationMs: player.duration,
        shuffle: player.shuffleMode,
        repeat: player.repeatMode,
        queueRevision: publishedQueue.revision,
        queueIndex: index,
        queueLength: player.radioPrivate ? 0 : player.queue.length,
      };
    }
    await deviceRequest(token, `/v1/devices/${deviceId}/heartbeat`, { state: {
      currentSong: player.radioPrivate ? null : player.currentSong,
      positionMs: player.radioPrivate ? 0 : player.position,
      isPlaying: !player.radioPrivate && player.isPlaying,
      queueRevision: player.radioPrivate ? 0 : player.queue?.length ?? 0,
      ...tvState,
    } });
    if (useAuthStore.getState().token === token) useDeviceStore.setState({ lastHeartbeatAt: Date.now() });
  }
  const stateSubscription = AppState.addEventListener('change', state => {
    foreground = state === 'active';
    if (!eligible()) close();
    void tick();
  });
  const unsubscribeAuth = useAuthStore.subscribe(() => {
    close();
    retryAt = 0; failures = 0;
    useDeviceStore.setState({ devices: [], deviceId: null, lastHeartbeatAt: null, lastCommand: null, error: null });
    void tick();
  });
  const unsubscribeConfig = useConfigStore.subscribe(() => { if (!eligible()) close(); void tick(); });
  const unsubscribeDevice = useDeviceStore.subscribe((state, previous) => {
    if (state.availabilityMode !== previous.availabilityMode ||
      (isTelevision && state.backgroundServiceActive !== previous.backgroundServiceActive)) {
      if (!eligible()) close();
      void tick();
    }
  });
  const unsubscribePlayer = usePlayerStore.subscribe((state, previous) => {
    const current = state.player;
    const prior = previous.player;
    if (Boolean(current.radioPrivate) !== Boolean(prior.radioPrivate) ||
      (!current.radioPrivate && (current.isPlaying !== prior.isPlaying || current.currentSong?.id !== prior.currentSong?.id)) ||
      (isTelevision && !current.radioPrivate && (current.queue !== prior.queue ||
        current.currentIndex !== prior.currentIndex || current.volume !== prior.volume)) ||
      state.isTrackPlayerReady !== previous.isTrackPlayerReady) {
      nextHeartbeat = 0;
      void tick();
    }
  });
  void tick();
  return () => {
    disposed = true;
    cancelTimer();
    stateSubscription.remove();
    unsubscribeAuth();
    unsubscribeConfig();
    unsubscribeDevice();
    unsubscribePlayer();
    close();
  };
}
