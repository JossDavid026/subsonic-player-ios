import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import md5 from 'md5';
import TrackPlayer, { Event } from 'react-native-track-player';
import type { Song } from '../../types';
import { offlineStems, playlistStemSong } from '../automix/stemsNative';
import { MashupCatalog, catalogScope, observeMashupScope } from './catalog';
import { chooseLanguageEvidence, defaultLanguageStatus, linesForRecording, lrcForTrack, matchesDuration,
  type LrcEvidence, type MashupLanguageStatus, type WhisperModelAction, type WhisperMode } from './languageSources';
import { detectVocalEvents, LINGUISTIC_DETECTOR_VERSION } from './linguistics';
import { bridge, type MusicNotes } from './native';
import { arrangementContentSignature, discoverMashupAsync, evaluateMashup, planMashupAsync, toMashupTrack, validateMashup } from './planner';
import { type Progress, prepareStems } from './preparation';
import { history, record, type MashupHistory } from './history';
import type { MashupArrangement, MashupCandidate, MashupIssue, MashupLinguisticEvidence, MashupMode, MashupPlanningQuality, MashupTrack } from './types';

export const mashupAvailable = Boolean(bridge);
if (bridge?.activateLanguage && typeof observeMashupScope === 'function') {
  let active: string | undefined;
  observeMashupScope(scope => {
    if (scope === active) return;
    active = scope;
    void bridge?.activateLanguage?.(scope).catch(() => { if (active === scope) active = undefined; });
  });
}
export interface DiscoveryOptions {
  playlistIds?: string[]; wholeLibrary?: boolean; count?: number; maxLayers?: number;
  variety?: boolean; avoidRecent?: boolean; avoidCombinations?: boolean;
}
export interface MashupDraft {
  id: string; songs: Song[]; baseId: string; mode: MashupMode; origin: 'selection' | 'surprise';
  tracks: MashupTrack[]; candidates: readonly MashupCandidate[]; sources: Record<string, string[]>;
  warnings: string[]; position: number; options?: DiscoveryOptions; excluded: string[]; quality?: MashupPlanningQuality;
}
export interface SavedMashup {
  id: string; name: string; createdAt: number; durationSeconds: number; mode: MashupMode;
}
interface Artifact { uri: string; key: string; saved: boolean; engineVersion: number;
  metrics: {peak: number; frames: number; sampleRate: number; rms?: number; truePeak?: number; attenuationDb?: number} }
const renderEngineVersion = 2;
type AudioInput = { track: MashupTrack; uri: string };

export function shownMashupProposals(draft: MashupDraft) {
  const signatures = draft.candidates.flatMap(candidate => draft.origin === 'surprise'
    ? candidate.combinationSignature ? [candidate.combinationSignature] : []
    : [arrangementContentSignature(candidate.arrangement)]);
  return [...new Set([...(draft.excluded ?? []), ...signatures])];
}

const musicalError = (issues: readonly MashupIssue[]) => {
  const names: Partial<Record<MashupIssue['code'], string>> = {
    'missing-stem': 'Faltan stems para separar las capas.',
    'alternatives-exhausted': 'No quedan propuestas nuevas en esta búsqueda. Puedes conservar la actual o cambiar las canciones.',
    'selection': 'Selecciona una base y al menos otra canción.',
    'tempo-conflict': 'Los tempos exceden el margen de sincronización.',
    'invalid-timing': 'Un fragmento rebasa la duración disponible.',
    'vocal-conflict': 'Coinciden dos voces con exclusión vocal activada.',
    'layer-capacity': 'La propuesta excede el número de capas permitido.',
  };
  return issues.map(item => names[item.code]).find(Boolean) || 'No hay un arreglo viable con estos fragmentos y fuentes.';
};

export class MashupAlternativesExhaustedError extends Error {
  constructor(issues: readonly MashupIssue[]) { super(musicalError(issues)); }
}

