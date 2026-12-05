import { File, Directory, Paths } from 'expo-file-system';
import { accountStorage as AsyncStorage, tvAccountDirectory } from './tvAccountStorage';
import { Song } from '../types';
import { sanitizeExtension, sanitizePathToken } from '../utils/pathSafety';
import { judgeTransfer, MIN_AUDIO_BYTES, startTransfer, type Transfer } from './audioDownload';
import { cacheIndex, type CacheEntry } from './cacheIndex';
import { downloadAudioNative } from './downloadAudioNative';
import { parseDownloadQuality, type DownloadQuality } from './downloadQuality';
import { isTelevision } from './television';

/**
 * Caché de audio y carátulas.
 *
 * Reglas que sostienen todo lo demás:
 *
 * 1. **Un archivo en `music_cache/` está completo.** Las descargas se escriben
 *    en `music_cache/.tmp/` y solo se mueven a su nombre definitivo después de
 *    validarlas (estado HTTP, tamaño anunciado, que no sea texto). Si la app
 *    muere a media descarga queda un temporal, que se borra al arrancar.
 * 2. **Una sola cola de descargas** con límite global. Lo que pide el usuario
 *    va antes que la precarga automática y no lo cancela un salto de pista.
 * 3. **El índice vive en memoria** (`cacheIndex`) con un único escritor.
 * 4. **La cuota solo cuenta la caché automática.** Las descargas del usuario
 *    están protegidas y no entran en la suma.
 */

const CACHE_DIR_NAME = 'music_cache';
const TEMP_DIR_NAME = '.tmp';

/** Marca de que el contenido de `music_cache/` ya pasó la verificación única. */
const LAYOUT_KEY = '@music_cache_layout';
const LAYOUT_VERSION = '3';
const LEGACY_DOWNLOADS_PREFIX = '@downloaded_songs';

export const DEFAULT_AUTO_CACHE_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

/**
 * Umbral del formato anterior, que escribía directo al destino. Solo se usa si
 * la verificación única no pudo ejecutarse y hay que seguir fiándose del tamaño.
 */
const LEGACY_MIN_VALID_FILE_SIZE = 64 * 1024;

// Reintentos ante cortes de red: 1 intento + 2 reintentos con espera creciente.
const RETRY_DELAYS_MS = [1500, 5000];

// Límite global de transferencias y de trabajo especulativo en espera.
const MAX_ACTIVE_DOWNLOADS = 3;
const MAX_ACTIVE_AUTO_DOWNLOADS = 2;
const MAX_QUEUED_AUTO_DOWNLOADS = 6;

export type DownloadPriority = 'user' | 'auto';

export interface DownloadOptions {
    /**
     * `user`: lo pidió una persona (descarga, precarga del gusanito). No lo
     * cancela un salto de pista. `auto`: caché especulativa del reproductor.
     */
    priority?: DownloadPriority;
    quality?: DownloadQuality;
    /** Evita volver a encolar una petición interrumpida mientras espera otro trabajo. */
    isInterrupted?: () => boolean;
    /** Replace one already verified cache entry without removing the original first. */
    replacement?: {
        uri: string;
        publish: (temporary: string, destination: string, size: number) => Promise<void>;
        checking?: () => void;
    };
}

export type DownloadProgressListener = (songId: string, bytesWritten: number, bytesExpected: number) => void;

interface DownloadJob {
    song: Song;
    url: string;
    priority: DownloadPriority;
    replacement?: DownloadOptions['replacement'];
    quality?: DownloadQuality;
    state: 'queued' | 'running' | 'cancelling';
    cancelled: boolean;
    transfer: Transfer | null;
    wakeBackoff: (() => void) | null;
    promise: Promise<number>;
    resolve: (size: number) => void;
}

/** Trabajos en cola o en curso, por id de canción. El orden de inserción es el de llegada. */
const jobs = new Map<string, DownloadJob>();
const conversions = new Map<string, Promise<number>>();
const progressListeners = new Set<DownloadProgressListener>();
const lastDownloadErrors = new Map<string, string>();
let tempCounter = 0;

// --- Protección de descargas del usuario frente al desalojo ---
// Se guardan los ids ya normalizados: un archivo adoptado desde el disco solo
// conoce su nombre, no el id original.
const protectedTokens = new Set<string>();
let protectionLoaded = false;

let autoCacheLimitBytes = DEFAULT_AUTO_CACHE_LIMIT_BYTES;

// --- Estado del directorio ---
let cacheDir: Directory | null = null;
let tempDir: Directory | null = null;
let initPromise: Promise<void> | null = null;
let initSettled = false;
/**
 * Nombre de archivo → tamaño, de todo lo que hay en `music_cache/`. Existe
 * solo cuando el contenido está verificado; entonces saber si una canción está
 * en local es una consulta en memoria, sin tocar el disco.
 */
let knownFiles: Map<string, number> | null = null;
let legacyFilesRemoved = 0;

function getCacheDir(): Directory {
    if (!cacheDir) {
        cacheDir = new Directory(Paths.document, tvAccountDirectory(CACHE_DIR_NAME));
    }
    return cacheDir;
}

function getTempDir(): Directory {
    if (!tempDir) {
        tempDir = new Directory(getCacheDir(), TEMP_DIR_NAME);
    }
    return tempDir;
}

/**
 * Determine the file extension to use for a cached song.
 * Uses Song.suffix if available, otherwise falls back to no extension.
 */
function getExtension(song: Song): string {
    if (song.suffix) {
        return sanitizeExtension(song.suffix); // e.g. 'mp3', 'flac', 'ogg'
    }
    return ''; // no extension — TrackPlayer reads headers
}

/**
 * Build the filename for a cached song.
 *
 * Both parts come from the remote server (`Song.id`, `Song.suffix`), so both
 * are sanitized here: an id such as `../../databases/RKStorage` would otherwise
 * make every read, write and delete in this module escape the cache directory.
 */
