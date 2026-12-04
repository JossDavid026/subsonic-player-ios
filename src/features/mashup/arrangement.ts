import { camelotAffinity, clamp, distanceToGrid, finite, lowerBound, MAX_PITCH_SEMITONES,
  MAX_PLAYBACK_RATE, measureWindow, MIN_PLAYBACK_RATE, MIN_SIGNAL_CONFIDENCE, observedBpm,
  shiftedCamelot, tempoMatch, vocalTransformationCost } from './music';
import { carriesVocals, hasTimedVocals, vocalEvidenceAt, vocalPhraseBoundary, vocalWindowFit, wordCut } from './linguistics';
import type { MashupArrangement, MashupClip, MashupEvaluation, MashupIssue, MashupPlanningQuality,
  MashupStem, MashupTrack } from './types';

const EPSILON = 0.002;
const ROUNDING_SECONDS = 0.00002;
const SILENT_GAIN = -32;
const stems = new Set<MashupStem>(['mix', 'instrumental', 'vocals', 'drums', 'bass', 'other']);

export const clipEnd = (clip: MashupClip): number => clip.timelineStartSeconds + clip.durationSeconds;
export const sourceEnd = (clip: MashupClip): number => clip.sourceStartSeconds + clip.durationSeconds * clip.playbackRate;
export const sourceAt = (clip: MashupClip, time: number): number => clip.sourceStartSeconds + (time - clip.timelineStartSeconds) * clip.playbackRate;

export function overlap(left: MashupClip, right: MashupClip): number {
  return Math.min(clipEnd(left), clipEnd(right)) - Math.max(left.timelineStartSeconds, right.timelineStartSeconds);
}

export function issue(code: MashupIssue['code'], severity: MashupIssue['severity'], trackId?: string, clipId?: string): MashupIssue {
  return { code, severity, ...(trackId === undefined ? {} : { trackId }), ...(clipId === undefined ? {} : { clipId }) };
}

