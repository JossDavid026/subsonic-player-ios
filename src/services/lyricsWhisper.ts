import { NativeModules, Platform } from 'react-native';
import { MashupCatalog, catalogScope } from '../features/mashup/catalog';
import { useNetworkStore } from '../store/networkStore';
import type { Song } from '../types';
import { isTelevision } from './television';
import { createLyricsDraft, lyricsFromWhisper } from './lyrics';

interface LyricsWhisperBridge {
    lyricsWhisperStatus(): Promise<string>;
    downloadLyricsWhisperModel?(): Promise<void>;
    generateLyrics(scope: string, uri: string, id: string): Promise<string>;
    cancelLyricsWhisper(id: string): void;
    readMashupLrc?(uri: string, sidecar: boolean): Promise<string | null>;
}

const native: LyricsWhisperBridge | undefined = !isTelevision && (Platform.OS === 'ios' || Platform.OS === 'android')
    ? NativeModules.Mashup : undefined;
export const canGenerateLyrics = typeof native?.generateLyrics === 'function';
let nextJob = 0;

async function prepareModel(bridge: LyricsWhisperBridge, check: () => void, report: (message: string) => void) {
    const status = async () => {
        const value: { supported: boolean; state: string; error?: string; downloadedBytes?: number; bytes?: number } =
            JSON.parse(await bridge.lyricsWhisperStatus());
        check();
        if (!value.supported) throw new Error('Este dispositivo no tiene disponible Whisper Tiny Q5_1.');
        return value;
    };
    let model = await status();
    if (model.state === 'installed') return;
    if (!bridge.downloadLyricsWhisperModel) throw new Error('El modelo Tiny Q5_1 no está incluido en esta instalación.');
    if (model.state !== 'downloading') {
        if (useNetworkStore.getState().isOffline) throw new Error('Conéctate a Internet para descargar Whisper Tiny Q5_1.');
        await bridge.downloadLyricsWhisperModel();
    }
    for (;;) {
        model = await status();
        if (model.state === 'installed') return;
        if (model.state !== 'downloading') throw new Error(model.error || 'La descarga de Tiny Q5_1 se interrumpió.');
        const percent = Math.floor(100 * (model.downloadedBytes ?? 0) / (model.bytes || 1));
        report(`Descargando Tiny Q5_1 · ${percent} %`);
        await new Promise(resolve => setTimeout(resolve, 750));
    }
}

export async function generateLyricDraft(song: Song, signal: AbortSignal, report: (message: string) => void) {
    if (!native || !canGenerateLyrics) throw new Error('Whisper no está disponible en esta instalación.');
    const bridge = native;
    const scope = catalogScope();
    const check = () => {
        if (signal.aborted || scope !== catalogScope()) throw new Error('Se canceló la generación de la letra.');
    };
    check();
    report('Preparando el audio…');
    const uri = await new MashupCatalog(check).audio(song);
    check();
    if (song.id.startsWith('local-') && bridge.readMashupLrc) {
        const sidecar = await bridge.readMashupLrc(uri, true).catch(() => null);
        check();
        if (sidecar) {
            const draft = (() => { try { return createLyricsDraft(sidecar, 'manual'); } catch { return null; } })();
            if (draft?.format === 'lrc') return draft;
        }
    }
    await prepareModel(bridge, check, report);
    report('Transcribiendo la canción…');
    const id = `lyrics-${++nextJob}`;
    const cancel = () => bridge.cancelLyricsWhisper(id);
    signal.addEventListener('abort', cancel);
    try {
        check();
        const evidence = await bridge.generateLyrics(scope, uri, id);
        check();
        const content = lyricsFromWhisper(JSON.parse(evidence));
        if (!content) throw new Error('Whisper no encontró versos. Puedes escribir o pegar la letra.');
        return createLyricsDraft(content, 'whisper');
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}
