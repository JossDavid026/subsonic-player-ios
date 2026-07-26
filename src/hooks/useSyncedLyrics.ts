import { useCallback, useEffect, useRef, useState } from 'react';
import { useProgress } from 'react-native-track-player';
import { useNetworkStore, useDownloadStore } from '../store';
import { LyricsService, LyricLine } from '../services/LyricsService';
import type { Song } from '../types';

export type LyricsFormat = 'synced' | 'plain' | 'none';

/**
 * Estado y lógica de obtención de letras para una canción. Separado de la UI
 * (SRP) para poder reutilizarlo tanto en la pantalla completa de letras como en
 * la tarjeta que asoma abajo en el reproductor, con una sola descarga y una
 * sola suscripción al progreso de reproducción.
 */
export interface SyncedLyricsState {
    lyrics: LyricLine[] | null;
    source: 'cache' | 'network' | null;
    format: LyricsFormat;
    cachedAt: number | null;
    isLoading: boolean;
    isRefreshing: boolean;
    error: string | null;
    /** Índice de la línea activa (letra sincronizada); -1 si no aplica. */
    activeIndex: number;
    /** True cuando hay letra sincronizada con más de una línea real. */
    isSynced: boolean;
    reload: () => void;
    forceRefresh: () => void;
}

// La letra se adelanta ~1s para compensar la lectura visual.
const LYRIC_VISUAL_ADVANCE_SECONDS = 1;

export function useSyncedLyrics(song: Song | null, enabled: boolean): SyncedLyricsState {
    const isOffline = useNetworkStore((state) => state.isOffline);
    const markOfflineLyrics = useDownloadStore((state) => state.markOfflineLyrics);
    const hasOfflineLyrics = useDownloadStore((state) => (song ? state.hasOfflineLyrics(song.id) : false));

    const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);
    const [source, setSource] = useState<'cache' | 'network' | null>(null);
    const [format, setFormat] = useState<LyricsFormat>('none');
    const [cachedAt, setCachedAt] = useState<number | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [activeIndex, setActiveIndex] = useState(-1);
    const requestIdRef = useRef(0);

    const { position: currentSeconds } = useProgress(250);

    const loadLyrics = useCallback(async () => {
        if (!song) return;
        const requestId = ++requestIdRef.current;
        setIsLoading(true);
        setIsRefreshing(false);
        setError(null);
        setLyrics(null);
        setSource(null);
        setFormat('none');
        setCachedAt(null);
        setActiveIndex(-1);
        try {
            const response = await LyricsService.fetchLyricsForSong(song, {
                allowNetwork: !isOffline,
                preferCache: true,
            });
            if (requestId !== requestIdRef.current) return;
            if (response?.syncedLyrics && response.syncedLyrics.length > 0) {
                setSource(response.source || null);
                setFormat('synced');
                setCachedAt(response.cachedAt || null);
                setLyrics(response.syncedLyrics);
                markOfflineLyrics(song.id, response.source === 'cache' || hasOfflineLyrics);
            } else if (response?.plainLyrics) {
                setSource(response.source || null);
                setFormat('plain');
                setCachedAt(response.cachedAt || null);
                setLyrics([{ time: 0, text: response.plainLyrics }]);
                markOfflineLyrics(song.id, response.source === 'cache' || hasOfflineLyrics);
            } else {
                setError(isOffline ? 'No hay letras guardadas sin conexión para esta canción.' : 'No se encontraron letras.');
            }
        } catch {
            if (requestId !== requestIdRef.current) return;
            setError(isOffline ? 'No se pudieron leer las letras guardadas.' : 'Error al obtener las letras.');
        } finally {
            if (requestId === requestIdRef.current) setIsLoading(false);
        }
    }, [song, isOffline, markOfflineLyrics, hasOfflineLyrics]);

    const forceRefresh = useCallback(async () => {
        if (!song || isOffline) return;
        const requestId = ++requestIdRef.current;
        setIsLoading(false);
        setIsRefreshing(true);
        setError(null);
        try {
            const response = await LyricsService.forceRefreshLyricsForSong(song);
            if (requestId !== requestIdRef.current) return;
            if (response?.syncedLyrics?.length) {
                setLyrics(response.syncedLyrics);
                setSource('network');
                setFormat('synced');
                setCachedAt(response.cachedAt || Date.now());
                markOfflineLyrics(song.id, true);
            } else if (response?.plainLyrics) {
                setLyrics([{ time: 0, text: response.plainLyrics }]);
                setSource('network');
                setFormat('plain');
                setCachedAt(response.cachedAt || Date.now());
                markOfflineLyrics(song.id, true);
            } else {
                setError('No se encontró una versión nueva de la letra.');
            }
        } catch {
            if (requestId !== requestIdRef.current) return;
            setError('No se pudo refrescar la letra.');
        } finally {
            if (requestId === requestIdRef.current) setIsRefreshing(false);
        }
    }, [song, isOffline, markOfflineLyrics]);

    // Carga automática al cambiar de canción (si está habilitado).
    useEffect(() => {
        if (enabled && song) {
            loadLyrics();
        }
        return () => {
            requestIdRef.current += 1;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, song?.id]);

    const isSynced = Boolean(lyrics && !(lyrics.length === 1 && lyrics[0].time === 0));

    // Seguimiento de la línea activa según la posición de reproducción.
    useEffect(() => {
        if (!lyrics || !isSynced) return;
        const visualPosition = Math.max(0, currentSeconds + LYRIC_VISUAL_ADVANCE_SECONDS);
        let newIndex = -1;
        for (let i = 0; i < lyrics.length; i++) {
            if (visualPosition >= lyrics[i].time) newIndex = i;
            else break;
        }
        setActiveIndex((prev) => (prev === newIndex ? prev : newIndex));
    }, [currentSeconds, lyrics, isSynced]);

    return {
        lyrics,
        source,
        format,
        cachedAt,
        isLoading,
        isRefreshing,
        error,
        activeIndex,
        isSynced,
        reload: loadLyrics,
        forceRefresh,
    };
}