export function activeLayerCount(clips: readonly MashupClip[]): number {
  const events = clips.flatMap(clip => [[Math.round(clip.timelineStartSeconds * 48_000), 1], [Math.round(clipEnd(clip) * 48_000), -1]]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let peak = 0;
  for (const [, change] of events) {
    active += change;
    peak = Math.max(peak, active);
  }
  return peak;
}

function validAutomation(clip: MashupClip): boolean {
  let last = -1;
  for (const point of clip.automation ?? []) {
    if (!finite(point.timeSeconds) || point.timeSeconds < 0 || point.timeSeconds > clip.durationSeconds + ROUNDING_SECONDS ||
      point.timeSeconds <= last || !finite(point.gainDb) || point.gainDb < -48 || point.gainDb > 6) return false;
    last = point.timeSeconds;
  }
  return true;
}

export function validateMashup(arrangement: MashupArrangement, tracks: readonly MashupTrack[], maximumLayers?: number): MashupIssue[] {
  const issues: MashupIssue[] = [];
  const byId = new Map(tracks.map(track => [track.song.id, track]));
  const clipIds = new Set<string>();
  const represented = new Set<string>();
  if (byId.size !== tracks.length) issues.push(issue('duplicate-track', 'error'));
  if (byId.size < 2 || !byId.has(arrangement.baseId)) issues.push(issue('selection', 'error', arrangement.baseId));
  if (!finite(arrangement.durationSeconds) || arrangement.durationSeconds <= 0 ||
    (arrangement.targetBpm != null && (!finite(arrangement.targetBpm) || arrangement.targetBpm <= 0))) {
    issues.push(issue('invalid-timing', 'error'));
  }
  for (const clip of arrangement.clips) {
    const track = byId.get(clip.trackId);
    if (!track) {
      issues.push(issue('selection', 'error', clip.trackId, clip.id));
      continue;
    }
    if (!clip.id || clipIds.has(clip.id)) issues.push(issue('invalid-timing', 'error', clip.trackId, clip.id));
    clipIds.add(clip.id);
    represented.add(clip.trackId);
    if (clip.fingerprint !== undefined && clip.fingerprint !== track.fingerprint) issues.push(issue('stale-source', 'error', clip.trackId, clip.id));
    if (!stems.has(clip.stem) || (clip.stem !== 'mix' && !track.hasStems)) issues.push(issue('missing-stem', 'error', clip.trackId, clip.id));
    if (![clip.sourceStartSeconds, clip.timelineStartSeconds, clip.durationSeconds, clip.playbackRate, clip.fadeInSeconds, clip.fadeOutSeconds].every(finite) ||
      clip.sourceStartSeconds < 0 || clip.timelineStartSeconds < 0 || clip.durationSeconds <= 0 ||
      clip.fadeInSeconds < 0 || clip.fadeOutSeconds < 0 || clip.fadeInSeconds + clip.fadeOutSeconds > clip.durationSeconds + ROUNDING_SECONDS ||
      clipEnd(clip) > arrangement.durationSeconds + ROUNDING_SECONDS || sourceEnd(clip) > track.durationSeconds + ROUNDING_SECONDS) {
      issues.push(issue('invalid-timing', 'error', clip.trackId, clip.id));
    }
    if (clip.playbackRate < MIN_PLAYBACK_RATE || clip.playbackRate > MAX_PLAYBACK_RATE) issues.push(issue('tempo-conflict', 'error', clip.trackId, clip.id));
    if (!Number.isInteger(clip.pitchSemitones) || Math.abs(clip.pitchSemitones) > MAX_PITCH_SEMITONES) {
      issues.push(issue('harmony-conflict', 'error', clip.trackId, clip.id));
    }
    if (!finite(clip.gainDb) || clip.gainDb < -48 || clip.gainDb > 6 || !validAutomation(clip)) {
      issues.push(issue('invalid-gain', 'error', clip.trackId, clip.id));
    }
  }
  for (const track of tracks) if (!represented.has(track.song.id)) issues.push(issue('unused-track', 'error', track.song.id));
  if (maximumLayers !== undefined && (!Number.isInteger(maximumLayers) || maximumLayers < 1 || activeLayerCount(arrangement.clips) > maximumLayers)) {
    issues.push(issue('layer-capacity', 'error'));
  }
  return issues;
}

export function rhythmicFit(base: MashupClip, baseTrack: MashupTrack, clip: MashupClip, track: MashupTrack): number | null {
  const start = Math.max(clip.timelineStartSeconds, base.timelineStartSeconds);
  const end = Math.min(clipEnd(clip), clipEnd(base));
  if (end - start < 0.15) return null;
  const baseBpm = observedBpm(baseTrack, sourceAt(base, start), sourceAt(base, end));
  const layerBpm = observedBpm(track, sourceAt(clip, start), sourceAt(clip, end));
  const match = tempoMatch(baseBpm == null ? null : baseBpm * base.playbackRate, layerBpm);
  if (!match) return null;
  const speedError = Math.abs(clip.playbackRate / match.rate - 1);
  const slower = match.factor === 2 ? clip : base;
  const faster = slower === clip ? base : clip;
  const grid = slower === clip ? track.analysis.beats : baseTrack.analysis.beats;
  const fastGrid = faster === clip ? track.analysis.beats : baseTrack.analysis.beats;
  if (grid.length < 3 || fastGrid.length < 3) return clamp(0.75 - speedError * 7, 0, 0.75);

  let totalError = 0;
  let samples = 0;
  let missed = 0;
  const referenceBpm = baseBpm == null ? 120 : baseBpm * base.playbackRate;
  const tolerance = clamp(0.24 * 60 / referenceBpm, 0.06, 0.14);
  const lastMeasured = fastGrid[fastGrid.length - 1];
  for (let index = lowerBound(grid, sourceAt(slower, start) - EPSILON); index < grid.length && grid[index] <= sourceAt(slower, end) + EPSILON; index++) {
    const time = slower.timelineStartSeconds + (grid[index] - slower.sourceStartSeconds) / slower.playbackRate;
    const otherTime = sourceAt(faster, time);
    if (otherTime < fastGrid[0] - 0.12 || otherTime > lastMeasured + 0.12) continue;
    const error = distanceToGrid(fastGrid, otherTime) / faster.playbackRate;
    totalError += error;
    if (error > tolerance) missed++;
    samples++;
  }
  if (samples < 3) return clamp(0.70 - speedError * 7, 0, 0.70);
  const phaseError = totalError / samples;
  return clamp(1 - 0.70 * phaseError / tolerance - 0.40 * missed / samples - 4 * speedError, 0, 1);
}

function gainAt(clip: MashupClip, seconds: number): number {
  const points = clip.automation;
  if (!points?.length) return clip.gainDb;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    if (seconds > point.timeSeconds) continue;
    const previous = points[index - 1];
    if (!previous) return clip.gainDb + point.gainDb;
    const progress = (seconds - previous.timeSeconds) / (point.timeSeconds - previous.timeSeconds);
    return clip.gainDb + previous.gainDb + progress * (point.gainDb - previous.gainDb);
  }
  return clip.gainDb + points[points.length - 1].gainDb;
}