function searchError(issues: readonly MashupIssue[]) {
  return issues.some(item => item.code === 'alternatives-exhausted')
    ? new MashupAlternativesExhaustedError(issues) : new Error(musicalError(issues));
}
function requireBridge() {
  if (!bridge) throw new Error('Mashup requiere el módulo móvil Android.');
  return bridge;
}
function unique(songs: Song[]) { return [...new Map(songs.map(song => [song.id, song])).values()]; }

export class MashupSession {
  private readonly scope = catalogScope();
  private readonly id = randomUUID();
  private readonly native = requireBridge();
  private connection?: Promise<void>;
  private epoch = 0;
  private closed = false;
  private batch?: string;
  private artifacts = new Map<string, Artifact>();
  private rendering = new Map<string, Promise<Artifact>>();
  private eventSnapshots = new Map<string, string>();
  private readonly catalog = new MashupCatalog(() => this.guard());
  private playback?: { remove(): void };

  private connect() {
    this.guard();
    if (!this.connection) {
      this.connection = this.native.begin(this.scope, this.id);
      this.playback = TrackPlayer.addEventListener(Event.PlaybackPlayWhenReadyChanged, event => {
        if (event.playWhenReady) void this.stop().catch(() => {});
      });
    }
    return this.connection;
  }

  private guard(epoch = this.epoch) {
    if (this.closed || epoch !== this.epoch || this.scope !== catalogScope()) throw new Error('La operación se canceló o cambió la biblioteca.');
  }
  cancel() {
    this.epoch++;
    if (this.connection) this.native.cancel(this.id);
    if (this.batch) void offlineStems?.controlPlaylistStems(this.batch, 'cancelled').catch(() => {});
    this.batch = undefined;
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    this.playback?.remove();
    if (this.connection) this.native.release(this.scope, this.id);
  }
  playlists() { this.guard(); return this.catalog.playlists(); }
  songs(playlistId?: string, query?: string) { this.guard(); return this.catalog.songs(playlistId, query); }

  async languageStatus(): Promise<MashupLanguageStatus> {
    this.guard();
    if (!this.native.languageStatus) return defaultLanguageStatus;
    await this.native.activateLanguage?.(this.scope);
    this.guard();
    const status = JSON.parse(await this.native.languageStatus(this.scope));
    this.guard();
    return status;
  }

  async configureLanguage(field: 'quality' | 'mode', value: MashupPlanningQuality | WhisperMode) {
    await this.languageStatus();
    await this.native.configureLanguage?.(this.scope, field, value);
    return this.languageStatus();
  }
  async modelAction(action: WhisperModelAction) {
    this.guard();
    await this.native.whisperModel?.(this.scope, action);
    return this.languageStatus();
  }
  async prepareWords(track: MashupTrack) {
    const epoch = this.epoch;
    this.guard(epoch);
    const uri = await this.catalog.audio(track.song);
    this.guard(epoch);
    await this.native.queueWhisper?.(this.scope, uri, track.fingerprint, track.song.title, false);
    return this.languageStatus();
  }
  async cancelWords(track: MashupTrack) {
    this.guard();
    await this.native.cancelWhisper?.(this.scope, track.fingerprint);
    return this.languageStatus();
  }
  private async storeLrc(input: AudioInput, record: Omit<LrcEvidence, 'revision'>, epoch: number) {
    const body = JSON.stringify(record);
    const revision = await digestStringAsync(CryptoDigestAlgorithm.SHA256, body);
    this.guard(epoch);
    const encoded = JSON.stringify({ ...record, revision });
    const written = await this.native.storeMashupLrc?.(this.scope, input.uri, input.track.fingerprint, encoded);
    this.guard(epoch);
    return written ? JSON.parse(written) as LrcEvidence : { ...record, revision };
  }

  async attachLrc(draft: MashupDraft, track: MashupTrack, lrcUri: string) {
    const epoch = this.epoch;
    const uri = await this.catalog.audio(track.song);
    this.guard(epoch);
    const raw = await this.native.readMashupLrc?.(lrcUri, false);
    this.guard(epoch);
    const record = raw && lrcForTrack(linesForRecording(raw, track), track, 'selected');
    if (!record) throw new Error('El archivo necesita al menos dos líneas sincronizadas dentro de la duración de la canción.');
    const linguistics = await this.storeLrc({ track, uri }, record, epoch);
    const updated = this.withLanguage({ track, uri }, linguistics, draft.quality ?? 'rapid');
    const tracks = draft.tracks.map(item => item.song.id === track.song.id ? updated : item);
    return this.updateEvidence(draft, tracks);
  }

