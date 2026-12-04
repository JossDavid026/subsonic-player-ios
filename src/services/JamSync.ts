import { AppState } from 'react-native';
import type { Song } from '../types';

type Current = () => boolean;
type JamSyncOptions = {
  live: boolean;
  focused: boolean;
  url: string;
  refresh: (current: Current) => Promise<void>;
  onQueue: (queue: any, current: Current) => Promise<void>;
  onConnection: (connected: boolean, reconnecting: boolean) => void;
};

/** Manual sessions sleep off screen; live audio continues with a sparse HTTP backup. */
export function startJamSync(options: JamSyncOptions) {
  let foreground = AppState.currentState === 'active';
  let stopped = false;
  let generation = 0;
  let socket: WebSocket | null = null;
  let connected = false;
  let attempt = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const enabled = () => !stopped && (options.live || (options.focused && foreground));

  const suspend = () => {
    generation++;
    if (pollTimer !== null) clearTimeout(pollTimer);
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    pollTimer = null; reconnectTimer = null;
    const previous = socket;
    socket = null; connected = false;
    previous?.close();
    options.onConnection(false, false);
  };
  const resume = () => {
    suspend();
    if (!enabled()) return;
    const epoch = generation;
    const current = () => enabled() && generation === epoch;
    let work = Promise.resolve();
    const enqueue = (operation: () => Promise<void>) => {
      work = work.then(async () => { if (current()) await operation(); }).catch(() => {});
      return work;
    };
    const schedulePoll = () => {
      if (pollTimer !== null) clearTimeout(pollTimer);
      if (current()) pollTimer = setTimeout(poll, connected ? 30_000 : 15_000);
    };
    const poll = async () => {
      pollTimer = null;
      if (!current()) return;
      await enqueue(() => options.refresh(current));
      if (current()) schedulePoll();
    };
    const connect = () => {
      reconnectTimer = null;
      if (!current()) return;
      const reconnect = () => {
        if (!current() || reconnectTimer !== null) return;
        options.onConnection(false, true);
        reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(attempt++, 4), 10_000));
      };
      try {
        const ws = new WebSocket(options.url);
        socket = ws;
        ws.onopen = () => {
          if (!current() || socket !== ws) { ws.close(); return; }
          connected = true; attempt = 0;
          options.onConnection(true, false);
          // The active poll owns its timer; the new cadence applies on completion.
        };
        ws.onmessage = event => {
          if (!current() || socket !== ws) return;
          try {
            const data = JSON.parse(String(event.data));
            if (data.type === 'jam_queue_updated' && data.queue) {
              void enqueue(async () => {
                if (socket === ws) await options.onQueue(data.queue, current);
              });
            }
          } catch { /* Ignore malformed notifications. */ }
        };
        ws.onclose = () => {
          if (!current() || socket !== ws) return;
          socket = null; connected = false;
          reconnect();
        };
        ws.onerror = () => ws.close();
      } catch { reconnect(); }
    };
    connect();
    void poll();
  };
  const listener = AppState.addEventListener('change', state => {
    const wasEnabled = enabled();
    foreground = state === 'active';
    if (wasEnabled !== enabled()) resume();
  });
  resume();
  return () => { stopped = true; suspend(); listener.remove(); };
}

export type JamPlayback = { songs: Song[]; currentSongId: string | null; positionMs: number; isPlaying: boolean };

/** A paused queue only changes on an edit or seek; elapsed wall time is not a change. */
export function createJamPublisher(send: (payload: JamPlayback) => Promise<void>, current: Current) {
  let lastKey = '';
  let busy = false;
  let pending: JamPlayback | null = null;
  return async (payload: JamPlayback) => {
    pending = payload;
    if (busy) return;
    busy = true;
    try {
      while (pending && current()) {
        const next = pending;
        pending = null;
        const key = JSON.stringify([next.songs.map(song => song.id), next.currentSongId, next.isPlaying,
          next.isPlaying ? Math.floor(next.positionMs / 6000) : next.positionMs]);
        if (key === lastKey) continue;
        await send(next);
        if (!current()) return;
        lastKey = key;
      }
    } finally { busy = false; }
  };
}
