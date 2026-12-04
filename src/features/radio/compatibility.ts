import { camelotAffinity, clamp, finite, MIN_SIGNAL_CONFIDENCE, tempoMatch } from '../mashup/music';
import type { MashupTrack } from '../mashup/types';
import type { RadioSettings } from './settings';

export type RadioMood = 'tranquilo' | 'alegre' | 'melancolico' | 'intenso' | 'enfocado' | 'nocturno';
export type AudioDistance = 'bpm' | 'key' | 'energy' | 'voice' | 'structure';
export type MissingEvidence = AudioDistance | 'genre';
export type RadioFallback = 'playlist' | 'context' | 'history' | 'library' | 'partial-audio';

interface Known<Value> { value: Value; confidence: number }
export interface RadioFacts {
  artist: string;
  album: string;
  genres: string[];
  tags: string[];
  bpm: Known<number> | null;
  key: Known<string> | null;
  meter: number | null;
  phraseSeconds: number | null;
  energy: number | null;
  startEnergy: number | null;
  endEnergy: number | null;
  vocal: number | null;
  instrumentalTag: boolean;
  moods: RadioMood[];
}

export interface CompatibilityEvidence {
  eligible: boolean;
  score: number;
  confidence: number;
  source: 'audio' | 'mixed' | 'metadata' | 'fallback';
  fallback: RadioFallback[];
  measurements: Record<AudioDistance, number | null>;
  weights: Record<AudioDistance | 'metadata', number>;
  missing: MissingEvidence[];
  bpmDifference: number | null;
  bpmDifferencePercent: number | null;
  tempoFactor: number | null;
  energyDifference: number | null;
  sharedGenres: string[];
  sameArtist: boolean;
  sameAlbum: boolean;
}

export type RadioTextFold = Readonly<Record<string, string>>;

export function foldRadioCharacter(value: string): string {
  'worklet';
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\u03c2/g, '\u03c3');
}

export function normalizeRadioText(value: string, fold?: RadioTextFold): string {
  'worklet';
  // Hermes on Android delegates Unicode normalization to JNI. A detached worker gets
  // the small character table built by the ordinary React Native JS runtime.
  return value.replace(/[^\x00-\x7f]/gu, char => fold ? fold[char] ?? char : foldRadioCharacter(char))
    .replace(/[A-Z]/g, char => String.fromCharCode(char.charCodeAt(0) + 32)).trim().replace(/\s+/g, ' ');
}

function mean(values: readonly (number | null)[]): number | null {
  'worklet';
  let count = 0;
  let sum = 0;
  for (const value of values) {
    if (!finite(value) || value < 0 || value > 1) continue;
    sum += value;
    count++;
  }
  return count ? sum / count : null;
}

function phraseLength(phraseStarts: readonly number[]): number | null {
  'worklet';
  const intervals: number[] = [];
  for (let index = 1; index < phraseStarts.length; index++) {
    const seconds = phraseStarts[index] - phraseStarts[index - 1];
    if (seconds > 0) intervals.push(seconds);
  }
  if (intervals.length < 2) return null;
  intervals.sort((left, right) => left - right);
  return intervals[Math.floor(intervals.length / 2)];
}

function moodsFor(bpm: number | null, key: string | null, energy: number | null, instrumental: boolean): RadioMood[] {
  'worklet';
  const bodyTempo = bpm != null && bpm > 145 ? bpm / 2 : bpm;
  const mood: RadioMood[] = [];
  if (bodyTempo != null && bodyTempo <= 96 && (energy == null || energy < 0.7)) mood.push('tranquilo');
  if (key?.endsWith('B') && bodyTempo != null && bodyTempo >= 97) mood.push('alegre');
  if (key?.endsWith('A') && bodyTempo != null && bodyTempo <= 105) mood.push('melancolico');
  if (bodyTempo != null && bodyTempo >= 108 && energy != null && energy >= 0.72) mood.push('intenso');
  if (instrumental && bodyTempo != null && bodyTempo <= 106) mood.push('enfocado');
  if (key?.endsWith('A') && bodyTempo != null && bodyTempo <= 110 && energy != null && energy < 0.72) mood.push('nocturno');
  return mood;
}