  private async evidence(input: AudioInput, status: MashupLanguageStatus, automatic: boolean, epoch: number) {
    const { track, uri } = input;
    if (!this.native.languageEvidence) return track;
    let whisper: MashupLinguisticEvidence | undefined;
    let lrc: LrcEvidence | undefined;
    try {
      ({ whisper, lrc } = JSON.parse(await this.native.languageEvidence(this.scope, uri, track.fingerprint, status.supported)));
      this.guard(epoch);
      if (lrc?.provenance === 'selected') return this.withLanguage(input, lrc, status.quality);
      if (track.song.id.startsWith('local-')) {
        const raw = await this.native.readMashupLrc?.(uri, true);
        this.guard(epoch);
        const record = raw && lrcForTrack(linesForRecording(raw, track), track, 'sidecar');
        if (record) {
          const previous = lrc;
          if (previous?.provenance !== 'sidecar' ||
            JSON.stringify(previous.observations) !== JSON.stringify(record.observations)) lrc = await this.storeLrc(input, record, epoch);
        } else if (lrc?.provenance === 'sidecar' && uri.startsWith('file:')) lrc = undefined;
      }
      if (!lrc && track.song.duration && matchesDuration(track.song.duration, track.durationSeconds)) {
        const lines = await this.catalog.synchronizedServerLyrics(track.song);
        this.guard(epoch);
        const record = lines && lrcForTrack(lines, track, 'subsonic');
        if (record) lrc = await this.storeLrc(input, record, epoch);
      }
    } catch {
      this.guard(epoch);
    }
    if (automatic && status.mode === 'automatic' && status.model?.state === 'installed' && !lrc && whisper?.state !== 'ready') {
      this.guard(epoch);
      await this.native.queueWhisper?.(this.scope, uri, track.fingerprint, track.song.title, true).catch(() => {});
    }
    this.guard(epoch);
    return this.withLanguage(input, chooseLanguageEvidence(whisper, lrc), status.quality);
  }

  private withLanguage(input: AudioInput, linguistics: MashupLinguisticEvidence | undefined, quality: MashupPlanningQuality): MashupTrack {
    const track = { ...input.track, linguistics };
    const digest = linguistics?.evidenceDigest ?? linguistics?.revision;
    if (digest && linguistics && this.native.storeLanguageEvents) {
      const eventVersion = LINGUISTIC_DETECTOR_VERSION;
      const events = detectVocalEvents(track, quality);
      const musicDigest = md5(JSON.stringify([track.durationSeconds, track.analysis]));
      const encoded = JSON.stringify({ evidenceDigest: digest, musicDigest, eventVersion, quality, events });
      const key = `${track.fingerprint}/${linguistics.source}/${quality}`;
      if (this.eventSnapshots.get(key) !== encoded) {
        this.eventSnapshots.set(key, encoded);
        void this.native.storeLanguageEvents(this.scope, input.uri, track.fingerprint, linguistics.source, encoded)
          .then(response => { if (!response && this.eventSnapshots.get(key) === encoded) this.eventSnapshots.delete(key); })
          .catch(() => { if (this.eventSnapshots.get(key) === encoded) this.eventSnapshots.delete(key); });
      }
    }
    return track;
  }