function peakGain(clip: MashupClip, start = clip.timelineStartSeconds, end = clipEnd(clip)): number {
  const localStart = start - clip.timelineStartSeconds;
  const localEnd = end - clip.timelineStartSeconds;
  return Math.max(gainAt(clip, localStart), gainAt(clip, localEnd),
    ...(clip.automation ?? []).flatMap(point => point.timeSeconds > localStart && point.timeSeconds < localEnd ? [clip.gainDb + point.gainDb] : []));
}

function vocalStrength(clip: MashupClip, track: MashupTrack, start: number, end: number): number {
  if (peakGain(clip, start, end) <= SILENT_GAIN) return 0;
  if (clip.stem === 'vocals') return 1;
  if (clip.stem !== 'mix') return 0;
  return measureWindow(track, sourceAt(clip, start), sourceAt(clip, end)).vocalActivity ?? 0.65;
}

function voiceAt(clip: MashupClip, track: MashupTrack, seconds: number, detailed: boolean): number {
  const source = sourceAt(clip, seconds);
  const bar = lowerBound(track.analysis.downbeats, source + ROUNDING_SECONDS) - 1;
  const strength = vocalEvidenceAt(track, source) ?? (clip.stem === 'vocals' ? 1 : track.analysis.vocalActivity[bar] ?? 0.65);
  const elapsed = seconds - clip.timelineStartSeconds;
  const gainDb = gainAt(clip, elapsed);
  if (gainDb <= SILENT_GAIN) return 0;
  if (!detailed) return strength;
  const fadeIn = clip.fadeInSeconds > 0 ? elapsed / clip.fadeInSeconds : 1;
  const fadeOut = clip.fadeOutSeconds > 0 ? (clip.durationSeconds - elapsed) / clip.fadeOutSeconds : 1;
  const fade = Math.sin(Math.PI / 2 * clamp(Math.min(fadeIn, fadeOut), 0, 1));
  return strength * clamp(fade * 10 ** ((gainDb + 10) / 20), 0, 1);
}

export function vocalConflictStrength(a: MashupClip, aTrack: MashupTrack, b: MashupClip, bTrack: MashupTrack,
  quality: MashupPlanningQuality = 'rapid', exclude = false): number {
  const shared = overlap(a, b);
  if (!carriesVocals(a.stem) || !carriesVocals(b.stem) || shared <= EPSILON) return 0;
  const detailed = quality === 'detailed';
  if (exclude && !detailed && a.stem === 'vocals' && b.stem === 'vocals') return 1;
  if (shared < 0.25) return 0;
  const start = Math.max(a.timelineStartSeconds, b.timelineStartSeconds);
  const end = Math.min(clipEnd(a), clipEnd(b));
  if (!detailed && !hasTimedVocals(aTrack) && !hasTimedVocals(bTrack)) {
    return vocalStrength(a, aTrack, start, end) >= 0.35 && vocalStrength(b, bTrack, start, end) >= 0.35 ? 1 : 0;
  }
  const samples = Math.min(128, Math.ceil(shared / (detailed ? 0.10 : 0.25)));
  let sum = 0;
  for (let index = 0; index < samples; index++) {
    const time = start + (index + 0.5) * shared / samples;
    const left = voiceAt(a, aTrack, time, detailed);
    const right = voiceAt(b, bTrack, time, detailed);
    if (left >= 0.23 && right >= 0.23) sum += left * right;
  }
  return clamp(sum * shared / samples / clamp(shared * 0.40, 0.25, 1.5), 0, 1);
}

