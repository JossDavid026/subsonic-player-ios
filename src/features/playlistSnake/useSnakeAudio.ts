import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from '../../types';
import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import { PlaylistPreloader, PRELOAD_AHEAD, songPreviewPosition, type PreloadSnapshot } from './preload';

const locallyReady = (song: Song) => Boolean(song.id.startsWith('local-') && song.path || CacheManager.getLocalUri(song.id, song.suffix));

export function useSnakeAudio(songs: Song[], nextIndex: number) {
  const [preload, setPreload] = useState<PreloadSnapshot>({});
  const [audioError, setAudioError] = useState<string | null>(null);
  const preloader = useRef<PlaylistPreloader | null>(null);
  const pendingSong = useRef<Song | null>(null);
  const busy = useRef(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const offline = useNetworkStore(state => state.isOffline);

  useEffect(() => {
    mounted.current = true;
    const loader = new PlaylistPreloader({
      isReady: locallyReady,
      prepare: async song => {
        if (locallyReady(song)) return true;
        if (useNetworkStore.getState().isOffline) return false;
        // Precarga solicitada por el jugador: también funciona con datos móviles.
        await CacheManager.downloadSong(song, subsonicApi.getStreamUrl(song.id));
        return locallyReady(song);
      },
      onChange: setPreload,
    });
    preloader.current = loader;
    return () => { mounted.current = false; pendingSong.current = null; loader.dispose(); revision.current++; };
  }, [songs]);

  useEffect(() => {
    preloader.current?.setWindow(songs.slice(nextIndex, nextIndex + PRELOAD_AHEAD), true);
  }, [songs, nextIndex, offline]);

  const clearPending = useCallback(() => {
    pendingSong.current = null;
    revision.current++;
    setAudioError(null);
  }, []);

  const playEatenSong = useCallback(async (song: Song) => {
    pendingSong.current = song;
    if (busy.current) return;
    busy.current = true;
    try {
      while (mounted.current && pendingSong.current) {
        const next = pendingSong.current;
        const request = revision.current;
        pendingSong.current = null;
        setAudioError(null);
        try {
          await usePlayerStore.getState().playSongPreview(next, songPreviewPosition(next.duration));
        } catch {
          if (mounted.current && request === revision.current) setAudioError('No se pudo reproducir esa canción. Puedes seguir jugando.');
        }
      }
    } finally { busy.current = false; }
  }, []);

  return { preload, audioError, clearPending, playEatenSong };
}
