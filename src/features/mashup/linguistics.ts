import { clamp, distanceToGrid, finite, lowerBound, measureWindow, MIN_SIGNAL_CONFIDENCE } from './music';
import type { MashupClip, MashupCoverageWindow, MashupLinguisticEvidence, MashupPlanningQuality, MashupTrack,
  MashupVocalEvent, MashupVocalObservation } from './types';

export const LINGUISTIC_DETECTOR_VERSION = 1;

type TimedObservation = MashupVocalObservation & MashupCoverageWindow;
interface Intervals {
  windows: readonly MashupCoverageWindow[];
  starts: readonly number[];
}
interface LinguisticProfile {
  observations: MashupVocalObservation[];
  coverage: Intervals;
  voiced: Intervals;
  phraseInteriors: Intervals;
  words: TimedObservation[];
  wordStarts: number[];
  events: Partial<Record<MashupPlanningQuality, EventIndex>>;
}
interface EventIndex { events: MashupVocalEvent[]; starts: number[] }

const profiles = new WeakMap<MashupTrack, { evidence: MashupLinguisticEvidence; notes: LinguisticProfile | null }>();
const numbers = new Map<string, number>();
for (const [index, names] of [
  ['uno', 'one'], ['dos', 'two'], ['tres', 'three'], ['cuatro', 'four'], ['cinco', 'five'],
  ['seis', 'six'], ['siete', 'seven'], ['ocho', 'eight'], ['nueve', 'nine'], ['diez', 'ten'],
  ['once', 'eleven'], ['doce', 'twelve'], ['trece', 'thirteen'], ['catorce', 'fourteen'],
  ['quince', 'fifteen'], ['dieciseis', 'sixteen'], ['diecisiete', 'seventeen'],
  ['dieciocho', 'eighteen'], ['diecinueve', 'nineteen'], ['veinte', 'twenty'],
].entries()) {
  for (const name of [...names, String(index + 1)]) numbers.set(name, index + 1);
}
numbers.set('zero', 0);
numbers.set('cero', 0);
numbers.set('0', 0);
const countEndings = new Set(['go', 'ya', 'vamos']);
const commonLyrics = new Set('a al and are de del el en is it la las lo los me mi my no oh ooh the to un una you your y ya uh ah eh yeah'.split(' '));

function tokens(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
}

function intervals(windows: readonly MashupCoverageWindow[], duration: number): Intervals {
  const valid = windows.filter(window => finite(window?.startSeconds) && finite(window.endSeconds) &&
    window.startSeconds >= 0 && window.endSeconds <= duration + 0.05 && window.endSeconds > window.startSeconds)
    .sort((a, b) => a.startSeconds - b.startSeconds);
  const merged: MashupCoverageWindow[] = [];
  for (const { startSeconds, endSeconds } of valid) {
    const end = Math.min(duration, endSeconds);
    const last = merged.at(-1);
    if (last && startSeconds <= last.endSeconds) last.endSeconds = Math.max(last.endSeconds, end);
    else if (end > startSeconds) merged.push({ startSeconds, endSeconds: end });
  }
  return { windows: merged, starts: merged.map(window => window.startSeconds) };
}

function includesRange(index: Intervals, start: number, end: number): boolean {
  const window = index.windows[lowerBound(index.starts, start + 1e-7) - 1];
  return window !== undefined && window.endSeconds >= end;
}

function timed(observation: MashupVocalObservation): observation is TimedObservation {
  return observation.endSeconds !== undefined;
}

