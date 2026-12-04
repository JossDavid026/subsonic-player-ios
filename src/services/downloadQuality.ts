import type { Song } from '../types';

export const DOWNLOAD_QUALITIES = [
    { value: 'flac', label: 'FLAC', detail: 'Mejor calidad, mayor peso' },
    { value: 'opus192', label: 'Opus 192', detail: 'Calidad/peso', kbps: 192 },
    { value: 'opus128', label: 'Opus 128', detail: 'Menor peso', kbps: 128 },
] as const;

export type DownloadQuality = typeof DOWNLOAD_QUALITIES[number]['value'];
export type OpusDownloadQuality = Exclude<DownloadQuality, 'flac'>;

export function parseDownloadQuality(value: unknown): DownloadQuality | null {
    return DOWNLOAD_QUALITIES.find(option => option.value === value)?.value ?? null;
}

export function qualityLabel(quality: DownloadQuality): string {
    return DOWNLOAD_QUALITIES.find(option => option.value === quality)!.label;
}

export function songFormat(song: Song, quality?: DownloadQuality, localFormat?: string): string {
    if (quality && quality !== 'flac') return qualityLabel(quality);
    const suffix = (localFormat || song.suffix || song.contentType?.split('/')[1] || '').toLowerCase().replace(/^x-/, '');
    if (suffix === 'mpeg') return 'MP3';
    if (suffix === 'opus') return Number(song.bitRate) > 0 ? `Opus ${song.bitRate}` : 'Opus';
    return suffix.toUpperCase();
}

export function estimateDownloadBytes(
    songs: Pick<Song, 'duration' | 'bitRate' | 'size'>[],
    quality: DownloadQuality,
    kind: 'song' | 'stems',
    converting = false,
): number | null {
    let bytes = 0;
    for (const song of songs) {
        if (quality === 'flac' && kind === 'song' && !converting && song.size && song.size > 0) {
            bytes += song.size;
            continue;
        }
        if (!(song.duration > 0)) return null;
        if (quality === 'flac') {
            const kbps = kind === 'stems' ? 1_000 : converting ? 1_200 : song.bitRate || 900;
            bytes += song.duration * kbps * 125 * (kind === 'stems' ? 4 : 1);
        } else {
            const kbps = quality === 'opus192' ? 192 : 128;
            bytes += song.duration * kbps * 125 * (kind === 'stems' ? 4 : 1) * 1.01;
        }
    }
    return bytes;
}
