import { normalizeLyricsText, parseSyncedLyrics, type LyricLine } from '../../services/lyrics';
import type { MashupLinguisticEvidence, MashupPlanningQuality, MashupTrack } from './types';

export type WhisperMode = 'off' | 'demand' | 'automatic';
export type WhisperModelAction = 'download' | 'cancel' | 'remove';
type LrcProvenance = 'sidecar' | 'selected' | 'subsonic';

export interface MashupLanguageStatus {
  quality: MashupPlanningQuality;
  mode: WhisperMode;
  supported: boolean;
  model?: {
    name: string; bytes: number; requiredBytes: number; availableBytes: number; downloadedBytes: number;
    state: 'missing' | 'downloading' | 'cancelling' | 'installed' | 'error'; error?: string;
  };
  tracks: Record<string, {
    state: 'pending' | 'processing' | 'ready' | 'partial' | 'cancelled' | 'error';
    percent: number; error?: string;
  }>;
}

export const defaultLanguageStatus: MashupLanguageStatus = { quality: 'rapid', mode: 'off', supported: false, tracks: {} };

export type LrcEvidence = MashupLinguisticEvidence & { source: 'lrc'; provenance: LrcProvenance };

export function linesForRecording(raw: string, track: MashupTrack): LyricLine[] {
  const { song } = track;
  for (const [tag, expected] of [['ti', song.title], ['ar', song.artist]] as const) {
    const label = raw.match(new RegExp(`^\\s*\\[${tag}:([^\\]]+)\\]`, 'im'))?.[1];
    if (label && expected && normalizeLyricsText(label) !== normalizeLyricsText(expected))
      throw new Error('El título o artista del LRC no coincide con la canción.');
  }
  const declaredLength = raw.match(/^\s*\[length:(\d+):([0-5]?\d)(?:[.:](\d{1,3}))?\]/im);
  if (declaredLength) {
    const seconds = Number(declaredLength[1]) * 60 + Number(declaredLength[2]) + Number('0.' + (declaredLength[3] ?? '0'));
    if (!matchesDuration(seconds, track.durationSeconds)) throw new Error('La duración del LRC no coincide con la grabación.');
  }
  return parseSyncedLyrics(raw);
}

export function matchesDuration(tagged: number, measured: number) {
  return Math.abs(tagged - measured) <= Math.max(2, measured * 0.015);
}

export function lrcForTrack(lines: readonly LyricLine[], track: MashupTrack, provenance: LrcProvenance):
  Omit<LrcEvidence, 'revision'> | undefined {
  const timed = lines.filter(line => line.text.trim() && Number.isFinite(line.time));
  if (timed.length < 2 || timed.length > 2500 || timed.some(line => line.time < 0 ||
    line.time > track.durationSeconds || line.text.length > 2000)) return undefined;
  if (new Set(timed.map(line => line.time)).size < 2) return undefined;
  const observations = timed.map(line => ({
    kind: 'line' as const, text: line.text.trim(), startSeconds: line.time, textConfidence: 0.9, timeConfidence: 0.67,
  }));
  return { source: 'lrc', provenance, state: 'ready', fingerprint: track.fingerprint, observations, coverage: [] };
}

export function hasTranscriptEvidence(record?: MashupLinguisticEvidence) {
  return Boolean(record?.observations.some(item =>
    (item.kind === 'word' || item.kind === 'segment') && item.textConfidence >= 0.5 && item.timeConfidence >= 0.45));
}

export function chooseLanguageEvidence(whisper?: MashupLinguisticEvidence, lrc?: MashupLinguisticEvidence) {
  if (whisper?.state === 'ready' && hasTranscriptEvidence(whisper)) return whisper;
  return lrc ?? (whisper?.observations.length ? whisper : undefined);
}