export function radioFacts(track: MashupTrack, fold?: RadioTextFold): RadioFacts {
  'worklet';
  const { analysis, song } = track;
  const metadata = song as typeof song & { genres?: { name?: string }[]; tags?: string[] };
  const primaryGenres = typeof song.genre === 'string' ? song.genre.split(/[,;|]/) : [];
  const genres = [...new Set([...primaryGenres,
    ...(Array.isArray(metadata.genres) ? metadata.genres.map(genre => genre?.name ?? '') : [])]
    .filter(genre => typeof genre === 'string').map(text => normalizeRadioText(text, fold)).filter(Boolean))];
  const tags = Array.isArray(metadata.tags) ? metadata.tags.filter(tag => typeof tag === 'string').map(text => normalizeRadioText(text, fold)).filter(Boolean) : [];
  const bpmValue = analysis.bpm;
  const bpm = finite(bpmValue) && bpmValue > 0 && analysis.bpmConfidence >= MIN_SIGNAL_CONFIDENCE
    ? { value: bpmValue, confidence: clamp(analysis.bpmConfidence, 0, 1) } : null;
  const key = analysis.camelot && /^(?:[1-9]|1[0-2])[AB]$/.test(analysis.camelot) && analysis.keyConfidence >= MIN_SIGNAL_CONFIDENCE
    ? { value: analysis.camelot, confidence: clamp(analysis.keyConfidence, 0, 1) } : null;
  const energy = mean(analysis.energy);
  const vocal = mean(analysis.vocalActivity);
  const instrumentalTag = [...genres, ...tags, normalizeRadioText(song.title || '', fold)].some(text => /\binstrumental\b/.test(text));
  const artist = normalizeRadioText(song.artist || '', fold);
  const albumTitle = normalizeRadioText(song.album || '', fold);
  const album = song.albumId || (artist && albumTitle ? JSON.stringify([artist, albumTitle]) : '');
  return { artist, album, genres, tags, bpm, key, meter: analysis.beatsPerBar, phraseSeconds: phraseLength(analysis.phraseStarts), energy,
    startEnergy: mean(analysis.energy.slice(0, 4)), endEnergy: mean(analysis.energy.slice(-4)), vocal, instrumentalTag,
    moods: moodsFor(bpm?.value ?? null, key?.value ?? null, energy, instrumentalTag || (vocal != null && vocal <= 0.12)) };
}

function relativeSimilarity(left: number | null, right: number | null): number | null {
  'worklet';
  return left == null || right == null ? null : 1 - Math.abs(left - right);
}

function structureSimilarity(left: RadioFacts, right: RadioFacts): number | null {
  'worklet';
  if (left.meter == null || right.meter == null) return null;
  if (left.meter !== right.meter) return 0.20;
  if (left.phraseSeconds == null || right.phraseSeconds == null) return 1;
  return 0.60 + Math.min(left.phraseSeconds, right.phraseSeconds) / Math.max(left.phraseSeconds, right.phraseSeconds) * 0.40;
}

/** Symmetric distance for arranging points, using average relative energy instead of transition ends. */
export function radioMusicalDistance(left: RadioFacts, right: RadioFacts, settings: RadioSettings): number | null {
  const [slow, fast] = [left.bpm?.value ?? null, right.bpm?.value ?? null].sort((a, b) => (a ?? 0) - (b ?? 0));
  const tempo = tempoMatch(fast, slow);
  const bpmDifference = tempo && fast != null && slow != null ? Math.abs(fast - slow * tempo.factor) : null;
  const dimensions = { bpm: bpmDifference == null ? null : clamp(bpmDifference / (Math.max(1, settings.bpmMargin) * 2), 0, 1),
    key: camelotAffinity(left.key?.value ?? null, right.key?.value ?? null), energy: relativeSimilarity(left.energy, right.energy),
    voice: relativeSimilarity(left.vocal, right.vocal), structure: structureSimilarity(left, right) };
  let sum = 0;
  let total = 0;
  for (const feature of Object.keys(dimensions) as AudioDistance[]) {
    const value = dimensions[feature];
    if (value == null) continue;
    const weight = settings.distanceWeights[feature];
    sum += (feature === 'bpm' ? value : 1 - value) * weight;
    total += weight;
  }
  return total > 0 ? clamp(sum / total, 0, 1) : null;
}

