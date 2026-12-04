import type { Song } from '../../types';

export type PreloadStatus = 'loading' | 'ready' | 'streaming';
export type PreloadSnapshot = Record<string, PreloadStatus>;
interface PreloadDependencies {
  isReady: (song: Song) => boolean;
  prepare: (song: Song) => Promise<boolean>;
  onChange: (snapshot: PreloadSnapshot) => void;
}

export const PRELOAD_AHEAD = 3;
const MAX_DOWNLOADS = 2;

export function songPreviewPosition(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? Math.floor(duration / 2) : 0;
}

/** Ventana acotada: la comida actual y dos siguientes, nunca toda la playlist. */
export class PlaylistPreloader {
  private wanted: Song[] = [];
  private active = new Set<string>();
  private status = new Map<string, PreloadStatus>();
  private disposed = false;

  constructor(private readonly dependencies: PreloadDependencies) {}

  setWindow(songs: Song[], retry = false) {
    if (this.disposed) return;
    this.wanted = [...new Map(songs.slice(0, PRELOAD_AHEAD).map(song => [song.id, song])).values()];
    const keep = new Set([...this.wanted.map(song => song.id), ...this.active]);
    for (const id of this.status.keys()) if (!keep.has(id)) this.status.delete(id);
    for (const song of this.wanted) {
      if (this.dependencies.isReady(song)) this.status.set(song.id, 'ready');
      else if (retry || this.status.get(song.id) === 'ready') this.status.delete(song.id);
    }
    this.pump();
  }

  dispose() { this.disposed = true; this.wanted = []; }

  private publish() {
    if (!this.disposed) this.dependencies.onChange(Object.fromEntries(this.wanted.map(song => [song.id, this.status.get(song.id) || 'loading'])));
  }

  private pump() {
    if (this.disposed) return;
    for (const song of this.wanted) {
      if (this.active.size >= MAX_DOWNLOADS) break;
      if (this.active.has(song.id) || this.status.has(song.id)) continue;
      this.active.add(song.id);
      this.status.set(song.id, 'loading');
      void Promise.resolve().then(() => this.disposed ? false : this.dependencies.prepare(song)).then(
        ready => this.status.set(song.id, ready ? 'ready' : 'streaming'),
        () => this.status.set(song.id, 'streaming'),
      ).finally(() => { this.active.delete(song.id); this.pump(); });
    }
    this.publish();
  }
}
