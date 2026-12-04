import { activeLayerCount, clipEnd, conflictingVocals, evaluateMashup, issue, overlap, rhythmicFit,
  sourceAt, sourceEnd, withHeadroom } from './arrangement';
import { combinationSignature, discoveryIdentity, discoveryUsage, recentDiscovery, scopedDiscoverySources } from '../discovery/selection';
import { carriesVocals, estimatedVocalBoundary, vocalAnchorPreference, vocalClipEdges, vocalWindowFit } from './linguistics';
import { camelotAffinity, clamp, distanceToGrid, finite, lowerBound, MAX_PLAYBACK_RATE, MAX_VOCAL_PITCH, MAX_VOCAL_RATE,
  measureWindow, MIN_PLAYBACK_RATE, MIN_SIGNAL_CONFIDENCE, MIN_VOCAL_RATE, musicalPitch, observedBpm, shiftedCamelot,
  tempoMatch, vocalTransformationCost } from './music';
import type { DiscoveryTrack, DiscoverMashupRequest, MashupArrangement, MashupCandidate, MashupClip,
  MashupIssue, MashupPlanningQuality, MashupPlanResult, MashupStem, MashupTrack, PlanMashupRequest } from './types';

export type * from './types';
export { editMashup, evaluateMashup, validateMashup } from './arrangement';
export { toMashupTrack } from './music';
export { combinationSignature } from '../discovery/selection';

const minClipSeconds = 2;
const candidateLimit = 6;
const searchSliceMs = 15;
const phraseBars = [4, 8, 16, 32, 2, 1];
const detailedPhraseBars = [...phraseBars, 3, 6, 12, 24];

function exploration(professional: boolean, quality: MashupPlanningQuality = 'rapid') {
  const detailed = quality === 'detailed';
  return {
    quality, detailed, professional,
    baseStarts: professional ? (detailed ? 7 : 5) : (detailed ? 5 : 3),
    targetStarts: professional ? (detailed ? 11 : 8) : (detailed ? 7 : 4),
    sourceStarts: professional ? (detailed ? 16 : 12) : (detailed ? 10 : 6),
    choicesPerSlot: professional ? (detailed ? 4 : 3) : (detailed ? 3 : 2),
    sourceChoices: professional ? (detailed ? 22 : 16) : (detailed ? 12 : 8),
    beamWidth: professional ? (detailed ? 15 : 10) : (detailed ? 7 : 4),
  };
}

type Exploration = ReturnType<typeof exploration>;

interface Anchor { time: number; bar: number; phrase: boolean }
interface TargetWindow { start: Anchor; duration: number; bars: number | null }
interface Choice { clip: MashupClip; rank: number }
interface Proposal { clips: MashupClip[]; rank: number }
interface RankedProposal { candidate: MashupCandidate; rank: number }
interface RefinementSearch { targets: readonly TargetWindow[]; stems: readonly MashupStem[]; used: readonly MashupClip[] }

type Search<Result> = Generator<void, Result, void>;

function finishSearch<Result>(search: Search<Result>): Result {
  for (let step = search.next(); ; step = search.next()) {
    if (step.done) return step.value;
  }
}

async function finishSearchAsync<Result>(search: Search<Result>, isCurrent: () => void): Promise<Result> {
  const now = () => typeof performance === 'undefined' ? Date.now() : performance.now();
  isCurrent();
  let deadline = now() + searchSliceMs;
  for (let step = search.next(); ; step = search.next()) {
    if (now() >= deadline) {
      // Use a timer, which lets RN process input and paint between search slices.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      isCurrent();
      deadline = now() + searchSliceMs;
    }
    if (step.done) {
      isCurrent();
      return step.value;
    }
  }
}

const clipGain: Record<MashupStem, number> = { mix: -5, instrumental: -5, vocals: -8, drums: -15, bass: -12, other: -11 };
const availableLayerStems = ['vocals', 'other', 'bass', 'drums', 'instrumental'] as const;

function protectVocalClip(clip: MashupClip, track: MashupTrack, quality: MashupPlanningQuality, base = false) {
  const end = sourceEnd(clip);
  const edges = vocalClipEdges(track, clip.sourceStartSeconds, end, quality);
  const durationSeconds = (edges.end - edges.start) / clip.playbackRate;
  if (edges.blocked || durationSeconds < minClipSeconds) return null;
  const timelineStartSeconds = clip.timelineStartSeconds + (edges.start - clip.sourceStartSeconds) / clip.playbackRate;
  const fit = vocalWindowFit(track, clip.sourceStartSeconds, end, quality) + (edges.timed ? 0.26 :
    estimatedVocalBoundary(track, clip.sourceStartSeconds, 'start') + estimatedVocalBoundary(track, end, 'end'));
  return { fit, clip: { ...clip, sourceStartSeconds: edges.start, durationSeconds,
    timelineStartSeconds: base ? clip.timelineStartSeconds : timelineStartSeconds,
    fadeInSeconds: Math.min(clip.fadeInSeconds, 0.055), fadeOutSeconds: Math.min(clip.fadeOutSeconds, 0.11) } };
}

function anchors(track: MashupTrack): Anchor[] {
  if (track.analysis.downbeats.length === 0) {
    return [{ time: track.analysis.sections[0]?.startSeconds ?? 0, bar: -1, phrase: false }];
  }
  return track.analysis.downbeats.map((time, bar) => ({ time, bar,
    phrase: distanceToGrid(track.analysis.phraseStarts, time) < 0.025 ||
      (track.analysis.phraseStarts.length === 0 && bar % 4 === 0) }));
}

