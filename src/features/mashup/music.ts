import type { Song } from '../../types';
import type { MashupSection, MashupTrack, RawTrackAnalysis } from './types';

export const MIN_PLAYBACK_RATE = 0.88;
export const MAX_PLAYBACK_RATE = 1.12;
export const MAX_PITCH_SEMITONES = 2;
export const MIN_VOCAL_RATE = 0.94;
export const MAX_VOCAL_RATE = 1.06;
export const MAX_VOCAL_PITCH = 1;
export const MIN_SIGNAL_CONFIDENCE = 0.55;

export const clamp = (value: number, minimum: number, maximum: number) => { 'worklet'; return Math.min(maximum, Math.max(minimum, value)); };
export const finite = (value: unknown): value is number => { 'worklet'; return typeof value === 'number' && Number.isFinite(value); };

export function lowerBound(grid: readonly number[], time: number): number {
  let start = 0;
  let end = grid.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (grid[middle] < time) start = middle + 1;
    else end = middle;
  }
  return start;
}

export function distanceToGrid(grid: readonly number[], time: number): number {
  const index = lowerBound(grid, time);
  return Math.min(Math.abs(time - (grid[index - 1] ?? -Infinity)), Math.abs(time - (grid[index] ?? Infinity)));
}

function cleanGrid(values: readonly number[] | undefined, duration: number): number[] {
  return Array.from(new Set((values ?? []).filter(time => finite(time) && time >= 0 && time <= duration))).sort((a, b) => a - b);
}

function barMetrics(grid: readonly number[], rawGrid: readonly number[] | undefined, rawValues: readonly number[] | undefined) {
  const byTime = new Map(rawGrid?.map((time, index) => [time, rawValues?.[index]]));
  return grid.map(time => {
    const value = byTime.get(time);
    return finite(value) && value >= 0 && value <= 255 ? value / 255 : null;
  });
}