  private updateEvidence(draft: MashupDraft, tracks: MashupTrack[]) {
    return { ...draft, tracks, candidates: draft.candidates.map(candidate => ({
      ...candidate, evaluation: evaluateMashup(candidate.arrangement, tracks, draft.options?.maxLayers),
    })) };
  }
  async refreshEvidence(draft: MashupDraft, replan = false, candidateIndex = 0): Promise<MashupDraft> {
    const epoch = this.epoch;
    const status = await this.languageStatus().catch(() => defaultLanguageStatus);
    const tracks = await Promise.all(draft.tracks.map(async track => {
      try {
        // A saved render can be opened with the library disconnected. Its evidence remains a snapshot.
        const uri = this.catalog.localAudio(track.song);
        if (uri) return await this.evidence({ track, uri }, status, false, epoch);
      } catch { this.guard(epoch); }
      return status.mode === 'off' && track.linguistics?.source === 'whisper' ? { ...track, linguistics: undefined } : track;
    }));
    this.guard(epoch);
    const next = this.updateEvidence(draft, tracks);
    if (!replan) return next;
    const quality = status.quality;
    const reference = draft.candidates[candidateIndex] ?? draft.candidates[0];
    const baseId = reference?.arrangement.baseId ?? draft.baseId;
    const result = await planMashupAsync({ mode: draft.mode, baseId, tracks, quality,
      maximumLayers: draft.options?.maxLayers, basePositionSeconds: draft.position,
      vocalStrategy: reference?.arrangement.vocalStrategy }, () => this.guard(epoch));
    if (!result.candidates.length) throw new Error(musicalError(result.issues));
    const candidates = draft.origin === 'surprise' ? result.candidates.map(item => ({
      ...item, combinationSignature: reference.combinationSignature, sourceIds: reference.sourceIds,
      arrangement: { ...item.arrangement, selectionOrigin: 'discovery' as const },
    })) : result.candidates;
    return { ...next, id: randomUUID(), baseId, quality, candidates, excluded: shownMashupProposals(draft) };
  }

  private async readTrack(song: Song, epoch: number) {
    const uri = await this.catalog.audio(song);
    this.guard(epoch);
    const notes: MusicNotes = JSON.parse(await this.native.inspect(this.id, uri, song.id));
    this.guard(epoch);
    return { track: toMashupTrack(song, notes.profile, notes.hasStems), uri };
  }
  private async separate(inputs: AudioInput[], stage: Progress, epoch: number, warnings: string[]) {
    const missing = inputs.filter(({ track }) => !track.hasStems);
    if (missing.length) {
      this.guard(epoch);
      const failures = await prepareStems('mashup-' + this.scope, missing.map(({ track, uri }) => ({ song: track.song, uri })),
        () => this.guard(epoch), stage, id => { this.batch = id; });
      warnings.push(...(failures ?? []));
      for (const entry of missing) {
        this.guard(epoch);
        const notes: MusicNotes = JSON.parse(await this.native.inspect(this.id, entry.uri, entry.track.song.id));
        if (notes.profile.audio_fingerprint !== entry.track.fingerprint) throw new Error('El archivo cambió durante la preparación.');
        if (!notes.hasStems) warnings.push(entry.track.song.title + ' · sólo está disponible un fragmento de la mezcla original.');
        entry.track = { ...entry.track, hasStems: notes.hasStems };
      }
    }
    this.guard(epoch);
    if (inputs.every(entry => !entry.track.hasStems)) throw new Error(warnings[0] || 'No hay stems disponibles para esta composición.');
    return inputs.map(input => input.track);
  }

  async create(songs: Song[], baseId: string, mode: MashupMode, position: number, stage: Progress): Promise<MashupDraft> {
    const epoch = this.epoch;
    await this.connect();
    this.guard(epoch);
    const selected = unique(songs);
    if (selected.length < 2 || !selected.some(song => song.id === baseId)) throw new Error('Selecciona la base y otra canción.');
    const inputs = [];
    for (const song of selected) {
      stage('Consultando análisis musicales · ' + song.title + ' (' + (inputs.length + 1) + '/' + selected.length + ')');
      inputs.push(await this.readTrack(song, epoch));
    }
    const warnings: string[] = [];
    await this.separate(inputs, stage, epoch, warnings);
    const status = await this.languageStatus().catch(() => defaultLanguageStatus);
    const tracks = await Promise.all(inputs.map(input => this.evidence(input, status, true, epoch)));
    stage('Construyendo composición');
    const result = await planMashupAsync({ mode, tracks, baseId, basePositionSeconds: position, quality: status.quality }, () => this.guard(epoch));
    if (!result.candidates.length) throw new Error(musicalError(result.issues));
    return { id: randomUUID(), songs: selected, baseId, mode, origin: 'selection', tracks, candidates: result.candidates,
      sources: {}, warnings, excluded: [], position, quality: status.quality };
  }