function profile(track: MashupTrack): LinguisticProfile | null {
  const evidence = track.linguistics;
  if (!evidence) return null;
  const cached = profiles.get(track);
  if (cached?.evidence === evidence) return cached.notes;
  if (evidence.fingerprint !== track.fingerprint || !track.fingerprint ||
    !['whisper', 'lrc'].includes(evidence.source) || !['partial', 'ready'].includes(evidence.state) ||
    !Array.isArray(evidence.observations) || !Array.isArray(evidence.coverage)) {
    profiles.set(track, { evidence, notes: null });
    return null;
  }
  const coverage = intervals(evidence.coverage, track.durationSeconds);
  const observations = evidence.observations.flatMap<MashupVocalObservation>(observation => {
    if (evidence.source === 'lrc' ? observation?.kind !== 'line' : !['segment', 'word'].includes(observation?.kind)) return [];
    if (!finite(observation.startSeconds) || observation.startSeconds < 0 || observation.startSeconds >= track.durationSeconds ||
      !finite(observation.textConfidence) || !finite(observation.timeConfidence) ||
      typeof observation.text !== 'string' || !observation.text.trim()) return [];
    const startSeconds = observation.startSeconds;
    const endSeconds = evidence.source === 'whisper' && finite(observation.endSeconds) && observation.endSeconds > startSeconds &&
      observation.endSeconds <= track.durationSeconds + 0.05 ? Math.min(track.durationSeconds, observation.endSeconds) : undefined;
    if (observation.kind === 'word' && (endSeconds === undefined || endSeconds - startSeconds > 3)) return [];
    if (evidence.source === 'whisper' && !includesRange(coverage, startSeconds, endSeconds ?? startSeconds)) return [];
    return [{ kind: observation.kind, text: observation.text.trim().slice(0, 500), startSeconds,
      textConfidence: clamp(observation.textConfidence, 0, 1), timeConfidence: clamp(observation.timeConfidence, 0, 1),
      ...(endSeconds === undefined ? {} : { endSeconds }) }];
  }).sort((a, b) => a.startSeconds - b.startSeconds);
  const words = observations.filter(timed).filter(word => word.kind === 'word' &&
    word.textConfidence >= 0.68 && word.timeConfidence >= 0.72);
  const voiced = intervals(observations.filter(timed).filter(item => item.textConfidence >= 0.62 &&
    item.timeConfidence >= (item.kind === 'word' ? 0.62 : 0.7) && (item.kind === 'word' || item.endSeconds - item.startSeconds <= 4)),
  track.durationSeconds);
  const phraseInteriors = intervals(observations.filter(timed).filter(item => item.kind === 'segment' &&
    item.timeConfidence >= 0.65 && item.textConfidence >= 0.65).map(item => ({
      startSeconds: item.startSeconds + 0.08, endSeconds: item.endSeconds - 0.08,
    })), track.durationSeconds);
  const result = { observations, coverage, voiced, phraseInteriors, words, wordStarts: words.map(word => word.startSeconds), events: {} };
  profiles.set(track, { evidence, notes: result });
  return result;
}

function event(kind: MashupVocalEvent['kind'], observation: MashupVocalObservation, structure: number, anchorSeconds?: number): MashupVocalEvent {
  const confidence = (observation.textConfidence * 0.35 + observation.timeConfidence * 0.25 + structure * 0.4);
  return { ...observation, kind, precision: observation.kind, confidence, ...(anchorSeconds === undefined ? {} : { anchorSeconds }) };
}

function joinWords(words: readonly MashupVocalObservation[], kind: MashupVocalObservation['kind'] = 'word'): MashupVocalObservation {
  return {
    kind, startSeconds: words[0].startSeconds, endSeconds: words.at(-1)?.endSeconds, text: words.map(word => word.text).join(' '),
    textConfidence: words.reduce((total, word) => total + word.textConfidence, 0) / words.length,
    timeConfidence: Math.min(...words.map(word => word.timeConfidence)),
  };
}

function phraseObservations(notes: LinguisticProfile): MashupVocalObservation[] {
  const segments = notes.observations.filter(observation => observation.kind !== 'word' &&
    observation.textConfidence >= 0.55 && observation.timeConfidence >= 0.48);
  const segmentRanges = intervals(segments.filter(timed), Infinity);
  const groups: TimedObservation[][] = [];
  for (const word of notes.words) {
    if (includesRange(segmentRanges, word.startSeconds, word.endSeconds)) continue;
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (group && previous && word.startSeconds - previous.endSeconds <= 0.33 &&
      includesRange(notes.coverage, previous.endSeconds, word.startSeconds)) group.push(word);
    else groups.push([word]);
  }
  const wordPhrases = groups.filter(words => words.length >= 2).map(words => joinWords(words));
  return [...segments, ...wordPhrases].sort((a, b) => a.startSeconds - b.startSeconds);
}

function priorGrid(grid: readonly number[], time: number): number | undefined {
  return grid[lowerBound(grid, time + 0.00001) - 1];
}

