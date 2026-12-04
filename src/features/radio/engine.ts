import type { Song } from '../../types';
import { combinationSignature, discoveryIdentity, discoveryUsage, recentDiscovery, scopedDiscoverySources,
  type DiscoveryHistoryEntry } from '../discovery/selection';
import { camelotAffinity, clamp } from '../mashup/music';
import type { MashupTrack } from '../mashup/types';
import { foldRadioCharacter, normalizeRadioText, radioCompatibility, radioFacts,
  type CompatibilityEvidence, type RadioFacts, type RadioFallback, type RadioTextFold } from './compatibility';
import { momentLabels, moodLabels, type RadioContext } from './context';
import type { RadioSettings } from './settings';

export interface RadioSignal {
  count: number;
  lastAt: number;
  likes: number;
  repeats: number;
  skips: number;
  appearances: number;
}

export interface RadioCandidate {
  track: MashupTrack;
  playlistNames: readonly string[];
  playlistIds?: readonly string[];
  playlistTargets?: readonly string[];
}

export interface RadioRequest {
  seed: MashupTrack;
  candidates: readonly RadioCandidate[];
  settings: RadioSettings;
  context: RadioContext;
  now: number;
  sessionId: string;
  played: readonly Song[];
  rejected: readonly string[];
  fingerprints?: Readonly<Record<string, string>>;
  signals: Readonly<Record<string, RadioSignal>>;
  history: readonly DiscoveryHistoryEntry[];
  referenceTracks?: readonly MashupTrack[];
  preferredId?: string;
}

export interface RadioComponents {
  compatibility: number;
  context: number | null;
  playlistBias: number;
  personal: number | null;
  novelty: number;
  diversity: number;
  rejection: number;
  exploration: number;
  horizon: number;
  personality: number;
}

export interface RadioPick {
  song: Song;
  score: number;
  compatibility: number;
  confidence: number;
  explanation: string[];
  components: RadioComponents;
  evidence: CompatibilityEvidence;
  playlistNames: readonly string[];
  repeated: boolean;
  continuation?: { songId: string; score: number };
}

export interface RadioResult {
  recommendations: RadioPick[];
  evaluated: number;
  repeated: boolean;
  execution?: 'cooperative' | 'worker';
  maxSliceMs?: number;
}

interface Prepared extends RadioCandidate {
  facts: RadioFacts;
  keys: string[];
}

interface Ranked {
  item: Prepared;
  evidence: CompatibilityEvidence;
  components: RadioComponents;
  score: number;
  lastPlayed: number;
  contextDetails: string[];
  continuation?: RadioPick['continuation'];
}

const dayMs = 24 * 60 * 60 * 1000;
const recommendationLimit = 3;
const horizonStarts = 12;
const horizonTargets = 30;
const energyArcLength = 12;
const monotonicNow = () => { 'worklet'; return typeof performance === 'undefined' ? Date.now() : performance.now(); };

function recordingKeys(song: Song, fingerprint = '', fold?: RadioTextFold): string[] {
  'worklet';
  const keys = ['id:' + song.id];
  if (fingerprint) keys.push('sha:' + fingerprint);
  const isrcs = Array.isArray(song.isrc) ? song.isrc : song.isrc ? [song.isrc] : [];
  for (const isrc of isrcs) {
    if (typeof isrc !== 'string') continue;
    const code = isrc.replace(/[^a-zA-Z0-9]/g, '').replace(/[a-z]/g, char => String.fromCharCode(char.charCodeAt(0) - 32));
    if (code.length === 12) keys.push('isrc:' + code);
  }
  if (song.title && song.artist && song.duration > 0) {
    keys.push('recording:' + JSON.stringify([normalizeRadioText(song.artist, fold), normalizeRadioText(song.title, fold), Math.round(song.duration)]));
  }
  return keys;
}

