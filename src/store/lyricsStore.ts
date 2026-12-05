import { create } from 'zustand';
import { LyricsService, type LyricsResponse } from '../services/LyricsService';
import { isPrivateRadioPlayback } from '../features/radio/playback';
import type { LyricsDraft } from '../services/lyrics';
import type { Song } from '../types';

interface LyricsState {
    songKey: string;
    response: LyricsResponse | null;
    isLoading: boolean;
    isRefreshing: boolean;
    error: string | null;
    allowNetwork: boolean;
    loadSong: (song: Song | null, allowNetwork: boolean, forceRefresh?: boolean) => Promise<void>;
    refreshSavedSong: (song: Song) => Promise<void>;
    saveSong: (song: Song, songKey: string, draft: LyricsDraft, revision: number, online: boolean) => Promise<void>;
}

let generation = 0;
let pending: Promise<void> | null = null;

/** La pantalla y el widget comparten una petición y nunca publican una pista anterior. */
export const useLyricsStore = create<LyricsState>((set, get) => ({
    songKey: '', response: null, isLoading: false, isRefreshing: false, error: null, allowNetwork: true,
    loadSong: async (song, allowNetwork, forceRefresh = false) => {
        // Player, lyrics sheet and widget may request the same recording independently.
        if (isPrivateRadioPlayback()) allowNetwork = false;
        const key = song ? LyricsService.songKey(song) : '';
        const sameSong = key === get().songKey;
        if (sameSong && allowNetwork === get().allowNetwork && !forceRefresh) {
            await pending;
            return;
        }
        const requestId = ++generation;
        const previous = sameSong ? get().response : null;
        set({ songKey: key, response: previous, allowNetwork, error: null,
            isLoading: !!song && !previous, isRefreshing: !!song && !!previous });
        if (!song) { pending = null; return; }
        const request = (async () => {
            try {
                const response = await LyricsService.fetchLyricsForSong(song, { allowNetwork, forceRefresh });
                if (generation !== requestId || key !== LyricsService.songKey(song)) return;
                set({ response: response || previous, error: response ? null : previous
                    ? 'No se encontró una versión nueva. Se conserva la letra actual.'
                    : allowNetwork ? 'No se encontraron letras para esta grabación.' : 'No hay letras guardadas sin conexión para esta canción.' });
            } catch (error) {
                if (generation === requestId) set({ error: error instanceof Error ? error.message : 'No se pudieron obtener las letras. Vuelve a intentarlo.' });
            } finally {
                if (generation === requestId) { set({ isLoading: false, isRefreshing: false }); pending = null; }
            }
        })();
        pending = request;
        await request;
    },
    refreshSavedSong: async song => {
        const key = LyricsService.songKey(song);
        if (pending || key !== get().songKey || !get().allowNetwork || isPrivateRadioPlayback()) return;
        const requestId = generation;
        try {
            const response = await LyricsService.fetchSavedLyrics(song);
            if (generation !== requestId || key !== LyricsService.songKey(song) || isPrivateRadioPlayback()) return;
            if (response?.savedLyric && response.savedLyric.revision > (get().response?.savedLyric?.revision ?? 0)) {
                set({ response, error: null });
            }
        } catch { /* Retain the current lyric until reconnect or a manual refresh. */ }
    },
    saveSong: async (song, songKey, draft, revision, online) => {
        if (songKey !== LyricsService.songKey(song) || isPrivateRadioPlayback()) {
            throw new Error('Cambió la biblioteca o la cuenta. Abre de nuevo el editor de letras.');
        }
        const response = await LyricsService.saveLyrics(song, draft, revision, online);
        if (songKey === get().songKey && songKey === LyricsService.songKey(song) && !isPrivateRadioPlayback()) {
            generation++;
            pending = null;
            set({ response, error: null, isLoading: false, isRefreshing: false });
        }
    },
}));