function detectCounts(track: MashupTrack, notes: LinguisticProfile): MashupVocalEvent[] {
  if (track.analysis.bpmConfidence < MIN_SIGNAL_CONFIDENCE || track.analysis.beats.length < 4) return [];
  const { beats, downbeats, sections } = track.analysis;
  const results: MashupVocalEvent[] = [];
  const add = (sequence: readonly MashupVocalObservation[], isolated: boolean) => {
    const pieces = sequence.flatMap(observation => tokens(observation.text));
    const ending = pieces.length > 0 && countEndings.has(pieces.at(-1)!);
    const count = (ending ? pieces.slice(0, -1) : pieces).map(piece => numbers.get(piece));
    if (count.length < 3 || count.length > 10 || count.some(value => value === undefined)) return;
    const values = count as number[];
    const step = values[1] - values[0];
    if (Math.abs(step) !== 1 || values.some((value, index) => value !== values[0] + step * index)) return;

    const observation = sequence.length === 1 ? sequence[0] : joinWords(sequence, sequence[0].kind);
    if (observation.textConfidence < 0.64 || observation.timeConfidence < 0.46) return;
    const start = observation.startSeconds;
    const beatIndex = lowerBound(beats, start);
    const beatSeconds = (beats[beatIndex + 1] ?? beats[beatIndex]) - (beats[beatIndex] ?? beats[beatIndex - 1]);
    if (!(beatSeconds >= 0.22 && beatSeconds <= 1.5)) return;
    const tolerance = clamp(beatSeconds * 0.28, 0.08, 0.17);
    if (distanceToGrid(beats, start) > tolerance) return;
    if (sequence.length > 1) {
      const starts = sequence.slice(0, values.length).map(item => item.startSeconds);
      const spacing = (starts.at(-1)! - starts[0]) / (starts.length - 1);
      if (spacing < 0.22 || spacing > 1.5 || starts.some((time, index) =>
        distanceToGrid(beats, time) > tolerance || (index > 0 && Math.abs(time - starts[index - 1] - spacing) > tolerance))) return;
    }
    const lastCue = sequence.at(-1)!.startSeconds;
    const approximateEnd = observation.endSeconds ?? (sequence.length === 1 ? start + (values.length - 1) * beatSeconds : lastCue);
    const entrance = downbeats.slice(lowerBound(downbeats, lastCue - tolerance), lowerBound(downbeats, approximateEnd + beatSeconds * 1.45))
      .find(time => {
        if (sections.some(section => section.kind === 'drop' && Math.abs(section.startSeconds - time) < 0.03)) return true;
        const before = measureWindow(track, Math.max(0, time - 2 * beatSeconds), time);
        const after = measureWindow(track, time, time + 2 * beatSeconds);
        return (before.energy != null && after.energy != null && after.energy - before.energy >= 0.19 && after.energy >= 0.5) ||
          (isolated && sequence.length > 1 && before.vocalActivity != null && after.vocalActivity != null &&
            before.vocalActivity <= 0.24 && after.vocalActivity - before.vocalActivity >= 0.22);
      });
    if (entrance === undefined) return;
    if (!isolated && !ending) return;

    const anchor = priorGrid(downbeats, start + 0.015);
    if (anchor === undefined || start < anchor - 0.015 || start - anchor > beatSeconds * 12 + 0.05) return;
    const structure = (isolated ? 0.83 : 0.40) + (ending ? 0.08 : 0) - (sequence.length === 1 ? 0.12 : 0);
    const marker = event('count-in', observation, structure, anchor);
    if (marker.confidence >= 0.66) results.push(marker);
  };

  for (const kind of ['word', 'line'] as const) {
    const observations = notes.observations.filter(item => item.kind === kind);
    for (let index = 0; index < observations.length; index++) {
      const first = observations[index];
      if (!numbers.has(tokens(first.text).join(' '))) continue;
      const run = [first];
      for (let cursor = index + 1; cursor < observations.length && run.length < 11; cursor++) {
        const next = observations[cursor];
        if (next.startSeconds - run.at(-1)!.startSeconds > 1.6) break;
        const token = tokens(next.text).join(' ');
        if (!numbers.has(token) && !countEndings.has(token)) break;
        run.push(next);
        if (countEndings.has(token)) break;
      }
      const before = observations[index - 1];
      const after = observations[index + run.length];
      const previousEnd = before?.endSeconds ?? before?.startSeconds;
      const end = run.at(-1)!.endSeconds ?? run.at(-1)!.startSeconds;
      const isolated = (previousEnd === undefined || first.startSeconds - previousEnd >= 0.3) &&
        (!after || after.startSeconds - end >= 0.26);
      if (run.length >= 3) add(run, isolated);
      index += run.length - 1;
    }
  }
  for (const observation of notes.observations) {
    if (observation.kind !== 'word') add([observation], true);
  }
  return results.sort((a, b) => b.confidence - a.confidence).filter((marker, index, all) =>
    !all.slice(0, index).some(other => Math.abs(marker.startSeconds - other.startSeconds) < 0.3));
}