function baseClips(base: MashupTrack, request: PlanMashupRequest): MashupClip[] {
  const professional = request.mode === 'professional';
  const search = exploration(professional, request.quality);
  const preferred = request.preferredDurationSeconds ?? Math.max(48, (request.tracks.length - 1) * 8);
  const nominal = clamp(preferred, minClipSeconds, base.durationSeconds);
  const current = clamp(request.basePositionSeconds ?? 0, 0, Math.max(0, base.durationSeconds - Math.min(nominal, base.durationSeconds * 0.6)));
  const { downbeats, sections } = base.analysis;
  const score = (anchor: Anchor) => {
    const structural = sections.some(section => Math.abs(section.startSeconds - anchor.time) <= 0.035 &&
      section.kind !== 'phrase' && section.kind !== 'intro' && section.kind !== 'outro');
    const energy = base.analysis.energy[anchor.bar] ?? 0.55;
    const vocalEntry = base.hasStems ? 0 : vocalAnchorPreference(base, anchor.time, search.quality);
    return (anchor.phrase ? 0.60 : 0) + (structural ? 0.28 : 0) + energy * 0.12 + vocalEntry -
      Math.abs(anchor.time - current) / Math.max(8, nominal * 0.8) - (anchor.time < current - 1 ? 0.15 : 0);
  };
  const starts = anchors(base).filter(anchor => base.durationSeconds - anchor.time >= Math.max(minClipSeconds, nominal * 0.55))
    .map(anchor => ({ anchor, score: score(anchor) })).sort((a, b) => b.score - a.score || a.anchor.time - b.anchor.time)
    .slice(0, search.baseStarts);
  if (starts.length === 0) starts.push({ anchor: { time: current, bar: -1, phrase: false }, score: 0 });
  const baseStems: MashupStem[] = base.hasStems ? professional ? ['instrumental', 'drums'] : ['instrumental'] : ['mix'];
  return starts.flatMap(({ anchor }) => {
    const offsets = professional ? [1, 1.28, 0.82] : [1, 1.18];
    if (search.detailed) offsets.push(0.70, 1.4);
    const durations = offsets.map(factor => {
      const target = Math.min(nominal * factor, base.durationSeconds - anchor.time);
      if (anchor.bar < 0) return target;
      const phraseEnds = (search.detailed ? detailedPhraseBars : phraseBars).filter(bars => bars >= 4)
        .map(bars => downbeats[anchor.bar + bars] - anchor.time)
        .filter(duration => finite(duration) && duration >= target * 0.68 && duration <= target * 1.22);
      const nearestPhrase = phraseEnds.sort((a, b) => Math.abs(target - a) - Math.abs(target - b))[0];
      if (nearestPhrase != null) return nearestPhrase;
      const gridEnd = lowerBound(downbeats, anchor.time + target + 0.01) - 1;
      return downbeats[gridEnd] - anchor.time >= target * 0.70 ? downbeats[gridEnd] - anchor.time : target;
    });
    return [...new Set(durations.map(duration => Math.min(duration, base.durationSeconds - anchor.time)))].flatMap(durationSeconds => baseStems.map(stem => ({
      id: `${base.song.id}:base`, trackId: base.song.id, fingerprint: base.fingerprint, stem,
      sourceStartSeconds: anchor.time, timelineStartSeconds: 0, durationSeconds, playbackRate: 1,
      pitchSemitones: 0, gainDb: clipGain[stem], fadeInSeconds: Math.min(0.08, durationSeconds * 0.08),
      fadeOutSeconds: Math.min(0.30, durationSeconds * 0.12), sync: anchor.bar >= 0 ? 'aligned' as const : 'free' as const,
      sourceBpm: observedBpm(base, anchor.time, anchor.time + durationSeconds) ?? undefined,
    })));
  }).flatMap<MashupClip>(clip => {
    if (clip.durationSeconds < minClipSeconds) return [];
    if (!carriesVocals(clip.stem)) return [clip];
    const protectedClip = protectVocalClip(clip, base, search.quality, true);
    return protectedClip ? [protectedClip.clip] : [];
  });
}

function targetWindows(base: MashupClip, baseTrack: MashupTrack, position: number, count: number, search: Exploration): TargetWindow[] {
  const end = sourceEnd(base);
  const preferredFraction = count === 1 ? 0.22 : 0.15 + 0.48 * position / (count - 1);
  const preferred = base.sourceStartSeconds + base.durationSeconds * preferredFraction;
  const minStart = base.sourceStartSeconds + Math.min(base.durationSeconds * 0.12, 3);
  const maxStart = end - Math.min(10, Math.max(minClipSeconds, base.durationSeconds * 0.25));
  const eligible = anchors(baseTrack).filter(anchor => anchor.time >= minStart && anchor.time <= maxStart);
  const distance = (anchor: Anchor) => Math.abs(anchor.time - preferred) - (anchor.phrase ? 2 : 0);
  eligible.sort((a, b) => distance(a) - distance(b) || a.time - b.time);
  const local = eligible.slice(0, search.targetStarts);
  const chronological = [...eligible].sort((a, b) => a.time - b.time);
  for (const index of [0, Math.floor(chronological.length / 2), chronological.length - 1]) {
    const anchor = chronological[index];
    if (anchor && !local.includes(anchor)) local.push(anchor);
  }
  if (local.length === 0) local.push({ time: Math.min(maxStart, preferred), bar: -1, phrase: false });
  const maxLength = Math.min(base.durationSeconds * 0.70, (search.professional ? 36 : 27) + (search.detailed ? 8 : 0));
  return local.flatMap<TargetWindow>(start => {
    const measured = (search.detailed ? detailedPhraseBars : phraseBars).flatMap(bars => {
      if (start.bar < 0) return [];
      const until = baseTrack.analysis.downbeats[start.bar + bars];
      if (!finite(until) || until > end + 0.001 || until - start.time < minClipSeconds || until - start.time > maxLength) return [];
      return [{ start, duration: until - start.time, bars }];
    });
    if (measured.length) return measured;
    const duration = Math.min(end - start.time, maxLength, 8);
    return duration >= minClipSeconds ? [{ start, duration, bars: null }] : [];
  });
}

function* sourceAnchors(track: MashupTrack, stem: MashupStem, search: Exploration): Search<Anchor[]> {
  const { entryCues, exitCues, sections } = track.analysis;
  const ranked: { anchor: Anchor; rank: number }[] = [];
  for (const [index, anchor] of anchors(track).entries()) {
    if (index % 24 === 0) yield;
    if (track.durationSeconds - anchor.time < minClipSeconds) continue;
    const measures = measureWindow(track, anchor.time, Math.min(track.durationSeconds, anchor.time + 8));
    const roleFit = stem === 'vocals' ? measures.vocalActivity ?? 0.4 : stem === 'bass' ? measures.bassActivity ?? 0.45 : measures.energy ?? 0.55;
    const section = sections.find(item => item.kind !== 'phrase' && Math.abs(item.startSeconds - anchor.time) < 0.025);
    const special = section && (section.kind === 'chorus' || section.kind === 'drop') ? 0.25 : section ? 0.14 : 0;
    const cue = distanceToGrid(entryCues, anchor.time) < 0.025 || distanceToGrid(exitCues, anchor.time) < 0.025;
    const vocalEntry = carriesVocals(stem) ? vocalAnchorPreference(track, anchor.time, search.quality) : 0;
    ranked.push({ anchor, rank: roleFit + (anchor.phrase ? 0.3 : 0) + special + (cue ? 0.06 : 0) + vocalEntry });
  }
  return ranked.sort((a, b) => b.rank - a.rank || a.anchor.time - b.anchor.time)
    .slice(0, search.sourceStarts).map(item => item.anchor);
}

