import TrackPlayer, { Event, State, type Track } from 'react-native-track-player';
import { AppState } from 'react-native';
import { isTelevision } from './television';
import { ListeningTracker } from '../features/listening/ListeningTracker';
import { useListeningStatsStore } from '../store/listeningStatsStore';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { useNetworkStore } from '../store/networkStore';
import type { Song } from '../types';

let attached = false;
let lastSyncAttempt = 0;

function listeningSession() {
  return isTelevision ? useListeningStatsStore.getState().tvSession : useAuthStore.getState();
}

export function syncListening(force = false, year = new Date().getFullYear(), refreshSummary = force) {
  const session = listeningSession();
  const stats = useListeningStatsStore.getState();
  if (!session?.token || !session.user?.email || !stats.ready || useNetworkStore.getState().isOffline) return;
  if (!refreshSummary && !Object.values(stats.buckets).some(bucket => bucket.seconds > bucket.syncedSeconds || bucket.plays > bucket.syncedPlays)) return;
  if (!force && Date.now() - lastSyncAttempt < 60000) return;
  lastSyncAttempt = Date.now();
  void stats.sync(session.token, session.user.email, year, refreshSummary);
}

export async function refreshTVListening(year: number) {
  const report = (syncError: string) => useListeningStatsStore.setState({ syncError });
  if (useNetworkStore.getState().isOffline) {
    report('Sin conexión a Internet. Conecta la televisión y pulsa Sincronizar de nuevo.');
    return;
  }
  if (!useListeningStatsStore.getState().ready) await useListeningStatsStore.getState().load();
  const { ready, storageError, tvSession, sync } = useListeningStatsStore.getState();
  if (!ready) {
    report(storageError || 'El historial todavía está cargando. Pulsa Sincronizar de nuevo.');
    return;
  }
  if (!tvSession?.token || !tvSession.user?.email) {
    report('Vincula este perfil de TV con la cuenta que usas en el celular desde Ajustes → Cambiar cuenta.');
    return;
  }
  if (!await sync(tvSession.token, tvSession.user.email, year) && !useListeningStatsStore.getState().syncError) {
    report('No se pudo sincronizar tu escucha. Pulsa Sincronizar de nuevo.');
  }
}

export function startListeningSync() {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (stopped) return;
    const stats = useListeningStatsStore.getState();
    const pending = stats.ready && Object.values(stats.buckets).some(bucket => bucket.seconds > bucket.syncedSeconds || bucket.plays > bucket.syncedPlays);
    if (!pending || !listeningSession()?.token || useNetworkStore.getState().isOffline) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    } else if (timer === null) {
      timer = setTimeout(() => { timer = null; syncListening(); schedule(); }, 60000);
    }
  };
  const auth = isTelevision ? undefined : useAuthStore.subscribe((state, previous) => {
    if (state.token !== previous.token || state.user?.email !== previous.user?.email) { lastSyncAttempt = 0; syncListening(true); schedule(); }
  });
  const stats = useListeningStatsStore.subscribe((state, previous) => {
    if (state.ready && (!previous.ready || state.tvSession !== previous.tvSession)) syncListening(true);
    if (state.ready !== previous.ready || state.buckets !== previous.buckets) schedule();
  });
  const network = useNetworkStore.subscribe((state, previous) => {
    if (!state.isOffline && previous.isOffline) syncListening(true, undefined, isTelevision);
    schedule();
  });
  const app = AppState.addEventListener('change', state => {
    if (state === 'active') syncListening(true);
    else void useListeningStatsStore.getState().flush();
  });
  syncListening(true);
  schedule();
  return () => { stopped = true; auth?.(); stats(); network(); app.remove(); if (timer !== null) clearTimeout(timer); };
}

function sameTrack(first?: Track, second?: Track) {
  return Boolean(first && second && first.id === second.id && first.radioEntryId === second.radioEntryId);
}

/** Se registra una vez en el servicio de audio, también con la pantalla bloqueada. */
export async function startListeningRecorder() {
  if (attached) return;
  attached = true;
  let active: Track | undefined;
  let index: number | undefined;
  let scope: string | null = null;
  let source = 'local';
  let playing = false;
  let trackRevision = 0;
  let progressRevision = 0;
  const tracker = new ListeningTracker((song, seconds, plays, at) => {
    if (scope) useListeningStatsStore.getState().recordListening(song, seconds, plays, at, source, scope);
  });

  const begin = (track?: Track, position = 0) => {
    progressRevision++;
    tracker.reset();
    active = track;
    const stats = useListeningStatsStore.getState();
    scope = stats.ready ? stats.scope : null;
    source = track?.listeningSource || useConfigStore.getState().getCloudFingerprint() || 'local';
    const song: Song | null = !track ? null : track.listeningSong || {
      id: String(track.id), title: String(track.title || ''), artist: String(track.artist || ''),
      album: String(track.album || ''), duration: Number(track.duration || 0), parent: '', isDir: false,
    };
    tracker.start(scope ? song : null, Date.now(), position);
    tracker.setPlaying(playing, Date.now());
  };

  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, event => {
    trackRevision++;
    progressRevision++;
    if (sameTrack(active, event.lastTrack)) tracker.progress(event.lastPosition, Date.now());
    index = event.index;
    // Reordenar una cola puede cambiar su índice sin iniciar otra escucha.
    if (sameTrack(active, event.track)
        && event.lastPosition > 2 && event.lastPosition < Number(active?.duration || 0) - 2) return;
    begin(event.track);
  });
  TrackPlayer.addEventListener(Event.PlaybackState, event => {
    progressRevision++;
    playing = event.state === State.Playing;
    tracker.setPlaying(playing, Date.now());
  });
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, event => {
    const revision = ++progressRevision;
    const now = Date.now();
    if (event.track === index) {
      tracker.progress(event.position, now);
    } else if (active) {
      // Radio quita pistas anteriores de la cola sin cambiar la pista activa.
      void Promise.all([TrackPlayer.getActiveTrack(), TrackPlayer.getActiveTrackIndex()]).then(([track, nativeIndex]) => {
        if (revision !== progressRevision || event.track !== nativeIndex || !sameTrack(active, track)) return;
        index = nativeIndex;
        tracker.progress(event.position, now);
      }).catch(() => {});
    }
    syncListening();
  });
  TrackPlayer.addEventListener(Event.PlaybackQueueEnded, () => {
    progressRevision++;
    tracker.flush();
    syncListening(true, undefined, false);
  });
  useListeningStatsStore.subscribe((state, previous) => {
    if (state.scope !== previous.scope || state.ready !== previous.ready) begin(active);
  });
  AppState.addEventListener('change', state => { if (state !== 'active') tracker.flush(); });

  if (!useListeningStatsStore.getState().ready) await useListeningStatsStore.getState().load();
  const revision = trackRevision;
  try {
    const [track, nativeIndex, playback, progress] = await Promise.all([
      TrackPlayer.getActiveTrack(), TrackPlayer.getActiveTrackIndex(), TrackPlayer.getPlaybackState(), TrackPlayer.getProgress(),
    ]);
    if (revision !== trackRevision) return;
    index = nativeIndex;
    playing = playback.state === State.Playing;
    begin(track, progress.position);
  } catch {
    // Aún no hay cola. El primer cambio de pista inicia el registro.
  }
}