function hashUnit(text: string): number {
  'worklet';
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function scaledAge(lastAt: number, now: number, halfLife: number): number {
  'worklet';
  return lastAt > 0 ? Math.pow(0.5, Math.max(0, now - lastAt) / (dayMs * Math.max(1, halfLife))) : 0;
}

function evidenceBasedAffinity(left: RadioFacts, right: RadioFacts, settings: RadioSettings) {
  'worklet';
  const evidence = radioCompatibility(left, right, settings);
  const similarTempo = evidence.measurements.bpm != null && evidence.measurements.bpm >= 0.82;
  const similarKey = evidence.measurements.key != null && evidence.measurements.key >= 0.83;
  const similarActivity = evidence.measurements.energy != null && evidence.measurements.energy >= 0.85;
  const related = !!left.artist && left.artist === right.artist || evidence.sharedGenres.length > 0;
  // Reject-similarity needs multiple independently available measurements.
  const strong = similarTempo && similarKey && (similarActivity || related);
  return { affinity: strong ? evidence.score : related ? 0.55 : similarTempo && similarKey ? 0.47 : 0, strong };
}

function targetEnergy(context: RadioContext, position: number, fold?: RadioTextFold): number | null {
  'worklet';
  if (!context.energyCurve) return null;
  const progress = clamp(position / energyArcLength, 0, 1) * 2;
  const index = progress <= 1 ? 0 : 1;
  const [start, end] = [context.energyCurve[index], context.energyCurve[index + 1]];
  return start + (end - start) * (progress - index);
}

function matchContext(item: RadioCandidate & { facts: RadioFacts }, context: RadioContext, position: number, fold?: RadioTextFold) {
  'worklet';
  const { facts, track: { song } } = item;
  let sum = 0;
  let total = 0;
  const details: string[] = [];
  const target = targetEnergy(context, position);
  if (facts.energy != null && target != null) {
    const proximity = 1 - Math.abs(facts.energy - target);
    sum += proximity * 0.8;
    total += 0.8;
    details.push(`Actividad relativa al perfil ${Math.round(facts.energy * 100)}% · objetivo ${Math.round(target * 100)}%`);
  }
  if (context.preferredMoods.length && facts.moods.length) {
    const mood = context.preferredMoods.find(value => facts.moods.includes(value));
    sum += mood ? 0.60 : 0;
    total += 0.60;
    if (mood) details.push('Ánimo estimado por audio · ' + moodLabels[mood]);
  }
  if (context.preferredGenres?.length && facts.genres.length) {
    const genre = context.preferredGenres.find(value => facts.genres.includes(normalizeRadioText(value, fold)));
    sum += genre ? 1 : 0;
    total++;
    if (genre) details.push('Género del contexto · ' + genre);
  }
  if (context.bpmRange && facts.bpm) {
    const [minimum, maximum] = context.bpmRange;
    const BPM = facts.bpm.value;
    const distance = Math.min(...[BPM, BPM * 2, BPM / 2].map(value => Math.max(0, minimum - value, value - maximum)));
    sum += clamp(1 - distance / 30, 0, 1);
    total++;
    if (!distance) details.push(`Tempo en el rango del contexto · ${minimum}–${maximum} BPM`);
  }
  if (context.preferredKeys?.length && facts.key) {
    const key = facts.key.value;
    const proximity = Math.max(...context.preferredKeys.map(value => camelotAffinity(value, key) ?? 0));
    sum += proximity;
    total++;
    if (proximity >= 0.83) details.push('Tono afín al contexto · ' + key);
  }
  if (context.preferredTags?.length) {
    const tags = [...facts.tags, ...facts.genres, normalizeRadioText([song.title, song.artist, song.album].join(' '), fold)];
    const tag = context.preferredTags.find(value => {
      const phrase = ' ' + normalizeRadioText(value, fold) + ' ';
      return tags.some(text => (' ' + text.replace(/[().,;:!?]/g, ' ') + ' ').includes(phrase));
    });
    sum += tag ? 0.55 : 0;
    total += 0.55;
    if (tag) details.push('Etiqueta afín al contexto · ' + tag);
  }
  if (context.voice && context.voice !== 'any' && (facts.instrumentalTag || facts.vocal != null)) {
    const instrumental = facts.instrumentalTag ? 1 : clamp(1 - (facts.vocal ?? 0) / 0.50, 0, 1);
    const fit = context.voice === 'instrumental' ? instrumental : 1 - instrumental;
    sum += fit * 0.60;
    total += 0.60;
    if (fit > 0.60) details.push(facts.instrumentalTag ? 'Marcada como instrumental' : 'Presencia vocal estimada');
  }
  const targets = item.playlistTargets ?? [];
  const momentTarget = context.moment ? `moment:${context.moment}` : '';
  const momentMatch = momentTarget && targets.includes(momentTarget) && !targets.some(target =>
    target.startsWith('moment:') && target !== momentTarget);
  const userTargets = context.mood.recognized.flatMap(rule => rule.targets);
  const weatherMatch = userTargets.includes('weather:rain') && targets.includes('weather:rain');
  const contextMatch = targets.includes(`context:${context.id}`);
  const moodMatch = context.preferredMoods.find(mood => targets.includes(`mood:${mood}`));
  const playlistMatch = Boolean(contextMatch || weatherMatch || momentMatch || moodMatch);
  if (playlistMatch) {
    const reason = contextMatch ? context.label : weatherMatch ? 'Lluvia' : momentMatch && context.moment ? momentLabels[context.moment] : moodMatch && moodLabels[moodMatch];
    details.push('Playlist afín al contexto · ' + reason);
  }
  return { score: total ? sum / total : null, details, playlistMatch };
}

/** An alarm has no seed. Use the same time, mood and playlist evidence as a Radio transition. */
export function radioContextFit(candidate: RadioCandidate, context: RadioContext, position = 0): number {
  const fit = matchContext({ ...candidate, facts: radioFacts(candidate.track) }, context, position);
  return (fit.score ?? 0.5) + (fit.playlistMatch ? 0.25 : 0);
}

interface Search {
  request: RadioRequest;
  fold?: RadioTextFold;
  seed: RadioFacts;
  excluded: Set<string>;
  evaluatedKeys: Set<string>;
  rejected: Set<string>;
  selected?: Set<string>;
  recentKeys: Map<string, number>;
  recentArtists: Map<string, number>;
  recentAlbums: Map<string, number>;
  usage: Map<string, number>;
  combinations: Set<string>;
  randomKey: string;
  items: Prepared[];
  references: Prepared[];
  rejectedReferences: Prepared[];
  ranked: Ranked[];
  evaluated: number;
  readAt: number;
  scoredAt: number;
  gathered: boolean;
}

function beginSearch(request: RadioRequest, fold?: RadioTextFold): Search {
  'worklet';
  const { settings, seed, played, rejected, history, sessionId } = request;
  const fingerprints = request.fingerprints || {};
  const seedKeys = new Set(recordingKeys(seed.song, seed.fingerprint, fold));
  const excluded = new Set([...seedKeys, ...rejected.map(id => 'id:' + id)]);
  for (const id of rejected) {
    const fingerprint = fingerprints[id];
    if (typeof fingerprint === 'string' && fingerprint) excluded.add('sha:' + fingerprint);
  }
  const selected = settings.scope === 'playlists' ? new Set(settings.playlistIds) : undefined;
  const recentKeys = new Map<string, number>();
  const recentArtists = new Map<string, number>();
  const recentAlbums = new Map<string, number>();
  for (const [index, song] of played.entries()) {
    const fingerprint = fingerprints[song.id];
    for (const key of recordingKeys(song, typeof fingerprint === 'string' ? fingerprint : '', fold)) recentKeys.set(key, index);
  }
  const window = settings.recentWindow > 0 ? played.slice(-settings.recentWindow) : [];
  for (const [index, song] of window.entries()) {
    const rank = window.length - index;
    const artist = normalizeRadioText(song.artist || '', fold);
    const albumName = normalizeRadioText(song.album || '', fold);
    const album = song.albumId || (artist && albumName ? JSON.stringify([artist, albumName]) : '');
    if (artist) recentArtists.set(artist, (recentArtists.get(artist) ?? 0) + 1 / rank);
    if (album) recentAlbums.set(album, (recentAlbums.get(album) ?? 0) + 1 / rank);
  }
  const recent = recentDiscovery(history);
  return { request, fold, seed: radioFacts(seed, fold), excluded, evaluatedKeys: new Set(), rejected: new Set(rejected), selected, recentKeys, recentArtists, recentAlbums,
    usage: discoveryUsage(recent), combinations: new Set(recent.map(entry => entry.combinationSignature)),
    randomKey: JSON.stringify([sessionId, played.length, seed.song.id]), items: [], references: [], rejectedReferences: [], ranked: [],
    evaluated: 0, readAt: 0, scoredAt: 0, gathered: false };
}

function prepareCandidate(search: Search, candidate: RadioCandidate, referenceOnly = false) {
  'worklet';
  const { track, playlistIds, playlistNames } = candidate;
  const { song } = track;
  if (!song.id || song.isDir || !song.title) return;
  // The provider verifies membership by ID and availability of downloaded bytes. Recheck any supplied IDs.
  if (!referenceOnly && search.selected && (!search.selected.size ||
    (playlistIds ? !scopedDiscoverySources(playlistIds, search.selected).length : !playlistNames.length))) return;
  const keys = recordingKeys(song, track.fingerprint, search.fold);
  const rejected = search.rejected.has(song.id);
  if (rejected) for (const key of keys) search.excluded.add(key);
  const signal = search.request.signals[song.id];
  const preferred = Boolean(signal && signal.likes + signal.repeats > 0);
  if (referenceOnly && !rejected && !preferred) return;
  if (!rejected && !signal && keys.some(key => search.excluded.has(key))) return;
  const prepared = { ...candidate, keys, facts: radioFacts(track, search.fold) };
  if (rejected) search.rejectedReferences.push(prepared);
  else {
    if (preferred) search.references.push(prepared);
    if (!referenceOnly) search.items.push(prepared);
  }
}

function personalValue(search: Search, item: Prepared) {
  'worklet';
  const { settings, signals } = search.request;
  const own = signals[item.track.song.id];
  let affinity = 0;
  let rejection = clamp((own?.skips ?? 0) * 0.12, 0, 0.48);
  for (const reference of search.references) {
    if (reference === item || reference.keys.some(key => item.keys.includes(key))) continue;
    const signal = signals[reference.track.song.id];
    const match = evidenceBasedAffinity(item.facts, reference.facts, settings).affinity;
    affinity = Math.max(affinity, match * clamp((signal.likes + signal.repeats * 0.65) / 2, 0, 1));
  }
  let similarRejections = 0;
  let rejectedAffinity = 0;
  for (const reference of search.rejectedReferences) {
    const match = evidenceBasedAffinity(item.facts, reference.facts, settings);
    if (!match.strong) continue;
    similarRejections++;
    rejectedAffinity = Math.max(rejectedAffinity, match.affinity);
  }
  if (similarRejections >= 2) rejection = Math.max(rejection, rejectedAffinity * 0.22);
  const support = clamp(((own?.likes ?? 0) + (own?.repeats ?? 0) * 0.65) / 2, 0, 1);
  const positive = Math.max(support, affinity);
  return { personal: positive > 0 ? positive : null, rejection };
}

function noveltyFor(search: Search, track: MashupTrack): number {
  'worklet';
  const { request, usage, combinations } = search;
  const signal = request.signals[track.song.id];
  const halfLife = request.settings.historyHalfLifeDays;
  const recent = scaledAge(signal?.lastAt ?? 0, request.now, halfLife);
  const count = signal?.count ?? 0;
  const listenerNovelty = count <= 0 ? 0.66 : 0.80 - recent * Math.min(0.75, 0.26 + Math.log1p(count) * 0.12);
  const seen = (signal?.appearances ?? 0) + (usage.get(discoveryIdentity(track)) ?? 0) * 0.50;
  const priorCombination = combinations.has(combinationSignature([request.seed, track]));
  const nostalgia = request.settings.personality === 'nostalgic' && count > 0 ? 0.18 * (1 - recent) : 0;
  return clamp(listenerNovelty + nostalgia - 0.28 * seen / (1 + seen) - Number(priorCombination) * 0.08, 0, 1);
}

function personalityFit(personality: RadioSettings['personality'], item: Prepared, evidence: CompatibilityEvidence, fold?: RadioTextFold) {
  'worklet';
  if (personality === 'conservative') {
    const quality = evidence.confidence >= 0.25 ? evidence.score : 0;
    const smoothness = evidence.measurements.energy ?? 0;
    return { bonus: quality * 0.022 + smoothness * 0.022, detail: '' };
  }
  if (personality !== 'nostalgic') return { bonus: 0, detail: '' };
  const { facts, track: { song } } = item;
  const metadata = normalizeRadioText([song.title, song.album, ...facts.tags, ...facts.genres].join(' '), fold);
  const nostalgia = /\b(nostalgia|nostalgic[oa]?|melancolia|melancolic[oa]|recuerdos?|retro|oldies|throwback)\b/.test(metadata);
  const melancholic = facts.moods.includes('melancolico');
  const gentle = facts.energy == null ? 0 : clamp(1 - Math.abs(facts.energy - 0.48) / 0.48, 0, 1);
  return { bonus: 0.040 * Number(nostalgia) + 0.023 * Number(melancholic) + 0.020 * gentle,
    detail: nostalgia ? 'Metadato con referencias a recuerdos o nostalgia' : melancholic ? 'Ánimo melancólico estimado por el audio' : '' };
}

function uniqueReferences(references: Prepared[], limit: number): Prepared[] {
  'worklet';
  const keys = new Set<string>();
  const unique: Prepared[] = [];
  for (const item of references) {
    const duplicate = item.keys.some(key => keys.has(key));
    for (const key of item.keys) keys.add(key);
    if (duplicate) continue;
    unique.push(item);
    if (unique.length >= limit) break;
  }
  return unique;
}

function gatherReferences(search: Search) {
  'worklet';
  const { signals, referenceTracks } = search.request;
  const selectedReferences = referenceTracks ? referenceTracks.slice(0, 8) : [];
  for (const track of selectedReferences) prepareCandidate(search, { track, playlistNames: [] }, true);
  search.references.sort((left, right) => {
    const x = signals[left.track.song.id];
    const y = signals[right.track.song.id];
    return (y.likes + y.repeats) - (x.likes + x.repeats);
  });
  search.references = uniqueReferences(search.references, 12);
  search.rejectedReferences = uniqueReferences(search.rejectedReferences.reverse(), 8);
  search.gathered = true;
}

function weighCandidate(search: Search, item: Prepared, seen: Set<string>) {
  'worklet';
  if (item.keys.some(key => search.excluded.has(key) || seen.has(key))) return;
  const { request, seed, recentArtists, recentAlbums, recentKeys, randomKey } = search;
  const { settings, context } = request;
  if (!item.keys.some(key => search.evaluatedKeys.has(key))) search.evaluated++;
  for (const key of item.keys) search.evaluatedKeys.add(key);
  const contextFit = matchContext(item, context, Math.max(0, request.played.length - 1), search.fold);
  const signal = request.signals[item.track.song.id];
  const fallback: RadioFallback[] = [search.selected ? 'playlist' : 'library'];
  if (contextFit.playlistMatch || ((contextFit.score ?? 0) >= 0.60 && contextFit.details.length)) fallback.push('context');
  if (signal && (signal.count > 0 || signal.likes > 0 || signal.repeats > 0)) fallback.push('history');
  const evidence = radioCompatibility(seed, item.facts, settings, fallback);
  if (!evidence.eligible) return;
  for (const key of item.keys) seen.add(key);
  const { personal, rejection } = personalValue(search, item);
  const novelty = noveltyFor(search, item.track);
  const variety = context.variety ?? 0.55;
  const artistPenalty = Math.min(1, recentArtists.get(item.facts.artist) ?? 0) * settings.diversity.artist;
  const albumPenalty = Math.min(1, recentAlbums.get(item.facts.album) ?? 0) * settings.diversity.album;
  const diversity = (artistPenalty + albumPenalty) * (0.06 + 0.10 * variety);
  const exploration = hashUnit(randomKey + '|' + discoveryIdentity(item.track)) * settings.exploration * (context.discovery ?? 0.5);
  const weights = settings.weights;
  const playlistBias = contextFit.playlistMatch ? 0.065 * weights.context : 0;
  const fit = personalityFit(settings.personality, item, evidence, search.fold);
  const components: RadioComponents = { compatibility: evidence.score, context: contextFit.score, playlistBias, personal,
    novelty, diversity, rejection, exploration, horizon: 0, personality: fit.bonus };
  const contextual = contextFit.score == null ? 0 : weights.context * (settings.personality === 'dynamic' ? 1.4 : 0.80);
  const historyWeight = personal == null ? 0 : weights.history * (settings.personality === 'nostalgic' ? 1.45 : 1);
  const compatibilityWeight = Math.max(0.25, weights.compatibility) * (settings.personality === 'conservative' ? 1.4 : 1);
  const baseWeight = compatibilityWeight + contextual + historyWeight;
  const base = (evidence.score * compatibilityWeight + (contextFit.score ?? 0) * contextual +
    (personal ?? 0) * historyWeight) / baseWeight;
  const explorationWeight = settings.personality === 'conservative' ? 0.01 : settings.personality === 'exploratory' ? 0.07 : 0.04;
  const discovery = context.discovery ?? settings.exploration;
  const noveltyWeight = settings.personality === 'conservative' ? 0.018 + 0.025 * discovery :
    0.035 + 0.055 * discovery + (settings.personality === 'exploratory' ? 0.04 : 0);
  const score = base * (1 - noveltyWeight - explorationWeight - 0.07) + novelty * noveltyWeight +
    exploration * explorationWeight + playlistBias + fit.bonus - diversity - rejection;
  const lastPlayed = Math.max(-1, ...item.keys.map(key => recentKeys.get(key) ?? -1));
  const contextDetails = fit.detail ? [...contextFit.details, fit.detail] : contextFit.details;
  search.ranked.push({ item, evidence, components, score, lastPlayed, contextDetails });
}

function compareRank(left: Ranked, right: Ranked) {
  'worklet';
  if (left.lastPlayed >= 0 && right.lastPlayed >= 0 && left.lastPlayed !== right.lastPlayed) return left.lastPlayed - right.lastPlayed;
  const fallbackOrder = Number(left.evidence.source === 'fallback') - Number(right.evidence.source === 'fallback');
  if (fallbackOrder) return fallbackOrder;
  const difference = right.score - left.score;
  if (difference) return difference;
  const a = left.item.track.song.id;
  const b = right.item.track.song.id;
  return a < b ? -1 : a > b ? 1 : 0;
}

function addHorizon(entry: Ranked, targets: readonly Ranked[], request: RadioRequest) {
  'worklet';
  const { settings, context, played } = request;
  const nextEnergy = targetEnergy(context, played.length);
  let continuation: RadioPick['continuation'];
  for (const target of targets) {
    if (entry.item.keys.some(key => target.item.keys.includes(key))) continue;
    const second = radioCompatibility(entry.item.facts, target.item.facts, settings);
    if (!second.eligible || second.source === 'fallback') continue;
    const energy = nextEnergy == null || target.item.facts.energy == null ? 0 : Math.abs(nextEnergy - target.item.facts.energy) * 0.08;
    const artist = second.sameArtist ? settings.diversity.artist * 0.06 : 0;
    const album = second.sameAlbum ? settings.diversity.album * 0.05 : 0;
    const score = clamp(second.score - energy - artist - album, 0, 1);
    if (!continuation || score > continuation.score) continuation = { songId: target.item.track.song.id, score };
  }
  if (continuation) {
    entry.continuation = continuation;
    entry.components.horizon = continuation.score;
    entry.score += continuation.score * 0.07;
  }
}

function toPick(entry: Ranked, request: RadioRequest): RadioPick {
  'worklet';
  const { track, facts, playlistNames } = entry.item;
  const { evidence, components, continuation } = entry;
  const explanation: string[] = [];
  if (evidence.bpmDifference != null && facts.bpm) {
    const factor = evidence.tempoFactor === 2 ? ' · tempo doble' : evidence.tempoFactor === 0.5 ? ' · tempo medio' : '';
    explanation.push(`${Math.round(facts.bpm.value)} BPM · Δ ${evidence.bpmDifference.toFixed(1)} BPM (${evidence.bpmDifferencePercent?.toFixed(1)}%)${factor}`);
  }
  if (evidence.measurements.key != null && facts.key) {
    const seedKey = request.seed.analysis.camelot;
    const relative = seedKey?.slice(0, -1) === facts.key.value.slice(0, -1) && seedKey !== facts.key.value;
    explanation.push(seedKey === facts.key.value ? 'Mismo tono Camelot · ' + facts.key.value :
      `${relative ? 'Tonos relativos' : 'Camelot'} · ${seedKey} → ${facts.key.value}`);
  }
  if (evidence.energyDifference != null) explanation.push(`Δ energía relativa de salida a entrada · ${evidence.energyDifference.toFixed(2)}`);
  if (evidence.sharedGenres.length) explanation.push('Género en común · ' + evidence.sharedGenres.join(', '));
  if (evidence.sameAlbum && track.song.album) explanation.push('Mismo álbum · ' + track.song.album);
  else if (evidence.sameArtist) explanation.push('Mismo artista · ' + track.song.artist);
  if (evidence.source === 'fallback') {
    const reasons = { playlist: 'playlist elegida', library: 'biblioteca elegida', context: 'coincidencia con el contexto',
      history: 'historial de escucha', 'partial-audio': 'análisis parcial del audio' };
    explanation.push('Propuesta provisional · ' + evidence.fallback.map(reason => reasons[reason]).join(', ') + ' · confianza baja');
  } else if (evidence.source === 'metadata') explanation.push('Compatibilidad estimada por metadatos · confianza limitada');
  else if (evidence.missing.includes('bpm') || evidence.missing.includes('key')) explanation.push('Análisis musical parcial');
  if (playlistNames.length) explanation.push('Playlist · ' + playlistNames.join(', '));
  explanation.push(...entry.contextDetails);
  const signal = request.signals[track.song.id];
  if (signal?.count && signal.lastAt > 0 && scaledAge(signal.lastAt, request.now, request.settings.historyHalfLifeDays) < 0.25) {
    explanation.push('De tu historial, hace tiempo que no la escuchas');
  } else if (components.personal != null && components.personal >= 0.35) explanation.push('Afinidad con tus me gusta y repeticiones');
  if (continuation) explanation.push(`Continuidad posible con otra pista compatible · ${Math.round(continuation.score * 100)}%`);
  const repeated = entry.lastPlayed >= 0;
  if (repeated) explanation.push('Repetición tras agotar las opciones compatibles sin repetir');
  return { song: track.song, score: clamp(entry.score, 0, 1), compatibility: evidence.score, confidence: evidence.confidence,
    explanation, components, evidence, playlistNames, repeated, ...(continuation ? { continuation } : {}) };
}

function shortlist(search: Search): Ranked[] {
  'worklet';
  const fresh = search.ranked.filter(entry => entry.lastPlayed < 0).sort(compareRank);
  return fresh.length ? fresh : search.ranked.filter(entry => entry.lastPlayed >= 0).sort(compareRank);
}

function results(search: Search, group: Ranked[]): RadioResult {
  'worklet';
  group.sort(compareRank);
  const preferredIndex = search.request.preferredId ? group.findIndex(entry => entry.item.track.song.id === search.request.preferredId) : -1;
  if (preferredIndex > 0) group.unshift(group.splice(preferredIndex, 1)[0]);
  const recommendations = group.slice(0, recommendationLimit).map(entry => toPick(entry, search.request));
  return { recommendations, evaluated: search.evaluated, repeated: recommendations.some(item => item.repeated) };
}

function runSearch(search: Search, seen: Set<string>, budget: number, deadline = Infinity): boolean {
  'worklet';
  let steps = 0;
  const { candidates } = search.request;
  while (steps < budget && search.readAt < candidates.length && (deadline === Infinity || steps === 0 || monotonicNow() < deadline)) {
    prepareCandidate(search, candidates[search.readAt++]);
    steps++;
  }
  if (search.readAt < candidates.length) return false;
  if (!search.gathered) gatherReferences(search);
  while (steps < budget && search.scoredAt < search.items.length && (deadline === Infinity || steps === 0 || monotonicNow() < deadline)) {
    weighCandidate(search, search.items[search.scoredAt++], seen);
    steps++;
  }
  return search.scoredAt >= search.items.length;
}

export function recommend(request: RadioRequest, fold?: RadioTextFold): RadioResult {
  'worklet';
  const search = beginSearch(request, fold);
  runSearch(search, new Set<string>(), Number.POSITIVE_INFINITY);
  const group = shortlist(search);
  const targets = group.slice(0, horizonTargets);
  for (const entry of group.slice(0, horizonStarts)) addHorizon(entry, targets, request);
  return results(search, group);
}

type WorkletRuntime = ReturnType<typeof import('react-native-reanimated').createWorkletRuntime>;
let rankingRuntime: WorkletRuntime | undefined;
let rankingWorkerBusy = false;

function rankInAndroidWorker(request: RadioRequest): Promise<RadioResult | null> | null {
  if (rankingWorkerBusy) return null;
  try {
    const { Platform } = require('react-native') as typeof import('react-native');
    if (Platform.OS !== 'android' || Platform.isTV) return null;
    const { createWorkletRuntime, runOnRuntime, runOnJS } = require('react-native-reanimated') as typeof import('react-native-reanimated');
    const serialized = JSON.stringify(request);
    const chars = new Set(serialized.match(/[^\x00-\x7f]/gu));
    const fold = Object.fromEntries([...chars].map(char => [char, foldRadioCharacter(char)]));
    rankingRuntime ??= createWorkletRuntime('Radio ranking');
    const dispatch = runOnRuntime(rankingRuntime, (input: string, textFold: RadioTextFold, complete: (value: string | null) => void) => {
      'worklet';
      let output: string | null = null;
      try { output = JSON.stringify(recommend(JSON.parse(input), textFold)); }
      catch { /* The caller can schedule the same bounded search on the app thread. */ }
      runOnJS(complete)(output);
    });
    rankingWorkerBusy = true;
    return new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 2500);
      try {
        dispatch(serialized, fold, output => {
          clearTimeout(timeout);
          rankingWorkerBusy = false;
          try { resolve(output == null ? null : JSON.parse(output) as RadioResult); }
          catch { resolve(null); }
        });
      } catch {
        clearTimeout(timeout);
        rankingWorkerBusy = false;
        resolve(null);
      }
    });
  } catch { return null; }
}

