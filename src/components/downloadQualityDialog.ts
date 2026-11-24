import { DOWNLOAD_QUALITIES, estimateDownloadBytes, qualityLabel, songFormat, type DownloadQuality } from '../services/downloadQuality';
import { downloadAudioNative } from '../services/downloadAudioNative';
import { useConfigStore } from '../store/configStore';
import { useDialogStore } from '../store/dialogStore';
import { useDownloadStore } from '../store/downloadStore';
import type { Song } from '../types';

type QualityKind = 'song' | 'stems';
const downloadTitle = '¿En qué calidad quieres descargarla?';

export function chooseDownloadQuality(
    songs: Song[],
    kind: QualityKind,
    onSelect: (quality: DownloadQuality) => void | Promise<void>,
    converting = false,
) {
    const config = useConfigStore.getState();
    const preference = kind === 'stems' ? config.defaultStemQuality : config.defaultSongQuality;
    if (!converting && preference) return onSelect(preference);
    const originalFormat = songs.length === 1 ? songFormat(songs[0]) : '';
    const message = converting
        ? kind === 'song' ? 'Se usará el archivo del teléfono. Si ya fue comprimido, FLAC conserva su audio actual.' : 'Se usarán los stems guardados.'
        : kind === 'stems' ? 'Peso total estimado de los cuatro stems por canción.'
        : originalFormat && originalFormat !== 'FLAC' ? `La primera opción conserva el original del servidor (${originalFormat}).` : undefined;
    const existing = converting && kind === 'song'
        ? useDownloadStore.getState().downloadedSongs[songs[0]?.id]
        : undefined;
    const currentQuality = existing?.format === 'flac' ? 'flac' : existing?.quality;
    useDialogStore.getState().showConfirm({
        title: converting ? '¿A qué calidad quieres convertirla?' : downloadTitle,
        message,
        actions: [
            ...DOWNLOAD_QUALITIES.map(option => {
                const bytes = estimateDownloadBytes(songs, option.value, kind, converting);
                const estimate = bytes === null ? 'Peso sin estimar' : `≈ ${(bytes / 1_000_000).toFixed(1)} MB`;
                return {
                    label: option.value === 'flac' && !converting && kind === 'song' && originalFormat && originalFormat !== 'FLAC'
                        ? 'Original' : option.label,
                    detail: option.value === 'flac' && kind === 'song' && !converting && songs.length > 1
                        ? 'Archivos originales del servidor' : option.detail,
                    trailing: option.value === currentQuality ? 'Actual' : estimate,
                    onPress: () => onSelect(option.value),
                };
            }),
            { label: 'Cancelar', variant: 'cancel' },
        ],
    });
}

export function requestSongDownload(songs: Song[], onSelect: (quality?: DownloadQuality) => void | Promise<void>) {
    return downloadAudioNative ? chooseDownloadQuality(songs, 'song', onSelect) : onSelect();
}

export function showSongConversion(song: Song) {
    chooseDownloadQuality([song], 'song', async quality => {
        try {
            await useDownloadStore.getState().convertSong(song.id, quality);
        } catch (error) {
            useDialogStore.getState().showMessage('No se pudo convertir la descarga',
                error instanceof Error ? error.message : 'Vuelve a intentarlo.');
        }
    }, true);
}

export function showQualityPreference(kind: QualityKind, quality: DownloadQuality | null) {
    const { setDefaultDownloadQuality } = useConfigStore.getState();
    useDialogStore.getState().showConfirm({
        title: kind === 'song' ? 'Calidad de canciones' : 'Calidad de stems',
        actions: [
            { label: 'Preguntar siempre', trailing: quality === null ? 'Actual' : undefined,
                onPress: () => setDefaultDownloadQuality(kind, null) },
            ...DOWNLOAD_QUALITIES.map(option => ({
                label: qualityLabel(option.value),
                detail: option.detail,
                trailing: option.value === quality ? 'Actual' : undefined,
                onPress: () => setDefaultDownloadQuality(kind, option.value),
            })),
            { label: 'Cancelar', variant: 'cancel' },
        ],
    });
}