function hookEvents(track: MashupTrack, phrases: readonly MashupVocalObservation[], quality: MashupPlanningQuality): MashupVocalEvent[] {
  const { beats, downbeats, sections } = track.analysis;
  if (beats.length < 3 || downbeats.length < 2 || track.analysis.bpmConfidence < MIN_SIGNAL_CONFIDENCE) return [];
  const repeats = new Map<number, MashupVocalEvent>();
  const exact = new Map<string, number[]>();
  const recent: number[] = [];
  const details = phrases.map(phrase => {
    const words = tokens(phrase.text);
    const informative = new Set(words.filter(word => word.length >= 2 && !commonLyrics.has(word) && !numbers.has(word)));
    const start = phrase.startSeconds;
    const bar = priorGrid(downbeats, start);
    const region = sections.find(section => section.startSeconds <= start && start < section.endSeconds &&
      section.kind !== 'intro' && section.kind !== 'outro');
    const measure = measureWindow(track, start, phrase.endSeconds ?? start + 0.45);
    return { words, informative, start, bar, region, measure };
  });
  for (const [index, detail] of details.entries()) {
    if (detail.words.length < 3 || detail.words.length > 20 || detail.informative.size < 2 ||
      detail.bar === undefined || !detail.region || distanceToGrid(beats, detail.start) > 0.22) continue;
    const normalized = detail.words.join(' ');
    const identical = exact.get(normalized) ?? [];
    const comparisons = quality === 'detailed' ? new Set([...identical, ...recent]) : identical;
    for (const previous of comparisons) {
      const other = details[previous];
      if (detail.start - other.start < 8 || !other.region || other.region.startSeconds === detail.region.startSeconds ||
        other.region.kind !== detail.region.kind || other.bar === undefined ||
        Math.abs((detail.start - detail.bar) - (other.start - other.bar)) > 0.25) continue;
      const sameWords = normalized === other.words.join(' ');
      if (!sameWords && (detail.words.length !== other.words.length || detail.words.length < 4 ||
        detail.words.filter((word, position) => word !== other.words[position]).length !== 1)) continue;
      const vocal = detail.measure.vocalActivity;
      const otherVocal = other.measure.vocalActivity;
      const energy = detail.measure.energy;
      const otherEnergy = other.measure.energy;
      const matchingVoice = vocal != null && otherVocal != null && Math.min(vocal, otherVocal) >= 0.28 && Math.abs(vocal - otherVocal) <= 0.18;
      const matchingEnergy = energy != null && otherEnergy != null && Math.min(energy, otherEnergy) >= 0.46 && Math.abs(energy - otherEnergy) <= 0.14;
      if (!matchingVoice && !matchingEnergy) continue;
      for (const occurrence of [previous, index]) {
        const marker = event('hook', phrases[occurrence], sameWords ? 0.81 : 0.67, details[occurrence].bar);
        if (marker.confidence >= 0.65 && marker.confidence > (repeats.get(occurrence)?.confidence ?? 0)) repeats.set(occurrence, marker);
      }
    }
    // Keep the first occurrence and the most recent eight so repeats stay comparable on long recordings.
    exact.set(normalized, identical.length >= 9 ? [identical[0], ...identical.slice(-7), index] : [...identical, index]);
    recent.push(index);
    if (recent.length > 48) recent.shift();
  }
  return [...repeats.values()];
}