export function conflictingVocals(a: MashupClip, aTrack: MashupTrack, b: MashupClip, bTrack: MashupTrack,
  quality?: MashupPlanningQuality, exclude?: boolean): boolean {
  return vocalConflictStrength(a, aTrack, b, bTrack, quality, exclude) >= 0.35;
}

function vocalResponse(a: MashupClip, aTrack: MashupTrack, b: MashupClip, bTrack: MashupTrack, quality: MashupPlanningQuality): MashupEvaluation['vocalResponse'] {
  if (a.trackId === b.trackId || !carriesVocals(a.stem) || !carriesVocals(b.stem)) return undefined;
  if (a.timelineStartSeconds > b.timelineStartSeconds) return vocalResponse(b, bTrack, a, aTrack, quality);
  if (clipEnd(a) - b.timelineStartSeconds > 0.6 || b.timelineStartSeconds - clipEnd(a) > 1.5) return undefined;
  const callEnd = vocalPhraseBoundary(aTrack, 'phrase-end', Math.max(a.sourceStartSeconds, sourceEnd(a) - 0.65), sourceEnd(a) + 0.015, quality);
  const answerStart = vocalPhraseBoundary(bTrack, 'phrase-start', b.sourceStartSeconds - 0.015, Math.min(sourceEnd(b), b.sourceStartSeconds + 0.65), quality);
  if (!callEnd || !answerStart) return undefined;
  const callEndSeconds = a.timelineStartSeconds + (callEnd.startSeconds - a.sourceStartSeconds) / a.playbackRate;
  const answerStartSeconds = b.timelineStartSeconds + (answerStart.startSeconds - b.sourceStartSeconds) / b.playbackRate;
  const gap = answerStartSeconds - callEndSeconds;
  if (gap < 0.20 || gap > 1.5) return undefined;
  return { callClipId: a.id, answerClipId: b.id, callEndSeconds, answerStartSeconds,
    confidence: Math.min(callEnd.confidence, answerStart.confidence) };
}

function estimatedHeadroom(clips: readonly MashupClip[]): number {
  const changes = clips.flatMap(clip => {
    const peak = 10 ** (peakGain(clip) / 20);
    return [{ time: clip.timelineStartSeconds, change: peak }, { time: clipEnd(clip), change: -peak }];
  }).sort((a, b) => a.time - b.time || a.change - b.change);
  let level = 0;
  let peak = 0;
  for (const { change } of changes) {
    level += change;
    peak = Math.max(peak, level);
  }
  return peak;
}

export function withHeadroom(clips: readonly MashupClip[]): MashupClip[] {
  const peak = estimatedHeadroom(clips);
  const reduction = peak > 0.90 ? 20 * Math.log10(0.90 / peak) : 0;
  return clips.map(clip => ({ ...clip, gainDb: Math.max(-48, clip.gainDb + reduction) }));
}

const densityByStem: Record<MashupStem, number> = { mix: 1, instrumental: 0.82, vocals: 0.30, drums: 0.52, bass: 0.44, other: 0.56 };
const avg = (values: readonly number[], fallback: number) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : fallback;

