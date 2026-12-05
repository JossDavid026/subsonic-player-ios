import { DOWNLOAD_QUALITIES, estimateDownloadBytes, qualityLabel, songFormat, type DownloadQuality, type OpusDownloadQuality } from '../services/downloadQuality';
import { downloadAudioNative } from '../services/downloadAudioNative';
import { useConfigStore } from '../store/configStore';
import { useDialogStore } from '../store/dialogStore';
import { useDownloadStore } from '../store/downloadStore';
import type { Playlist, Song } from '../types';

type QualityKind = 'song' | 'stems';
const downloadTitle = '¿En qué calidad quieres descargarla?';

export function chooseDownloadQuality(
    songs: Song[],
    kind: QualityKind,
    onSelect: (quality: DownloadQuality) => void | Promise<void>,
    converting = false,
    context?: 'playlist',
) {
    const config = useConfigStore.getState();
    const preference = kind === 'stems' ? config.defaultStemQuality : config.defaultSongQuality;
    if (!converting && preference) return onSelect(preference);
    const originalFormat = songs.length === 1 ? songFormat(songs[0]) : '';
    const message = converting
        ? kind === 'song' ? 'Se usará el archivo del teléfono. Si ya fue comprimido, FLAC conserva su audio actual.' : 'Se usarán los stems guardados.'
        : kind === 'stems' ? context === 'playlist'
            ? 'Peso total estimado de los stems de la playlist.' : 'Peso total estimado de los cuatro stems de la canción.'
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

export function requestPlaylistDownload(playlist: Playlist, songs: Song[]) {
    return requestSongDownload(songs, quality => useDownloadStore.getState().downloadPlaylist(playlist, songs, { quality }));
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

export function showPlaylistConversion(playlist: Pick<Playlist, 'id' | 'name'>, songs: Song[]) {
    const { showConfirm, showMessage } = useDialogStore.getState();
    const convert = async (quality: OpusDownloadQuality) => {
        try {
            const result = await useDownloadStore.getState().convertPlaylist(playlist, songs, quality);
            if (!result) return;
            const { converted, skipped, failed } = result;
            const counts = [`${converted} ${converted === 1 ? 'canción convertida' : 'canciones convertidas'} a ${qualityLabel(quality)}`];
            if (skipped) counts.push(`${skipped} ${skipped === 1 ? 'omitida' : 'omitidas'}`);
            if (failed.length) counts.push(`${failed.length} con error`);
            const failures = failed.length ? `\n\n${failed.slice(0, 5).join('\n')}${failed.length > 5 ? '\n…' : ''}` : '';
            showMessage('Conversión de playlist', `${counts.join(' · ')}${failures}`);
        } catch (error) {
            showMessage('No se pudo convertir la playlist', error instanceof Error ? error.message : 'Vuelve a intentarlo.');
        }
    };
    showConfirm({
        title: 'Convertir calidad de la playlist',
        message: 'Se usarán las canciones descargadas en este teléfono. El cambio se aplica también en otras playlists que comparten esas descargas.',
        actions: [
            ...DOWNLOAD_QUALITIES.filter(option => option.value !== 'flac').map(option => ({
                label: option.label,
                detail: option.detail,
                onPress: () => { void convert(option.value); },
            })),
            { label: 'Cancelar', variant: 'cancel' },
        ],
    });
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
