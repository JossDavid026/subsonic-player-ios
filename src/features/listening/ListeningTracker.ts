import type { Song } from '../../types';
import { localDay } from './model';

type Sink = (song: Song, seconds: number, plays: number, at: number) => void;

/** Cuenta audio que avanzó durante el tiempo transcurrido, nunca saltos del seek. */
export class ListeningTracker {
  private song: Song | null = null;
  private position = 0;
  private at = 0;
  private playing = false;
  private listened = 0;
  private pending = 0;
  private qualified = false;

  constructor(private readonly record: Sink) {}

  start(song: Song | null, now: number, position = 0) {
    this.flush();
    this.song = song;
    this.position = position;
    this.at = now;
    this.listened = 0;
    this.qualified = false;
  }

  setPlaying(playing: boolean, now: number) {
    if (!playing) this.flush();
    // No se cuenta el intervalo que estuvo pausado o cargando.
    this.at = now;
    this.playing = playing;
  }

  progress(position: number, now: number) {
    if (!this.song || !Number.isFinite(position) || !Number.isFinite(now)) return;
    const previousAt = this.at;
    const elapsed = (now - previousAt) / 1000;
    const delta = position - this.position;
    const repeated = delta < 0 && this.song.duration > 0 && this.position >= this.song.duration - 2 && position <= 2;
    if (repeated) this.start(this.song, now, position);
    this.position = position;
    this.at = now;
    // El reloj y la posición deben avanzar juntos. Un salto o un hueco largo
    // establece otra referencia, sin inventar escucha durante ese intervalo.
    if (!this.playing || elapsed <= 0 || elapsed > 10 || delta <= 0 || delta > elapsed * 1.5 + 0.75) return;
    const seconds = Math.min(delta, elapsed);
    this.listened += seconds;
    if (localDay(previousAt) !== localDay(now)) {
      const midnight = new Date(now).setHours(0, 0, 0, 0);
      const before = Math.min(seconds, Math.max(0, (midnight - previousAt) / 1000));
      this.pending += before;
      this.at = midnight - 1;
      this.flush();
      this.pending += seconds - before;
      this.at = now;
    } else this.pending += seconds;
    const threshold = this.song.duration > 0 ? Math.min(30, this.song.duration / 2) : 30;
    if (!this.qualified && this.listened >= threshold) {
      this.qualified = true;
      this.flush(1);
    } else if (this.pending >= 10) this.flush();
  }

  flush(plays = 0) {
    if (this.song && (this.pending > 0 || plays > 0)) this.record(this.song, this.pending, plays, this.at);
    this.pending = 0;
  }

  reset() {
    this.flush();
    this.song = null;
    this.playing = false;
    this.listened = 0;
    this.qualified = false;
  }
}