function eventIndex(track: MashupTrack, quality: MashupPlanningQuality): EventIndex | undefined {
  const notes = profile(track);
  if (!notes) return undefined;
  const cached = notes.events[quality];
  if (cached) return cached;
  const phrases = phraseObservations(notes);
  const events = [...detectCounts(track, notes), ...hookEvents(track, phrases, quality)];
  for (const phrase of phrases) {
    const bar = priorGrid(track.analysis.downbeats, phrase.startSeconds + 0.015);
    const start = event('phrase-start', phrase, phrase.kind === 'line' ? 0.47 : 0.67,
      bar !== undefined && Math.abs(bar - phrase.startSeconds) <= 0.5 ? bar : undefined);
    if (start.confidence >= 0.52) events.push(start);
    if (phrase.endSeconds !== undefined && phrase.timeConfidence >= 0.55) {
      events.push(event('phrase-end', { ...phrase, startSeconds: phrase.endSeconds, endSeconds: undefined }, 0.67));
    }
  }
  events.sort((a, b) => a.startSeconds - b.startSeconds || b.confidence - a.confidence);
  return notes.events[quality] = { events, starts: events.map(marker => marker.startSeconds) };
}

export function detectVocalEvents(track: MashupTrack, quality: MashupPlanningQuality = 'rapid'): readonly MashupVocalEvent[] {
  return eventIndex(track, quality)?.events ?? [];
}

export const carriesVocals = (stem: MashupClip['stem']) => stem === 'vocals' || stem === 'mix';

export function vocalEvidenceAt(track: MashupTrack, sourceSeconds: number): number | null {
  const notes = profile(track);
  if (!notes || !includesRange(notes.coverage, sourceSeconds, sourceSeconds) || !notes.voiced.starts.length) return null;
  if (includesRange(notes.voiced, sourceSeconds, sourceSeconds)) return 1;
  const bar = lowerBound(track.analysis.downbeats, sourceSeconds + 1e-7) - 1;
  const activity = track.analysis.vocalActivity[bar];
  return activity != null && activity < 0.25 ? activity : null;
}

export function hasTimedVocals(track: MashupTrack): boolean {
  return Boolean(profile(track)?.voiced.starts.length);
}

export function vocalPhraseBoundary(track: MashupTrack, kind: 'phrase-start' | 'phrase-end', start: number, end: number,
  quality: MashupPlanningQuality): MashupVocalEvent | undefined {
  const notes = eventIndex(track, quality);
  if (!notes) return undefined;
  let boundary: MashupVocalEvent | undefined;
  for (let index = lowerBound(notes.starts, start); index < notes.events.length && notes.starts[index] <= end; index++) {
    const marker = notes.events[index];
    if (marker.kind !== kind || marker.confidence < 0.65 || marker.timeConfidence < 0.6) continue;
    if (kind === 'phrase-start') return marker;
    boundary = marker;
  }
  return boundary;
}

export function estimatedVocalBoundary(track: MashupTrack, time: number, edge: 'start' | 'end'): number {
  const { downbeats, energy, vocalActivity, phraseStarts } = track.analysis;
  const index = lowerBound(downbeats, time - 0.035);
  if (Math.abs((downbeats[index] ?? Infinity) - time) > 0.04) return 0;
  const before = vocalActivity[index - 1];
  const after = vocalActivity[index];
  const beforeEnergy = energy[index - 1];
  const afterEnergy = energy[index];
  const direction = edge === 'start' ? 1 : -1;
  const voice = before == null || after == null ? 0 : clamp((after - before) * direction, -0.32, 0.65);
  const dynamics = beforeEnergy == null || afterEnergy == null ? 0 : clamp((afterEnergy - beforeEnergy) * direction, 0, 0.4);
  const outside = edge === 'start' ? before : after;
  const breakInVoice = outside == null ? 0 : clamp(0.25 - outside, 0, 0.25) * 0.3;
  const structural = distanceToGrid(phraseStarts, time) < 0.04 ? 0.05 : 0;
  return voice * 0.52 + dynamics * 0.18 + breakInVoice + structural;
}