function syncedLayer(base: MashupClip, baseTrack: MashupTrack, track: MashupTrack, source: Anchor, target: TargetWindow,
  referenceBpm: number | null, sourceBpm: number | null): MashupClip | null {
  const match = tempoMatch(referenceBpm, sourceBpm);
  if (match && (match.rate < MIN_PLAYBACK_RATE - 1e-8 || match.rate > MAX_PLAYBACK_RATE + 1e-8)) return null;
  let playbackRate = match?.rate ?? 1;
  let durationSeconds = target.duration;
  const baseMeter = baseTrack.analysis.beatsPerBar;
  const layerMeter = track.analysis.beatsPerBar;
  if (target.bars && source.bar >= 0 && match && baseMeter && layerMeter) {
    const barCount = target.bars * baseMeter / (layerMeter * match.factor);
    const sourceEnd = track.analysis.downbeats[source.bar + barCount];
    if (!Number.isInteger(barCount) || barCount <= 0 || !finite(sourceEnd)) return null;
    playbackRate = (sourceEnd - source.time) / durationSeconds;
    if (playbackRate < MIN_PLAYBACK_RATE - 1e-8 || playbackRate > MAX_PLAYBACK_RATE + 1e-8) return null;
    playbackRate = clamp(playbackRate, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE);
  } else if (!match && durationSeconds > 8) {
    return null;
  }
  if (source.time + durationSeconds * playbackRate > track.durationSeconds + 0.00001) {
    if (target.bars && source.bar >= 0) return null;
    durationSeconds = Math.min(durationSeconds, (track.durationSeconds - source.time) / playbackRate);
  }
  if (durationSeconds < minClipSeconds) return null;
  return {
    id: `${track.song.id}:layer`, trackId: track.song.id, fingerprint: track.fingerprint, stem: 'mix',
    sourceStartSeconds: source.time, timelineStartSeconds: target.start.time - base.sourceStartSeconds,
    durationSeconds, playbackRate: clamp(playbackRate, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE), pitchSemitones: 0, gainDb: 0,
    fadeInSeconds: 0.075, fadeOutSeconds: 0.14,
    sync: match && source.bar >= 0 && target.start.bar >= 0 &&
      Math.min(baseTrack.analysis.bpmConfidence, track.analysis.bpmConfidence) >= MIN_SIGNAL_CONFIDENCE ? 'aligned' : match ? 'estimated' : 'free',
    ...(sourceBpm == null ? {} : { sourceBpm }),
  };
}

function* layerOptions(base: MashupClip, baseTrack: MashupTrack, track: MashupTrack, position: number, count: number,
  search: Exploration, refinement?: RefinementSearch): Search<Choice[]> {
  const targets = (refinement?.targets ?? targetWindows(base, baseTrack, position, count, search)).map(target => ({ target,
    referenceBpm: observedBpm(baseTrack, target.start.time, target.start.time + target.duration) }));
  const preferredStart = refinement ? (refinement.targets[0]?.start.time ?? base.sourceStartSeconds) - base.sourceStartSeconds :
    base.durationSeconds * (count === 1 ? 0.22 : 0.15 + 0.48 * position / (count - 1));
  const choices: Choice[] = [];
  interface MeasuredWindow { clip: MashupClip; metrics: ReturnType<typeof measureWindow>; rhythm?: number | null }
  const sourceTempos = new Map<string, number | null>();
  const windows = new Map<string, MeasuredWindow | null>();
  const choicesOfStem: readonly MashupStem[] = refinement?.stems ?? (track.hasStems ? availableLayerStems : ['mix']);
  for (const stem of choicesOfStem) {
    const voice = carriesVocals(stem);
    const pitch = musicalPitch(baseTrack, track, base.pitchSemitones, voice ? MAX_VOCAL_PITCH : undefined);
    if (stem !== 'drums' && base.stem !== 'drums' && pitch.affinity != null && pitch.affinity < 0.55) continue;
    const ranked: (Choice & { window: MeasuredWindow })[] = [];
    const sources = yield* sourceAnchors(track, stem, search);
    for (const source of sources) {
      yield;
      for (const [index, { target, referenceBpm }] of targets.entries()) {
        const key = `${source.bar}:${index}`;
        if (!windows.has(key)) {
          const tempoKey = `${source.bar}:${target.duration}`;
          if (!sourceTempos.has(tempoKey)) {
            sourceTempos.set(tempoKey, observedBpm(track, source.time, Math.min(track.durationSeconds, source.time + target.duration)));
          }
          const clip = syncedLayer(base, baseTrack, track, source, target, referenceBpm, sourceTempos.get(tempoKey) ?? null);
          windows.set(key, clip ? { clip, metrics: measureWindow(track, clip.sourceStartSeconds, sourceEnd(clip)) } : null);
        }
        const window = windows.get(key);
        if (!window) continue;
        if (voice && (window.clip.playbackRate < MIN_VOCAL_RATE - 1e-8 || window.clip.playbackRate > MAX_VOCAL_RATE + 1e-8)) continue;
        const { metrics } = window;
        if (stem === 'vocals' && (refinement ? (metrics.vocalActivity ?? 0) < 0.42 : metrics.vocalActivity != null && metrics.vocalActivity < 0.19)) continue;
        if (refinement && stem !== 'vocals' && (metrics.energy ?? 0) < 0.32) continue;
        const original = { ...window.clip, stem, pitchSemitones: stem === 'drums' || base.stem === 'drums' ? 0 : pitch.semitones,
          gainDb: clipGain[stem], fadeInSeconds: stem === 'drums' ? 0.025 : 0.075, fadeOutSeconds: stem === 'drums' ? 0.04 : 0.14 };
        const protectedClip = voice ? protectVocalClip(original, track, search.quality) : { clip: original, fit: 0 };
        if (!protectedClip) continue;
        const { clip, fit: vocalFit } = protectedClip;
        if (refinement?.used.some(previous =>
          Math.min(sourceEnd(previous), sourceEnd(clip)) - Math.max(previous.sourceStartSeconds, clip.sourceStartSeconds) > 0.01)) continue;
        if (stem === 'mix' && (clip.durationSeconds > 8 || sourceEnd(clip) - clip.sourceStartSeconds > track.durationSeconds * 0.75)) continue;
        const fit = stem === 'mix' ? -0.22 : stem === 'vocals' ? 0.14 + (metrics.vocalActivity ?? 0.35) * 0.25 :
          stem === 'drums' ? (base.stem === 'drums' ? -0.18 : -0.07) :
            stem === 'instrumental' ? (base.stem === 'drums' ? 0.18 : -0.15) :
              stem === 'bass' ? (metrics.bassActivity ?? 0.45) * 0.14 : (metrics.energy ?? 0.48) * 0.13;
        const structure = (source.phrase ? 0.10 : 0) + (target.start.phrase ? 0.10 : 0) +
          (target.bars != null && target.bars >= 4 ? 0.18 : 0);
        const length = Math.min(clip.durationSeconds / 20, 1) * 0.12;
        const spread = Math.abs(clip.timelineStartSeconds - preferredStart) / base.durationSeconds;
        const transformation = voice ? 0.46 * vocalTransformationCost(clip.playbackRate, clip.pitchSemitones) : Math.abs(clip.pitchSemitones) * 0.025;
        const rank = fit + structure + length + vocalFit - 0.44 * spread - transformation;
        ranked.push({ clip, rank, window });
      }
    }
    ranked.sort((a, b) => b.rank - a.rank || a.clip.sourceStartSeconds - b.clip.sourceStartSeconds);
    const sampled: Choice[] = [];
    for (const choice of ranked) {
      // Keep different timeline slots in the search, so one busy entry cannot
      // exhaust every option for a layer when voices need to alternate.
      if (sampled.filter(item => Math.abs(item.clip.timelineStartSeconds - choice.clip.timelineStartSeconds) < 0.05).length >= search.choicesPerSlot) continue;
      const trimmed = Math.abs(choice.clip.sourceStartSeconds - choice.window.clip.sourceStartSeconds) > 0.001 ||
        Math.abs(choice.clip.durationSeconds - choice.window.clip.durationSeconds) > 0.001;
      const rhythm = trimmed ? rhythmicFit(base, baseTrack, choice.clip, track) :
        choice.window.rhythm === undefined ? (choice.window.rhythm = rhythmicFit(base, baseTrack, choice.clip, track)) : choice.window.rhythm;
      if (rhythm != null && rhythm < 0.55) continue;
      sampled.push({ clip: choice.clip, rank: choice.rank + (rhythm ?? 0.4) * 0.3 });
      if (sampled.length >= search.sourceChoices) break;
    }
    choices.push(...sampled);
    yield;
  }
  return choices.sort((a, b) => b.rank - a.rank);
}

