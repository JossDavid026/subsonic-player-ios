import { radioSongKey } from './identity';
import type { Song } from '../../types';
import { MashupCatalog } from '../mashup/catalog';
import { toMashupTrack } from '../mashup/music';
import { bridge, type MusicNotes } from '../mashup/native';
import type { MashupTrack, RawTrackAnalysis } from '../mashup/types';

function project(song: Song, raw?: RawTrackAnalysis, stems = false) {
  return toMashupTrack(song, raw ?? {
    audio_fingerprint: '', analyzer_version: 0, duration_secs: song.duration,
  }, stems);
}

export class RadioProfiles {
  private cache = new Map<string, MashupTrack>();
  private preparing = new Set<string>();
  private retryAfter = new Map<string, number>();
  private opened?: Promise<void>;
  private running?: Promise<boolean>;
  private closed = false;
  reads = 0;
  get pending() { return this.preparing.size; }

  constructor(private catalog: MashupCatalog, private scope: string, private id: string,
    private onPending?: (count: number) => void, private readonly metadataOnly = false) {}

  async get(song: Song): Promise<MashupTrack> {
    if (this.metadataOnly) return project(song);
    const uri = this.catalog.localAudio(song);
    if (!bridge || !uri || this.closed) return project(song);
    try {
      // The local editor may overwrite bytes in place without changing the ID, length or timestamp.
      const profile: RawTrackAnalysis | null = JSON.parse(await bridge.cachedProfile(uri));
      this.reads++;
      const key = profile && profile.deep_status === 'Complete'
        ? profile.analyzer_version + ':' + profile.audio_fingerprint : null;
      const existing = key ? this.cache.get(key) : null;
      if (existing) return { ...existing, song };
      const result = project(song, profile ?? undefined);
      if (key && !this.closed) {
        if (this.cache.size >= 96) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, result);
      }
      return result;
    } catch { return project(song); }
  }

  /** Only the active seed and its proposed successor get background preparation. */
  async enrich(tracks: MashupTrack[], localOnly: boolean, guard: () => void): Promise<boolean> {
    if (this.metadataOnly) return false;
    if (this.running) await this.running.catch(() => false);
    guard();
    if (this.closed || this.running) return false;
    const work = this.complete(tracks, localOnly, guard);
    this.running = work;
    try { return await work; } finally { if (this.running === work) this.running = undefined; }
  }

  cancelEnrichment() {
    if (this.opened && this.pending) bridge?.cancel(this.id);
  }

  private async complete(tracks: MashupTrack[], localOnly: boolean, guard: () => void) {
    if (!bridge || this.closed) return false;
    let changed = false;
    for (const track of tracks) {
      guard();
      if (this.closed) break;
      const key = radioSongKey(track.song) + '|' + track.fingerprint;
      if (track.analysis.state === 'complete' || (this.retryAfter.get(key) ?? 0) > Date.now()) continue;
      this.retryAfter.set(key, Date.now() + 60_000);
      this.preparing.add(track.song.id);
      this.onPending?.(this.pending);
      try {
        const uri = this.catalog.localAudio(track.song) ?? (localOnly ? null : await this.catalog.audio(track.song));
        guard();
        if (!uri || this.closed) continue;
        this.opened ??= bridge.begin(this.scope, this.id);
        await this.opened;
        guard();
        if (this.closed) break;
        const notes: MusicNotes = JSON.parse(await bridge.inspect(this.id, uri, track.song.id));
        changed ||= Boolean(notes.profile?.audio_fingerprint);
      } catch {
        // A newer decision can legitimately need the same seed again.
        try { guard(); } catch (cancelled) { this.retryAfter.delete(key); throw cancelled; }
      }
      finally {
        this.preparing.delete(track.song.id);
        this.onPending?.(this.pending);
      }
    }
    return changed;
  }

  close() {
    this.closed = true;
    this.cache.clear();
    if (this.opened) {
      bridge?.cancel(this.id);
      bridge?.release(this.scope, this.id);
    }
  }
}
