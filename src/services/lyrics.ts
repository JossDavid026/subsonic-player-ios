export interface LyricLine { time: number; text: string }
export type LyricsFormat = 'synced' | 'plain' | 'none';
export interface LyricsResponse {
    syncedLyrics: LyricLine[] | null;
    plainLyrics: string | null;
    provider: string;
    instrumental?: boolean;
    source?: 'cache' | 'network';
    cachedAt?: number;
    format?: LyricsFormat;
    warning?: string;
}

export function normalizeLyricsText(value: unknown): string {
    return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function cleanLyricsTitle(value: string): string {
    return value.replace(/\s*[([][^)\]]*(?:feat\.?|ft\.?|remaster(?:ed)?)[^)\]]*[)\]]/gi, '')
        .replace(/\s*[-–—]\s*(?:\d{4}\s*)?remaster.*$/i, '')
        .replace(/\s+(?:feat\.?|ft\.)\s+.*$/i, '').trim();
}

export function primaryLyricsArtist(value: string): string {
    return value.split(/\s*[•;]\s*|\s+(?:feat\.?|ft\.?|&|with|con)\s+/i)[0].trim();
}

/** LRC: admite segundos enteros, múltiples marcas, fracciones y offset global. */
export function parseSyncedLyrics(lrc: string): LyricLine[] {
    const offset = Number(lrc.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0) / 1000;
    const lines: LyricLine[] = [];
    for (const raw of lrc.split(/\r?\n/)) {
        const stamps = [...raw.matchAll(/\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g)];
        if (!stamps.length) continue;
        const last = stamps[stamps.length - 1];
        const text = raw.slice(last.index! + last[0].length).replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
        for (const stamp of stamps) {
            const time = Number(stamp[1]) * 60 + Number(stamp[2]) + Number(`0.${stamp[3] || '0'}`) - offset;
            lines.push({ time: Math.max(0, time), text });
        }
    }
    return lines.sort((a, b) => a.time - b.time)
        .filter((line, i, all) => i === 0 || line.time !== all[i - 1].time || line.text !== all[i - 1].text);
}

export function activeLyricIndex(lines: LyricLine[] | null | undefined, seconds: number): number {
    if (!lines?.length || !Number.isFinite(seconds)) return -1;
    let low = 0;
    let high = lines.length - 1;
    let active = -1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (lines[mid].time <= seconds) { active = mid; low = mid + 1; }
        else high = mid - 1;
    }
    return active;
}

interface LrclibRecord {
    trackName?: string;
    artistName?: string;
    albumName?: string;
    duration?: number;
    syncedLyrics?: string;
    plainLyrics?: string;
    instrumental?: boolean;
}

export function lyricsFromLrclib(record: LrclibRecord | null | undefined, duration?: number): LyricsResponse | null {
    if (!record) return null;
    const lines = typeof record.syncedLyrics === 'string' ? parseSyncedLyrics(record.syncedLyrics) : [];
    const plain = (typeof record.plainLyrics === 'string' ? record.plainLyrics.trim() : '') || lines.map(line => line.text).join('\n').trim();
    if (!lines.some(line => line.text) && !plain && !record.instrumental) return null;
    const timingMatches = !duration || !record.duration || Math.abs(duration - record.duration) <= 6;
    const synced = timingMatches && lines.some(line => line.text) ? lines : null;
    return { syncedLyrics: synced, plainLyrics: plain || null, provider: 'LRCLIB', source: 'network',
        instrumental: !synced && !plain && record.instrumental === true, format: synced ? 'synced' : plain ? 'plain' : 'none' };
}

/** lyrics.ovh entrega texto sin tiempos ni metadatos de la grabación. */
export function lyricsFromOvh(record: unknown): LyricsResponse | null {
    if (!record || typeof record !== 'object' || !('lyrics' in record) || typeof record.lyrics !== 'string') return null;
    const plain = record.lyrics.replace(/\r\n?/g, '\n').trim();
    return plain ? { syncedLyrics: null, plainLyrics: plain, provider: 'lyrics.ovh', source: 'network', format: 'plain' } : null;
}

/** Tanto título como artista deben coincidir; una duración parecida no basta. */
export function rankLyricsCandidate(record: LrclibRecord, title: string, artist: string, album?: string, duration?: number): number {
    const wantedTitle = normalizeLyricsText(cleanLyricsTitle(title));
    const foundTitle = normalizeLyricsText(cleanLyricsTitle(record.trackName || ''));
    const wantedArtist = normalizeLyricsText(primaryLyricsArtist(artist));
    const foundArtist = normalizeLyricsText(primaryLyricsArtist(record.artistName || ''));
    if (!wantedTitle || wantedTitle !== foundTitle || !wantedArtist || wantedArtist !== foundArtist) return -1;
    const difference = duration && Number(record.duration) > 0 ? Math.abs(duration - Number(record.duration)) : 0;
    // Diferentes interpretaciones en vivo pueden compartir título y artista.
    if (difference > 15) return -1;
    return 20 + (difference <= 2 ? 6 : difference <= 5 ? 3 : 0)
        + (normalizeLyricsText(album) === normalizeLyricsText(record.albumName) ? 2 : 0)
        + (record.syncedLyrics ? 1 : 0);
}

export interface StructuredLyrics {
    synced?: boolean;
    offset?: number;
    line?: { start?: number; value?: string }[];
}

export function lyricsFromSubsonic(entries: StructuredLyrics[]): LyricsResponse | null {
    for (const entry of [...entries].sort((a, b) => Number(!!b.synced) - Number(!!a.synced))) {
        const valid = (entry.line || []).filter(line => typeof line.value === 'string');
        if (!valid.some(line => line.value!.trim())) continue;
        const offset = Number.isFinite(entry.offset) ? entry.offset! : 0;
        const synced = entry.synced ? valid.filter(line => Number.isFinite(line.start)).map(line => ({
            time: Math.max(0, (line.start! - offset) / 1000), text: line.value!.trim(),
        })).sort((a, b) => a.time - b.time) : null;
        return { syncedLyrics: synced?.length ? synced : null, plainLyrics: valid.map(line => line.value).join('\n'),
            provider: 'Navidrome / Subsonic', source: 'network', format: synced?.length ? 'synced' : 'plain' };
    }
    return null;
}
