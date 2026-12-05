import { accountStorage as AsyncStorage } from './tvAccountStorage';
import { subsonicApi } from '../api/subsonic';
import { cleanLyricsTitle, primaryLyricsArtist, lyricsFromLrclib, lyricsFromOvh, lyricsFromSubsonic, rankLyricsCandidate, type LyricsDraft, type LyricsResponse } from './lyrics';
import { LyricsProviderClient } from './LyricsProviderClient';
import { fetchSavedLyric, readCachedLyric, savedLyricsScope, saveOwnLyric, type LyricsSong } from './SavedLyrics';
export type { LyricLine, LyricsResponse } from './lyrics';

const CACHE_PREFIX = '@lyrics_cache:';
const DAY = 86_400_000;
const CACHE_LOOKUP_REVISION = 1;
const NETWORK_WARNING = 'No se pudo actualizar la letra. Se conserva la copia guardada.';

export class LyricsService {
    private static inflight = new Map<string, Promise<LyricsResponse | null>>();
    private static lrclib = new LyricsProviderClient('LRCLIB', 'https://lrclib.net/api/');
    private static ovh = new LyricsProviderClient('lyrics.ovh', 'https://api.lyrics.ovh/v1/');

    static songKey(song: LyricsSong): string {
        const scope = savedLyricsScope(song);
        return JSON.stringify([scope.owner, scope.trackKey, this.providerKey(song)]);
    }

    private static providerKey(song: LyricsSong): string {
        const config = subsonicApi.getConfig();
        return JSON.stringify([config?.url || '', config?.username || '', song.id, song.title, song.artist, song.album, song.duration || 0]);
    }