function compatibleChoice(clip: MashupClip, chosen: readonly MashupClip[], byId: ReadonlyMap<string, MashupTrack>, request: PlanMashupRequest): boolean {
  if (request.maximumLayers != null && activeLayerCount([...chosen, clip]) > request.maximumLayers) return false;
  for (const other of chosen) {
    const shared = overlap(clip, other);
    const exclude = request.vocalStrategy === 'exclude';
    if (shared <= 0.002) continue;
    const track = byId.get(clip.trackId)!;
    const previous = byId.get(other.trackId)!;
    if (request.vocalStrategy !== 'overlap' && conflictingVocals(clip, track, other, previous, request.quality, exclude)) return false;
    if (shared < 0.25) continue;
    if (clip.stem === 'drums' && other.stem === 'drums') return false;
    if (clip.stem !== 'drums' && other.stem !== 'drums' && Math.min(track.analysis.keyConfidence, previous.analysis.keyConfidence) >= MIN_SIGNAL_CONFIDENCE) {
      const affinity = camelotAffinity(shiftedCamelot(track.analysis.camelot, clip.pitchSemitones), shiftedCamelot(previous.analysis.camelot, other.pitchSemitones));
      if (affinity != null && affinity < 0.55) return false;
    }
  }
  return true;
}

function duckedBase(clips: readonly MashupClip[]): MashupClip[] {
  const [base, ...layers] = clips;
  const voices = layers.filter(clip => clip.stem === 'vocals').sort((a, b) => a.timelineStartSeconds - b.timelineStartSeconds);
  if (!voices.length) return [...clips];
  const windows: [number, number][] = [];
  for (const voice of voices) {
    const start = voice.timelineStartSeconds;
    const previous = windows[windows.length - 1];
    if (previous && start < previous[1] + 0.30) previous[1] = Math.max(previous[1], clipEnd(voice));
    else windows.push([start, clipEnd(voice)]);
  }
  const points: [number, number][] = [[0, 0], ...windows.flatMap<[number, number]>(([start, voiceEnd]) => {
    const end = Math.min(base.durationSeconds, voiceEnd);
    const release = Math.min(base.durationSeconds, end + 0.18);
    const envelope: [number, number][] = [[Math.max(0, start - 0.12), 0], [start, -2.5], [end, -2.5]];
    if (release > end + 0.00002) envelope.push([release, 0]);
    return envelope;
  })];
  return [{ ...base, automation: [...new Map(points).entries()].map(([timeSeconds, gainDb]) => ({ timeSeconds, gainDb })) }, ...layers];
}

function withOverlapGains(clips: readonly MashupClip[], strategy: PlanMashupRequest['vocalStrategy']): MashupClip[] {
  if (strategy !== 'overlap') return [...clips];
  return clips.map((clip, index) => clip.stem === 'vocals' && clips.slice(0, index).some(other => other.stem === 'vocals' && overlap(clip, other) > 0.25) ?
    { ...clip, gainDb: clip.gainDb - 4 } : clip);
}

export function arrangementSignature(arrangement: MashupArrangement): string {
  const quantize = (value: number, precision = 1_000) => Math.round(value * precision) / precision;
  const clips = arrangement.clips.map(clip => JSON.stringify([
    clip.fingerprint || clip.trackId, clip.stem, quantize(clip.sourceStartSeconds), quantize(clip.timelineStartSeconds),
    quantize(clip.durationSeconds), quantize(clip.playbackRate), clip.pitchSemitones, quantize(clip.gainDb, 10),
    quantize(clip.fadeInSeconds), quantize(clip.fadeOutSeconds), clip.automation?.map(point => [quantize(point.timeSeconds), quantize(point.gainDb, 10)]),
  ])).sort();
  return JSON.stringify([arrangement.baseId, arrangement.vocalStrategy ?? 'alternate', arrangement.targetBpm, quantize(arrangement.durationSeconds), clips]);
}