  async surprise(options: DiscoveryOptions, stage: Progress, previous?: MashupCandidate, excluded: string[] = []): Promise<MashupDraft> {
    const epoch = this.epoch;
    const guard = () => this.guard(epoch);
    await this.connect();
    guard();
    stage('Explorando biblioteca');
    const sources = options.wholeLibrary ? [{ id: '@library', name: 'Biblioteca' }] : await this.playlists();
    const allowed = options.playlistIds && !options.wholeLibrary ? sources.filter(list => options.playlistIds!.includes(list.id)) : sources;
    const members = new Map<string, { song: Song; ids: string[]; names: string[] }>();
    const warnings: string[] = [];
    for (const list of allowed) {
      guard();
      try {
        const songs = await this.catalog.songs(options.wholeLibrary ? undefined : list.id, '', !!options.wholeLibrary, guard);
        for (const song of unique(songs)) {
          const item = members.get(song.id) ?? { song, ids: [], names: [] };
          item.ids.push(list.id); item.names.push(list.name); members.set(song.id, item);
        }
      } catch (error) { guard(); warnings.push('Playlist inaccesible · ' + list.name); }
    }
    if (members.size < 2) throw new Error([...warnings, 'Se necesitan dos canciones distintas en las fuentes elegidas.'].join('\n'));
    const past = await history(this.scope);
    guard();
    // Rotate a finite audition window to bound fresh downloads/inference on a phone. All allowed members participate over retries.
    const all = [...members.values()];
    const budget = Math.max(12, (options.count ?? 3) * 4);
    const offset = all.length > budget ? (past.length * 7 + Math.floor(Math.random() * all.length)) % all.length : 0;
    const sample = all.slice(offset).concat(all.slice(0, offset)).slice(0, budget);
    if (all.length > sample.length) warnings.push('Se evaluaron hasta ' + sample.length + ' de ' + all.length + ' canciones de las fuentes elegidas.');
    const inputs = [];
    for (const [index, member] of sample.entries()) {
      guard();
      stage('Consultando análisis musicales · ' + (index + 1) + '/' + sample.length + ' · ' + member.song.title);
      try { inputs.push({ ...await this.readTrack(member.song, epoch), sourceIds: member.ids }); }
      catch (error) { guard(); warnings.push(member.song.title + ' · ' + (error instanceof Error ? error.message : 'Audio inaccesible')); }
    }
    if (inputs.length < 2) throw new Error(['No hay dos fuentes con audio disponible.', ...warnings.slice(-3)].join('\n'));
    stage('Buscando compatibilidades');
    if (!this.native.stemSupport && inputs.every(input => !input.track.hasStems)) throw new Error('Este dispositivo no puede separar los stems de la selección.');
    // Discover with attainable roles; materialize only the winning sources and verify their actual stems.
    const result = await discoverMashupAsync({ tracks: inputs.map(input => ({ track: { ...input.track, hasStems: input.track.hasStems || this.native.stemSupport }, sourceIds: input.sourceIds })),
      sourceIds: allowed.map(list => list.id), previous, history: past, excludeCombinations: excluded,
      requestedTrackCount: options.count, maximumLayers: options.maxLayers,
      avoidRecent: options.avoidRecent ?? true, avoidCombinations: options.avoidCombinations ?? true, priority: options.variety === false ? 'compatibility' : 'variety' }, guard);
    const best = result.candidates[0];
    if (!best) throw searchError(result.issues);
    const selected = new Set(best.arrangement.clips.map(clip => clip.trackId));
    const chosen = inputs.filter(input => selected.has(input.track.song.id));
    await this.separate(chosen, stage, epoch, warnings);
    const status = await this.languageStatus().catch(() => defaultLanguageStatus);
    const tracks = await Promise.all(chosen.map(input => this.evidence(input, status, true, epoch)));
    stage('Construyendo composición');
    let candidates = result.candidates.filter(candidate => {
      const ids = new Set(candidate.arrangement.clips.map(clip => clip.trackId));
      return ids.size === selected.size && [...ids].every(id => selected.has(id));
    });
    if (tracks.some(track => !track.hasStems)) {
      const revised = await planMashupAsync({ mode: best.arrangement.mode, tracks, baseId: best.arrangement.baseId, maximumLayers: options.maxLayers }, guard);
      if (!revised.candidates.length) throw new Error(musicalError(revised.issues));
      candidates = revised.candidates.map(item => ({ ...item, combinationSignature: best.combinationSignature,
        sourceIds: best.sourceIds, arrangement: { ...item.arrangement, selectionOrigin: 'discovery' } }));
    }
    if (status.quality === 'detailed' || tracks.some(track => track.linguistics)) {
      const groups = new Map(candidates.map(candidate => [candidate.arrangement.baseId, candidate]));
      const replanned = new Map(await Promise.all([...groups.values()].map(async candidate => {
        const revised = await planMashupAsync({ mode: candidate.arrangement.mode, tracks, baseId: candidate.arrangement.baseId,
          maximumLayers: options.maxLayers, quality: status.quality }, guard);
        return [candidate.arrangement.baseId, revised.candidates.map(item => ({ ...item,
          combinationSignature: candidate.combinationSignature, sourceIds: candidate.sourceIds,
          arrangement: { ...item.arrangement, selectionOrigin: 'discovery' as const },
        }))] as const;
      })));
      const signatures = new Set<string>();
      candidates = candidates.map((candidate, index) => {
        const baseId = candidate.arrangement.baseId;
        const remainingOriginals = new Set(candidates.slice(index + 1).map(item => item.signature));
        const alternative = replanned.get(baseId)?.find(item => !signatures.has(item.signature) && !remainingOriginals.has(item.signature));
        const result = alternative ?? candidate;
        signatures.add(result.signature);
        return result;
      });
    }
    const draft: MashupDraft = { id: randomUUID(), baseId: best.arrangement.baseId, mode: best.arrangement.mode,
      origin: 'surprise', songs: tracks.map(track => track.song), tracks, candidates, warnings, options, excluded, position: 0, quality: status.quality,
      sources: Object.fromEntries([...selected].map(id => [id, members.get(id)!.names])) };
    await this.outcome(draft, 'generated');
    guard();
    return draft;
  }