    private static cacheKey(song: LyricsSong): string { return `${CACHE_PREFIX}v2:${this.providerKey(song)}`; }
    private static legacyCacheKey(song: LyricsSong): string {
        return CACHE_PREFIX + [song.id, song.title, song.artist, song.album]
            .map(part => String(part || '').trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
    }

    static async fetchLyrics(title: string, artist: string, album?: string, duration?: number): Promise<LyricsResponse | null> {
        if (!title?.trim() || !artist?.trim()) return null;
        const failures: string[] = [];
        try {
            const primary = await this.fetchLrclibLyrics(title, artist, album, duration);
            if (primary) return primary;
        } catch (error) {
            failures.push(error instanceof Error ? error.message : 'No se pudo consultar LRCLIB.');
        }
        // Otra ruta de LRCLIB comparte la misma caída; el respaldo usa un proveedor independiente.
        try {
            const path = `${encodeURIComponent(primaryLyricsArtist(artist))}/${encodeURIComponent(cleanLyricsTitle(title))}`;
            const backup = lyricsFromOvh(await this.ovh.get(path));
            if (backup) return backup;
        } catch (error) {
            failures.push(error instanceof Error ? error.message : 'No se pudo consultar lyrics.ovh.');
        }
        if (failures.length) throw new Error(`No se pudo completar la búsqueda de letras. ${failures.join(' ')} Vuelve a intentarlo.`);
        return null;
    }

    private static async fetchLrclibLyrics(title: string, artist: string, album?: string, duration?: number): Promise<LyricsResponse | null> {
        const params = new URLSearchParams({ track_name: title.trim(), artist_name: artist.trim() });
        if (album?.trim()) params.set('album_name', album.trim());
        if (duration && Number.isFinite(duration) && duration > 0 && duration <= 3600) params.set('duration', String(Math.round(duration)));
        let failure: unknown;
        let fallback: LyricsResponse | null = null;
        const exact = await this.lrclib.get(`get?${params}`) as any;
        fallback = exact && rankLyricsCandidate(exact, title, artist, album, duration) >= 0 ? lyricsFromLrclib(exact, duration) : null;
        if (fallback?.syncedLyrics || fallback?.instrumental) return fallback;
        const cleanTitle = cleanLyricsTitle(title);
        const cleanArtist = primaryLyricsArtist(artist);
        const searches = [
            new URLSearchParams({ track_name: cleanTitle, artist_name: cleanArtist }),
            // La búsqueda por palabras permite diferencias de puntuación en los tags.
            new URLSearchParams({ q: `${cleanTitle} ${cleanArtist}` }),
        ];
        for (const search of searches) {
            try {
                const candidates = await this.lrclib.get(`search?${search}`);
                if (!Array.isArray(candidates)) continue;
                const ranked = candidates.map(candidate => ({ candidate, score: rankLyricsCandidate(candidate, title, artist, album, duration) }))
                    .filter(item => item.score >= 0).sort((a, b) => b.score - a.score);
                for (const { candidate } of ranked) {
                    const found = lyricsFromLrclib(candidate, duration);
                    if (!found) continue;
                    if (found.syncedLyrics) return found;
                    fallback ||= found;
                }
                if (fallback) return fallback;
            } catch (error) {
                failure = error;
                break;
            }
        }
        if (fallback) return fallback;
        if (failure) throw failure;
        return null;
    }

    static async getCachedLyrics(song: LyricsSong): Promise<LyricsResponse | null> {
        return await readCachedLyric(savedLyricsScope(song)) || this.getCachedProviderLyrics(song);
    }

    private static async getCachedProviderLyrics(song: LyricsSong): Promise<LyricsResponse | null> {
        try {
            const current = await AsyncStorage.getItem(this.cacheKey(song));
            const raw = current || await AsyncStorage.getItem(this.legacyCacheKey(song));
            if (!raw) return null;
            const parsed = JSON.parse(raw) as LyricsResponse & { lookupRevision?: number };
            const lines = Array.isArray(parsed.syncedLyrics) ? parsed.syncedLyrics.filter(line => Number.isFinite(line?.time) && line.time >= 0 && typeof line.text === 'string').sort((a, b) => a.time - b.time) : [];
            const plain = typeof parsed.plainLyrics === 'string' ? parsed.plainLyrics.trim() : '';
            const synced = lines.some(line => line.text) ? lines : null;
            if (!synced && !plain && parsed.instrumental !== true) return null;
            // Los respaldos anteriores se obtuvieron mientras LRCLIB rechazaba el cliente genérico.
            const outdatedFallback = !synced && parsed.provider === 'lyrics.ovh' && parsed.lookupRevision !== CACHE_LOOKUP_REVISION;
            return { syncedLyrics: synced, plainLyrics: plain || null, instrumental: parsed.instrumental === true,
                provider: parsed.provider || 'LRCLIB', source: 'cache', cachedAt: current && !outdatedFallback ? parsed.cachedAt : 0,
                format: synced ? 'synced' : plain ? 'plain' : 'none' };
        } catch { return null; }
    }

    static async cacheLyrics(song: LyricsSong, lyrics: LyricsResponse): Promise<boolean> {
        return this.cacheProviderLyrics(this.cacheKey(song), lyrics);
    }

    private static async cacheProviderLyrics(key: string, lyrics: LyricsResponse): Promise<boolean> {
        try {
            await AsyncStorage.setItem(key, JSON.stringify({ ...lyrics, warning: undefined, cachedAt: Date.now(), lookupRevision: CACHE_LOOKUP_REVISION }));
            return true;
        } catch { return false; }
    }

    static async hasCachedLyrics(song: LyricsSong): Promise<boolean> { return Boolean(await this.getCachedLyrics(song)); }

    static canSync(song: LyricsSong): boolean {
        const scope = savedLyricsScope(song);
        return scope.remote && !!scope.token;
    }

    static fetchSavedLyrics(song: LyricsSong): Promise<LyricsResponse | null> {
        return fetchSavedLyric(savedLyricsScope(song));
    }

    static saveLyrics(song: LyricsSong, draft: LyricsDraft, revision: number, online: boolean) {
        return saveOwnLyric(savedLyricsScope(song), draft, revision, online);
    }

    static async fetchLyricsForSong(song: LyricsSong, options?: { allowNetwork?: boolean; preferCache?: boolean; forceRefresh?: boolean }): Promise<LyricsResponse | null> {
        const key = this.songKey(song);
        const providerKey = this.cacheKey(song);
        const scope = savedLyricsScope(song);
        const saved = await readCachedLyric(scope);
        if (options?.allowNetwork === false) return saved || this.getCachedProviderLyrics(song);
        try {
            const shared = await fetchSavedLyric(scope);
            if (shared) return shared;
        } catch {
            if (saved) return { ...saved, warning: NETWORK_WARNING };
        }
        if (saved) return saved;
        if (key !== this.songKey(song)) return null;
        const cached = await this.getCachedProviderLyrics(song);
        const fresh = cached?.cachedAt && Date.now() - cached.cachedAt < (cached.syncedLyrics ? 30 * DAY : DAY);
        if (cached && fresh && options?.preferCache !== false && !options?.forceRefresh) return cached;
        if (key !== this.songKey(song)) return null;
        const existing = this.inflight.get(key);
        if (existing) return existing;
        const request = this.loadFromProviders(song).then(async response => {
            if (!response) return cached ? { ...cached, warning: 'No se encontró una versión nueva. Se conserva la letra guardada.' } : null;
            if (cached?.syncedLyrics && !response.syncedLyrics) {
                return { ...cached, warning: 'Se conserva la letra sincronizada guardada; no se encontró una versión sincronizada nueva.' };
            }
            const saved = await this.cacheProviderLyrics(providerKey, response);
            return { ...response, cachedAt: saved ? Date.now() : undefined,
                warning: saved ? undefined : 'La letra se puede leer, pero no se pudo guardar para usarla sin conexión.' };
        }).catch(error => {
            if (cached) return { ...cached, warning: NETWORK_WARNING };
            throw error;
        }).finally(() => { if (this.inflight.get(key) === request) this.inflight.delete(key); });
        this.inflight.set(key, request);
        return request;
    }

    private static async loadFromProviders(song: LyricsSong): Promise<LyricsResponse | null> {
        // Los tags y archivos .lrc del servidor pertenecen a esta grabación.
        try {
            const serverLyrics = lyricsFromSubsonic(await subsonicApi.getLyricsBySongId(song.id));
            if (serverLyrics) return serverLyrics;
        } catch { /* Servidores sin songLyrics siguen funcionando con los proveedores externos. */ }
        return this.fetchLyrics(song.title, song.artist, song.album, song.duration);
    }

    static forceRefreshLyricsForSong(song: LyricsSong): Promise<LyricsResponse | null> {
        return this.fetchLyricsForSong(song, { allowNetwork: true, preferCache: false, forceRefresh: true });
    }
}