export function arrangementContentSignature(arrangement: MashupArrangement): string {
  const quarterSeconds = (value: number) => Math.round(value * 4);
  const clips = arrangement.clips.map(clip => JSON.stringify([
    clip.fingerprint || clip.trackId, clip.stem, quarterSeconds(clip.sourceStartSeconds), quarterSeconds(sourceEnd(clip)),
    quarterSeconds(clip.timelineStartSeconds), quarterSeconds(clipEnd(clip)),
  ])).sort();
  return JSON.stringify(['clips', arrangement.baseId, clips]);
}

function planCandidate(arrangement: MashupArrangement, request: PlanMashupRequest): MashupCandidate {
  const planned = request.quality === undefined ? arrangement : { ...arrangement, quality: request.quality };
  return { arrangement: planned, evaluation: evaluateMashup(planned, request.tracks, request.maximumLayers), signature: arrangementSignature(planned) };
}

function planIssues(issues: readonly MashupIssue[]): MashupPlanResult {
  return { candidates: [], issues };
}

function retryPenalty(candidate: MashupCandidate, previous: MashupCandidate | undefined): number {
  if (!previous) return 0;
  const weakClips = new Set(previous.evaluation.issues.flatMap(problem => problem.clipId ? [problem.clipId] : []));
  const repeated = candidate.arrangement.clips.map(clip => {
    const old = previous.arrangement.clips.find(item => item.trackId === clip.trackId && item.id === clip.id);
    if (!old || clip.stem !== old.stem || Math.abs(old.timelineStartSeconds - clip.timelineStartSeconds) >= 1 ||
      Math.abs(old.sourceStartSeconds - clip.sourceStartSeconds) >= 1 || Math.abs(old.durationSeconds - clip.durationSeconds) >= 1) return 0;
    return weakClips.has(old.id) ? 0.06 : 0.025;
  }).reduce<number>((sum, penalty) => sum + penalty, 0);
  const repeatedIssues = candidate.evaluation.issues.filter(problem => previous.evaluation.issues.some(old => old.code === problem.code && old.trackId === problem.trackId)).length;
  return Math.min(repeated + repeatedIssues * 0.012, 0.25);
}

function responseWindows(base: MashupClip, track: MashupTrack, layers: readonly MashupClip[]): TargetWindow[] {
  const gaps: { start: number; end: number }[] = [];
  let nextStart = base.timelineStartSeconds + Math.min(3, base.durationSeconds * 0.12);
  for (const layer of [...layers].sort((a, b) => a.timelineStartSeconds - b.timelineStartSeconds)) {
    if (layer.timelineStartSeconds > nextStart) gaps.push({ start: nextStart, end: layer.timelineStartSeconds });
    nextStart = Math.max(nextStart, clipEnd(layer));
  }
  const naturalEnd = clipEnd(base);
  if (naturalEnd > nextStart) gaps.push({ start: nextStart, end: naturalEnd });

  const bars = anchors(track);
  const { downbeats } = track.analysis;
  return gaps.flatMap(gap => {
    const first = sourceAt(base, gap.start);
    const end = sourceAt(base, gap.end);
    const windows: TargetWindow[] = [];
    for (let index = lowerBound(downbeats, first - 0.00001); index < downbeats.length && downbeats[index] < end; index++) {
      const start = bars[index];
      const duration = downbeats[index + 4] - start.time;
      if (finite(duration) && duration >= minClipSeconds && start.time + duration <= end + 0.00001) windows.push({ start, duration, bars: 4 });
    }
    windows.sort((a, b) => Number(b.start.phrase) - Number(a.start.phrase) || a.start.time - b.start.time);
    return windows.slice(0, 2);
  }).slice(0, 8);
}

function fillWindows(track: MashupTrack, windows: readonly TargetWindow[]): TargetWindow[] {
  return windows.filter(window => {
    const start = window.start.time;
    const end = start + window.duration;
    const current = measureWindow(track, start, end);
    if (current.density == null || current.density > 0.54 || current.energy == null) return false;
    const before = measureWindow(track, Math.max(0, start - window.duration), start).energy;
    const after = measureWindow(track, end, Math.min(track.durationSeconds, end + window.duration)).energy;
    return Math.max(before ?? 0, after ?? 0) - current.energy >= 0.14;
  });
}

function* refineProposal(original: RankedProposal, request: PlanMashupRequest, baseTrack: MashupTrack,
  byId: ReadonlyMap<string, MashupTrack>): Search<RankedProposal[]> {
  const { candidate } = original;
  const [base, ...layers] = candidate.arrangement.clips;
  const slots = responseWindows(base, baseTrack, layers);
  if (slots.length === 0) return [];
  const fills = fillWindows(baseTrack, slots);
  const professional = request.mode === 'professional';
  const search = exploration(professional, request.quality);
  const refinements: RankedProposal[] = [];
  for (const [position, track] of request.tracks.entries()) {
    if (!track.hasStems || track.song.id === request.baseId) continue;
    const used = layers.filter(layer => layer.trackId === track.song.id);
    const vocal = yield* layerOptions(base, baseTrack, track, position, request.tracks.length, search, { targets: slots, stems: ['vocals'], used });
    const support = fills.length === 0 ? [] : yield* layerOptions(base, baseTrack, track, position, request.tracks.length, search,
      { targets: fills, stems: base.stem === 'drums' ? ['bass', 'other'] : ['bass', 'drums'], used });
    for (const { clip, rank } of [...vocal.slice(0, professional ? 3 : 1), ...support.slice(0, professional ? 2 : 1)]) {
      yield;
      const extra = { ...clip, id: `${track.song.id}:return-${used.length}`, gainDb: clip.gainDb - (clip.stem === 'vocals' ? 2 : 3) };
      if (extra.sync !== 'aligned' || !compatibleChoice(extra, candidate.arrangement.clips, byId, request)) continue;
      if (layers.some(layer => overlap(extra, layer) > 0.00002)) continue;
      const clips = withHeadroom(duckedBase([...candidate.arrangement.clips, extra]));
      const revised = planCandidate({ ...candidate.arrangement, clips }, request);
      const qualityChange = revised.evaluation.score - candidate.evaluation.score;
      if (qualityChange < -0.025 || revised.evaluation.rhythm + 0.025 < candidate.evaluation.rhythm ||
        revised.evaluation.density + 0.015 < candidate.evaluation.density ||
        revised.evaluation.issues.some(problem => problem.severity === 'error' ||
          (problem.clipId === extra.id && (problem.code === 'tempo-conflict' || problem.code === 'harmony-conflict' || problem.code === 'vocal-conflict')))) continue;
      // Give a brief answer or fill credit for occupying previously uncovered
      // phrase time, while keeping the base arrangement's quality criteria.
      const coverage = 0.04 * Math.min(1, 5 * extra.durationSeconds / base.durationSeconds);
      const importance = 0.012 * Math.min(1, rank);
      const penalty = retryPenalty(revised, request.previous) - retryPenalty(candidate, request.previous);
      refinements.push({ candidate: revised, rank: original.rank + qualityChange + coverage + importance - penalty });
    }
  }
  return refinements.sort((a, b) => b.rank - a.rank);
}

