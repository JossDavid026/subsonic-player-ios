import { create } from 'zustand/react';
import { accountStorage as AsyncStorage } from '../services/tvAccountStorage';
import { readTVListeningSession } from '../services/tvAccountSecureStorage';
import { isTelevision } from '../services/television';
import { randomUUID } from 'expo-crypto';
import md5 from 'md5';
import type { Album, Song } from '../types';
import { listeningApi } from '../api/listening';
import { addListening, combinePending, emptyYear, localDay, type ListeningBucket, type ListeningYear } from '../features/listening/model';
import { readJournal, writeJournal } from '../features/listening/storage';

type PlayMeta = { count: number; lastAt: number };
interface Journal {
  songPlayCounts: Record<string, PlayMeta>;
  songSnapshots: Record<string, Song>;
  totalSecondsListened: number;
  years: Record<string, ListeningYear>;
  cloudYears: Record<string, ListeningYear>;
  buckets: Record<string, ListeningBucket>;
  availableYears: number[];
  importedTVGuest: boolean;
}
interface ListeningStatsState extends Journal {
  scope: string | null;
  tvSession: Awaited<ReturnType<typeof readTVListeningSession>> | null;
  ready: boolean;
  syncing: boolean;
  syncError: string | null;
  storageError: string | null;
  lastSyncedAt: number | null;
  load: () => Promise<void>;
  recordListening: (song: Song, seconds: number, plays: number, at: number, source: string, scope: string) => void;
  sync: (token: string, email: string, year?: number, refreshSummary?: boolean) => Promise<boolean>;
  flush: () => Promise<void>;
  getYear: (year: number) => ListeningYear;
  getTopSongs: (limit: number) => Song[];
  getTopAlbums: (limit: number) => Album[];
}

const normalizeScope = (email: string) => email.trim().toLowerCase() || 'guest';
const blank = (): Journal => ({ songPlayCounts: {}, songSnapshots: {}, totalSecondsListened: 0, years: {}, cloudYears: {}, buckets: {}, availableYears: [], importedTVGuest: false });
let generation = 0;
let writes: Promise<void> = Promise.resolve();
let loading: Promise<void> | null = null;
let activeSync: { year: number; refreshSummary: boolean; done: Promise<boolean> } | null = null;
let queuedJournal: { scope: string; value: Journal; serialized: string } | null = null;

function snapshot(state: ListeningStatsState): Journal {
  const { songPlayCounts, songSnapshots, totalSecondsListened, years, cloudYears, buckets, availableYears, importedTVGuest } = state;
  return { songPlayCounts, songSnapshots, totalSecondsListened, years, cloudYears, buckets, availableYears, importedTVGuest };
}

function pendingBuckets(state: ListeningStatsState) {
  return Object.values(state.buckets).filter(bucket => bucket.seconds > bucket.syncedSeconds || bucket.plays > bucket.syncedPlays);
}

function keepFavoriteSongs(counts: Journal['songPlayCounts'], songs: Journal['songSnapshots']) {
  const keep = Object.keys(counts).sort((a, b) => counts[b].count - counts[a].count || counts[b].lastAt - counts[a].lastAt).slice(0, 500);
  return {
    songPlayCounts: Object.fromEntries(keep.map(id => [id, counts[id]])),
    songSnapshots: Object.fromEntries(keep.map(id => [id, songs[id]])),
  };
}

async function recoverTVGuestJournal(scope: string, journal: Journal): Promise<Journal> {
  if (scope === 'guest' || journal.importedTVGuest) return journal;
  // El almacenamiento ya está limitado al perfil de TV activo.
  const guest: Journal | null = await readJournal('guest');
  const guestBuckets = Object.values(guest?.buckets ?? {});
  if (!guestBuckets.length) return journal;

  const buckets = { ...journal.buckets };
  const years = { ...journal.years };
  const keyById = new Map(Object.entries(buckets).map(([key, bucket]) => [bucket.id, key]));
  const counts = { ...journal.songPlayCounts };
  const songs = { ...journal.songSnapshots };
  let totalSecondsListened = journal.totalSecondsListened;
  for (const bucket of guestBuckets) {
    const dayKey = `${bucket.day}:${bucket.trackKey}`;
    // Distintas escuchas de la misma pista y día conservan sus dos UUID.
    const key = keyById.get(bucket.id) ?? (buckets[dayKey] ? `id:${bucket.id}` : dayKey);
    const previous = buckets[key];
    const seconds = Math.max(0, bucket.seconds - (previous?.seconds ?? 0));
    const plays = Math.max(0, bucket.plays - (previous?.plays ?? 0));
    const merged: ListeningBucket = {
      ...bucket,
      song: previous && previous.lastAt > bucket.lastAt ? previous.song : bucket.song,
      seconds: (previous?.seconds ?? 0) + seconds,
      plays: (previous?.plays ?? 0) + plays,
      firstAt: Math.min(previous?.firstAt ?? bucket.firstAt, bucket.firstAt),
      lastAt: Math.max(previous?.lastAt ?? bucket.lastAt, bucket.lastAt),
      syncedSeconds: previous?.syncedSeconds ?? 0,
      syncedPlays: previous?.syncedPlays ?? 0,
    };
    buckets[key] = merged;
    keyById.set(bucket.id, key);
    if (seconds || plays) {
      const year = bucket.day.slice(0, 4);
      years[year] = addListening(years[year] || emptyYear(), merged, seconds, plays);
      totalSecondsListened += seconds;
    }
    if (plays) {
      const id = merged.song.id;
      const meta = counts[id];
      counts[id] = { count: (meta?.count ?? 0) + plays, lastAt: Math.max(meta?.lastAt ?? 0, merged.lastAt) };
      if (!meta || meta.lastAt <= merged.lastAt) songs[id] = merged.song;
    }
  }
  const recovered = { ...journal, ...keepFavoriteSongs(counts, songs), totalSecondsListened, years, buckets, importedTVGuest: true };
  // Guarda los UUID y la marca juntos antes de permitir subidas o reproducir.
  await writeJournal(scope, JSON.stringify(recovered));
  return recovered;
}

