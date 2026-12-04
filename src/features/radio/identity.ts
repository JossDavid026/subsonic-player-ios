import type { Song } from '../../types';

/** SAF scans assign local-1, local-2, … in enumeration order. A playlist keeps its original URI. */
export function radioSongKey(song: Song) {
  return song.id.startsWith('local-') && song.path && /^(?:file:\/\/|content:\/\/|\/)/.test(song.path)
    ? 'uri:' + song.path : song.id;
}

/** Internal identity for ranking only. RNTP and playlist actions receive the original Song. */
export function scoringSong(song: Song): Song {
  const id = radioSongKey(song);
  return id === song.id ? song : { ...song, id };
}
