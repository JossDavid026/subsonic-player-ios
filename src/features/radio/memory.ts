import { accountStorage as AsyncStorage } from '../../services/tvAccountStorage';
import type { Song } from '../../types';
import { defaultRadioSettings, normalizeRadioSettings, type RadioSettings } from './settings';
import { radioSongKey } from './identity';
import type { ListeningYear } from '../listening/model';
import type { RadioPick } from './engine';
import type { RadioContext } from './context';

export type MomentOverride = 'morning' | 'afternoon' | 'night' | null;
export type SignalKind = 'played' | 'skip' | 'repeat' | 'like' | 'completed' | 'partial' | 'rejected' | 'offered';
export type RadioEvent = { kind: SignalKind; song: Song; at: number };
export interface RadioSession {
  id: string; seed: Song; current: Song; started: number; updated: number;
  played: Song[]; rejected: string[]; manualMoment: MomentOverride; sequence: number;
  fingerprints?: Record<string, string>;
  decisions: { at: number; from: string; to: string; score: number; reasons: string[] }[];
  evaluation?: {
    at: number; from: string; selection: 'ranking' | 'manual'; context: RadioContext; settings: RadioSettings;
    results: (Omit<RadioPick, 'song'> & { songId: string })[];
  };
}
export const sessionLifetime = 24 * 3600_000;
const prefix = (scope: string) => '@radio/1/' + scope + '/';
const day = 86_400_000;
let writes: Promise<unknown> = Promise.resolve();

export function remember(scope: string, part: 'settings'|'history'|'session', data: unknown) {
  const value = data == null ? null : JSON.stringify(data);
  const key = prefix(scope) + part;
  const task = writes.then(() => value == null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, value));
  writes = task.catch(() => {});
  return task;
}

export async function recall(scope: string) {
  await writes;
  const read = async (part: string) => {
    const value = await AsyncStorage.getItem(prefix(scope) + part);
    try { return value == null ? null : JSON.parse(value); } catch { return null; }
  };
  const [settings, history, stored] = await Promise.all(['settings','history','session'].map(read));
  const events: RadioEvent[] = Array.isArray(history) ? history.filter(e => e?.song?.id && Number.isFinite(e.at)
    && e.at >= Date.now() - 365 * day).slice(-512) : [];
  const session: RadioSession | null = stored?.id && stored.seed?.id && stored.current?.id && Array.isArray(stored.played)
    && Array.isArray(stored.rejected) && Array.isArray(stored.decisions) ? stored : null;
  return { settings: settings ? normalizeRadioSettings(settings) : defaultRadioSettings, events, session };
}

export function appendEvent(events: RadioEvent[], event: RadioEvent) {
  // Likes are explicit and idempotent. Selecting an offered alternative counts once per decision.
  if (event.kind === 'like') events = events.filter(old => old.kind !== 'like' || radioSongKey(old.song) !== radioSongKey(event.song));
  return [...events.filter(e => e.at >= event.at - 365 * day), event].slice(-512);
}

export interface SongSignal { count: number; lastAt: number; likes: number; repeats: number; skips: number; appearances: number }
export function preferenceSignals(events: RadioEvent[], now: number, settings: RadioSettings,
  years: Record<string, ListeningYear>, source: string | null, favorites: readonly {id:string}[]) {
  const signals: Record<string, SongSignal> = Object.create(null);
  const get = (id: string) => signals[id] ??= { count: 0, lastAt: 0, likes: 0, repeats: 0, skips: 0, appearances: 0 };
  // Annual on-device aggregates already include their buckets. Reading both would double-count.
  if (source) for (const year of Object.values(years)) for (const [key, row] of Object.entries(year.tracks)) {
    if (!key.startsWith(source + ':')) continue;
    const signal = get(radioSongKey(row.song));
    signal.count += row.plays;
    signal.lastAt = Math.max(signal.lastAt, row.lastAt);
  }
  for (const { song, at, kind } of events) {
    const signal = get(radioSongKey(song));
    const ageDays = Math.max(0, now - at) / day;
    const weight = 2 ** (-ageDays / Math.max(0.1, settings.historyHalfLifeDays));
    if (kind === 'played') { signal.count++; signal.lastAt = Math.max(at, signal.lastAt); }
    if (kind === 'like') signal.likes += weight;
    if (kind === 'repeat') signal.repeats += weight;
    if (kind === 'offered') signal.appearances += weight;
    if (kind === 'skip' || kind === 'rejected') signal.skips += 2 ** (-ageDays / Math.min(3, Math.max(0.1, settings.historyHalfLifeDays)));
  }
  for (const favorite of favorites) get(favorite.id).likes = Math.max(1, get(favorite.id).likes);
  return signals;
}
