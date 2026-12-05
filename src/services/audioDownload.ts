/**
 * Transporte y validación de las descargas de audio.
 *
 * `File.downloadFileAsync` (API nueva de expo-file-system) escribe directamente
 * en el destino, no informa de bytes y no se puede cancelar. Aquí se usa la
 * descarga reanudable de la API legacy, que sí da progreso, cancelación real y
 * las cabeceras de la respuesta. Este módulo es el único que la conoce: si Expo
 * la retira, se cambia aquí y nada más.
 *
 * La validación es pura (sin E/S) para poder probarla con `node --test`.
 */
import { iosDownloadAudio } from './downloadAudioNative';
import { File } from 'expo-file-system';
import * as LegacyFileSystem from 'expo-file-system/legacy';

// La API legacy de Android da 60 s a cada lectura. Este límite también cubre
// el caso en que la capa nativa deja de informar y nunca liquida la promesa.
const LEGACY_STALL_MS = 90_000;
const LEGACY_CANCEL_GRACE_MS = 10_000;

export interface TransferProgress {
    bytesWritten: number;
    /** -1 cuando el servidor no envía Content-Length. */
    bytesExpected: number;
}

export type TransferOutcome =
    | { kind: 'done'; status: number; headers: Record<string, string> }
    | { kind: 'cancelled' };

export interface Transfer {
    outcome: Promise<TransferOutcome>;
    /** Corta la transferencia nativa. `outcome` se resuelve como `cancelled`. */
    cancel: () => void;
    finish?: () => void;
}

/**
 * Descarga `url` en `fileUri`. No valida nada: el llamador decide si el
 * resultado es audio completo antes de publicarlo.
 */
export function startTransfer(
    url: string,
    fileUri: string,
    onProgress?: (progress: TransferProgress) => void,
    restoreKey?: string,
): Transfer {
    if (iosDownloadAudio && restoreKey) {
        const native = iosDownloadAudio;
        const token = fileUri;
        let polling = false;
        let finished = false;
        const timer = onProgress && setInterval(() => {
            if (polling || finished) return;
            polling = true;
            void native.transferProgress(token).then(progress => {
                if (progress && !finished) onProgress(progress);
            }).catch(() => {}).finally(() => { polling = false; });
        }, 350);
        const outcome = native.start(url, fileUri, restoreKey, token).finally(() => {
            finished = true;
            if (timer) clearInterval(timer);
        });
        return {
            outcome,
            cancel: () => native.cancelTransfer(token),
            finish: () => native.discardTransfer(url, restoreKey),
        };
    }
    let cancelled = false;
    let finished = false;
    let abandoned = false;
    let bytesWritten = 0;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let endTransfer!: (error?: Error) => void;
    const fallback = new Promise<TransferOutcome>((resolve, reject) => {
        endTransfer = (error) => {
            abandoned = true;
            if (error) reject(error);
            else resolve({ kind: 'cancelled' });
        };
    });
    const resumable = LegacyFileSystem.createDownloadResumable(url, fileUri, {}, (data) => {
        if (cancelled || finished) return;
        if (data.totalBytesWritten > bytesWritten) {
            bytesWritten = data.totalBytesWritten;
            resetDeadline();
        }
        onProgress?.({
            bytesWritten: data.totalBytesWritten,
            bytesExpected: data.totalBytesExpectedToWrite,
        });
    });

    const requestCancel = () => {
        cancelled = true;
        void resumable.cancelAsync().catch(() => {});
    };
    function resetDeadline() {
        clearTimeout(deadline);
        deadline = setTimeout(() => {
            requestCancel();
            endTransfer(new Error('La descarga dejó de informar progreso.'));
        }, LEGACY_STALL_MS);
    }

    resetDeadline();
    const nativeOutcome = resumable.downloadAsync().finally(() => {
        if (!abandoned) return;
        // El destino es único por intento. Si aparecen bytes tras el límite,
        // solo se puede retirar el temporal de esta transferencia.
        try {
            const temporary = new File(fileUri);
            if (temporary.exists) temporary.delete();
        } catch { }
    }).then(
        (result) => {
            // La capa nativa resuelve sin valor cuando se cancela. Si la orden de
            // cancelar llegó tarde y la descarga terminó, igualmente se descarta.
            if (cancelled || !result) return { kind: 'cancelled' as const };
            return { kind: 'done' as const, status: result.status, headers: result.headers || {} };
        },
        (error) => {
            if (cancelled) return { kind: 'cancelled' as const };
            throw error;
        },
    );

    return {
        outcome: Promise.race([nativeOutcome, fallback]).finally(() => {
            finished = true;
            clearTimeout(deadline);
        }),
        cancel: () => {
            if (cancelled || finished) return;
            requestCancel();
            clearTimeout(deadline);
            deadline = setTimeout(() => endTransfer(), LEGACY_CANCEL_GRACE_MS);
        },
    };
}