/** Move inward on the same beat projection, using a little room for consonants and tails. */
export function vocalClipEdges(track: MashupTrack, start: number, end: number, quality: MashupPlanningQuality) {
  const notes = profile(track);
  if (!notes) return { start, end, timed: false, blocked: false };
  const barIndex = lowerBound(track.analysis.downbeats, start + 0.001);
  const barLength = track.analysis.downbeats[barIndex] - (track.analysis.downbeats[barIndex - 1] ?? start);
  const reach = finite(barLength) ? clamp(barLength, 0.5, 2) : 1.2;
  const inPhrase = (time: number) => Boolean(insideWord(notes, time)) || includesRange(notes.phraseInteriors, time, time);
  const opening = vocalPhraseBoundary(track, 'phrase-start', start - 0.025, Math.min(start + reach, end - 2), quality);
  const closing = vocalPhraseBoundary(track, 'phrase-end', Math.max(end - reach, start + 2), end, quality);
  const followingLine = track.linguistics?.source === 'lrc'
    ? vocalPhraseBoundary(track, 'phrase-start', Math.max(end - reach, start + 2), end + 0.14, quality) : undefined;
  const trimmedStart = opening ? Math.max(start, opening.startSeconds - 0.12) : start;
  const trimmedEnd = closing ? Math.min(end, closing.startSeconds + 0.12) : followingLine ? Math.min(end, followingLine.startSeconds - 0.12) : end;
  return { start: trimmedStart, end: trimmedEnd, timed: Boolean(opening || closing || followingLine),
    blocked: inPhrase(trimmedStart) || inPhrase(trimmedEnd) };
}

function insideWord(notes: LinguisticProfile, time: number): TimedObservation | undefined {
  for (let index = lowerBound(notes.wordStarts, time) - 1; index >= 0 && notes.wordStarts[index] > time - 3; index--) {
    const word = notes.words[index];
    const margin = 0.035 + (1 - word.timeConfidence) * 0.18;
    if (time > word.startSeconds + margin && time < word.endSeconds - margin) return word;
  }
  return undefined;
}

export function wordCut(track: MashupTrack, time: number, boundary: 'start' | 'end') {
  const notes = profile(track);
  const word = notes && insideWord(notes, time);
  if (!notes || !word) return undefined;
  const { downbeats, beats } = track.analysis;
  const limit = boundary === 'start' ? word.startSeconds : word.endSeconds;
  const nearby = (grid: readonly number[]) => boundary === 'start' ? priorGrid(grid, limit) : grid[lowerBound(grid, limit)];
  const suggestion = [nearby(downbeats), nearby(beats)].find(candidate =>
    candidate !== undefined && Math.abs(candidate - time) <= 4 && !insideWord(notes, candidate));
  return { word: word.text, boundary, ...(suggestion === undefined ? {} : { suggestedSourceSeconds: suggestion }) };
}

export function vocalAnchorPreference(track: MashupTrack, start: number, quality: MashupPlanningQuality = 'rapid'): number {
  const notes = eventIndex(track, quality);
  const estimated = estimatedVocalBoundary(track, start, 'start');
  if (!notes) return estimated;
  let preference = 0;
  for (let index = lowerBound(notes.starts, start - 0.04); index < notes.events.length && notes.starts[index] <= start + 8; index++) {
    const marker = notes.events[index];
    if (marker.anchorSeconds === undefined || Math.abs(marker.anchorSeconds - start) > 0.035) continue;
    const weight = marker.kind === 'count-in' ? 0.36 : marker.kind === 'hook' ? 0.26 : 0.11;
    preference = Math.max(preference, weight * marker.confidence);
  }
  return preference + estimated;
}

export function vocalWindowFit(track: MashupTrack, start: number, end: number, quality: MashupPlanningQuality = 'rapid'): number {
  const notes = eventIndex(track, quality);
  if (!notes) return 0;
  let entry = 0;
  let exit = 0;
  for (let index = lowerBound(notes.starts, start - 0.09); index < notes.events.length && notes.starts[index] <= Math.min(start + 8, end); index++) {
    const marker = notes.events[index];
    if (marker.anchorSeconds === undefined || Math.abs(marker.anchorSeconds - start) > 0.035 ||
      (marker.endSeconds !== undefined && marker.endSeconds > end + 0.035)) continue;
    const weight = marker.kind === 'count-in' ? 0.32 : marker.kind === 'hook' ? 0.24 : 0.11;
    entry = Math.max(entry, weight * marker.confidence);
  }
  const margin = 0.36;
  for (let index = lowerBound(notes.starts, end - margin); index < notes.events.length && notes.starts[index] <= end + 0.035; index++) {
    const marker = notes.events[index];
    if (marker.kind === 'phrase-end') exit = Math.max(exit, 0.1 * marker.confidence * (1 - Math.abs(end - marker.startSeconds) / margin));
  }
  return entry + exit - (wordCut(track, start, 'start') ? 0.34 : 0) - (wordCut(track, end, 'end') ? 0.34 : 0);
}
