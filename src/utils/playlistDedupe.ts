import type { Song } from '../types';

function norm(s: string | undefined): string {
  return (s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/** Fingerprint for “same recording” when IDs differ (ej. mismo tema en varios álbumes). */
export function playlistSongFingerprint(song: Song): string {
  return `${norm(song.title)}|${norm(song.artist)}|${Number(song.duration || 0)}`;
}

/**
 * Índices de entradas a quitar de la playlist.
 *
 * - Mismo `id`: se deja la primera aparición.
 * - Mismo título+artista con mezcla de preview (~≤60s) y tema largo (≥90s): se deja solo
 *   la entrada de mayor duración (Tidal suele listar preview 30s y el álbum por separado).
 * - Resto del mismo título+artista: dedupe por fingerprint título+artista+duración, primera gana.
 */
export function getPlaylistDuplicateIndices(songs: Song[]): number[] {
  const remove = new Set<number>();

  const taGroups = new Map<string, number[]>();
  for (let i = 0; i < songs.length; i++) {
    const s = songs[i];
    const key = `${norm(s.title)}|${norm(s.artist)}`;
    const arr = taGroups.get(key);
    if (arr) arr.push(i);
    else taGroups.set(key, [i]);
  }

  for (const indices of taGroups.values()) {
    if (indices.length < 2) continue;
    const sortedIdx = [...indices].sort((a, b) => a - b);
    const durs = sortedIdx.map((j) => Number(songs[j].duration) || 0);
    const minD = Math.min(...durs);
    const maxD = Math.max(...durs);

    // Preview / clip vs tema completo (ej. Morat: 30s + versión de álbum)
    if (maxD >= 90 && minD <= 60 && maxD > minD) {
      let bestIdx = sortedIdx[0];
      let bestDur = Number(songs[bestIdx].duration) || 0;
      for (let k = 1; k < sortedIdx.length; k++) {
        const j = sortedIdx[k];
        const d = Number(songs[j].duration) || 0;
        if (d > bestDur || (d === bestDur && j < bestIdx)) {
          bestIdx = j;
          bestDur = d;
        }
      }
      for (const j of sortedIdx) {
        if (j !== bestIdx) remove.add(j);
      }
    } else {
      const seenFp = new Set<string>();
      for (const i of sortedIdx) {
        const fp = playlistSongFingerprint(songs[i]);
        if (seenFp.has(fp)) remove.add(i);
        else seenFp.add(fp);
      }
    }
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < songs.length; i++) {
    if (remove.has(i)) continue;
    const id = String(songs[i].id);
    if (seenIds.has(id)) remove.add(i);
    else seenIds.add(id);
  }

  return Array.from(remove).sort((a, b) => a - b);
}

export interface PlaylistDuplicatePreviewItem {
  keepIndex: number;
  removeIndex: number;
  keepSong: Song;
  removeSong: Song;
  reason: 'same_id' | 'same_fingerprint' | 'preview_vs_full';
}

export function getPlaylistDuplicatePreview(songs: Song[]): PlaylistDuplicatePreviewItem[] {
  const previews: PlaylistDuplicatePreviewItem[] = [];
  const remove = new Set<number>();

  const taGroups = new Map<string, number[]>();
  for (let i = 0; i < songs.length; i++) {
    const s = songs[i];
    const key = `${norm(s.title)}|${norm(s.artist)}`;
    const arr = taGroups.get(key);
    if (arr) arr.push(i);
    else taGroups.set(key, [i]);
  }

  for (const indices of taGroups.values()) {
    if (indices.length < 2) continue;
    const sortedIdx = [...indices].sort((a, b) => a - b);
    const durs = sortedIdx.map((j) => Number(songs[j].duration) || 0);
    const minD = Math.min(...durs);
    const maxD = Math.max(...durs);

    if (maxD >= 90 && minD <= 60 && maxD > minD) {
      let bestIdx = sortedIdx[0];
      let bestDur = Number(songs[bestIdx].duration) || 0;
      for (let k = 1; k < sortedIdx.length; k++) {
        const j = sortedIdx[k];
        const d = Number(songs[j].duration) || 0;
        if (d > bestDur || (d === bestDur && j < bestIdx)) {
          bestIdx = j;
          bestDur = d;
        }
      }
      for (const j of sortedIdx) {
        if (j !== bestIdx) {
          remove.add(j);
          previews.push({
            keepIndex: bestIdx,
            removeIndex: j,
            keepSong: songs[bestIdx],
            removeSong: songs[j],
            reason: 'preview_vs_full',
          });
        }
      }
    } else {
      const seenFp = new Map<string, number>();
      for (const i of sortedIdx) {
        const fp = playlistSongFingerprint(songs[i]);
        if (seenFp.has(fp)) {
          const keepIndex = seenFp.get(fp)!;
          remove.add(i);
          previews.push({
            keepIndex,
            removeIndex: i,
            keepSong: songs[keepIndex],
            removeSong: songs[i],
            reason: 'same_fingerprint',
          });
        } else {
          seenFp.set(fp, i);
        }
      }
    }
  }

  const seenIds = new Map<string, number>();
  for (let i = 0; i < songs.length; i++) {
    if (remove.has(i)) continue;
    const id = String(songs[i].id);
    if (seenIds.has(id)) {
      const keepIndex = seenIds.get(id)!;
      previews.push({
        keepIndex,
        removeIndex: i,
        keepSong: songs[keepIndex],
        removeSong: songs[i],
        reason: 'same_id',
      });
    } else {
      seenIds.set(id, i);
    }
  }

  return previews.sort((a, b) => a.removeIndex - b.removeIndex);
}