export function radioCompatibility(seed: RadioFacts, song: RadioFacts, settings: RadioSettings,
  alternatives: readonly RadioFallback[] = []): CompatibilityEvidence {
  'worklet';
  const sameArtist = !!seed.artist && seed.artist === song.artist;
  const sameAlbum = !!seed.album && seed.album === song.album;
  const sharedGenres = seed.genres.filter(genre => song.genres.includes(genre));
  const metadata = sameAlbum ? 0.88 : sameArtist ? 0.82 : sharedGenres.length ? 0.73 : null;
  const tempo = tempoMatch(seed.bpm?.value ?? null, song.bpm?.value ?? null);
  const bpmDifference = tempo && seed.bpm && song.bpm ? Math.abs(seed.bpm.value - song.bpm.value * tempo.factor) : null;
  const margin = Math.max(1, settings.bpmMargin);
  const bpm = bpmDifference === null ? null : clamp(1 - bpmDifference / (margin * 2), 0, 1);
  const key = camelotAffinity(seed.key?.value ?? null, song.key?.value ?? null);
  // Beat This! normalizes each track independently. This compares the shape of the transition.
  const energy = relativeSimilarity(seed.endEnergy, song.startEnergy);
  const voice = relativeSimilarity(seed.vocal, song.vocal);
  const structure = structureSimilarity(seed, song);
  const measurements = { bpm, key, energy, voice, structure };
  const reliability = { bpm: Math.min(seed.bpm?.confidence ?? 0, song.bpm?.confidence ?? 0),
    key: Math.min(seed.key?.confidence ?? 0, song.key?.confidence ?? 0), energy: 0.42, voice: 0.40, structure: 0.52 };
  const weights = { bpm: 0, key: 0, energy: 0, voice: 0, structure: 0, metadata: metadata == null ? 0 : 0.26 };
  const missing: MissingEvidence[] = [];
  let sum = (metadata ?? 0) * weights.metadata;
  let total = weights.metadata;
  let confidence = 0;
  for (const feature of Object.keys(measurements) as AudioDistance[]) {
    const value = measurements[feature];
    if (value == null) { missing.push(feature); continue; }
    confidence += reliability[feature];
    const weight = settings.distanceWeights[feature] * reliability[feature];
    weights[feature] = weight;
    sum += value * weight;
    total += weight;
  }
  if (!seed.genres.length || !song.genres.length) missing.push('genre');
  const close = settings.similarity === 'close';
  const open = settings.similarity === 'open';
  const threshold = close ? 0.62 : open ? 0.46 : 0.54;
  const tempoAllowed = bpmDifference == null || bpmDifference <= margin;
  const enoughEvidence = metadata != null || (bpm != null && bpm >= 0.50) || (key != null && key >= 0.83);
  const keyAllowed = key == null || key >= (close ? 0.45 : 0.10);
  const strict = settings.secondaryRestrictions;
  const measuredScore = total > 0 ? sum / total : 0;
  const partialAudio = (energy != null && energy >= 0.75) || (voice != null && voice >= 0.85) || (structure != null && structure >= 0.75);
  const fallback = enoughEvidence ? [] : partialAudio ? [...alternatives, 'partial-audio' as const] : [...alternatives];
  const fallbackScore = fallback.length ? Math.min(0.51, 0.32 + Number(partialAudio) * 0.08 +
    Number(fallback.includes('playlist')) * 0.05 + Number(fallback.includes('context')) * 0.04 +
    Number(fallback.includes('history')) * 0.04) : 0;
  const score = enoughEvidence ? measuredScore : fallbackScore;
  const eligible = tempoAllowed && keyAllowed && (enoughEvidence ? score >= threshold : fallback.length > 0 && (key == null || key >= 0.45)) &&
    (!strict.genre || sharedGenres.length > 0) && (!strict.key || (key != null && key >= 0.83)) &&
    (!strict.tempo || bpmDifference != null);
  const audio = bpm != null || key != null;
  const source = fallback.length ? 'fallback' : !audio ? 'metadata' : missing.length || metadata != null ? 'mixed' : 'audio';
  return { eligible, score, confidence: source === 'fallback' ? (partialAudio ? 0.20 : 0.12) :
    audio ? Math.min(1, 0.25 + confidence / 4.4) : metadata == null ? 0 : 0.29,
    source, fallback, measurements, weights, missing, bpmDifference,
    bpmDifferencePercent: bpmDifference == null || !seed.bpm ? null : bpmDifference / seed.bpm.value * 100,
    tempoFactor: tempo?.factor ?? null, energyDifference: energy == null ? null : 1 - energy,
    sharedGenres, sameArtist, sameAlbum };
}