function getFileName(songId: string, extension: string): string {
    const safeId = sanitizePathToken(songId);
    const safeExtension = sanitizeExtension(extension);
    return safeExtension ? `${safeId}.${safeExtension}` : safeId;
}

/**
 * All common audio extensions to check when searching for a cached file.
 * The caller's known suffix (if any) is always prepended to this list.
 */
const COMMON_EXTENSIONS = ['mp3', 'flac', 'ogg', 'm4a', 'opus', 'aac', 'wav', 'wma', 'alac', 'webm', 'mp4', ''];

/**
 * Build a de-duplicated extension search list, putting `knownSuffix` first.
 */
function buildExtensionList(knownSuffix?: string): string[] {
    if (!knownSuffix) return COMMON_EXTENSIONS;
    // Put the known suffix first, then the rest (skip duplicates)
    return [knownSuffix, ...COMMON_EXTENSIONS.filter(e => e !== knownSuffix)];
}

function baseName(uri: string): string {
    const trimmed = String(uri || '').replace(/\/+$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

function splitFileName(name: string): { token: string; extension: string } {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? { token: name.slice(0, dot), extension: name.slice(dot + 1) } : { token: name, extension: '' };
}

function yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function formatSizeForLog(bytes: number): string {
    if (bytes <= 0) return '0 B';
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(0)} KB`;
    return `${(kb / 1024).toFixed(2)} MB`;
}

function safeDelete(file: File): boolean {
    try {
        if (file.exists) file.delete();
        return true;
    } catch (error) {
        console.warn('[Cache] No se pudo borrar', file.uri, error);
        return false;
    }
}

/** Comprobación del formato anterior: existe y pesa lo bastante. */
function isLegacyFileValid(file: File): boolean {
    try {
        return file.exists && file.size >= LEGACY_MIN_VALID_FILE_SIZE;
    } catch {
        return false;
    }
}

interface LocalFile {
    name: string;
    uri: string;
    size: number;
}

/**
 * Busca la copia local de una canción. Con el contenido verificado es una
 * consulta en memoria; si no, cae a la comprobación en disco de siempre.
 */
function findLocalFile(songId: string, suffix?: string, verifyOnDisk = false): LocalFile | null {
    if (isTelevision || !initSettled) return null;
    for (const ext of buildExtensionList(suffix)) {
        const name = getFileName(songId, ext);
        const indexedSize = knownFiles?.get(name);
        if (knownFiles && indexedSize === undefined) continue;
        const file = new File(getCacheDir(), name);
        if (indexedSize !== undefined && !verifyOnDisk) return { name, size: indexedSize, uri: file.uri };
        if (isLegacyFileValid(file)) return { name, size: file.size, uri: file.uri };
        if (indexedSize !== undefined) forgetFile(name);
    }
    return null;
}

function forgetFile(name: string) {
    knownFiles?.delete(name);
}

function isProtected(songId: string): boolean {
    return protectedTokens.has(sanitizePathToken(songId));
}

function readHead(file: File, length: number = 64): Uint8Array {
    try {
        const handle = file.open();
        try {
            return handle.readBytes(length);
        } finally {
            handle.close();
        }
    } catch {
        return new Uint8Array(0);
    }
}

// ---- Arranque: temporales, verificación única y reconciliación ----

function ensureDirectory(dir: Directory) {
    if (!dir.exists) dir.create({ intermediates: true });
}

function resetTempDir() {
    const dir = getTempDir();
    // Nada puede estar descargando todavía: cualquier temporal es de un proceso
    // anterior que murió a medias.
    if (dir.exists) {
        try { dir.delete(); } catch (error) { console.warn('[Cache] No se pudo limpiar temporales:', error); }
    }
    ensureDirectory(dir);
}

function listAudioFiles(): File[] {
    const result: File[] = [];
    for (const item of getCacheDir().list()) {
        if (!(item instanceof File)) continue;
        if (baseName(item.uri).startsWith('.')) continue;
        result.push(item);
    }
    return result;
}

/**
 * Tamaños que las versiones anteriores dejaron registrados para cada archivo:
 * el índice de caché y los registros de descargas de todas las cuentas. Un
 * archivo cuyo tamaño coincide con uno registrado se descargó entero.
 *
 * Devuelve `null` si alguna fuente no se puede leer: sin esa información no se
 * borra nada.
 */
async function collectLegacyTrustedSizes(): Promise<Map<string, { songId: string; extension: string; sizes: Set<number> }> | null> {
    if (cacheIndex.wasUnreadable()) return null;
    const trusted = new Map<string, { songId: string; extension: string; sizes: Set<number> }>();
    const add = (songId: string, extension: string, size: number) => {
        if (!songId || !(size > 0)) return;
        const name = getFileName(songId, extension);
        const current = trusted.get(name) || { songId, extension: sanitizeExtension(extension), sizes: new Set<number>() };
        current.sizes.add(size);
        trusted.set(name, current);
    };

    for (const entry of await cacheIndex.all()) add(entry.songId, entry.extension, entry.fileSize);

    try {
        const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(LEGACY_DOWNLOADS_PREFIX));
        for (const key of keys) {
            const raw = await AsyncStorage.getItem(key);
            if (!raw) continue;
            const records = JSON.parse(raw) as Record<string, { song?: Song; fileSize?: number }>;
            for (const [songId, record] of Object.entries(records)) {
                add(songId, record?.song?.suffix || '', Number(record?.fileSize) || 0);
            }
        }
    } catch (error) {
        console.warn('[Cache] No se pudieron leer los registros de descargas anteriores:', error);
        return null;
    }
    return trusted;
}

/**
 * Verificación única del contenido heredado.
 *
 * Las versiones anteriores escribían directo al nombre definitivo, así que un
 * archivo podía ser una descarga cortada. Se conserva lo que coincide con un
 * tamaño registrado al terminar su descarga y se borra el resto, que es caché
 * que se puede volver a bajar. Devuelve `false` si no pudo decidir.
 */
async function verifyLegacyLayout(files: File[]): Promise<boolean> {
    let marker: string | null;
    try {
        marker = await AsyncStorage.getItem(LAYOUT_KEY);
    } catch {
        return false;
    }
    if (marker === LAYOUT_VERSION) return true;

    const trusted = await collectLegacyTrustedSizes();
    if (!trusted) return false;

    let removed = 0;
    for (let i = 0; i < files.length; i++) {
        if (i > 0 && i % 200 === 0) await yieldToEventLoop();
        const file = files[i];
        const name = baseName(file.uri);
        const known = trusted.get(name);
        let size = 0;
        try { size = file.size; } catch { size = 0; }

        if (known && known.sizes.has(size)) {
            if (!(await cacheIndex.get(known.songId))) {
                await cacheIndex.put({ songId: known.songId, extension: known.extension, fileSize: size, lastAccessed: Date.now() });
            }
            continue;
        }

        if (safeDelete(file)) {
            removed++;
            if (known) await cacheIndex.remove(known.songId);
        }
    }

    legacyFilesRemoved = removed;
    if (removed > 0) console.warn(`[Cache] Verificación: ${removed} archivo(s) sin confirmar eliminados`);
    await cacheIndex.flush();
    await AsyncStorage.setItem(LAYOUT_KEY, LAYOUT_VERSION);
    return true;
}

/**
 * Deja el índice y el mapa en memoria de acuerdo con el disco: quita entradas
 * cuyo archivo ya no está y adopta archivos completos que no se llegaron a
 * anotar (por ejemplo, si la app murió justo después de publicarlos).
 */
async function rebuildKnownFiles(): Promise<void> {
    const files = listAudioFiles();
    const onDisk = new Map<string, File>();
    for (const file of files) onDisk.set(baseName(file.uri), file);

    const known = new Map<string, number>();
    const stale: string[] = [];
    for (const entry of await cacheIndex.all()) {
        const name = getFileName(entry.songId, entry.extension);
        const file = onDisk.get(name);
        if (file) {
            const size = file.size;
            known.set(name, size);
            if (size !== entry.fileSize) await cacheIndex.put({ ...entry, fileSize: size });
        } else stale.push(entry.songId);
    }
    await cacheIndex.removeMany(stale);

    let adopted = 0;
    for (const [name, file] of onDisk) {
        if (known.has(name)) continue;
        if (adopted > 0 && adopted % 100 === 0) await yieldToEventLoop();
        let size = 0;
        try { size = file.size; } catch { size = 0; }
        if (size < MIN_AUDIO_BYTES) {
            safeDelete(file);
            continue;
        }
        const { token, extension } = splitFileName(name);
        await cacheIndex.put({ songId: token, extension, fileSize: size, lastAccessed: Date.now() });
        known.set(name, size);
        adopted++;
    }

    knownFiles = known;
    if (stale.length > 0 || adopted > 0) {
        console.log(`[Cache] Reconciliación: ${stale.length} entrada(s) sin archivo, ${adopted} archivo(s) adoptados`);
    }
}

async function runInit(): Promise<void> {
    try {
        ensureDirectory(getCoverArtDir());
        ensureDirectory(getPlaylistCoverDir());
        // TV keeps artwork for browsing but leaves legacy audio files untouched.
        if (isTelevision) return;
        ensureDirectory(getCacheDir());
        resetTempDir();
        await cacheIndex.load();

        const verified = await verifyLegacyLayout(listAudioFiles());
        if (verified) {
            await rebuildKnownFiles();
        } else {
            // Sin verificación se mantiene el comportamiento anterior (comprobar
            // en disco, fiarse del tamaño) y se reintenta en el próximo arranque.
            knownFiles = null;
            console.warn('[Cache] No se pudo verificar el contenido heredado; se reintentará');
        }
        console.log('[Cache] Initialized at:', getCacheDir().uri);
    } catch (error) {
        knownFiles = null;
        console.error('[Cache] Init failed:', error);
    } finally {
        initSettled = true;
    }
}

// ---- Cola de descargas ----

function countJobs(predicate: (job: DownloadJob) => boolean): number {
    let count = 0;
    for (const job of jobs.values()) if (predicate(job)) count++;
    return count;
}

function pumpDownloads() {
    while (true) {
        const active = countJobs((job) => job.state !== 'queued');
        if (active >= MAX_ACTIVE_DOWNLOADS) return;
        const activeAuto = countJobs((job) => job.state !== 'queued' && job.priority === 'auto');

        let next: DownloadJob | null = null;
        for (const job of jobs.values()) {
            if (job.state !== 'queued') continue;
            if (job.priority === 'user') { next = job; break; }
            if (!next && activeAuto < MAX_ACTIVE_AUTO_DOWNLOADS) next = job;
        }
        if (!next) return;
        void runJob(next);
    }
}

async function runJob(job: DownloadJob): Promise<void> {
    job.state = 'running';
    let size = 0;
    try {
        size = await executeDownload(job);
    } catch (error) {
        console.error('[Cache Error] Download failed:', error);
        size = 0;
    } finally {
        // El trabajo conserva su turno hasta que se resuelve la transferencia
        // o vence su plazo de cancelación. Cada intento tiene su propio temporal.
        if (jobs.get(job.song.id) === job) jobs.delete(job.song.id);
        job.resolve(size);
        pumpDownloads();
    }
}

/** Espera cancelable entre reintentos. */
function backoff(job: DownloadJob, delayMs: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            job.wakeBackoff = null;
            resolve();
        }, delayMs);
        job.wakeBackoff = () => {
            clearTimeout(timer);
            job.wakeBackoff = null;
            resolve();
        };
    });
}

async function executeDownload(job: DownloadJob): Promise<number> {
    const { song, url, replacement, quality } = job;
    await CacheManager.init();
    if (job.cancelled) return 0;

    const existing = findLocalFile(song.id, song.suffix);
    if (replacement && existing?.uri !== replacement.uri) return 0;
    const extension = existing ? splitFileName(existing.name).extension : getExtension(song);
    const fileName = existing?.name ?? getFileName(song.id, extension);

    // Puede haberse cacheado entre la petición y el arranque del trabajo.
    if (existing && !replacement && !quality) {
        CacheManager._touchEntry(song.id).catch(() => { });
        return existing.size;
    }

    lastDownloadErrors.delete(song.id);
    const destination = new File(getCacheDir(), fileName);
    ensureDirectory(getTempDir());

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
        if (attempt > 0) {
            console.log(`[Cache] Retry attempt ${attempt}/${RETRY_DELAYS_MS.length} for: ${song.title}`);
            await backoff(job, RETRY_DELAYS_MS[attempt - 1]);
        }
        if (job.cancelled) return 0;

        // Nombre único por intento: un temporal anterior nunca se confunde con este.
        const temp = new File(getTempDir(), `${fileName}.${Date.now().toString(36)}${(tempCounter++).toString(36)}.part`);
        safeDelete(temp);

        let outcome;
        let finishTransfer: (() => void) | undefined;
        try {
            job.transfer = startTransfer(url, temp.uri, ({ bytesWritten, bytesExpected }) => {
                for (const listener of progressListeners) {
                    try { listener(song.id, bytesWritten, bytesExpected); } catch { }
                }
            }, `${destination.uri.split('/').slice(-2).join('/')}:${replacement ? 'replace' : 'download'}`);
            finishTransfer = job.transfer.finish;
            outcome = await job.transfer.outcome;
        } catch (error: any) {
            job.transfer = null;
            safeDelete(temp);
            finishTransfer?.();
            lastDownloadErrors.set(song.id, 'Se cortó la conexión durante la descarga.');
            console.error(`[Cache Error] Download attempt ${attempt + 1} failed for ${song.title}:`, error);
            continue;
        }
        job.transfer = null;

        if (outcome.kind === 'cancelled' || job.cancelled) {
            safeDelete(temp);
            finishTransfer?.();
            console.log(`[Cache] Download cancelled: ${song.title}`);
            return 0;
        }

        replacement?.checking?.();
        let fileSize = 0;
        try { fileSize = temp.exists ? temp.size : 0; } catch { fileSize = 0; }
        const verdict = judgeTransfer({
            status: outcome.status,
            headers: outcome.headers,
            fileSize,
            head: readHead(temp),
        });
        if (!verdict.ok) {
            safeDelete(temp);
            finishTransfer?.();
            lastDownloadErrors.set(song.id, verdict.reason);
            console.error(`[Cache] Descarga rechazada (${verdict.reason}): ${song.title}`);
            if (!verdict.retryable) break;
            continue;
        }

        let staged = temp;
        try {
            if (quality && quality !== 'flac') {
                if (!downloadAudioNative) throw new Error('El codificador Opus no está disponible.');
                staged = new File(getTempDir(), `${baseName(temp.uri)}.opus`);
                await downloadAudioNative.transcode(temp.uri, staged.uri, quality);
                fileSize = staged.size;
                if (fileSize < MIN_AUDIO_BYTES) throw new Error('El codificador devolvió audio incompleto.');
            }
            if (job.cancelled) return 0;
            if (replacement) {
                await replacement.publish(staged.uri, destination.uri, fileSize);
            } else if (quality && downloadAudioNative) {
                await downloadAudioNative.publish(staged.uri, destination.uri, false);
            } else {
                if (!quality) safeDelete(destination);
                temp.move(destination);
            }
        } catch (error) {
            lastDownloadErrors.set(song.id, replacement
                ? 'La verificación falló. Se conservó la descarga original.'
                : 'No se pudo guardar el archivo en el teléfono.');
            if (replacement || quality) return 0;
            console.error(`[Cache Error] No se pudo publicar ${song.title}:`, error);
            continue;
        } finally {
            finishTransfer?.();
            if (staged !== temp) safeDelete(staged);
            // Expo mutates temp.uri after File.move.
            if (temp.uri !== destination.uri) safeDelete(temp);
        }

        knownFiles?.set(fileName, fileSize);
        await CacheManager._addToIndex(song.id, extension, fileSize);
        // El índice es contabilidad: si no se puede guardar ahora, el archivo
        // sigue siendo válido y la reconciliación lo vuelve a anotar.
        await cacheIndex.flush().catch(() => { });
        console.log(`[Cache] Downloaded: ${song.title} (${formatSizeForLog(fileSize)})`);
        await CacheManager._enforceLimit().catch(() => { });
        return fileSize;
    }

    console.error(`[Cache] All download attempts failed for: ${song.title}`);
    return 0;
}

// --- Cover art cache ---
const COVER_ART_DIR_NAME = 'cover_art_cache';
let coverArtDir: Directory | null = null;
const PLAYLIST_COVER_DIR_NAME = 'playlist_cover_cache';
let playlistCoverDir: Directory | null = null;
const activeImageDownloads = new Map<string, Promise<void>>();

function getCoverArtDir(): Directory {
    if (!coverArtDir) {
        coverArtDir = new Directory(Paths.document, tvAccountDirectory(COVER_ART_DIR_NAME));
    }
    return coverArtDir;
}

function getPlaylistCoverDir(): Directory {
    if (!playlistCoverDir) {
        playlistCoverDir = new Directory(Paths.document, tvAccountDirectory(PLAYLIST_COVER_DIR_NAME));
    }
    return playlistCoverDir;
}

function sanitizePlaylistCoverId(playlistId: string): string {
    return sanitizePathToken(playlistId);
}

/**
 * Descarga una imagen a un temporal y la publica al terminar, para que una
 * carátula cortada nunca se muestre. Las peticiones repetidas comparten trabajo.
 */
function downloadImage(remoteUrl: string, destination: File, label: string): Promise<void> {
    const key = destination.uri;
    const existing = activeImageDownloads.get(key);
    if (existing) return existing;

    const task = (async () => {
        const temporaryDir = isTelevision ? new Directory(Paths.cache, tvAccountDirectory('art_tmp')) : getTempDir();
        const temp = new File(temporaryDir, `img-${Date.now().toString(36)}${(tempCounter++).toString(36)}.part`);
        try {
            ensureDirectory(temporaryDir);
            await File.downloadFileAsync(remoteUrl, temp, { idempotent: true });
            if (temp.exists && temp.size > 100) {
                safeDelete(destination);
                temp.move(destination);
            } else {
                safeDelete(temp);
            }
        } catch (error) {
            console.warn(`[Cache] ${label}:`, error);
            safeDelete(temp);
        } finally {
            activeImageDownloads.delete(key);
        }
    })();

    activeImageDownloads.set(key, task);
    return task;
}

async function directorySize(dir: Directory): Promise<{ bytes: number; count: number }> {
    let bytes = 0;
    let count = 0;
    try {
        if (!dir.exists) return { bytes, count };
        const items = dir.list();
        for (let i = 0; i < items.length; i++) {
            if (i > 0 && i % 200 === 0) await yieldToEventLoop();
            const item = items[i];
            if (!(item instanceof File)) continue;
            try {
                bytes += item.size;
                count++;
            } catch { }
        }
    } catch (error) {
        console.warn('[Cache] No se pudo medir', dir.uri, error);
    }
    return { bytes, count };
}

export interface CacheStorageStats {
    /** Audio protegido (descargas del usuario). */
    downloadsBytes: number;
    downloadsCount: number;
    /** Audio guardado al reproducir; es lo que limita la cuota. */
    autoCacheBytes: number;
    autoCacheCount: number;
    autoCacheLimitBytes: number;
    coverArtBytes: number;
    coverArtCount: number;
}

export const CacheManager = {
    /**
     * Returns true when the URL points to a directly downloadable media file.
     * HLS/DASH manifests are stream-only and should not be marked as offline downloads.
     */
    isOfflineDownloadSupportedUrl: (url: string): boolean => {
        const lower = (url || '').toLowerCase();
        if (!lower) return false;
        if (lower.includes('.m3u8') || lower.includes('.mpd')) return false;
        if (lower.includes('manifesttype=hls') || lower.includes('manifesttype=mpeg_dash')) return false;
        if (lower.includes('format=m3u8') || lower.includes('format=mpd')) return false;
        return true;
    },

    /**
     * Prepara la caché: directorios, limpieza de temporales, verificación única
     * del contenido heredado y reconciliación del índice con el disco.
     * Se ejecuta una sola vez; las llamadas siguientes esperan a la primera.
     */
    init: (): Promise<void> => {
        if (!initPromise) initPromise = runInit();
        return initPromise;
    },

    /**
     * Get the playback URI for a song.
     *
     * PRIORITY ORDER:
     * 1. Local cached file (complete by construction)
     * 2. Remote URL (streamed), with optional background download
     */
    getPlaybackUri: async (song: Song, remoteUrl: string, startDownload: boolean = true): Promise<string> => {
        if (isTelevision) return remoteUrl;
        await CacheManager.init();

        const local = findLocalFile(song.id, song.suffix);
        if (local) {
            console.log(`[Cache] Serving local (${formatSizeForLog(local.size)}): ${song.title}`);
            CacheManager._touchEntry(song.id).catch(() => { });
            return local.uri;
        }

        if (startDownload && remoteUrl) {
            if (jobs.has(song.id)) {
                console.log(`[Cache] Download already in progress, streaming remote: ${song.title}`);
            } else {
                console.log(`[Cache] Streaming remote and caching: ${song.title}`);
                CacheManager.downloadSong(song, remoteUrl, { priority: 'auto' }).catch(() => { });
            }
        } else {
            console.log(`[Cache] Streaming remote without caching: ${song.title}`);
        }
        return remoteUrl;
    },

    /**
     * Descarga una canción a la caché. Devuelve su tamaño en bytes, o 0 si falló
     * o se canceló.
     *
     * Las peticiones de la misma canción comparten trabajo. La descarga entra en
     * una cola con límite global; `priority: 'user'` (por defecto) pasa delante
     * de la precarga automática y no se cancela con `cancelDownload(id)`.
     */
    downloadSong: (song: Song, remoteUrl: string, options: DownloadOptions = {}): Promise<number> => {
        if (isTelevision || options.isInterrupted?.()) return Promise.resolve(0);
        const priority: DownloadPriority = options.priority ?? 'user';
        const conversion = conversions.get(song.id);
        if (conversion) return conversion.catch(() => 0).then(() => CacheManager.downloadSong(song, remoteUrl, options));

        const existing = jobs.get(song.id);
        if (existing) {
            if (existing.state === 'cancelling' || (options.replacement && !existing.replacement) || (options.quality && options.quality !== existing.quality)) {
                // La transferencia anterior aún no terminó de cortarse: se espera
                // a que suelte el archivo antes de empezar otra.
                return existing.promise.then(() => CacheManager.downloadSong(song, remoteUrl, options));
            }
            if (priority === 'user' && existing.priority !== 'user') {
                existing.priority = 'user';
                pumpDownloads();
            }
            return existing.promise;
        }

        if (!CacheManager.isOfflineDownloadSupportedUrl(remoteUrl)) {
            console.warn(`[Cache] Stream-only URL is not offline-downloadable, skipping: ${song.title}`);
            return Promise.resolve(0);
        }

        if (priority === 'auto') {
            const queuedAuto = countJobs((job) => job.state === 'queued' && job.priority === 'auto');
            if (queuedAuto >= MAX_QUEUED_AUTO_DOWNLOADS) return Promise.resolve(0);
        }

        let resolve!: (size: number) => void;
        const promise = new Promise<number>((res) => { resolve = res; });
        const job: DownloadJob = {
            song,
            url: remoteUrl,
            priority,
            replacement: options.replacement,
            quality: options.quality,
            state: 'queued',
            cancelled: false,
            transfer: null,
            wakeBackoff: null,
            promise,
            resolve,
        };
        jobs.set(song.id, job);
        pumpDownloads();
        return promise;
    },

    convertDownload: (song: Song, quality: DownloadQuality, current: () => boolean, { smallerOnly = false } = {}): Promise<number> => {
        if (isTelevision) return Promise.reject(new Error('La conversión local no está disponible.'));
        if (jobs.has(song.id) || conversions.has(song.id)) {
            return Promise.reject(new Error('Ya hay trabajo en curso para esta canción.'));
        }
        const conversion = (async () => {
            await CacheManager.init();
            const bridge = downloadAudioNative;
            if (!bridge) throw new Error('La conversión local no está disponible.');
            const source = findLocalFile(song.id, song.suffix);
            if (!source || !current()) throw new Error('La descarga ya no está disponible.');
            const temporary = new File(getTempDir(), `convert-${Date.now()}-${tempCounter++}.part`);
            try {
                await bridge.transcode(source.uri, temporary.uri, quality);
                const size = temporary.size;
                if (size < MIN_AUDIO_BYTES || !current()) throw new Error('No se pudo verificar la conversión.');
                if (smallerOnly && size >= source.size) return 0;
                // Keep the path stable for tracks already in the native queue.
                await bridge.publish(temporary.uri, source.uri, true);
                knownFiles?.set(source.name, size);
                await CacheManager._addToIndex(song.id, splitFileName(source.name).extension, size);
                return size;
            } finally {
                safeDelete(temporary);
            }
        })().finally(() => conversions.delete(song.id));
        conversions.set(song.id, conversion);
        return conversion;
    },

    getEncodedAudio: (song: Song): { quality?: DownloadQuality; format?: string } => {
        const source = findLocalFile(song.id, song.suffix);
        if (!source) return {};
        const bytes = readHead(new File(getCacheDir(), source.name), 512);
        // Audio cache headers are small and only checked on migration or repair.
        const head = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
        if (head.startsWith('fLaC')) return { format: 'flac' };
        if (head.startsWith('OggS')) {
            if (head.includes('OpusHead')) {
                const quality = parseDownloadQuality(/SUBSONIC_QUALITY=(opus(?:128|192))/.exec(head)?.[1]);
                return { format: 'opus', ...(quality ? { quality } : {}) };
            }
            return { format: 'ogg' };
        }
        if (head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2)) return { format: 'mp3' };
        if (head.slice(4, 8) === 'ftyp') return { format: 'm4a' };
        if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') return { format: 'wav' };
        return {};
    },

    /**
     * Cancela la descarga de una canción.
     *
     * Sin `force` solo cancela caché automática: saltar de pista no debe tumbar
     * una descarga que el usuario pidió para esa misma canción.
     */
    cancelDownload: (songId: string, options: { force?: boolean } = {}) => {
        const job = jobs.get(songId);
        if (!job || job.state === 'cancelling') return;
        if (job.priority === 'user' && !options.force) return;

        job.cancelled = true;
        if (job.state === 'queued') {
            jobs.delete(songId);
            job.resolve(0);
            pumpDownloads();
        } else {
            job.state = 'cancelling';
            job.transfer?.cancel();
            job.wakeBackoff?.();
        }
        console.log(`[Cache] Cancelled download for: ${songId}`);
    },

    /** Cancela todo, también lo pedido por el usuario. */
    cancelAllDownloads: () => {
        for (const songId of Array.from(jobs.keys())) {
            CacheManager.cancelDownload(songId, { force: true });
        }
    },

    /**
     * Quita de la cola la precarga automática que aún no empezó, salvo la de las
     * canciones indicadas. Para cuando cambia la lista de reproducción.
     */
    cancelQueuedAutoDownloads: (keepSongIds: string[] = []) => {
        const keep = new Set(keepSongIds);
        for (const [songId, job] of Array.from(jobs.entries())) {
            if (job.state === 'queued' && job.priority === 'auto' && !keep.has(songId)) {
                CacheManager.cancelDownload(songId);
            }
        }
    },

    /** Avance por bytes de cualquier descarga en curso. Devuelve cómo desuscribirse. */
    addDownloadProgressListener: (listener: DownloadProgressListener): (() => void) => {
        progressListeners.add(listener);
        return () => { progressListeners.delete(listener); };
    },

    /** Motivo del último fallo de descarga de una canción, para mostrarlo al usuario. */
    getLastDownloadError: (songId: string): string | null => lastDownloadErrors.get(songId) ?? null,

    /** Archivos sin confirmar que la verificación única eliminó en este arranque. */
    getLegacyFilesRemoved: (): number => legacyFilesRemoved,

    // ---- Internal index methods (LRU) ----

    /** Add or update a song entry in the cache index. */
    _addToIndex: async (songId: string, extension: string, fileSize: number) => {
        await cacheIndex.put({ songId, extension, fileSize, lastAccessed: Date.now() });
    },

    /** Remove a song entry from the cache index. */
    _removeFromIndex: async (songId: string) => {
        await cacheIndex.remove(songId);
    },

    /** Update the lastAccessed timestamp for a song (LRU touch). */
    _touchEntry: async (songId: string) => {
        await cacheIndex.touch(songId);
    },

    /** Retrieve the full cache index. */
    _getIndex: async (): Promise<CacheEntry[]> => cacheIndex.all(),

    /**
     * Mantiene la caché automática por debajo de su cuota, borrando primero lo
     * que hace más tiempo que no se escucha.
     *
     * Las descargas del usuario están protegidas: ni se borran ni cuentan para
     * la cuota. Hasta que `downloadStore` no ha dicho cuáles son no se desaloja
     * nada, para no borrar una descarga por no saber todavía que lo es.
     */
    _enforceLimit: async () => {
        if (!protectionLoaded || autoCacheLimitBytes <= 0) return;

        const autoCache = (await cacheIndex.all()).filter((entry) => !isProtected(entry.songId));
        let totalSize = autoCache.reduce((sum, entry) => sum + entry.fileSize, 0);
        if (totalSize <= autoCacheLimitBytes) return;

        // La canción que se acaba de publicar cuenta para la suma, pero no se
        // desaloja mientras su trabajo siga abierto.
        const evictable = autoCache
            .filter((entry) => !jobs.has(entry.songId))
            .sort((a, b) => a.lastAccessed - b.lastAccessed);

        const removed: string[] = [];
        for (const entry of evictable) {
            if (totalSize <= autoCacheLimitBytes) break;
            const name = getFileName(entry.songId, entry.extension);
            // Si el archivo no se puede borrar sigue ocupando sitio: se deja en
            // el índice para que la cuenta no mienta.
            if (!safeDelete(new File(getCacheDir(), name))) continue;
            forgetFile(name);
            removed.push(entry.songId);
            totalSize -= entry.fileSize;
            console.log(`[Cache LRU] Evicted: ${entry.songId}`);
        }

        if (removed.length > 0) {
            await cacheIndex.removeMany(removed);
            console.log(`[Cache LRU] Evicted ${removed.length} songs to stay under limit (${protectedTokens.size} protected)`);
        }
    },

    /** Cuota de la caché automática en bytes. 0 o menos = sin límite. */
    setAutoCacheLimit: (bytes: number) => {
        autoCacheLimitBytes = Number.isFinite(bytes) ? Math.max(0, Math.floor(bytes)) : DEFAULT_AUTO_CACHE_LIMIT_BYTES;
        CacheManager._enforceLimit().catch(() => { });
    },

    getAutoCacheLimit: (): number => autoCacheLimitBytes,

    // ---- Public query methods ----

    /**
     * ¿Está la canción en local, o en camino? Una descarga en cola o en curso
     * cuenta como "sí" para que nadie lance otra.
     */
    isCached: async (songId: string): Promise<boolean> => {
        if (isTelevision) return false;
        const job = jobs.get(songId);
        if (job && job.state !== 'cancelling') return true;
        await CacheManager.init();

        const entry = await cacheIndex.get(songId);
        const local = findLocalFile(songId, entry?.extension);
        if (!local && entry) {
            console.warn(`[Cache] isCached: stale index entry for ${songId}, cleaning up`);
            CacheManager._removeFromIndex(songId).catch(() => { });
        }
        return Boolean(local);
    },

    /**
     * Validate that a downloaded song file is actually usable.
     * @param suffix - Optional known file suffix (e.g. from song.suffix)
     */
    validateDownload: (songId: string, suffix?: string): boolean => {
        return findLocalFile(songId, suffix) !== null;
    },

    /**
     * Remove a specific song from the cache (both file and index).
     */
    removeSong: async (songId: string) => {
        try {
            const job = jobs.get(songId);
            if (job) {
                CacheManager.cancelDownload(songId, { force: true });
                await job.promise.catch(() => 0);
            }
            await conversions.get(songId)?.catch(() => 0);
            await CacheManager.init();

            const entry = await cacheIndex.get(songId);
            const extensions = entry ? buildExtensionList(entry.extension) : COMMON_EXTENSIONS;
            for (const ext of extensions) {
                const name = getFileName(songId, ext);
                const file = new File(getCacheDir(), name);
                if ((knownFiles ? knownFiles.has(name) : file.exists) && safeDelete(file)) forgetFile(name);
            }
            // Un archivo adoptado desde el disco se anotó con su nombre normalizado.
            await cacheIndex.removeMany([songId, sanitizePathToken(songId)]);
            lastDownloadErrors.delete(songId);
        } catch (error) {
            console.error('[Cache Error] Remove failed:', error);
        }
    },

    /**
     * Clear the entire music cache (all files and the index).
     */
    clearAll: async () => {
        try {
            const pending = [...Array.from(jobs.values(), job => job.promise), ...conversions.values()].map(item => item.catch(() => 0));
            CacheManager.cancelAllDownloads();
            await Promise.all(pending);

            const dir = getCacheDir();
            if (dir.exists) dir.delete();
            dir.create();
            ensureDirectory(getTempDir());
            if (knownFiles) knownFiles = new Map();

            // Also clear cover art cache
            const artDir = getCoverArtDir();
            if (artDir.exists) {
                artDir.delete();
                artDir.create();
            }
            await cacheIndex.clear();
            console.log('[Cache] All cache cleared (including cover art)');
        } catch (error) {
            console.error('[Cache Error] Clear failed:', error);
        }
    },

    /**
     * Borra solo la caché automática. Las descargas del usuario no se tocan.
     * Devuelve los bytes liberados.
     */
    clearAutoCache: async (): Promise<number> => {
        await CacheManager.init();
        let freed = 0;
        const removed: string[] = [];
        for (const entry of await cacheIndex.all()) {
            if (isProtected(entry.songId) || jobs.has(entry.songId)) continue;
            const name = getFileName(entry.songId, entry.extension);
            if (!safeDelete(new File(getCacheDir(), name))) continue;
            forgetFile(name);
            removed.push(entry.songId);
            freed += entry.fileSize;
        }
        await cacheIndex.removeMany(removed);
        await cacheIndex.flush().catch(() => { });
        console.log(`[Cache] Auto cache cleared: ${removed.length} songs, ${formatSizeForLog(freed)}`);
        return freed;
    },

    /** Cuánto ocupa cada cosa, para la pantalla de Descargas. */
    getStorageStats: async (): Promise<CacheStorageStats> => {
        await CacheManager.init();
        const stats: CacheStorageStats = {
            downloadsBytes: 0,
            downloadsCount: 0,
            autoCacheBytes: 0,
            autoCacheCount: 0,
            autoCacheLimitBytes,
            coverArtBytes: 0,
            coverArtCount: 0,
        };
        for (const entry of await cacheIndex.all()) {
            if (isProtected(entry.songId)) {
                stats.downloadsBytes += entry.fileSize;
                stats.downloadsCount++;
            } else {
                stats.autoCacheBytes += entry.fileSize;
                stats.autoCacheCount++;
            }
        }
        for (const dir of [getCoverArtDir(), getPlaylistCoverDir()]) {
            const size = await directorySize(dir);
            stats.coverArtBytes += size.bytes;
            stats.coverArtCount += size.count;
        }
        return stats;
    },

    /**
     * Get the number of cached songs.
     */
    getCachedCount: async (): Promise<number> => {
        return (await cacheIndex.all()).length;
    },

    /**
     * Get the total cache size in bytes.
     */
    getTotalSize: async (): Promise<number> => {
        return (await cacheIndex.all()).reduce((sum, e) => sum + e.fileSize, 0);
    },

    /**
     * Get the file size of a cached song in bytes.
     * Returns 0 if the file does not exist or is invalid.
     * @param suffix - Optional known file suffix (e.g. from song.suffix)
     */
    getFileSize: (songId: string, suffix?: string): number => {
        return findLocalFile(songId, suffix)?.size ?? 0;
    },

    /**
     * Get the local file URI for a cached song.
     * Returns null if the file does not exist or is invalid.
     * @param suffix - Optional known file suffix (e.g. from song.suffix)
     */
    getLocalUri: (songId: string, suffix?: string): string | null => {
        return findLocalFile(songId, suffix)?.uri ?? null;
    },

    getVerifiedLocalUri: (songId: string, suffix?: string): string | null => {
        return findLocalFile(songId, suffix, true)?.uri ?? null;
    },

    // ---- Protected song IDs (downloaded songs) ----

    /**
     * Set the full set of protected song IDs (songs explicitly downloaded
     * by the user). Protected songs are NEVER evicted by LRU cache cleanup.
     * Called by downloadStore.loadDownloads() at app startup.
     */
    setProtectedIds: (ids: string[]) => {
        protectedTokens.clear();
        for (const id of ids) {
            protectedTokens.add(sanitizePathToken(id));
        }
        protectionLoaded = true;
        console.log(`[Cache] Protected ${protectedTokens.size} downloaded song(s) from LRU eviction`);
    },

    /**
     * Add a single song ID to the protected set (after a new download).
     */
    addProtectedId: (songId: string) => {
        protectedTokens.add(sanitizePathToken(songId));
    },

    /**
     * Remove a single song ID from the protected set (after removing a download).
     */
    removeProtectedId: (songId: string) => {
        protectedTokens.delete(sanitizePathToken(songId));
    },

    /**
     * Clear all protected IDs (e.g. when removing all downloads).
     */
    clearProtectedIds: () => {
        protectedTokens.clear();
    },

    // ---- Cover art caching ----

    /**
     * Download and cache a cover art image for offline use.
     * @param coverArtId - The Subsonic cover art ID
     * @param remoteUrl  - The full remote URL to the cover art
     */
    downloadCoverArt: async (coverArtId: string, remoteUrl: string): Promise<void> => {
        if (!coverArtId) return;

        // El id de portada lo elige el servidor: se normaliza igual que el
        // resto de identificadores antes de tocar el sistema de archivos.
        const fileName = `${sanitizePathToken(coverArtId)}.jpg`;
        const destination = new File(getCoverArtDir(), fileName);

        // Already cached
        if (destination.exists && destination.size > 100) return;

        await downloadImage(remoteUrl, destination, `Cover art download failed for ${coverArtId}`);
    },

    /**
     * Get the URI for a cover art image.
     * Returns the local cached file if available, otherwise returns the remote URL.
     * @param coverArtId - The Subsonic cover art ID
     * @param remoteUrl  - The full remote URL (fallback)
     */
    getCoverArtUri: (coverArtId: string | undefined, remoteUrl: string | null): string | null => {
        if (!coverArtId) return remoteUrl;

        // El id de portada lo elige el servidor: se normaliza igual que el
        // resto de identificadores antes de tocar el sistema de archivos.
        const fileName = `${sanitizePathToken(coverArtId)}.jpg`;
        const file = new File(getCoverArtDir(), fileName);

        if (file.exists && file.size > 100) {
            return file.uri;
        }

        return remoteUrl;
    },

    /**
     * Clear all cached cover art images.
     */
    clearCoverArtCache: async () => {
        try {
            const dir = getCoverArtDir();
            if (dir.exists) {
                dir.delete();
                dir.create();
            }
            const playlistDir = getPlaylistCoverDir();
            if (playlistDir.exists) {
                playlistDir.delete();
                playlistDir.create();
            }
            console.log('[Cache] Cover art cache cleared');
        } catch (error) {
            console.error('[Cache Error] Clear cover art failed:', error);
        }
    },

    cachePlaylistCover: async (playlistId: string, remoteUrl: string): Promise<void> => {
        if (!playlistId || !remoteUrl || !/^https?:\/\//i.test(remoteUrl)) return;
        const safeId = sanitizePlaylistCoverId(playlistId);
        if (!safeId) return;
        const destination = new File(getPlaylistCoverDir(), `${safeId}.jpg`);
        if (destination.exists && destination.size > 100) return;

        await downloadImage(remoteUrl, destination, `Playlist cover download failed for ${playlistId}`);
    },

    getPlaylistCoverUri: (playlistId: string | undefined, remoteUrl: string | null): string | null => {
        if (!playlistId) return remoteUrl;
        const safeId = sanitizePlaylistCoverId(playlistId);
        if (!safeId) return remoteUrl;
        const file = new File(getPlaylistCoverDir(), `${safeId}.jpg`);
        if (file.exists && file.size > 100) {
            return file.uri;
        }
        return remoteUrl;
    },

    /** Solo para pruebas: devuelve el módulo a su estado inicial. */
    _resetForTests: () => {
        jobs.clear();
        progressListeners.clear();
        lastDownloadErrors.clear();
        protectedTokens.clear();
        protectionLoaded = false;
        autoCacheLimitBytes = DEFAULT_AUTO_CACHE_LIMIT_BYTES;
        cacheDir = null;
        tempDir = null;
        coverArtDir = null;
        playlistCoverDir = null;
        initPromise = null;
        initSettled = false;
        knownFiles = null;
        legacyFilesRemoved = 0;
        cacheIndex._resetForTests();
    },
};