  async retry(draft: MashupDraft, stage: Progress, candidateIndex = 0): Promise<MashupDraft> {
    const epoch = this.epoch;
    this.guard(epoch);
    const excluded = shownMashupProposals(draft);
    if (draft.origin === 'surprise') {
      const next = await this.surprise(draft.options ?? {}, stage, draft.candidates[candidateIndex], excluded);
      this.guard(epoch);
      await this.outcome(draft, 'discarded', candidateIndex);
      this.guard(epoch);
      return next;
    }
    stage('Evaluando alternativas con las notas musicales');
    let previous = draft.candidates[candidateIndex] ?? draft.candidates[0];
    if (previous) {
      const metrics = this.artifacts.get(this.signature(draft, previous.arrangement))?.metrics;
      // An attenuated render is measured evidence that this particular balance exceeded the output margin.
      if (metrics?.attenuationDb !== undefined && metrics.attenuationDb < -0.5) {
        const issues: MashupIssue[] = previous.arrangement.clips.filter(clip => previous.arrangement.clips.some(other =>
          other.id !== clip.id && other.timelineStartSeconds < clip.timelineStartSeconds + clip.durationSeconds &&
          clip.timelineStartSeconds < other.timelineStartSeconds + other.durationSeconds))
          .map(clip => ({ code: 'headroom', severity: 'warning', clipId: clip.id, trackId: clip.trackId }));
        previous = { ...previous, evaluation: { ...previous.evaluation, issues: [...previous.evaluation.issues, ...issues] } };
      }
    }
    const refreshed = await this.refreshEvidence(draft);
    const result = await planMashupAsync({ mode: draft.mode, baseId: draft.baseId, tracks: refreshed.tracks, basePositionSeconds: draft.position,
      quality: draft.quality,
      previous, excludeSignatures: excluded, vocalStrategy: previous?.arrangement.vocalStrategy }, () => this.guard(epoch));
    if (!result.candidates.length) throw searchError(result.issues);
    return { ...refreshed, id: randomUUID(), candidates: result.candidates, excluded };
  }