export async function recommendAsync(request: RadioRequest, guard: () => void): Promise<RadioResult> {
  guard();
  let started = monotonicNow();
  const worker = rankInAndroidWorker(request);
  let maxSliceMs = monotonicNow() - started;
  if (worker) {
    const result = await worker;
    guard();
    if (result) return { ...result, execution: 'worker', maxSliceMs };
  }
  started = monotonicNow();
  const search = beginSearch(request);
  maxSliceMs = Math.max(maxSliceMs, monotonicNow() - started);
  const seen = new Set<string>();
  let complete: boolean;
  do {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    guard();
    started = monotonicNow();
    complete = runSearch(search, seen, 16, started + 5);
    maxSliceMs = Math.max(maxSliceMs, monotonicNow() - started);
  } while (!complete);
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  guard();
  started = monotonicNow();
  const group = shortlist(search);
  const targets = group.slice(0, horizonTargets);
  for (const entry of group.slice(0, horizonStarts)) {
    if (monotonicNow() - started >= 5) {
      maxSliceMs = Math.max(maxSliceMs, monotonicNow() - started);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      guard();
      started = monotonicNow();
    }
    addHorizon(entry, targets, request);
  }
  const result = results(search, group);
  return { ...result, execution: 'cooperative', maxSliceMs: Math.max(maxSliceMs, monotonicNow() - started) };
}
