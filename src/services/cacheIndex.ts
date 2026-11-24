/**
 * Índice de la caché de audio (qué hay, cuánto ocupa y cuándo se usó).
 *
 * Antes cada alta, acceso o borrado leía el array completo de AsyncStorage, lo
 * modificaba y lo volvía a escribir, sin exclusión: dos descargas que
 * terminaban juntas se pisaban la entrada, y cada canción reproducida costaba
 * una escritura completa. Ahora el índice vive en memoria, las mutaciones son
 * síncronas y hay un único escritor que agrupa los cambios.
 *
 * El formato y la clave no cambian: una versión anterior de la app puede seguir
 * leyéndolo.
 */
import { accountStorage as AsyncStorage } from './tvAccountStorage';

export const CACHE_INDEX_KEY = '@music_cache_index_v2';

export interface CacheEntry {
    songId: string;
    extension: string; // 'mp3', 'flac', 'ogg', '' (sin extensión)
    fileSize: number; // bytes
    lastAccessed: number; // epoch ms
}

/** Un cambio de contenido se guarda pronto; un simple acceso puede esperar. */
const SAVE_DELAY_MS = 1500;
const TOUCH_SAVE_DELAY_MS = 30_000;

let entries: Map<string, CacheEntry> | null = null;
let loading: Promise<Map<string, CacheEntry>> | null = null;
let dirty = false;
let writing: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveTimerDueAt = 0;
let unreadable = false;

function parseIndex(raw: string | null): Map<string, CacheEntry> {
    const map = new Map<string, CacheEntry>();
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return map;
    for (const item of parsed) {
        if (!item || typeof item.songId !== 'string') continue;
        map.set(item.songId, {
            songId: item.songId,
            extension: typeof item.extension === 'string' ? item.extension : '',
            fileSize: Number(item.fileSize) || 0,
            lastAccessed: Number(item.lastAccessed) || 0,
        });
    }
    return map;
}

async function load(): Promise<Map<string, CacheEntry>> {
    if (entries) return entries;
    if (!loading) {
        loading = (async () => {
            let map: Map<string, CacheEntry>;
            try {
                map = parseIndex(await AsyncStorage.getItem(CACHE_INDEX_KEY));
            } catch (error) {
                // Un índice ilegible no impide reproducir: se reconstruye desde el
                // disco en la reconciliación.
                console.warn('[CacheIndex] No se pudo leer el índice, se empieza vacío:', error);
                unreadable = true;
                map = new Map();
            }
            entries = map;
            return map;
        })();
    }
    return loading;
}

function scheduleSave(delayMs: number) {
    dirty = true;
    const dueAt = Date.now() + delayMs;
    if (saveTimer && saveTimerDueAt <= dueAt) return; // ya hay un guardado antes
    if (saveTimer) clearTimeout(saveTimer);
    saveTimerDueAt = dueAt;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flush().catch((error) => console.warn('[CacheIndex] No se pudo guardar el índice:', error));
    }, delayMs);
    // En pruebas con Node, un temporizador pendiente no debe retener el proceso.
    (saveTimer as any)?.unref?.();
}

/** Escribe el índice si hay cambios. Las escrituras nunca se solapan. */
async function flush(): Promise<void> {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    while (writing) await writing.catch(() => { });
    if (!dirty || !entries) return;

    dirty = false;
    const serialized = JSON.stringify(Array.from(entries.values()));
    writing = AsyncStorage.setItem(CACHE_INDEX_KEY, serialized)
        .catch((error) => {
            dirty = true; // se reintenta en el siguiente guardado
            throw error;
        })
        .finally(() => {
            writing = null;
        });
    await writing;
}

export const cacheIndex = {
    load,
    flush,

    /** El índice guardado no se pudo leer: lo que hay en memoria no es fiable como historial. */
    wasUnreadable(): boolean {
        return unreadable;
    },

    async get(songId: string): Promise<CacheEntry | undefined> {
        return (await load()).get(songId);
    },

    async all(): Promise<CacheEntry[]> {
        return Array.from((await load()).values());
    },

    async put(entry: CacheEntry): Promise<void> {
        (await load()).set(entry.songId, entry);
        scheduleSave(SAVE_DELAY_MS);
    },

    async touch(songId: string): Promise<void> {
        const entry = (await load()).get(songId);
        if (!entry) return;
        entry.lastAccessed = Date.now();
        scheduleSave(TOUCH_SAVE_DELAY_MS);
    },

    async remove(songId: string): Promise<void> {
        if ((await load()).delete(songId)) scheduleSave(SAVE_DELAY_MS);
    },

    async removeMany(songIds: string[]): Promise<void> {
        const map = await load();
        let changed = false;
        for (const id of songIds) changed = map.delete(id) || changed;
        if (changed) scheduleSave(SAVE_DELAY_MS);
    },

    async clear(): Promise<void> {
        (await load()).clear();
        dirty = true;
        await flush();
    },

    /** Solo para pruebas: olvida el estado en memoria. */
    _resetForTests() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        entries = null;
        loading = null;
        dirty = false;
        writing = null;
        unreadable = false;
    },
};
