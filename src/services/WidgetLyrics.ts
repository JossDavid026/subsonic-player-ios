import { NativeModules, Platform } from 'react-native';
import { hasLyricWidgetConsumer } from './WidgetPlayback';
import { activeLyricIndex, type LyricsResponse } from './lyrics';

interface WidgetLyrics { current: string; next: string; status: string }
let lastPublished = '';
export function resetWidgetLyrics() { lastPublished = ''; }

export function lyricsForWidget(response: LyricsResponse | null, positionMs: number, loading = false, error: string | null = null): WidgetLyrics {
    if (response?.instrumental) return { current: 'Pista instrumental', next: '', status: 'Sin voz' };
    if (response?.syncedLyrics?.length) {
        const lines = response.syncedLyrics;
        const index = activeLyricIndex(lines, positionMs / 1000);
        const next = lines.slice(index + 1).find(line => line.text)?.text || '';
        return { current: index < 0 ? 'La letra comienza en un momento…' : lines[index].text || '♪', next, status: 'Letra sincronizada' };
    }
    if (response?.plainLyrics) {
        const lines = response.plainLyrics.split(/\r?\n/).filter(line => line.trim());
        return { current: lines[0] || '', next: lines[1] || '', status: 'Sin sincronización · abre la letra completa' };
    }
    if (loading) return { current: 'Buscando la letra…', next: '', status: 'Letras' };
    return { current: error || 'Reproduce una canción para ver su letra', next: '', status: 'Letras' };
}

export function syncWidgetLyrics(response: LyricsResponse | null, positionMs: number, loading: boolean, error: string | null) {
    if (Platform.OS !== 'android' || !NativeModules.WidgetModule?.updateLyrics || !hasLyricWidgetConsumer()) return;
    const payload = lyricsForWidget(response, positionMs, loading, error);
    const identity = JSON.stringify(payload);
    if (identity === lastPublished) return;
    NativeModules.WidgetModule.updateLyrics(payload.current.slice(0, 600), payload.next.slice(0, 600), payload.status);
    lastPublished = identity;
}