// ---- Validación ----

/** Las cabeceras HTTP no distinguen mayúsculas; OkHttp las devuelve como llegan. */
export function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
    if (!headers) return null;
    const wanted = name.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === wanted) return String(headers[key]);
    }
    return null;
}

const TEXTUAL_CONTENT_TYPE =
    /^\s*(text\/|application\/(json|xml|xhtml\+xml|problem\+json|vnd\.apple\.mpegurl|x-mpegurl|dash\+xml))/i;

/** Tipos de contenido que nunca son un archivo de audio descargable. */
export function isTextualContentType(contentType: string | null): boolean {
    return Boolean(contentType && TEXTUAL_CONTENT_TYPE.test(contentType));
}

/**
 * ¿Los primeros bytes son texto (HTML, XML, JSON o un manifiesto)?
 *
 * Subsonic responde sus errores con HTTP 200 y un cuerpo XML o JSON; un proxy
 * puede devolver una página de inicio de sesión. Ningún contenedor de audio
 * empieza por `<`, `{`, `[` ni `#EXT`, así que la comprobación no rechaza música.
 */
export function looksLikeTextPayload(head: Uint8Array): boolean {
    let start = 0;
    // BOM UTF-8
    if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
    while (start < head.length && (head[start] === 0x20 || head[start] === 0x09 || head[start] === 0x0a || head[start] === 0x0d)) {
        start++;
    }
    if (start >= head.length) return false;

    const first = head[start];
    const opensMarkup = first === 0x3c /* < */ || first === 0x7b /* { */ || first === 0x5b /* [ */;
    const opensManifest =
        first === 0x23 /* # */ &&
        head[start + 1] === 0x45 && head[start + 2] === 0x58 && head[start + 3] === 0x54; // #EXT
    if (!opensMarkup && !opensManifest) return false;

    // Texto de verdad: el arranque no contiene bytes de control ni binarios.
    const end = Math.min(head.length, start + 48);
    for (let i = start; i < end; i++) {
        const byte = head[i];
        const printable = byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte < 0x7f) || byte >= 0x80;
        if (!printable) return false;
    }
    return true;
}

export type TransferVerdict =
    | { ok: true }
    | { ok: false; retryable: boolean; reason: string };

/** Por debajo de esto no cabe ni la cabecera de un archivo de audio. */
export const MIN_AUDIO_BYTES = 256;

/**
 * Decide si lo descargado es un archivo de audio completo.
 *
 * `retryable` distingue un corte de red (vale la pena reintentar) de una
 * respuesta que seguirá siendo la misma (permiso denegado, error del servidor
 * en formato texto).
 */
export function judgeTransfer(input: {
    status: number;
    headers: Record<string, string>;
    fileSize: number;
    head: Uint8Array;
}): TransferVerdict {
    const { status, headers, fileSize, head } = input;

    if (status !== 200) {
        const retryable = status >= 500 || status === 408 || status === 429;
        return { ok: false, retryable, reason: `El servidor respondió ${status}.` };
    }

    if (isTextualContentType(headerValue(headers, 'content-type'))) {
        return { ok: false, retryable: false, reason: 'El servidor respondió con un mensaje en lugar de audio.' };
    }

    if (fileSize <= 0) {
        return { ok: false, retryable: true, reason: 'La descarga llegó vacía.' };
    }

    const declared = headerValue(headers, 'content-length');
    if (declared !== null && /^\d+$/.test(declared.trim())) {
        const expected = Number(declared.trim());
        if (expected !== fileSize) {
            return {
                ok: false,
                retryable: true,
                reason: `La descarga quedó incompleta (${fileSize} de ${expected} bytes).`,
            };
        }
    }

    if (looksLikeTextPayload(head)) {
        return { ok: false, retryable: false, reason: 'El servidor respondió con un mensaje en lugar de audio.' };
    }

    if (fileSize < MIN_AUDIO_BYTES) {
        return { ok: false, retryable: true, reason: 'El archivo recibido es demasiado pequeño para ser audio.' };
    }

    return { ok: true };
}
