import md5 from 'md5';
import { AUTH_API_BASE } from '../api/auth';
import { subsonicApi } from '../api/subsonic';
import { useAuthStore } from '../store/authStore';
import type { Song } from '../types';
import { accountStorage } from './tvAccountStorage';
import { createLyricsDraft, savedLyricsResponse, type LyricsDraft, type LyricsResponse, type SavedLyric } from './lyrics';

export type LyricsSong = Pick<Song, 'id' | 'title' | 'artist' | 'album'> & Partial<Pick<Song, 'duration' | 'path'>>;

function libraryUrl(url: string): string {
    try {
        const server = new URL(url);
        return server.origin + server.pathname.replace(/\/+$/, '');
    } catch { return url.trim().replace(/\/+$/, ''); }
}

export function savedLyricsScope(song: LyricsSong) {
    const { user, token } = useAuthStore.getState();
    const url = subsonicApi.getConfig()?.url;
    const library = url && !song.id.startsWith('local-') ? libraryUrl(url) : null;
    const trackKey = md5(JSON.stringify(library ? [library, song.id] : ['local', song.path || song.id, song.title, song.artist, song.duration]));
    const owner = user?.id ?? '';
    return { trackKey, owner, cacheKey: `@lyrics_cache:own:${owner}:${trackKey}`, remote: !!library, token: owner ? token : null };
}

type LyricsScope = ReturnType<typeof savedLyricsScope>;
const writes = new Map<string, Promise<unknown>>();
const reads = new Map<string, Promise<LyricsResponse | null>>();

export class LyricsConflictError extends Error {
    constructor(readonly revision: number) {
        super('La letra cambió en otro dispositivo. Tu borrador sigue aquí. Puedes volver a guardarlo para reemplazar la versión del servidor.');
    }
}

function decodeLyric(value: unknown): SavedLyric {
    const lyric = value as Partial<SavedLyric> | null;
    if (!lyric || typeof lyric.content !== 'string' || (lyric.origin !== 'manual' && lyric.origin !== 'whisper') ||
        typeof lyric.revision !== 'number' || !Number.isSafeInteger(lyric.revision) || lyric.revision < 1) {
        throw new Error('El servidor devolvió una letra inválida.');
    }
    const draft = createLyricsDraft(lyric.content, lyric.origin);
    if (lyric.format !== draft.format) throw new Error('El formato de la letra guardada es inválido.');
    return { ...draft, revision: lyric.revision };
}

export async function readCachedLyric(scope: LyricsScope): Promise<LyricsResponse | null> {
    try {
        const raw = await accountStorage.getItem(scope.cacheKey);
        if (!raw) return null;
        const record = JSON.parse(raw);
        return savedLyricsResponse(decodeLyric(record.lyrics), 'cache', record.cachedAt);
    } catch { return null; }
}

function cacheLyric(scope: LyricsScope, lyric: SavedLyric, source: 'cache' | 'network', expectedRevision?: number) {
    const { cacheKey } = scope;
    const write = Promise.resolve(writes.get(cacheKey)).catch(() => {}).then(async () => {
        const cached = await readCachedLyric(scope);
        const revision = cached?.savedLyric?.revision ?? 0;
        if (expectedRevision !== undefined && revision !== expectedRevision) throw new LyricsConflictError(revision);
        if (cached && revision >= lyric.revision) return cached;
        const cachedAt = Date.now();
        try {
            await accountStorage.setItem(cacheKey, JSON.stringify({ lyrics: lyric, cachedAt }));
            return savedLyricsResponse(lyric, source, cachedAt);
        } catch {
            if (source === 'cache') throw new Error('No se pudo guardar la letra en este dispositivo.');
            return { ...savedLyricsResponse(lyric, source), warning: 'La letra se sincronizó, pero no quedó disponible sin conexión.' };
        }
    }).finally(() => { if (writes.get(cacheKey) === write) writes.delete(cacheKey); });
    writes.set(cacheKey, write);
    return write;
}

async function requestLyrics(scope: LyricsScope, body?: LyricsDraft & { expectedRevision: number }): Promise<SavedLyric | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetch(`${AUTH_API_BASE}/v1/account/lyrics/${scope.trackKey}`, {
            method: body ? 'PUT' : 'GET',
            headers: { Authorization: `Bearer ${scope.token}`, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
            signal: controller.signal,
        }).catch(() => { throw new Error('No se pudo conectar a playlist-cloud. Vuelve a intentarlo.'); });
        if (response.status === 404 && !body) return null;
        if (response.status === 401) throw new Error('Inicia sesión de nuevo para sincronizar la letra.');
        if (!response.ok && response.status !== 409) {
            throw new Error(`Playlist-cloud no pudo sincronizar la letra (HTTP ${response.status}).`);
        }
        const result = await response.json().catch(() => { throw new Error('Playlist-cloud devolvió una respuesta inválida.'); });
        if (response.status === 409 && Number.isSafeInteger(result?.revision)) throw new LyricsConflictError(result.revision);
        if (!result) throw new Error('Playlist-cloud devolvió una respuesta inválida.');
        return result.lyrics === null ? null : decodeLyric(result.lyrics);
    } finally {
        clearTimeout(timeout);
    }
}

export function fetchSavedLyric(scope: LyricsScope): Promise<LyricsResponse | null> {
    if (!scope.remote || !scope.token) return Promise.resolve(null);
    const existing = reads.get(scope.cacheKey);
    if (existing) return existing;
    const request = requestLyrics(scope).then(lyric => lyric ? cacheLyric(scope, lyric, 'network') : null)
        .finally(() => { if (reads.get(scope.cacheKey) === request) reads.delete(scope.cacheKey); });
    reads.set(scope.cacheKey, request);
    return request;
}

export async function saveOwnLyric(scope: LyricsScope, draft: LyricsDraft, expectedRevision: number, online: boolean) {
    if (!scope.remote) return cacheLyric(scope, { ...draft, revision: expectedRevision + 1 }, 'cache', expectedRevision);
    if (!scope.token) throw new Error('Inicia sesión para guardar la letra en tu cuenta.');
    if (!online) throw new Error('Conéctate a Internet para sincronizar la letra. Tu borrador sigue en el editor.');
    const lyric = await requestLyrics(scope, { ...draft, expectedRevision });
    if (!lyric) throw new Error('El servidor no confirmó la letra. Vuelve a intentarlo.');
    return cacheLyric(scope, lyric, 'network');
}
