import { create } from 'zustand/react';
import { randomUUID } from 'expo-crypto';
import { isTelevision } from '../../services/television';
import { usePlayerStore } from '../../store/playerStore';
import { useNetworkStore } from '../../store/networkStore';
import { useConfigStore } from '../../store/configStore';
import { useAuthStore } from '../../store/authStore';
import { useDownloadStore } from '../../store/downloadStore';
import { useLocalPlaylistStore } from '../../store/localPlaylistStore';
import { useLibraryStore } from '../../store/libraryStore';
import { usePersonalLibraryStore } from '../../store/personalLibraryStore';
import { useListeningStatsStore } from '../../store/listeningStatsStore';
import type { Song } from '../../types';
import { catalogScope, MashupCatalog } from '../mashup/catalog';
import { history } from '../mashup/history';
import { RadioCatalog, type RadioMember } from './catalog';
import { RadioProfiles } from './profiles';
import { recommendAsync, type RadioPick } from './engine';
import { radioSongKey, scoringSong } from './identity';
import { matchMood } from './context';
import { defaultRadioSettings, getRadioContext, normalizeRadioSettings, type RadioSettings } from './settings';
import { abandonRadioPlayback, beginRadioPlayback, endRadioPlayback, resumeRadioPlayback, setRadioNext, subscribeRadioPlayback } from './playback';
import { appendEvent, preferenceSignals, recall, remember, sessionLifetime, type RadioEvent, type RadioSession,
  type MomentOverride, type SignalKind } from './memory';

interface RadioState {
  settings: RadioSettings; active: boolean; busy: boolean; message: string; recommendations: RadioPick[];
  playlists: { id: string; name: string }[]; manualMoment: MomentOverride; recentEvents: RadioEvent[]; likedSongIds: string[];
  metrics: { execution?: 'worker'|'cooperative'; maxSliceMs: number; evaluated: number; rankingMs: number; totalMs: number; profileMs: number; reads: number; pending: number } | null;
  initialize(): Promise<void>; loadPlaylists(): Promise<void>; configure(patch: Partial<RadioSettings>): Promise<void>;
  setMoment(value: MomentOverride): Promise<void>; start(): Promise<void>; stop(): Promise<void>;
  choose(id: string): Promise<void>; reject(): Promise<void>; like(value?: boolean): Promise<void>; clearHistory(): Promise<void>; retry(): Promise<void>;
}

let scope = '';
let session: RadioSession | null = null;
let events: RadioEvent[] = [];
let library: RadioCatalog | undefined;
let profiles: RadioProfiles | undefined;
let sequence = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let lifecycle: Promise<void> = Promise.resolve();
let attached = false;
let readyScope = '';

const state = () => useRadio.getState();
const publish = (patch: Partial<RadioState>) => useRadio.setState(patch);
const report = (error: unknown) => publish({ message: error instanceof Error ? error.message : 'No se pudo actualizar Radio.' });
function ordered(action: () => Promise<void>) {
  const work = lifecycle.then(action);
  lifecycle = work.catch(report);
  return lifecycle;
}

function eventView() {
  return { recentEvents: events.slice(-40).reverse(), likedSongIds: events.filter(e => e.kind === 'like').map(e => radioSongKey(e.song)) };
}

function event(kind: SignalKind, song: Song) {
  events = appendEvent(events, { kind, song, at: Date.now() });
  publish(eventView());
  return remember(scope, 'history', events);
}

function persistSession() {
  if (session) session.updated = Date.now();
  return remember(scope, 'session', session);
}

function detach() {
  sequence++;
  clearTimeout(timer);
  profiles?.close();
  profiles = undefined;
  library = undefined;
  session = null;
  publish({ active: false, busy: false, recommendations: [], manualMoment: null, metrics: null });
}

function bind(active: RadioSession) {
  session = active;
  const expected = scope;
  const guard = () => {
    if (session !== active || scope !== expected || catalogScope() !== expected) throw new Error('Cambió la sesión de Radio.');
  };
  library = new RadioCatalog(guard, isTelevision);
  profiles = new RadioProfiles(library.catalog, scope, active.id, pending => {
    const metrics = state().metrics;
    if (session === active && metrics && metrics.pending !== pending) publish({ metrics: { ...metrics, pending } });
  }, isTelevision);
  publish({ active: true, manualMoment: active.manualMoment, recommendations: [], message: '' });
}