  private signature(draft: MashupDraft, arrangement: MashupArrangement) {
    return JSON.stringify([draft.id, arrangement, draft.tracks.map(track => [track.song.id, track.fingerprint])]);
  }
  private async artifact(draft: MashupDraft, index: number, stage: Progress): Promise<Artifact> {
    const epoch = this.epoch;
    this.guard(epoch);
    const arrangement = draft.candidates[index]?.arrangement;
    if (!arrangement) throw new Error('Propuesta desconocida.');
    const key = this.signature(draft, arrangement);
    const known = this.artifacts.get(key);
    if (known) {
      if (await this.native.available(this.scope, this.id, known.key, known.saved)) {
        this.guard(epoch);
        return known;
      }
      this.guard(epoch);
      this.artifacts.delete(key);
    }
    const pending = this.rendering.get(key);
    if (pending) return pending;
    const operation = (async () => {
      await this.connect();
      this.guard(epoch);
      const issues = validateMashup(arrangement, draft.tracks, draft.options?.maxLayers).filter(issue => issue.severity === 'error');
      if (issues.length) throw new Error(musicalError(issues));
      if (arrangement.clips.every(clip => clip.stem === 'mix')) throw new Error('Selecciona al menos un stem separado para crear el mashup.');
      stage('Preparando previsualización');
      const sources = [];
      for (const track of draft.tracks) {
        sources.push({ id: track.song.id, fingerprint: track.fingerprint, uri: await this.catalog.audio(track.song) });
        this.guard(epoch);
      }
      const renderId = randomUUID();
      const encoded = JSON.stringify({ ...arrangement, sources });
      let rendered: string;
      try {
        rendered = await this.native.render(this.scope, this.id, renderId, encoded);
      } catch (error) {
        this.guard(epoch);
        // Android may evict prepared stems between editing and rendering. Recover from the shared queue once.
        if (!(error instanceof Error) || !/Faltan stems preparados|La fuente cambió/.test(error.message)) throw error;
        const parts = [];
        for (const source of sources) {
          const track = draft.tracks.find(item => item.song.id === source.id)!;
          const notes: MusicNotes = JSON.parse(await this.native.inspect(this.id, source.uri, source.id));
          this.guard(epoch);
          if (notes.profile.audio_fingerprint !== track.fingerprint) throw new Error('Cambió el audio de ' + track.song.title + '. Crea un arreglo con la nueva versión.');
          if (arrangement.clips.some(clip => clip.trackId === source.id && clip.stem !== 'mix')) {
            parts.push({ track: { ...track, hasStems: notes.hasStems }, uri: source.uri });
          }
        }
        if (parts.length) await this.separate(parts, stage, epoch, []);
        stage('Preparando previsualización');
        rendered = await this.native.render(this.scope, this.id, renderId, encoded);
      }
      const { uri, ...metrics } = JSON.parse(rendered);
      this.guard(epoch);
      const artifact: Artifact = { uri, key: renderId, saved: false, engineVersion: renderEngineVersion, metrics };
      this.artifacts.set(key, artifact);
      return artifact;
    })();
    this.rendering.set(key, operation);
    try { return await operation; } finally { this.rendering.delete(key); }
  }
  async render(draft: MashupDraft, index: number, stage: Progress) { return (await this.artifact(draft, index, stage)).uri; }