export const useListeningStatsStore = create<ListeningStatsState>((set, get) => ({
  ...blank(), scope: null, tvSession: null, ready: false, syncing: false, syncError: null, storageError: null, lastSyncedAt: null,

  load: async () => {
    if (isTelevision && loading) return loading;
    const request = ++generation;
    set({ ready: false });
    const task = (async () => {
      await writes.catch(() => {});
      try {
        const tvSession = isTelevision ? await readTVListeningSession() : null;
        const user = tvSession ? tvSession.user : JSON.parse(await AsyncStorage.getItem('auth_user') || 'null');
        const scope = normalizeScope(String(user?.email || 'guest'));
        const saved = await readJournal(scope);
        let journal = saved ? { ...blank(), ...saved } : blank();
        if (!saved) {
          // Las cifras antiguas se estimaban al iniciar una pista. Se conservan
          // para favoritos históricos, sin atribuirlas a un año de escucha real.
          const old = JSON.parse(await AsyncStorage.getItem(`@listening_stats_v1:${scope}`) || 'null');
          if (old) journal = { ...journal, songPlayCounts: old.songPlayCounts || {}, songSnapshots: old.songSnapshots || {}, totalSecondsListened: Number(old.totalSecondsListened || 0) };
        }
        if (tvSession?.user) journal = await recoverTVGuestJournal(scope, journal);
        if (request === generation) {
          queuedJournal = { scope, value: journal, serialized: JSON.stringify(journal) };
          set({ ...journal, scope, tvSession, ready: true, syncing: false, syncError: null, storageError: null, lastSyncedAt: null });
        }
      } catch {
        if (request === generation) {
          const retry = isTelevision ? 'Pulsa Sincronizar para reintentar.' : 'Vuelve a abrir la app para reintentarlo.';
          set({ ...blank(), scope: null, tvSession: null, ready: false, syncing: false,
            storageError: `No se pudo abrir tu historial de escucha. ${retry}` });
        }
      }
    })();
    loading = task;
    await task;
    if (loading === task) loading = null;
  },

  recordListening: (song, seconds, plays, at, source, scope) => {
    const state = get();
    if (!state.ready || state.scope !== scope || !song.id || !Number.isFinite(seconds) || seconds < 0 || seconds > 30 || ![0, 1].includes(plays)) return;
    if (seconds === 0 && plays === 0) return;
    const day = localDay(at);
    const year = day.slice(0, 4);
    const identity = source === 'local' ? [song.title, song.artist, song.album, Math.round(song.duration)].join('|').toLocaleLowerCase() : song.id;
    const trackKey = `${source}:${md5(identity)}`;
    const key = `${day}:${trackKey}`;
    const previous = state.buckets[key];
    const bucket: ListeningBucket = {
      id: previous?.id || randomUUID(), day, trackKey, song,
      seconds: (previous?.seconds || 0) + seconds, plays: (previous?.plays || 0) + plays,
      firstAt: previous?.firstAt || at, lastAt: at,
      syncedSeconds: previous?.syncedSeconds || 0, syncedPlays: previous?.syncedPlays || 0,
    };
    let songPlayCounts = state.songPlayCounts;
    let songSnapshots = state.songSnapshots;
    if (plays) {
      songPlayCounts = { ...songPlayCounts, [song.id]: { count: (songPlayCounts[song.id]?.count || 0) + plays, lastAt: at } };
      songSnapshots = { ...songSnapshots, [song.id]: song };
      ({ songPlayCounts, songSnapshots } = keepFavoriteSongs(songPlayCounts, songSnapshots));
    }
    set({ songPlayCounts, songSnapshots, totalSecondsListened: state.totalSecondsListened + seconds,
      buckets: { ...state.buckets, [key]: bucket },
      years: { ...state.years, [year]: addListening(state.years[year] || emptyYear(), bucket, seconds, plays) },
    });
    void get().flush();
  },

  flush: async () => {
    const state = get();
    if (!state.ready || !state.scope) return;
    const scope = state.scope;
    const value = snapshot(state);
    if (queuedJournal?.scope === scope && Object.keys(value).every(key =>
      value[key as keyof Journal] === queuedJournal!.value[key as keyof Journal])) {
      await writes.catch(() => {});
      return;
    }
    const serialized = JSON.stringify(value);
    if (queuedJournal?.scope === scope && queuedJournal.serialized === serialized) {
      queuedJournal.value = value;
      await writes.catch(() => {});
      return;
    }
    const queued = { scope, value, serialized };
    queuedJournal = queued;
    const task = writes.catch(() => {}).then(() => writeJournal(scope, serialized));
    writes = task;
    try {
      await task;
      if (get().scope === scope) set({ storageError: null });
    } catch {
      if (queuedJournal === queued) queuedJournal = null;
      if (get().scope === scope) set({ storageError: 'No se pudo guardar la escucha en este dispositivo. Comprueba el espacio disponible.' });
    }
  },

  sync: async (token, email, requestedYear = new Date().getFullYear(), refreshSummary = true) => {
    if (loading) await loading;
    const scope = normalizeScope(email);
    const request = generation;
    const current = () => generation === request && get().scope === scope;
    if (!token || !get().ready || !current()) return false;
    if (get().syncing && activeSync) {
      const running = activeSync;
      const succeeded = await running.done;
      if (!current()) return false;
      if (refreshSummary && (!running.refreshSummary || running.year !== requestedYear)) return get().sync(token, email, requestedYear);
      return succeeded;
    }
    const pending = pendingBuckets(get());
    if (!refreshSummary && !pending.length) return false;
    let finishSync!: (succeeded: boolean) => void;
    const done = new Promise<boolean>(resolve => { finishSync = resolve; });
    activeSync = { year: requestedYear, refreshSummary, done };
    let succeeded = false;
    set({ syncing: true, syncError: null });
    try {
      // Enviar antes de leer evita duplicar un envío cuya respuesta se perdió.
      const accepted = new Map<string, { seconds: number; plays: number }>();
      const cloudYears: Record<string, ListeningYear> = {};
      for (let offset = 0; offset < pending.length; offset += 100) {
        const result = await listeningApi.upload(token, pending.slice(offset, offset + 100));
        if (!current()) return false;
        for (const item of result.accepted) accepted.set(item.id, item);
        Object.assign(cloudYears, result.years);
      }
      // Uploads already contain authoritative aggregates for every affected year.
      const result = refreshSummary && !cloudYears[requestedYear]
        ? await listeningApi.year(token, requestedYear) : null;
      if (!current()) return false;
      const buckets = { ...get().buckets };
      for (const [key, bucket] of Object.entries(buckets)) {
        const ack = accepted.get(bucket.id);
        if (!ack) continue;
        buckets[key] = { ...bucket, syncedSeconds: Number(ack.seconds), syncedPlays: Number(ack.plays) };
        if (bucket.day !== localDay(Date.now()) && bucket.seconds <= ack.seconds && bucket.plays <= ack.plays) delete buckets[key];
      }
      // Resumen y acuses cambian juntos. Si un lote falla, se conserva toda la
      // cola anterior para reintentar sin duplicar ni perder escuchas.
      const availableYears = result?.availableYears || [...new Set([...get().availableYears, ...Object.keys(cloudYears).map(Number)])].sort((a, b) => b - a);
      set({ buckets, cloudYears: { ...get().cloudYears, ...cloudYears, ...(result ? { [requestedYear]: result.stats } : {}) }, availableYears, lastSyncedAt: Date.now() });
      await get().flush();
      succeeded = current();
    } catch (error) {
      if (current()) set({ syncError: error instanceof Error ? error.message : 'No se pudo sincronizar tu escucha. Se reintentará más tarde.' });
    } finally {
      if (activeSync?.done === done) activeSync = null;
      if (current()) set({ syncing: false });
      finishSync(succeeded);
    }
    return succeeded;
  },

  getYear: year => {
    const state = get();
    const cloud = state.cloudYears[year];
    return cloud ? combinePending(cloud, Object.values(state.buckets).filter(bucket => bucket.day.startsWith(`${year}-`))) : state.years[year] || emptyYear();
  },

  getTopSongs: limit => {
    const state = get();
    return Object.entries(state.songPlayCounts).sort((a, b) => b[1].count - a[1].count || b[1].lastAt - a[1].lastAt)
      .slice(0, limit).map(([id]) => state.songSnapshots[id]).filter(Boolean);
  },

  getTopAlbums: limit => {
    const state = get();
    const albums = new Map<string, { song: Song; count: number }>();
    for (const [id, meta] of Object.entries(state.songPlayCounts)) {
      const song = state.songSnapshots[id];
      if (song?.albumId) albums.set(song.albumId, { song, count: (albums.get(song.albumId)?.count || 0) + meta.count });
    }
    return [...albums.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit)
      .map(([id, { song }]) => ({ id, name: song.album, artist: song.artist, artistId: song.artistId, coverArt: song.coverArt }));
  },
}));