function streamingSettings(settings: RadioSettings): RadioSettings {
  return isTelevision ? { ...settings, downloadedOnly: false } : settings;
}

async function initializeScope() {
  const target = catalogScope();
  if (target === readyScope) return;
  if (session) {
    const previous = session;
    detach();
    await abandonRadioPlayback(previous.id);
    await remember(scope, 'session', null);
  }
  readyScope = '';
  scope = target;
  events = [];
  publish({ settings: defaultRadioSettings, recentEvents: [], likedSongIds: [], playlists: [], message: '', manualMoment: null });
  const saved = await recall(target);
  if (catalogScope() !== target) return;
  events = saved.events;
  publish({ settings: streamingSettings(saved.settings), ...eventView() });
  if (saved.session) {
    const stored = saved.session;
    if (Date.now() - stored.updated > sessionLifetime) {
      await endRadioPlayback(stored.id);
      await remember(target, 'session', null);
    } else if (await resumeRadioPlayback(stored.id)) {
      const current = usePlayerStore.getState().player.currentSong;
      if (current && radioSongKey(current) !== radioSongKey(stored.current)) {
        stored.current = current;
        stored.played.push(current);
        stored.sequence++;
      }
      bind(stored);
      void calculate();
    } else {
      await endRadioPlayback(stored.id);
      await remember(target, 'session', null);
    }
  }
  readyScope = target;
}

function subscribe() {
  if (attached) return;
  attached = true;
  subscribeRadioPlayback(({ kind, song }) => {
    const active = session;
    if (!active || scope !== catalogScope()) return;
    if (kind === 'stop') {
      detach();
      void remember(scope, 'session', null).catch(report);
      return;
    }
    if (kind === 'current' || kind === 'played') {
      if (radioSongKey(active.current) !== radioSongKey(song)) {
        profiles?.cancelEnrichment();
        active.current = song;
        active.played.push(song);
        if (active.played.length > 512) active.played.splice(1, 1);
        active.sequence++;
        publish({ recommendations: [] });
        void persistSession().catch(report);
        void calculate();
      }
      if (kind === 'current') return;
    }
    void event(kind, song).catch(report);
    if (kind === 'skip' && !active.rejected.includes(radioSongKey(song))) {
      active.rejected.push(radioSongKey(song));
      void persistSession().catch(report);
    }
  });
  const identityChanged = () => {
    if (scope && scope !== catalogScope()) { sequence++; void ordered(initializeScope); }
  };
  useConfigStore.subscribe(identityChanged);
  useAuthStore.subscribe(identityChanged);
  useNetworkStore.subscribe((next, prev) => {
    const changed = isTelevision ? next.isConnected !== prev.isConnected : next.isOffline !== prev.isOffline;
    if (session && changed) void recalculate();
  });
  useDownloadStore.subscribe((next, prev) => {
    if (!isTelevision && session && (state().settings.downloadedOnly || useNetworkStore.getState().isOffline)
        && (next.downloadedSongs !== prev.downloadedSongs || next.downloadedPlaylists !== prev.downloadedPlaylists)) {
      // Invalidate membership including newly acquired downloads.
      library = undefined;
      void recalculate();
    }
  });
  const refreshCatalog = () => {
    library = undefined;
    void recalculate();
  };
  useLocalPlaylistStore.subscribe((next, prev) => {
    if (!session || useConfigStore.getState().appMode !== 'local' || next.playlists === prev.playlists) return;
    const stamp = (items: typeof next.playlists) => JSON.stringify(items.map(p => [p.id, p.name, p.updatedAt, p.songs.length]));
    if (stamp(next.playlists) !== stamp(prev.playlists)) refreshCatalog();
  });
  useLibraryStore.subscribe((next, prev) => {
    if (!session) return;
    if (useConfigStore.getState().appMode === 'local') {
      if (next.localSongs !== prev.localSongs) refreshCatalog();
    } else if (next.playlists !== prev.playlists) {
      const stamp = (items: typeof next.playlists) => JSON.stringify(items.map(p => [p.id, p.name, p.changed, p.songCount]));
      if (stamp(next.playlists) !== stamp(prev.playlists)) refreshCatalog();
    }
  });
}

