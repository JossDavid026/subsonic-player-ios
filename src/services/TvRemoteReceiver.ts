import { randomUUID } from 'expo-crypto';
import { AppState, NativeModules } from 'react-native';
import TrackPlayer from 'react-native-track-player';
import { tvRemoteApi, TvRemoteError, type TvRemoteAction, type TvRemotePlayback, type TvRemoteReceipt, type TvRemoteVolume } from '../api/tvRemote';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { useDeviceStore } from '../store/deviceStore';
import { useNetworkStore } from '../store/networkStore';
import { usePlayerStore } from '../store/playerStore';
import type { Song } from '../types';

const pollInterval = 2_500;
const nativeVolume = NativeModules.TVRemoteVolume as {
  getVolume: () => Promise<Omit<TvRemoteVolume, 'source'> | null>;
  adjustVolume: (direction: -1 | 1) => Promise<void>;
} | undefined;

type Receiver = {
  token: string;
  id: string;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  queue?: Song[];
  queueToken: string;
  failures: number;
  confirming?: boolean;
};

const describeSong = ({ title, artist }: Song) => ({ title, artist });

async function readVolume(): Promise<TvRemoteVolume> {
  const volume = await nativeVolume?.getVolume().catch(() => null);
  if (volume && volume.max > volume.min) return { source: 'system', ...volume };
  const level = Math.round(usePlayerStore.getState().player.volume * 100);
  return { source: 'player', min: 0, max: 100, level };
}

async function snapshot(receiver: Receiver): Promise<TvRemotePlayback> {
  const volume = await readVolume();
  const playWhenReady = await TrackPlayer.getPlayWhenReady().catch(() => null);
  const player = usePlayerStore.getState().player;
  if (player.radioPrivate) {
    return { currentSong: null, currentIndex: -1, isPlaying: false, volume: null, queueToken: null, queue: [] };
  }
  if (receiver.queue !== player.queue) {
    receiver.queue = player.queue;
    receiver.queueToken = randomUUID();
  }
  const first = Math.max(0, Math.min(player.currentIndex - 5, player.queue.length - 30));
  return {
    currentSong: player.currentSong ? describeSong(player.currentSong) : null,
    isPlaying: Boolean(player.currentSong && (playWhenReady ?? player.isPlaying)),
    currentIndex: player.currentIndex,
    volume,
    queueToken: receiver.queueToken,
    queue: player.queue.slice(first, first + 30).map((song, offset) => ({ ...describeSong(song), index: first + offset })),
  };
}

async function execute(receiver: Receiver, action: TvRemoteAction, checkActive: () => void) {
  const checkPlayback = () => {
    checkActive();
    if (usePlayerStore.getState().player.radioPrivate) throw new Error('El control remoto está pausado en la TV.');
  };
  checkPlayback();
  const store = usePlayerStore.getState();
  if (action.type === 'volume') {
    const volume = await readVolume();
    checkPlayback();
    if (volume.source === 'system' && nativeVolume) await nativeVolume.adjustVolume(action.direction);
    else store.setVolume(Math.max(0, Math.min(1, (volume.level + action.direction * 10) / 100)));
    return;
  }
  if (action.type === 'select') {
    if (store.player.queue !== receiver.queue || action.queueToken !== receiver.queueToken || !store.player.queue[action.index]) {
      throw new Error('La cola cambió en la TV. Vuelve a elegir una canción.');
    }
    await store.playQueueIndex(action.index);
    return;
  }
  if (action.type === 'pause') {
    await store.pauseFromPlaybackService();
    return;
  }
  if (!store.player.queue.length) throw new Error('Abre una canción en la TV.');
  await store.ensureNativeQueueSynced();
  checkPlayback();
  if (action.type === 'play') await store.playFromPlaybackService();
  else if (action.type === 'next') await store.playNext();
  else await store.playPrevious();
}

/** Lives under the TV account gate and uses the active profile's paired session. */
export function startTvRemoteReceiver() {
  let foreground = AppState.currentState === 'active';
  let receiver: Receiver | null = null;

  function disconnect() {
    const previous = receiver;
    receiver = null;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.controller.abort();
    void tvRemoteApi.disconnect(previous.token, previous.id).catch(() => undefined);
  }

  function reconcile() {
    const { isReady, token } = useAuthStore.getState();
    const { availabilityMode, backgroundServiceActive } = useDeviceStore.getState();
    const { player, isTrackPlayerReady } = usePlayerStore.getState();
    const background = backgroundServiceActive && (availabilityMode === 'always' ||
      (availabilityMode === 'playback' && player.isPlaying && !player.radioPrivate));
    const config = useConfigStore.getState();
    const eligible = isReady && isTrackPlayerReady && config.appMode === 'cloud' && config.isConfigured &&
      !useNetworkStore.getState().isOffline && (foreground || background || receiver?.confirming);
    if (eligible && receiver?.token === token) return;
    disconnect();
    if (!eligible || !token) return;
    receiver = { token, id: randomUUID(), controller: new AbortController(), queueToken: '', failures: 0 };
    void poll(receiver);
  }

  async function poll(current: Receiver, receipt?: TvRemoteReceipt) {
    try {
      const state = await snapshot(current);
      if (current !== receiver) return;
      const requestedAt = Date.now();
      const { command } = await tvRemoteApi.receive(current.token, current.id, state, receipt, current.controller.signal);
      if (current !== receiver) return;
      current.failures = 0;
      if (receipt) {
        current.confirming = false;
        reconcile();
        if (current !== receiver) return;
      }
      if (command) {
        current.confirming = true;
        const result: TvRemoteReceipt = { id: command.id, ok: false };
        try {
          await execute(current, command.action, () => {
            if (current !== receiver || Date.now() - requestedAt >= command.remainingMs) throw new Error('La orden caducó.');
          });
          result.ok = true;
        } catch (error) {
          result.error = error instanceof Error ? error.message : 'La TV no pudo ejecutar la orden.';
        }
        if (current === receiver) void poll(current, result);
        return;
      }
      current.timer = setTimeout(() => void poll(current), pollInterval);
    } catch (error) {
      if (current !== receiver) return;
      current.confirming = false;
      reconcile();
      if (current !== receiver || (error instanceof TvRemoteError && [401, 403].includes(error.status))) return;
      // After an interrupted request, only a new receiver can accept commands.
      current.id = randomUUID();
      const delay = Math.min(30_000, pollInterval * 2 ** Math.min(++current.failures, 4));
      current.timer = setTimeout(() => void poll(current), delay);
    }
  }

  const appState = AppState.addEventListener('change', state => { foreground = state === 'active'; reconcile(); });
  const playerSubscription = usePlayerStore.subscribe((state, previous) => {
    if (state.isTrackPlayerReady !== previous.isTrackPlayerReady || state.player.isPlaying !== previous.player.isPlaying ||
      state.player.radioPrivate !== previous.player.radioPrivate) reconcile();
  });
  const unsubscribe = [useAuthStore.subscribe(reconcile), useDeviceStore.subscribe(reconcile),
    useConfigStore.subscribe(reconcile), useNetworkStore.subscribe(reconcile), playerSubscription];
  reconcile();
  return () => {
    appState.remove();
    unsubscribe.forEach(stop => stop());
    disconnect();
  };
}
