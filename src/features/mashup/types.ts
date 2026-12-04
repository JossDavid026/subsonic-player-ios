import type { Song } from '../../types';
import type { DiscoveryHistoryEntry } from '../discovery/selection';

export type { DiscoveryHistoryEntry } from '../discovery/selection';

export type MashupMode = 'manual' | 'automatic' | 'professional';
export type MashupPlanningQuality = 'rapid' | 'detailed';
export type MashupStem = 'mix' | 'instrumental' | 'vocals' | 'drums' | 'bass' | 'other';
export type SignalQuality = 'measured' | 'estimated' | 'unknown';

export interface MashupCoverageWindow {
  startSeconds: number;
  endSeconds: number;
}

export interface MashupVocalObservation {
  kind: 'line' | 'segment' | 'word';
  text: string;
  startSeconds: number;
  endSeconds?: number;
  textConfidence: number;
  timeConfidence: number;
}

export interface MashupLinguisticEvidence {
  source: 'whisper' | 'lrc';
  language?: string;
  state: 'partial' | 'ready';
  observations: readonly MashupVocalObservation[];
  coverage: readonly MashupCoverageWindow[];
  fingerprint: string;
  revision?: string;
  evidenceDigest?: string;
}

export interface MashupVocalEvent {
  kind: 'count-in' | 'hook' | 'phrase-start' | 'phrase-end';
  precision: MashupVocalObservation['kind'];
  text: string;
  startSeconds: number;
  endSeconds?: number;
  textConfidence: number;
  timeConfidence: number;
  confidence: number;
  /** Candidate source downbeat, including any pickup before a musical entrance. */
  anchorSeconds?: number;
}

/** Read-only projection of the persisted Rust TrackAnalysis. */
export interface RawTrackAnalysis {
  audio_fingerprint: string;
  analyzer_version: number;
  duration_secs: number;
  basic_status?: 'Complete' | 'Failed';
  deep_status?: 'Complete' | 'Pending' | 'Failed';
  bpm?: number | null;
  bpm_confidence?: number;
  key?: string | null;
  camelot?: string | null;
  key_confidence?: number;
  beats_secs?: readonly number[];
  downbeats_secs?: readonly number[];
  intro_secs?: readonly [number, number] | null;
  outro_secs?: readonly [number, number] | null;
  phrase_starts_secs?: readonly number[];
  entry_cues_secs?: readonly number[];
  exit_cues_secs?: readonly number[];
  energy?: readonly number[];
  vocal_activity?: readonly number[];
  bass_activity?: readonly number[];
}

export interface MashupSection {
  kind: 'intro' | 'outro' | 'phrase' | 'rise' | 'breakdown' | 'chorus' | 'drop';
  startSeconds: number;
  endSeconds: number;
  energy: number | null;
  vocalActivity: number | null;
  bassActivity: number | null;
  density: number | null;
  quality: SignalQuality;
}

export interface MashupTrack {
  song: Song;
  fingerprint: string;
  durationSeconds: number;
  hasStems: boolean;
  linguistics?: MashupLinguisticEvidence;
  analysis: {
    version: number;
    state: 'complete' | 'partial' | 'unknown';
    bpm: number | null;
    bpmAlternatives: readonly number[];
    bpmConfidence: number;
    key: string | null;
    camelot: string | null;
    keyConfidence: number;
    beatsPerBar: number | null;
    beats: readonly number[];
    downbeats: readonly number[];
    phraseStarts: readonly number[];
    entryCues: readonly number[];
    exitCues: readonly number[];
    sections: readonly MashupSection[];
    energy: readonly (number | null)[];
    vocalActivity: readonly (number | null)[];
    bassActivity: readonly (number | null)[];
  };
}

export interface MashupAutomationPoint {
  /** Clip-local seconds on the project timeline. */
  timeSeconds: number;
  /** Gain in dB relative to the clip gain. */
  gainDb: number;
}

export interface MashupClip {
  id: string;
  trackId: string;
  fingerprint?: string;
  stem: MashupStem;
  sourceStartSeconds: number;
  timelineStartSeconds: number;
  /** Seconds on the project timeline. Source consumption is duration × playbackRate. */
  durationSeconds: number;
  playbackRate: number;
  pitchSemitones: number;
  gainDb: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  automation?: readonly MashupAutomationPoint[];
  sync?: 'aligned' | 'estimated' | 'free';
  sourceBpm?: number;
}

export type VocalStrategy = 'exclude' | 'alternate' | 'overlap';

export interface MashupArrangement {
  mode: MashupMode;
  baseId: string;
  clips: readonly MashupClip[];
  durationSeconds: number;
  targetBpm: number | null;
  vocalStrategy?: VocalStrategy;
  selectionOrigin?: 'user' | 'discovery';
  quality?: MashupPlanningQuality;
}

export type MashupIssueCode = 'selection' | 'duplicate-track' | 'unused-track' | 'stale-source'
  | 'missing-stem' | 'invalid-timing' | 'invalid-gain' | 'layer-capacity' | 'tempo-unknown'
  | 'tempo-conflict' | 'harmony-unknown' | 'harmony-conflict' | 'vocal-conflict' | 'density'
  | 'energy-change' | 'transition' | 'headroom' | 'alternatives-exhausted' | 'word-cut';

export interface MashupIssue {
  code: MashupIssueCode;
  severity: 'warning' | 'error';
  trackId?: string;
  clipId?: string;
  boundary?: 'start' | 'end';
  suggestedSourceSeconds?: number;
  word?: string;
}

export interface MashupEvaluation {
  score: number;
  rhythm: number;
  harmony: number;
  vocals: number;
  density: number;
  continuity: number;
  transitions: number;
  vocalResponse?: {
    callClipId: string;
    answerClipId: string;
    callEndSeconds: number;
    answerStartSeconds: number;
    confidence: number;
  };
  issues: readonly MashupIssue[];
}

export interface MashupCandidate {
  arrangement: MashupArrangement;
  evaluation: MashupEvaluation;
  signature: string;
  sourceIds?: readonly string[];
  combinationSignature?: string;
}

export interface PlanMashupRequest {
  mode: MashupMode;
  quality?: MashupPlanningQuality;
  tracks: readonly MashupTrack[];
  baseId: string;
  basePositionSeconds?: number;
  preferredDurationSeconds?: number;
  /** Maximum number of simultaneously playing clips, including the base. */
  maximumLayers?: number;
  vocalStrategy?: VocalStrategy;
  manualClips?: readonly MashupClip[];
  excludeSignatures?: readonly string[];
  previous?: MashupCandidate;
}

export interface DiscoveryTrack {
  track: MashupTrack;
  sourceIds: readonly string[];
}

export interface DiscoverMashupRequest {
  tracks: readonly DiscoveryTrack[];
  sourceIds?: readonly string[];
  excludedSourceIds?: readonly string[];
  requestedTrackCount?: number;
  maximumLayers?: number;
  history?: readonly DiscoveryHistoryEntry[];
  avoidRecent?: boolean;
  avoidCombinations?: boolean;
  excludeCombinations?: readonly string[];
  priority?: 'variety' | 'compatibility';
  previous?: MashupCandidate;
}

export interface MashupPlanResult {
  candidates: readonly MashupCandidate[];
  issues: readonly MashupIssue[];
}