function clockContext(settings: RadioSettings, now: number) {
  const time = new Date(now);
  return getRadioContext(settings, { hour: time.getHours(), minute: time.getMinutes(), manualMoment: state().manualMoment });
}

function scheduleClock() {
  clearTimeout(timer);
  const active = session;
  if (!active) return;
  const now = Date.now();
  const today = new Date(now);
  const boundaries = Object.values(state().settings.schedule).map(slot => {
    const boundary = new Date(today);
    boundary.setHours(0, slot.startMinute, 0, 0);
    if (boundary.getTime() <= now) boundary.setDate(boundary.getDate() + 1);
    return boundary.getTime();
  });
  timer = setTimeout(() => { if (session === active) void recalculate(); }, Math.max(20, Math.min(...boundaries) - now + 20));
}

function windowOrder(members: RadioMember[], active: RadioSession) {
  if (!members.length) return members;
  // Rotate between sessions and transitions. Scan further windows if compatible fresh music runs out.
  let offset = 0;
  for (const c of active.id) offset = (offset * 31 + c.charCodeAt(0)) >>> 0;
  offset = (offset + 31 * active.sequence + active.rejected.length) % members.length;
  return [...members.slice(offset), ...members.slice(0, offset)];
}

async function calculate(enrich = true) {
  const active = session;
  const provider = profiles;
  if (!active || !provider) return;
  const revision = ++sequence;
  const guard = () => {
    if (sequence !== revision || active !== session || catalogScope() !== scope) throw new Error('Selección cancelada.');
  };
  const expectedScope = scope;
  const index = library ??= new RadioCatalog(() => {
    if (active !== session || catalogScope() !== expectedScope) throw new Error('Cambió la biblioteca.');
  }, isTelevision);
  const settings = state().settings;
  const started = Date.now();
  const initialReads = provider.reads;
  let profileMs = 0;
  publish({ busy: true, message: '' });
  try {
    const seedStarted = Date.now();
    const seedTask = provider.get(active.current).then(track => { profileMs += Date.now() - seedStarted; return track; });
    const [seed, previous] = await Promise.all([seedTask, isTelevision ? [] : history(scope)]);
    guard();
    const references = new Map<string, Song>();
    for (let i = events.length - 1; i >= 0 && references.size < 8; i--) {
      const item = events[i];
      if (item.kind === 'like' || item.kind === 'repeat' || active.rejected.includes(radioSongKey(item.song))) {
        references.set(radioSongKey(item.song), item.song);
      }
    }
    const refStart = Date.now();
    const referenceTracks = await Promise.all([...references.values()].map(s => radioSongKey(s) === radioSongKey(seed.song) ? seed : provider.get(s)));
    guard();
    profileMs += Date.now() - refStart;
    const stats = useListeningStatsStore.getState();
    const config = useConfigStore.getState();
    const local = config.appMode === 'local';
    const user = useAuthStore.getState().user?.email.trim().toLowerCase() || 'guest';
    const signals = preferenceSignals(events, started, settings, stats.scope === user ? stats.years : {},
      local ? 'local' : config.getCloudFingerprint(), local ? [] : usePersonalLibraryStore.getState().selections.songs);
    let evaluated = 0;
    let rankingMs = 0;
    let execution: 'worker'|'cooperative'|undefined;
    let maxSliceMs = 0;
    const window = settings.personality === 'exploratory' || settings.similarity === 'open' ? 48
      : settings.personality === 'conservative' && settings.similarity === 'close' ? 20 : 32;
    let picks: RadioPick[] = [];
    let candidates: {track: typeof seed; playlistNames: string[]; playlistTargets: string[]; playlistIds: string[]}[] = [];
    const tagsByName = new Map<string, string[]>();
    const seen = new Set<string>([radioSongKey(active.current), ...active.rejected]);
    const played = new Set(active.played.map(radioSongKey));
    const context = clockContext(settings, started);
    const last = active.evaluation;
    const preferredId = last?.selection === 'manual' && last.from === radioSongKey(active.current)
      && last.context.id === context.id && last.context.moment === context.moment ? last.results[0]?.songId : undefined;
    let all = false;
    for (;;) {
      const orderedMembers = windowOrder(await index.load(settings, all), active);
      guard();
      if (preferredId) {
        const preferredIndex = orderedMembers.findIndex(item => radioSongKey(item.song) === preferredId);
        if (preferredIndex > 0) orderedMembers.unshift(...orderedMembers.splice(preferredIndex, 1));
      }
      // Prefer unplayed tracks across the entire scope before accepting small-library repeats.
      const members = [...orderedMembers.filter(m => !played.has(radioSongKey(m.song))), ...orderedMembers.filter(m => played.has(radioSongKey(m.song)))];
      for (let start = 0; start < members.length; start += window) {
        const group = members.slice(start, start + window).filter(m => !seen.has(radioSongKey(m.song)));
        if (!group.length) continue;
        const readStart = Date.now();
        const batch = await Promise.all(group.map(async member => {
          guard();
          seen.add(radioSongKey(member.song));
          if (!await index.playable(member.song, settings)) return null;
          guard();
          for (const name of member.playlistNames) {
            if (!tagsByName.has(name)) tagsByName.set(name, matchMood(name, settings.dictionary).recognized.flatMap(rule => rule.targets));
          }
          return { track: await provider.get(member.song), playlistNames: member.playlistNames, playlistIds: member.playlistIds,
            playlistTargets: [...new Set(member.playlistNames.flatMap(name => tagsByName.get(name) ?? []))] };
        }));
        guard();
        profileMs += Date.now() - readStart;
        const viable = batch.filter((v): v is NonNullable<typeof v> => v !== null);
        candidates = [...candidates.filter(c => picks.some(p => radioSongKey(p.song) === radioSongKey(c.track.song))), ...viable];
        const mark = Date.now();
        const originals = new Map(candidates.map(c => [radioSongKey(c.track.song), c.track.song]));
        const scoringTrack = (track: typeof seed) => ({ ...track, song: scoringSong(track.song) });
        const relevantSignals = Object.fromEntries([...originals.keys(), ...referenceTracks.map(t => radioSongKey(t.song)), radioSongKey(seed.song)]
          .filter(id => signals[id]).map(id => [id, signals[id]]));
        for (const song of [seed.song, ...originals.values()]) {
          if (!song.starred) continue;
          const id = radioSongKey(song);
          const old = relevantSignals[id] ?? { count: 0, lastAt: 0, likes: 0, repeats: 0, skips: 0, appearances: 0 };
          relevantSignals[id] = { ...old, likes: Math.max(1, old.likes) };
        }
        const result = await recommendAsync({ seed: scoringTrack(seed), candidates: candidates.map(c => ({ ...c, track: scoringTrack(c.track) })),
          referenceTracks: referenceTracks.map(scoringTrack), context, settings, now: started, sessionId: active.id, preferredId,
          played: active.played.map(scoringSong), rejected: active.rejected, fingerprints: active.fingerprints,
          history: previous, signals: relevantSignals }, guard);
        guard();
        execution = result.execution;
        maxSliceMs = Math.max(maxSliceMs, result.maxSliceMs ?? 0);
        evaluated += result.evaluated;
        rankingMs += Date.now() - mark;
        picks = result.recommendations.map(pick => ({ ...pick, song: originals.get(pick.song.id)! }));
        if (picks.length >= 3 && !picks.some(p => p.repeated)) break;
      }
      if (index.exhaustive || (picks.length >= 3 && !picks.some(p => p.repeated))) break;
      all = true;
    }
    guard();
    const primary = picks[0];
    const uri = primary ? await index.playbackUri(primary.song, settings) : undefined;
    guard();
    // Preserve known content identities across transitions and restarts, even if an alias
    // appears later under unrelated metadata. Do not grow a second library index here.
    const retained = new Set([...played, ...active.rejected, ...picks.map(pick => radioSongKey(pick.song))]);
    const fingerprints = new Map(Object.entries(active.fingerprints ?? {}).filter(([id]) => retained.has(id)));
    for (const track of [seed, ...candidates.map(c => c.track)]) {
      const id = radioSongKey(track.song);
      if (retained.has(id) && track.fingerprint) fingerprints.set(id, track.fingerprint);
    }
    active.fingerprints = Object.fromEntries(fingerprints);
    await setRadioNext(active.id, primary?.song ?? null, uri);
    guard();
    active.evaluation = { at: started, from: radioSongKey(active.current),
      selection: primary && radioSongKey(primary.song) === preferredId ? 'manual' : 'ranking', settings, context,
      results: picks.map(({ song, ...evidence }) => ({ songId: radioSongKey(song), ...evidence })) };
    if (primary) {
      const last = active.decisions.at(-1);
      if (last?.from !== radioSongKey(active.current) || last.to !== radioSongKey(primary.song)) {
        active.decisions.push({ at: started, from: radioSongKey(active.current), to: radioSongKey(primary.song), score: primary.score, reasons: primary.explanation });
        active.decisions = active.decisions.slice(-48);
        await event('offered', primary.song);
      }
    }
    await persistSession();
    guard();
    publish({ recommendations: picks, busy: false,
      message: !primary ? 'Se agotaron las canciones compatibles de este alcance.' : primary.repeated
        ? 'Se agotaron las opciones nuevas compatibles. La próxima canción ya sonó en esta sesión.' : '',
      metrics: { execution, maxSliceMs, evaluated, rankingMs, totalMs: Date.now() - started, reads: provider.reads - initialReads,
        profileMs, pending: provider.pending } });
    scheduleClock();
    const next = candidates.find(c => primary && radioSongKey(c.track.song) === radioSongKey(primary.song));
    // Strict settings can leave an entire library of pending profiles ineligible.
    // Prepare a bounded in-scope candidate as well as the seed to make forward progress.
    const toPrepare = next?.track ?? candidates.find(c => c.track.analysis.state !== 'complete')?.track;
    if (!isTelevision && enrich && toPrepare) {
      // Re-evaluate once as missing data arrives. Playback has already received its next track.
      void provider.enrich([seed, toPrepare], settings.downloadedOnly || useNetworkStore.getState().isOffline, guard)
        .then(changed => { if (changed && sequence === revision) void calculate(false); }).catch(() => {});
    }
  } catch (error) {
    if (sequence === revision) { publish({ busy: false }); report(error); }
  }
}