  private async listen(uri: string, restart: boolean) {
    this.guard();
    const artifact = [...this.artifacts.values()].find(item => item.uri === uri);
    if (!artifact) throw new Error('Vuelve a preparar la previsualización.');
    if (await TrackPlayer.getPlayWhenReady().catch(() => false)) throw new Error('Pausa el reproductor antes de escuchar el mashup.');
    this.guard();
    await this.native.listen(this.scope, this.id, artifact.key, artifact.saved, restart);
  }
  play(uri: string) { return this.listen(uri, false); }
  restart(uri: string) { return this.listen(uri, true); }
  async pause() { await this.native.control(this.id, 'pause'); }
  async stop() { await this.native.control(this.id, 'stop'); }
  previewState() { return this.native.control(this.id, 'state'); }

  private outcome(draft: MashupDraft, outcome: MashupHistory['outcome'], index = 0) {
    if (draft.origin !== 'surprise') return Promise.resolve();
    const best = draft.candidates[index];
    return record(this.scope, { proposalId: draft.id, outcome, timestamp: Date.now(), baseId: best.arrangement.baseId,
      stems: best.arrangement.clips.map(clip => clip.trackId + '/' + clip.stem),
      trackFingerprints: draft.tracks.map(track => track.fingerprint), combinationSignature: best.combinationSignature ?? '' });
  }
  async save(draft: MashupDraft, index: number, name: string, stage: Progress) {
    const art = await this.artifact(draft, index, stage);
    this.guard();
    const candidate = draft.candidates[index];
    const header: SavedMashup = { id: randomUUID(), createdAt: Date.now(), name: name.trim() || 'Mashup',
      mode: draft.mode, durationSeconds: candidate.arrangement.durationSeconds };
    // Keep the arrangement and a snapshot of the notes used for that performance. The analysis cache remains SQLite.
    const songs = draft.songs.map(song => {
      const fields: Song = playlistStemSong(song);
      if (song.path && /^(?:file:\/\/|content:\/\/|\/)/.test(song.path) && song.id.startsWith('local-')) fields.path = song.path;
      return fields;
    });
    const byId = new Map(songs.map(song => [song.id, song]));
    const tracks = draft.tracks.map(track => ({ ...track, song: byId.get(track.song.id)! }));
    const project = { schemaVersion: 1, engine: { version: art.engineVersion, format: 'pcm16-wav', ...art.metrics }, renderState: 'ready',
      audioFile: 'mix.wav', header, draft: { ...draft, songs, tracks, candidates: [candidate], excluded: shownMashupProposals(draft) } };
    await this.native.save(this.scope, this.id, art.key, art.saved, header.id, JSON.stringify(project));
    await this.outcome(draft, 'saved', index);
  }
  async saved(): Promise<SavedMashup[]> {
    await this.connect();
    this.guard();
    const records: SavedMashup[] = JSON.parse(await this.native.list(this.scope, this.id));
    this.guard();
    return records.sort((left, right) => right.createdAt - left.createdAt);
  }
  async open(id: string): Promise<MashupDraft> {
    await this.connect();
    this.guard();
    const {project, uri} = JSON.parse(await this.native.open(this.scope, this.id, id));
    this.guard();
    if (project.schemaVersion !== 1 || project.header.id !== id) throw new Error('Versión de proyecto no compatible.');
    const draft: MashupDraft = { ...project.draft, id: randomUUID() };
    if (uri) {
      const { version = 1, format, ...metrics } = project.engine;
      this.artifacts.set(this.signature(draft, draft.candidates[0].arrangement), { key: id, uri, saved: true, engineVersion: version, metrics });
    }
    return draft;
  }
  async remove(id: string) {
    this.guard();
    await this.stop();
    await this.native.remove(this.scope, this.id, id);
    for (const [key, art] of this.artifacts) if (art.saved && art.key === id) this.artifacts.delete(key);
  }
  async discard(draft: MashupDraft, index = 0) {
    this.guard();
    await this.stop();
    await this.outcome(draft, 'discarded', index);
    for (const [key, art] of this.artifacts) if (JSON.parse(key)[0] === draft.id) {
      if (!art.saved) await this.native.drop(this.scope, this.id, art.key);
      this.artifacts.delete(key);
    }
  }
}