function* refinePlans(originals: readonly RankedProposal[], request: PlanMashupRequest, baseTrack: MashupTrack,
  byId: ReadonlyMap<string, MashupTrack>): Search<RankedProposal[]> {
  const professional = request.mode === 'professional';
  const refined: RankedProposal[] = [];
  for (const original of originals.slice(0, professional ? 3 : 1)) {
    const proposals = yield* refineProposal(original, request, baseTrack, byId);
    refined.push(...proposals.slice(0, professional ? 3 : 2));
  }
  if (professional && refined.length) {
    refined.sort((a, b) => b.rank - a.rank);
    const secondRound = yield* refineProposal(refined[0], request, baseTrack, byId);
    refined.push(...secondRound.slice(0, 2));
  }
  return refined;
}

function* manualDraft(request: PlanMashupRequest, baseTrack: MashupTrack, layers: readonly MashupTrack[]): Search<MashupCandidate | undefined> {
  const base = baseClips(baseTrack, request)[0];
  if (!base || !request.tracks.some(track => track.hasStems)) return undefined;
  const clips = [base];
  const search = exploration(false, request.quality);
  for (const [index, track] of layers.entries()) {
    const stem: MashupStem = track.hasStems ? 'other' : 'mix';
    const [anchor] = yield* sourceAnchors(track, stem, search);
    const target = targetWindows(base, baseTrack, index, layers.length, search)[0];
    const sourceStartSeconds = anchor?.time ?? 0;
    const timelineStartSeconds = (target?.start.time ?? base.sourceStartSeconds) - base.sourceStartSeconds;
    const durationSeconds = Math.min(8, base.durationSeconds - timelineStartSeconds, track.durationSeconds - sourceStartSeconds);
    if (durationSeconds <= 0) continue;
    clips.push({ id: `${track.song.id}:layer`, trackId: track.song.id, fingerprint: track.fingerprint, stem, sourceStartSeconds,
      timelineStartSeconds, durationSeconds, playbackRate: 1, pitchSemitones: 0, gainDb: clipGain[stem], fadeInSeconds: durationSeconds * 0.02,
      fadeOutSeconds: durationSeconds * 0.025, sync: 'free', sourceBpm: track.analysis.bpm ?? undefined });
  }
  const arrangement: MashupArrangement = { mode: 'manual', baseId: request.baseId, clips: withHeadroom(clips),
    durationSeconds: base.durationSeconds, targetBpm: base.sourceBpm ?? baseTrack.analysis.bpm,
    vocalStrategy: request.vocalStrategy ?? 'alternate', selectionOrigin: 'user' };
  const candidate = planCandidate(arrangement, request);
  return candidate.evaluation.issues.some(problem => problem.severity === 'error') ? undefined : candidate;
}