async function recalculate(preserveChoice = false) {
  const active = session;
  if (!active) return;
  const revision = ++sequence;
  if (active.evaluation && !preserveChoice) active.evaluation.selection = 'ranking';
  profiles?.cancelEnrichment();
  publish({ busy: true, recommendations: [] });
  try { await setRadioNext(active.id, null); if (session === active && sequence === revision) await calculate(); }
  catch (error) { if (session === active) { publish({ busy: false }); report(error); } }
}

async function stop() {
  if (!session) return;
  const active = session;
  sequence++;
  await endRadioPlayback(active.id);
  detach();
  await remember(scope, 'session', null);
}

export const useRadio = create<RadioState>(() => ({
  settings: defaultRadioSettings, active: false, busy: false, message: '', recommendations: [], playlists: [],
  manualMoment: null, recentEvents: [], likedSongIds: [], metrics: null,
  initialize: () => ordered(async () => { subscribe(); await initializeScope(); }),
  loadPlaylists: async () => {
    const expected = catalogScope();
    try {
      const catalog = new MashupCatalog(() => { if (catalogScope() !== expected) throw new Error('Cambió la biblioteca.'); }, isTelevision);
      const playlists = await catalog.playlists();
      if (catalogScope() === expected) publish({ playlists });
    } catch (error) { if (catalogScope() === expected) report(error); }
  },
  configure: async patch => {
    const settings = streamingSettings(normalizeRadioSettings({ ...state().settings, ...patch }));
    publish({ settings });
    try { await Promise.all([remember(scope, 'settings', settings), recalculate()]); } catch (error) { report(error); }
  },
  setMoment: async value => {
    publish({ manualMoment: value });
    if (session) { session.manualMoment = value; await Promise.all([persistSession().catch(report), recalculate()]); }
  },
  start: () => ordered(async () => {
    subscribe();
    await initializeScope();
    if (session) return;
    if (isTelevision && (!useNetworkStore.getState().isConnected || useConfigStore.getState().appMode !== 'cloud')) {
      throw new Error('Radio necesita conexión al servidor.');
    }
    const seed = usePlayerStore.getState().player.currentSong;
    if (!seed) throw new Error('Reproduce una canción para iniciar Radio.');
    if (state().settings.scope === 'playlists' && !state().settings.playlistIds.length) throw new Error('Elige al menos una playlist.');
    const now = Date.now();
    const active: RadioSession = { id: randomUUID(), seed, current: seed, started: now, updated: now, sequence: 0,
      played: [seed], rejected: [], manualMoment: state().manualMoment, decisions: [] };
    const expectedScope = scope;
    await remember(scope, 'session', active);
    try { await beginRadioPlayback(active.id); }
    catch (error) { await remember(scope, 'session', null); throw error; }
    if (catalogScope() !== expectedScope) {
      await abandonRadioPlayback(active.id);
      await remember(expectedScope, 'session', null);
      return;
    }
    const captured = usePlayerStore.getState().player.currentSong;
    if (captured && radioSongKey(captured) !== radioSongKey(seed)) {
      active.seed = captured;
      active.current = captured;
      active.played = [captured];
      await remember(scope, 'session', active);
    }
    bind(active);
    void calculate();
  }),
  stop: () => ordered(stop),
  choose: async id => {
    const active = session;
    const pick = state().recommendations.find(p => radioSongKey(p.song) === id || p.song.id === id);
    if (!pick || !active || !library) return;
    const revision = ++sequence;
    try {
      if (!await library.playable(pick.song, state().settings)) { await recalculate(); return; }
      if (revision !== sequence) return;
      const uri = await library.playbackUri(pick.song, state().settings);
      if (revision !== sequence) return;
      await setRadioNext(active.id, pick.song, uri);
      if (revision !== sequence) return;
      publish({ busy: false, recommendations: [pick, ...state().recommendations.filter(p => p !== pick)] });
      active.decisions.push({ at: Date.now(), from: radioSongKey(active.current), to: radioSongKey(pick.song), score: pick.score, reasons: pick.explanation });
      active.decisions = active.decisions.slice(-48);
      if (active.evaluation) {
        const selected = radioSongKey(pick.song);
        active.evaluation = { ...active.evaluation, at: Date.now(), selection: 'manual',
          results: [...active.evaluation.results].sort((a, b) => Number(b.songId === selected) - Number(a.songId === selected)) };
      }
      await Promise.all([event('offered', pick.song), persistSession()]);
    } catch (error) { if (revision === sequence) report(error); }
  },
  reject: async () => {
    const active = session;
    const pick = state().recommendations[0];
    if (!active || !pick) return;
    active.rejected.push(radioSongKey(pick.song));
    await Promise.all([event('rejected', pick.song).catch(report), persistSession().catch(report), recalculate()]);
  },
  like: async (value = true) => {
    if (!session) return;
    const song = usePlayerStore.getState().player.currentSong;
    if (!song) return;
    if (value) await event('like', song).catch(report);
    else {
      const id = radioSongKey(song);
      events = events.filter(e => e.kind !== 'like' || radioSongKey(e.song) !== id);
      publish(eventView());
      await remember(scope, 'history', events).catch(report);
    }
    await recalculate(true);
  },
  clearHistory: () => ordered(async () => {
    await stop();
    events = [];
    await remember(scope, 'history', null);
    publish({ recentEvents: [], likedSongIds: [], message: 'Historial de Radio borrado en este dispositivo.' });
  }),
  retry: recalculate,
}));
