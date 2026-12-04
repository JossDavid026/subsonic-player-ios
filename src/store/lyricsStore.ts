import { create } from 'zustand';
import { LyricsService, type LyricsResponse } from '../services/LyricsService';
import { isPrivateRadioPlayback } from '../features/radio/playback';
import type { Song } from '../types';

interface LyricsState {
    songKey: string;
    response: LyricsResponse | null;
    isLoading: boolean;
    isRefreshing: boolean;
    error: string | null;
    allowNetwork: boolean;
    loadSong: (song: Song | null, allowNetwork: boolean, forceRefresh?: boolean) => Promise<void>;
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
                if (generation !== requestId) return;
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
}));