function* planSearch(request: PlanMashupRequest): Search<MashupPlanResult> {
  const byId = new Map(request.tracks.map(track => [track.song.id, track]));
  const baseTrack = byId.get(request.baseId);
  if (request.tracks.length !== byId.size) return planIssues([issue('duplicate-track', 'error')]);
  if (byId.size < 2 || !baseTrack) return planIssues([issue('selection', 'error', request.baseId)]);
  const badSource = request.tracks.filter(track => !track.fingerprint || !finite(track.durationSeconds) || track.durationSeconds <= 0);
  if (badSource.length) return planIssues(badSource.map(track => issue('stale-source', 'error', track.song.id)));
  const excluded = new Set(request.excludeSignatures);
  if (request.previous) excluded.add(arrangementContentSignature(request.previous.arrangement));
  const allowed = (candidate: MashupCandidate) => !excluded.has(candidate.signature) &&
    !excluded.has(arrangementContentSignature(candidate.arrangement));
  const vocalStrategy = request.vocalStrategy ?? 'alternate';
  if (request.mode === 'manual' && request.manualClips !== undefined) {
    const clips = [...request.manualClips];
    const candidate = planCandidate({ mode: request.mode, baseId: request.baseId, clips, durationSeconds: Math.max(0, ...clips.map(clipEnd)),
      targetBpm: baseTrack.analysis.bpm, vocalStrategy, selectionOrigin: 'user' }, request);
    if (candidate.evaluation.issues.some(problem => problem.severity === 'error')) return planIssues(candidate.evaluation.issues);
    return allowed(candidate) ? { candidates: [candidate], issues: [] } : planIssues([issue('alternatives-exhausted', 'warning')]);
  }
  const layers = request.tracks.filter(track => track.song.id !== request.baseId);
  const missingStems = layers.filter(track => !track.hasStems);
  if (!request.tracks.some(track => track.hasStems)) return planIssues(missingStems.map(track => issue('missing-stem', 'error', track.song.id)));
  if (request.maximumLayers !== undefined && (!Number.isInteger(request.maximumLayers) || request.maximumLayers < 2)) {
    return planIssues([issue('layer-capacity', 'error')]);
  }
  const professional = request.mode === 'professional';
  const search = exploration(professional, request.quality);
  const starts = baseClips(baseTrack, request);
  const solutions = new Map<string, RankedProposal>();
  const diagnostics = new Map<string, MashupIssue>();
  const orders = professional && layers.length > 1 ? [layers, [...layers].reverse()] : [layers];
  for (const [baseIndex, base] of starts.entries()) {
    yield;
    for (const order of orders) {
      let beam: Proposal[] = [{ clips: [base], rank: 0 }];
      for (const [position, track] of order.entries()) {
        const options = yield* layerOptions(base, baseTrack, track, position, order.length, search);
        if (!options.length) {
          const tempos = tempoMatch(base.sourceBpm ?? baseTrack.analysis.bpm, track.analysis.bpm);
          const minRate = track.hasStems ? MIN_PLAYBACK_RATE : MIN_VOCAL_RATE;
          const maxRate = track.hasStems ? MAX_PLAYBACK_RATE : MAX_VOCAL_RATE;
          const code = tempos && (tempos.rate < minRate || tempos.rate > maxRate) ? 'tempo-conflict' :
            !tempos ? 'tempo-unknown' : 'invalid-timing';
          diagnostics.set(track.song.id, issue(code, 'error', track.song.id));
          beam = [];
          break;
        }
        const next: Proposal[] = [];
        for (const state of beam) {
          yield;
          for (const { clip, rank } of options) {
            if (!compatibleChoice(clip, state.clips, byId, { ...request, vocalStrategy })) continue;
            const extraDensity = state.clips.slice(1).reduce((penalty, current) => penalty + Math.max(0, overlap(clip, current)) *
              (current.stem === clip.stem ? 0.016 : 0.006), 0);
            next.push({ clips: [...state.clips, clip], rank: state.rank + rank - extraDensity });
          }
        }
        beam = next.sort((a, b) => b.rank - a.rank).slice(0, search.beamWidth);
        if (!beam.length) {
          diagnostics.set(track.song.id, issue(request.maximumLayers != null ? 'layer-capacity' : 'vocal-conflict', 'error', track.song.id));
          break;
        }
      }
      for (const proposal of beam) {
        yield;
        const clips = withHeadroom(duckedBase(withOverlapGains(proposal.clips, vocalStrategy)));
        const candidate = planCandidate({ mode: request.mode, baseId: request.baseId, clips, durationSeconds: base.durationSeconds,
          targetBpm: base.sourceBpm ?? baseTrack.analysis.bpm, vocalStrategy, selectionOrigin: 'user' }, request);
        if (candidate.evaluation.issues.some(problem => problem.severity === 'error')) continue;
        const basePenalty = base.stem === 'drums' ? 0.075 : 0;
        const rank = candidate.evaluation.score + 0.13 * proposal.rank / order.length - basePenalty - baseIndex * 0.0005 - retryPenalty(candidate, request.previous);
        const signature = arrangementContentSignature(candidate.arrangement);
        if (rank > (solutions.get(signature)?.rank ?? -Infinity)) solutions.set(signature, { candidate, rank });
      }
    }
  }
  const ranked = [...solutions.values()].sort((a, b) => b.rank - a.rank);
  const unseen = ranked.filter(item => allowed(item.candidate));
  const refined = request.mode === 'manual' ? [] : yield* refinePlans(unseen.length ? unseen : ranked, { ...request, vocalStrategy }, baseTrack, byId);
  const bestInitial = unseen[0];
  const bestRefined = refined.filter(item => allowed(item.candidate)).sort((a, b) => b.rank - a.rank)[0];
  const combined = [...unseen, ...refined.filter(item => allowed(item.candidate))].sort((a, b) => b.rank - a.rank);
  const unique = new Set<string>();
  const choices = combined.filter(({ candidate }) => {
    const signature = arrangementContentSignature(candidate.arrangement);
    if (unique.has(signature)) return false;
    unique.add(signature);
    return true;
  }).slice(0, candidateLimit);
  if (bestInitial && !choices.some(item => ranked.includes(item))) choices[choices.length - 1] = bestInitial;
  if (bestRefined && !choices.some(item => refined.includes(item))) choices[choices.length - 1] = bestRefined;
  const candidates = choices.map(item => item.candidate);
  if (candidates.length) return { candidates, issues: [] };
  const editable = request.mode === 'manual' ? yield* manualDraft(request, baseTrack, layers) : undefined;
  if (editable && allowed(editable)) return { candidates: [editable], issues: [] };
  if (ranked.length || editable) return planIssues([issue('alternatives-exhausted', 'warning')]);
  return planIssues(diagnostics.size ? [...diagnostics.values()] : [issue('invalid-timing', 'error')]);
}

function musicOnly(track: MashupTrack): MashupTrack {
  if (!track.linguistics) return track;
  const { linguistics, ...musicalTrack } = track;
  return musicalTrack;
}

function* planWithFallback(request: PlanMashupRequest): Search<MashupPlanResult> {
  const result = yield* planSearch(request);
  if (!result.candidates.length && result.issues.some(item => item.code === 'alternatives-exhausted') &&
    request.quality !== 'detailed' && request.manualClips === undefined) {
    const expanded = yield* planSearch({ ...request, quality: 'detailed' });
    if (expanded.candidates.length) return expanded;
  }
  // Recognition provides vetoes for confirmed partial words, even when the selection is difficult.
  if (result.candidates.length || request.manualClips !== undefined ||
    request.quality !== 'detailed') return result;
  const musical = yield* planSearch({ ...request, quality: undefined });
  if (!musical.candidates.length) return result;
  return { ...musical, candidates: musical.candidates.map(({ arrangement }) => planCandidate(arrangement, request)) };
}

export function planMashup(request: PlanMashupRequest): MashupPlanResult {
  return finishSearch(planWithFallback(request));
}

export function planMashupAsync(request: PlanMashupRequest, isCurrent: () => void): Promise<MashupPlanResult> {
  return finishSearchAsync(planWithFallback(request), isCurrent);
}

function scopedTracks(request: DiscoverMashupRequest): DiscoveryTrack[] {
  const included = request.sourceIds && new Set(request.sourceIds);
  const excluded = new Set(request.excludedSourceIds);
  const unique = new Map<string, DiscoveryTrack>();
  for (const { track, sourceIds } of request.tracks) {
    const allowed = scopedDiscoverySources(sourceIds, included, excluded);
    if (!allowed.length || !track.fingerprint || track.durationSeconds < 6) continue;
    const id = discoveryIdentity(track);
    const previous = unique.get(id);
    unique.set(id, {
      track: previous?.track.hasStems && !track.hasStems ? previous.track : track,
      sourceIds: [...new Set([...(previous?.sourceIds ?? []), ...allowed])],
    });
  }
  return [...unique.values()];
}