function estimateMeter(beats: readonly number[], downbeats: readonly number[]): number | null {
  const counts = new Map<number, number>();
  for (let bar = 0; bar + 1 < downbeats.length; bar++) {
    const count = lowerBound(beats, downbeats[bar + 1] - 0.02) - lowerBound(beats, downbeats[bar] - 0.02);
    if (count >= 2 && count <= 12) counts.set(count, (counts.get(count) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best && best[1] >= 2 && best[1] / (downbeats.length - 1) >= 0.75 ? best[0] : null;
}

export function measureWindow(track: MashupTrack, start: number, end: number) {
  const { downbeats, energy, vocalActivity, bassActivity } = track.analysis;
  const means = [energy, vocalActivity, bassActivity].map(values => {
    let weighted = 0;
    let seconds = 0;
    for (let index = Math.max(0, lowerBound(downbeats, start) - 1); index < downbeats.length && downbeats[index] < end; index++) {
      const overlap = Math.min(end, downbeats[index + 1] ?? track.durationSeconds) - Math.max(start, downbeats[index]);
      const value = values[index];
      if (overlap <= 0 || value == null) continue;
      weighted += overlap * value;
      seconds += overlap;
    }
    return seconds > 0 ? weighted / seconds : null;
  });
  const [meanEnergy, voice, bass] = means;
  return { energy: meanEnergy, vocalActivity: voice, bassActivity: bass,
    density: meanEnergy == null || bass == null ? null : meanEnergy * 0.7 + bass * 0.3 };
}

function sectionRanges(track: MashupTrack, intro: RawTrackAnalysis['intro_secs'], outro: RawTrackAnalysis['outro_secs']): MashupSection[] {
  const { downbeats, energy, phraseStarts } = track.analysis;
  const boundaries = cleanGrid([...(downbeats.length > 0 ? [downbeats[0]] : []), ...phraseStarts, track.durationSeconds], track.durationSeconds);
  const sections: MashupSection[] = [];
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const startSeconds = boundaries[index];
    const endSeconds = boundaries[index + 1];
    const bar = lowerBound(downbeats, startSeconds);
    const before = energy[bar - 1];
    const after = energy[bar];
    const delta = before != null && after != null ? after - before : 0;
    const kind = delta >= 0.19 ? 'rise' : delta <= -0.19 ? 'breakdown' : 'phrase';
    sections.push({ kind, startSeconds, endSeconds, ...measureWindow(track, startSeconds, endSeconds), quality: 'estimated' });
  }
  markPossibleSections(track, sections);
  for (const [kind, range] of [['intro', intro], ['outro', outro]] as const) {
    if (!range || !finite(range[0]) || !finite(range[1]) || range[0] < 0 || range[1] <= range[0] || range[1] > track.durationSeconds + 0.001) continue;
    const [startSeconds, endSeconds] = range;
    sections.push({ kind, startSeconds, endSeconds: Math.min(track.durationSeconds, endSeconds), ...measureWindow(track, startSeconds, endSeconds), quality: 'estimated' });
  }
  return sections.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
}

function markPossibleSections(track: MashupTrack, sections: MashupSection[]): void {
  const { downbeats, energy, vocalActivity, bassActivity } = track.analysis;
  const possibleChoruses: { section: MashupSection; from: number; until: number }[] = [];
  for (const [index, section] of sections.entries()) {
    const from = lowerBound(downbeats, section.startSeconds - 0.02);
    const until = lowerBound(downbeats, section.endSeconds - 0.02);
    if (from >= 2 && until >= from + 2) {
      const before = measureWindow(track, downbeats[from - 2], downbeats[from]);
      const after = measureWindow(track, downbeats[from], downbeats[from + 2] ?? section.endSeconds);
      // A drop requires sustained energy and bass after a quieter break.
      if (before.energy != null && before.bassActivity != null && after.energy != null && after.bassActivity != null &&
        after.energy >= 0.60 && after.energy - before.energy >= 0.24 && after.bassActivity - before.bassActivity >= 0.17) {
        section.kind = 'drop';
        continue;
      }
    }
    if (!(until - from >= 4 && until - from <= 16 && section.energy != null && section.energy >= 0.55 &&
      section.vocalActivity != null && section.vocalActivity >= 0.42 && section.bassActivity != null)) continue;
    const contrast = [sections[index - 1], sections[index + 1]].some(neighbor => neighbor &&
      ((neighbor.energy != null && section.energy! - neighbor.energy >= 0.13) ||
        (neighbor.vocalActivity != null && section.vocalActivity! - neighbor.vocalActivity >= 0.19)));
    if (contrast) possibleChoruses.push({ section, from, until });
  }
  for (const [index, phrase] of possibleChoruses.entries()) {
    const bars = phrase.until - phrase.from;
    for (const previous of possibleChoruses.slice(0, index)) {
      if (previous.until + 2 > phrase.from || previous.until - previous.from !== bars) continue;
      const between = measureWindow(track, downbeats[previous.until], downbeats[phrase.from]);
      const energyContrast = between.energy != null && Math.min(previous.section.energy!, phrase.section.energy!) - between.energy >= 0.10;
      const vocalContrast = between.vocalActivity != null && Math.min(previous.section.vocalActivity!, phrase.section.vocalActivity!) - between.vocalActivity >= 0.17;
      if (!energyContrast && !vocalContrast) continue;
      let difference = 0;
      let observed = 0;
      for (const metrics of [energy, vocalActivity, bassActivity]) {
        for (let offset = 0; offset < bars; offset++) {
          const earlier = metrics[previous.from + offset];
          const later = metrics[phrase.from + offset];
          if (earlier == null || later == null) continue;
          difference += Math.abs(earlier - later);
          observed++;
        }
      }
      if (observed >= bars * 2.5 && difference / observed <= 0.10) {
        previous.section.kind = 'chorus';
        phrase.section.kind = 'chorus';
      }
    }
  }
}

export function toMashupTrack(song: Song, raw: RawTrackAnalysis, hasStems: boolean): MashupTrack {
  const durationSeconds = finite(raw.duration_secs) && raw.duration_secs > 0
    ? raw.duration_secs : finite(song.duration) && song.duration > 0 ? song.duration : 0;
  const beats = cleanGrid(raw.beats_secs, durationSeconds);
  const downbeats = cleanGrid(raw.downbeats_secs, durationSeconds);
  const bpm = finite(raw.bpm) && raw.bpm > 0 ? raw.bpm : null;
  const camelot = typeof raw.camelot === 'string' && /^(?:[1-9]|1[0-2])[AB]$/.test(raw.camelot) ? raw.camelot : null;
  const track: MashupTrack = { song, fingerprint: raw.audio_fingerprint, durationSeconds, hasStems, analysis: {
    version: raw.analyzer_version,
    state: raw.deep_status === 'Complete' && raw.basic_status !== 'Failed' ? 'complete' : bpm || camelot || beats.length || downbeats.length ? 'partial' : 'unknown',
    bpm,
    bpmAlternatives: bpm == null ? [] : [bpm / 2, bpm * 2],
    bpmConfidence: finite(raw.bpm_confidence) ? clamp(raw.bpm_confidence, 0, 1) : 0,
    key: typeof raw.key === 'string' ? raw.key : null,
    camelot,
    keyConfidence: finite(raw.key_confidence) ? clamp(raw.key_confidence, 0, 1) : 0,
    beatsPerBar: estimateMeter(beats, downbeats),
    beats,
    downbeats,
    phraseStarts: cleanGrid(raw.phrase_starts_secs, durationSeconds),
    entryCues: cleanGrid(raw.entry_cues_secs, durationSeconds),
    exitCues: cleanGrid(raw.exit_cues_secs, durationSeconds),
    sections: [],
    energy: barMetrics(downbeats, raw.downbeats_secs, raw.energy),
    vocalActivity: barMetrics(downbeats, raw.downbeats_secs, raw.vocal_activity),
    bassActivity: barMetrics(downbeats, raw.downbeats_secs, raw.bass_activity),
  } };
  track.analysis.sections = sectionRanges(track, raw.intro_secs, raw.outro_secs);
  return track;
}

export function observedBpm(track: MashupTrack, start: number, end: number): number | null {
  const { beats, bpm } = track.analysis;
  const from = lowerBound(beats, start - 0.02);
  const until = lowerBound(beats, end + 0.02);
  const intervals = beats.slice(from + 1, until).map((beat, index) => beat - beats[from + index]).filter(interval => interval >= 0.2 && interval <= 2);
  if (intervals.length < 3) return bpm;
  intervals.sort((a, b) => a - b);
  return 60 / intervals[Math.floor(intervals.length / 2)];
}

export function tempoMatch(target: number | null, source: number | null) {
  'worklet';
  if (target == null || source == null) return null;
  return [1, 0.5, 2].map(factor => ({ factor, rate: target / (source * factor) }))
    .reduce((best, option) => Math.abs(best.rate - 1) <= Math.abs(option.rate - 1) ? best : option);
}

const wheel: Record<'A' | 'B', readonly number[]> = {
  A: [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10], B: [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1],
};

export function shiftedCamelot(camelot: string | null, semitones: number): string | null {
  if (!camelot || !Number.isInteger(semitones)) return null;
  const mode = camelot.at(-1) === 'A' ? 'A' : 'B';
  const root = wheel[mode].indexOf(Number(camelot.slice(0, -1)));
  return root < 0 ? null : `${wheel[mode][(root + semitones + 12) % 12]}${mode}`;
}

export function camelotAffinity(a: string | null, b: string | null): number | null {
  'worklet';
  if (!a || !b) return null;
  const distance = Math.abs(Number(a.slice(0, -1)) - Number(b.slice(0, -1)));
  const steps = Math.min(distance, 12 - distance);
  const sameMode = a.at(-1) === b.at(-1);
  if (steps === 0) return sameMode ? 1 : 0.83;
  if (steps === 1 && sameMode) return 0.83;
  return steps === 2 && sameMode ? 0.45 : 0.10;
}

export function musicalPitch(base: MashupTrack, layer: MashupTrack, baseShift = 0, maximumShift = MAX_PITCH_SEMITONES) {
  const confident = base.analysis.keyConfidence >= MIN_SIGNAL_CONFIDENCE && layer.analysis.keyConfidence >= MIN_SIGNAL_CONFIDENCE;
  const reference = shiftedCamelot(base.analysis.camelot, baseShift);
  if (!confident || !reference || !layer.analysis.camelot) return { semitones: 0, affinity: null };
  return [0, -1, 1, -2, 2].filter(semitones => Math.abs(semitones) <= maximumShift)
    .map(semitones => ({ semitones, affinity: camelotAffinity(reference, shiftedCamelot(layer.analysis.camelot, semitones)) ?? 0 }))
    .reduce((best, option) => best.affinity - Math.abs(best.semitones) * 0.19 >= option.affinity - Math.abs(option.semitones) * 0.19 ? best : option);
}

export function vocalTransformationCost(rate: number, pitch: number) {
  return Math.min(1, Math.abs(Math.log2(rate)) * 5 + Math.abs(pitch) * 0.32);
}
