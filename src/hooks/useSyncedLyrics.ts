import { useCallback, useEffect, useMemo, useState } from 'react';
import TrackPlayer from 'react-native-track-player';
import { AppState } from 'react-native';
import { usePlayerStore } from '../store/playerStore';
import { useNetworkStore } from '../store/networkStore';
import { useDownloadStore } from '../store/downloadStore';
import { useLyricsStore } from '../store/lyricsStore';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { LyricsService } from '../services/LyricsService';
import { isTelevision } from '../services/television';
import { activeLyricIndex, type LyricLine, type LyricsFormat, type SavedLyric } from '../services/lyrics';
import type { Song } from '../types';
export type { LyricsFormat } from '../services/lyrics';

export interface SyncedLyricsState {
    lyrics: LyricLine[] | null;
    source: 'cache' | 'network' | null;
    provider: string | null;
    format: LyricsFormat;
    cachedAt: number | null;
    isLoading: boolean;
    isRefreshing: boolean;
    error: string | null;
    warning: string | null;
    instrumental: boolean;
    savedLyric: SavedLyric | null;
    activeIndex: number;
    isSynced: boolean;
    reload: () => void;
    forceRefresh: () => void;
}

/** Poll only while verses can advance; paused seeks use the existing JS snapshot. */
export function startLyricsProgress(enabled: boolean, onPosition: (seconds: number) => void) {
    if (!enabled) return () => {};
    let foreground = AppState.currentState === 'active';
    let stopped = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const restart = () => {
        const request = ++generation;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (stopped || !foreground) return;
        const player = usePlayerStore.getState().player;
        onPosition(player.position / 1000);
        if (!player.isPlaying) return;
        const current = () => !stopped && foreground && request === generation;
        const poll = async () => {
            timer = null;
            if (!current()) return;
            try {
                const progress = await TrackPlayer.getProgress();
                if (current()) onPosition(progress.position);
            } catch { /* TrackPlayer may be restoring its queue. */ }
            if (current()) timer = setTimeout(poll, 250);
        };
        void poll();
    };
    const app = AppState.addEventListener('change', state => { foreground = state === 'active'; restart(); });
    const player = usePlayerStore.subscribe((state, previous) => {
        if (state.player.isPlaying !== previous.player.isPlaying) restart();
        else if (foreground && !state.player.isPlaying && state.player.position !== previous.player.position) onPosition(state.player.position / 1000);
    });
    restart();
    return () => { stopped = true; generation++; if (timer !== null) clearTimeout(timer); app.remove(); player(); };
}

export function useSyncedLyrics(song: Song | null, enabled: boolean): SyncedLyricsState {
    const isOffline = useNetworkStore(s => s.isOffline);
    const token = useAuthStore(s => s.token);
    useAuthStore(s => s.user?.id);
    useConfigStore(s => s.serverConfig);
    const state = useLyricsStore();
    const key = song ? LyricsService.songKey(song) : '';
    const matches = key === state.songKey;
    const response = matches ? state.response : null;
    const [foreground, setForeground] = useState(AppState.currentState === 'active');
    const [activeIndex, setActiveIndex] = useState(-1);
    useEffect(() => {
        const listener = AppState.addEventListener('change', state => setForeground(state === 'active'));
        return () => listener.remove();
    }, []);
    const loadSong = state.loadSong;
    const reload = useCallback(() => { if (song && enabled) void loadSong(song, !isOffline, true); }, [key, enabled, isOffline, loadSong]);

    useEffect(() => {
        if (!enabled || !foreground) return;
        const update = () => {
            if (song && !isOffline && LyricsService.canSync(song)) void state.refreshSavedSong(song);
        };
        const current = useLyricsStore.getState();
        const reuse = key === current.songKey && current.allowNetwork === !isOffline;
        void loadSong(song, !isOffline);
        if (!song || isOffline || !LyricsService.canSync(song)) return;
        if (reuse) update();
        const timer = setInterval(update, 60_000);
        return () => clearInterval(timer);
    }, [key, enabled, foreground, isOffline, token, loadSong, state.refreshSavedSong]);

    useEffect(() => {
        if (!isTelevision && response && song) {
            useDownloadStore.getState().markOfflineLyrics(song.id, response.source === 'cache' || !!response.cachedAt);
        }
    }, [response, song?.id]);

    const lyrics = useMemo(() => response?.syncedLyrics || (response?.plainLyrics ? [{ time: 0, text: response.plainLyrics }] : null), [response]);
    const isSynced = !!response?.syncedLyrics?.length;
    useEffect(() => startLyricsProgress(enabled && isSynced, position => {
        setActiveIndex(activeLyricIndex(lyrics, position));
    }), [enabled, isSynced, lyrics, key]);
    const error = matches ? state.error : null;
    return {
        lyrics, source: response?.source || null, provider: response?.provider || null,
        format: response?.format || 'none', cachedAt: response?.cachedAt || null,
        isLoading: enabled && !!song && (!matches || state.isLoading), isRefreshing: matches && state.isRefreshing,
        error: response ? null : error, warning: response?.warning || (response ? error : null),
        instrumental: !!response?.instrumental,
        savedLyric: response?.savedLyric ?? null,
        activeIndex: isSynced ? activeIndex : -1, isSynced,
        reload, forceRefresh: reload,
    };
}