function pairing(base: MashupTrack, track: MashupTrack): number {
  const rhythm = tempoMatch(base.analysis.bpm, track.analysis.bpm);
  if (rhythm && (rhythm.rate < MIN_PLAYBACK_RATE || rhythm.rate > MAX_PLAYBACK_RATE)) return 0;
  const pitch = musicalPitch(base, track);
  const harmony = pitch.affinity ?? (base.analysis.camelot && track.analysis.camelot ? camelotAffinity(base.analysis.camelot, track.analysis.camelot) ?? 0.45 : 0.45);
  const tempo = rhythm ? 1 - 0.65 * Math.abs(rhythm.rate - 1) / 0.12 : 0.27;
  const meter = !base.analysis.beatsPerBar || !track.analysis.beatsPerBar ? 0.45 : base.analysis.beatsPerBar === track.analysis.beatsPerBar ? 1 : 0.35;
  return (tempo * 0.54 + harmony * 0.32 + meter * 0.14) * (track.hasStems ? 1 : 0.75);
}

function baseFitness(track: MashupTrack): number {
  const { bpmConfidence, beatsPerBar, phraseStarts, downbeats } = track.analysis;
  const energy = measureWindow(track, 0, track.durationSeconds).energy ?? 0.45;
  return bpmConfidence * 0.37 + Number(beatsPerBar != null) * 0.13 + Math.min(1, phraseStarts.length / 6) * 0.12 +
    Math.min(1, downbeats.length / 24) * 0.09 + energy * 0.09 + Number(track.hasStems) * 0.20;
}

function* discoverySearch(request: DiscoverMashupRequest): Search<MashupPlanResult> {
  const available = scopedTracks(request);
  if (available.length < 2) return planIssues([issue('selection', 'error')]);
  if (request.maximumLayers !== undefined && (!Number.isInteger(request.maximumLayers) || request.maximumLayers < 2)) {
    return planIssues([issue('layer-capacity', 'error')]);
  }
  const count = clamp(finite(request.requestedTrackCount) ? Math.round(request.requestedTrackCount) : 3, 2, available.length);
  const history = recentDiscovery(request.history ?? []);
  const excluded = new Set(request.avoidCombinations === false ? [] : history.map(item => item.combinationSignature));
  for (const signature of request.excludeCombinations ?? []) excluded.add(signature);
  if (request.previous?.combinationSignature) excluded.add(request.previous.combinationSignature);
  const usage = discoveryUsage(history);
  const variation = (track: MashupTrack) => request.avoidRecent === false ? 0 : Math.min(0.20, (usage.get(discoveryIdentity(track)) ?? 0) * (request.priority === 'variety' ? 0.041 : 0.018));
  type RankedTrack = DiscoveryTrack & { score: number; variation: number };
  const ranked: (DiscoveryTrack & { compatible: RankedTrack[]; rank: number })[] = [];
  for (const base of available) {
    const compatible: RankedTrack[] = [];
    for (const [index, item] of available.entries()) {
      if (index % 24 === 0) yield;
      if (item.track.song.id === base.track.song.id || !(base.track.hasStems || item.track.hasStems)) continue;
      const score = pairing(base.track, item.track);
      if (score >= 0.43) compatible.push({ ...item, score, variation: variation(item.track) });
    }
    if (!compatible.length) continue;
    compatible.sort((a, b) => (b.score - b.variation) - (a.score - a.variation));
    const best = compatible.slice(0, count - 1);
    const quality = best.reduce((score, item) => score + item.score, 0) / Math.max(1, best.length);
    ranked.push({ ...base, compatible, rank: baseFitness(base.track) * 0.46 + quality * 0.54 - variation(base.track) });
  }
  ranked.sort((a, b) => b.rank - a.rank);

  const groups: { base: DiscoveryTrack; members: DiscoveryTrack[]; signature: string; rank: number }[] = [];
  const used = new Set<string>();
  let skipped = false;
  for (const base of ranked) {
    const desired = Math.min(base.compatible.length, count - 1);
    for (let offset = 0; offset < Math.min(base.compatible.length, Math.max(8, desired * 2)); offset++) {
      yield;
      const rotated = [...base.compatible.slice(offset), ...base.compatible.slice(0, offset)];
      const unique = [...new Map(rotated.map(item => [item.track.song.id, item])).values()];
      for (const size of [...new Set([desired, Math.max(1, desired - 1)])]) {
        const members = unique.slice(0, size);
        if (!members.length) continue;
        const tracks = [base.track, ...members.map(item => item.track)];
        const signature = combinationSignature(tracks);
        if (excluded.has(signature)) {
          skipped = true;
          continue;
        }
        const oriented = JSON.stringify([base.track.song.id, signature]);
        if (used.has(oriented)) continue;
        used.add(oriented);
        const average = members.reduce((total, item) => total + item.score - item.variation, 0) / members.length;
        groups.push({ base, members, signature, rank: 0.42 * base.rank + 0.58 * average - 0.15 * (count - tracks.length) });
      }
    }
  }
  groups.sort((a, b) => b.rank - a.rank);
  const options: { candidate: MashupCandidate; rank: number }[] = [];
  const planned = new Set<string>();
  for (const group of groups.slice(0, 28)) {
    yield;
    if (planned.has(group.signature)) continue;
    const tracks = [group.base.track, ...group.members.map(item => item.track)].map(musicOnly);
    const result = yield* planSearch({ mode: 'automatic', tracks, baseId: group.base.track.song.id, maximumLayers: request.maximumLayers });
    const top = result.candidates[0];
    if (!top) continue;
    const sourceIds = [...new Set([group.base, ...group.members].flatMap(item => item.sourceIds))];
    const candidate: MashupCandidate = { ...top, sourceIds, combinationSignature: group.signature,
      arrangement: { ...top.arrangement, selectionOrigin: 'discovery' } };
    options.push({ candidate, rank: candidate.evaluation.score * 0.75 + group.rank * 0.25 });
    planned.add(group.signature);
    if (options.length >= candidateLimit) break;
  }
  const candidates = options.sort((a, b) => b.rank - a.rank).map(option => option.candidate);
  if (candidates.length) return { candidates, issues: [] };
  if (skipped && !groups.length) return planIssues([issue('alternatives-exhausted', 'warning')]);
  return planIssues([issue('tempo-conflict', 'error')]);
}

export function discoverMashup(request: DiscoverMashupRequest): MashupPlanResult {
  return finishSearch(discoverySearch(request));
}

export function discoverMashupAsync(request: DiscoverMashupRequest, isCurrent: () => void): Promise<MashupPlanResult> {
  return finishSearchAsync(discoverySearch(request), isCurrent);
}