export function evaluateMashup(arrangement: MashupArrangement, tracks: readonly MashupTrack[], maximumLayers?: number): MashupEvaluation {
  const issues = validateMashup(arrangement, tracks, maximumLayers);
  if (issues.some(problem => problem.severity === 'error')) {
    return { score: 0, rhythm: 0, harmony: 0, vocals: 0, density: 0, continuity: 0, transitions: 0, issues };
  }
  const byId = new Map(tracks.map(track => [track.song.id, track]));
  const baseClips = arrangement.clips.filter(clip => clip.trackId === arrangement.baseId);
  const rhythmScores: number[] = [];
  const harmonyScores: number[] = [];
  const continuityScores: number[] = [];
  const transitionScores: number[] = [];
  const vocalStructure: number[] = [];
  const vocalTransformations: number[] = [];
  const quality = arrangement.quality ?? 'rapid';
  let vocalConflicts = 0;
  let response: MashupEvaluation['vocalResponse'];
  let crowding = 0;
  for (const [index, clip] of arrangement.clips.entries()) {
    const track = byId.get(clip.trackId);
    if (!track || !stems.has(clip.stem)) continue;
    if (arrangement.mode !== 'manual' && carriesVocals(clip.stem) && clip.trackId !== arrangement.baseId) {
      vocalTransformations.push(vocalTransformationCost(clip.playbackRate, clip.pitchSemitones));
    }
    if (clip.stem === 'mix' && !track.hasStems) issues.push(issue('missing-stem', 'warning', clip.trackId, clip.id));
    if (carriesVocals(clip.stem) && track.linguistics) {
      const start = wordCut(track, clip.sourceStartSeconds, 'start');
      const end = wordCut(track, sourceEnd(clip), 'end');
      for (const cut of [start, end]) {
        if (cut) issues.push({ ...issue('word-cut', 'warning', clip.trackId, clip.id), ...cut });
      }
      const fit = vocalWindowFit(track, clip.sourceStartSeconds, sourceEnd(clip), quality);
      if (fit !== 0) vocalStructure.push(fit);
    }
    const base = baseClips.reduce<MashupClip | undefined>((best, value) => !best || overlap(value, clip) > overlap(best, clip) ? value : best, undefined);
    const baseTrack = base && byId.get(base.trackId);
    if (clip.trackId !== arrangement.baseId && base && baseTrack && overlap(base, clip) > 0) {
      const rhythm = rhythmicFit(base, baseTrack, clip, track);
      const uncertain = rhythm == null || Math.min(track.analysis.bpmConfidence, baseTrack.analysis.bpmConfidence) < MIN_SIGNAL_CONFIDENCE;
      rhythmScores.push(rhythm == null ? 0.38 : uncertain ? Math.min(rhythm, 0.69) : rhythm);
      if (uncertain) issues.push(issue('tempo-unknown', 'warning', clip.trackId, clip.id));
      if (rhythm != null && rhythm < 0.60) issues.push(issue('tempo-conflict', 'warning', clip.trackId, clip.id));
      const phase = distanceToGrid(baseTrack.analysis.downbeats, sourceAt(base, clip.timelineStartSeconds));
      const fadeScore = clip.fadeInSeconds >= 0.015 && clip.fadeOutSeconds >= 0.015 ? 1 : 0.45;
      const entryScore = track.analysis.downbeats.length < 2 || baseTrack.analysis.downbeats.length < 2 ? 0.5 :
        (rhythm != null && rhythm >= 0.92 || phase <= 0.08 && distanceToGrid(track.analysis.downbeats, clip.sourceStartSeconds) <= 0.08 ? 1 : 0.40);
      transitionScores.push(fadeScore * 0.35 + entryScore * 0.65);
      if (entryScore < 0.5 || fadeScore < 0.5) issues.push(issue('transition', 'warning', clip.trackId, clip.id));
      const layerEnergy = measureWindow(track, clip.sourceStartSeconds, sourceEnd(clip)).energy;
      const baseEnergy = measureWindow(baseTrack, sourceAt(base, Math.max(base.timelineStartSeconds, clip.timelineStartSeconds)), sourceAt(base, Math.min(clipEnd(base), clipEnd(clip)))).energy;
      const jump = baseEnergy == null || layerEnergy == null ? null : Math.abs(baseEnergy - layerEnergy);
      continuityScores.push(jump == null ? 0.6 : 1 - jump);
      if (jump != null && jump > 0.52) issues.push(issue('energy-change', 'warning', clip.trackId, clip.id));
    }
    for (const previous of arrangement.clips.slice(0, index)) {
      const previousTrack = byId.get(previous.trackId);
      if (!previousTrack || !stems.has(previous.stem)) continue;
      if (track.linguistics && previousTrack.linguistics) {
        const exchange = vocalResponse(clip, track, previous, previousTrack, quality);
        if (exchange && exchange.confidence > (response?.confidence ?? 0)) {
          const gap = exchange.answerStartSeconds - exchange.callEndSeconds;
          const coversGap = [0.2, 0.5, 0.8].some(fraction => {
            const time = exchange.callEndSeconds + gap * fraction;
            return arrangement.clips.some(item => carriesVocals(item.stem) && item.timelineStartSeconds <= time &&
              time < clipEnd(item) && voiceAt(item, byId.get(item.trackId)!, time, quality === 'detailed') >= 0.23);
          });
          if (!coversGap) response = exchange;
        }
      }
      const sharedSeconds = overlap(clip, previous);
      if (sharedSeconds <= EPSILON) continue;
      const conflict = vocalConflictStrength(clip, track, previous, previousTrack, quality, arrangement.vocalStrategy === 'exclude');
      vocalConflicts += conflict;
      if (conflict >= 0.35) {
        if (arrangement.vocalStrategy !== 'overlap') issues.push(issue('vocal-conflict', 'warning', clip.trackId, clip.id));
      }
      if (sharedSeconds < 0.25) continue;
      const combinedDensity = densityByStem[clip.stem] + densityByStem[previous.stem];
      if (combinedDensity > 1.25 && clip.gainDb > -16 && previous.gainDb > -16) {
        crowding += combinedDensity - 1.25;
        issues.push(issue('density', 'warning', clip.trackId, clip.id));
      }
      if (clip.stem === 'drums' || previous.stem === 'drums' || (clip.trackId === previous.trackId && clip.pitchSemitones === previous.pitchSemitones)) continue;
      const confident = Math.min(track.analysis.keyConfidence, previousTrack.analysis.keyConfidence) >= MIN_SIGNAL_CONFIDENCE;
      const affinity = confident ? camelotAffinity(shiftedCamelot(track.analysis.camelot, clip.pitchSemitones),
        shiftedCamelot(previousTrack.analysis.camelot, previous.pitchSemitones)) : null;
      harmonyScores.push(affinity ?? 0.45);
      if (affinity == null) issues.push(issue('harmony-unknown', 'warning', clip.trackId, clip.id));
      else if (affinity < 0.55) issues.push(issue('harmony-conflict', 'warning', clip.trackId, clip.id));
    }
  }
  const rhythm = avg(rhythmScores, 0.55);
  const harmony = avg(harmonyScores, 0.85);
  const vocals = clamp(1 - vocalConflicts * (arrangement.vocalStrategy === 'overlap' ? 0.08 : 0.27) -
    0.2 * avg(vocalTransformations, 0), 0, 1);
  const peak = estimatedHeadroom(arrangement.clips);
  if (peak > 1) issues.push(issue('headroom', 'warning'));
  const density = clamp(1 - crowding * 0.65 - Math.max(0, peak - 1) * 0.3, 0, 1);
  const continuity = avg(continuityScores, 0.60);
  const transitions = avg(transitionScores, 0.55);
  // Phase and tempo drive audibility first. Vocal clashes and key clash cost more
  // than changes in density, energy or entry shape on the same rhythm grid.
  const score = clamp(0.30 * rhythm + 0.21 * harmony + 0.19 * vocals + 0.12 * density + 0.10 * continuity + 0.08 * transitions +
    0.10 * avg(vocalStructure, 0) + (response?.confidence ?? 0) * 0.018, 0, 1);
  return { score, rhythm, harmony, vocals, density, continuity, transitions, issues, ...(response ? { vocalResponse: response } : {}) };
}

export type MashupEdits = Partial<Pick<MashupArrangement, 'baseId' | 'clips' | 'durationSeconds' | 'targetBpm' | 'vocalStrategy'>>;

export function editMashup(arrangement: MashupArrangement, edits: MashupEdits, tracks: readonly MashupTrack[], maximumLayers?: number) {
  const edited = { ...arrangement, ...edits };
  if (edits.clips && edits.durationSeconds === undefined) edited.durationSeconds = Math.max(0, ...edits.clips.map(clipEnd));
  return { arrangement: edited, issues: evaluateMashup(edited, tracks, maximumLayers).issues };
}
