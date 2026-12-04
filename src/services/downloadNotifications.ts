/**
 * Notificación de progreso de descarga (Android).
 *
 * El bucle de descarga vive en `downloadStore`, en JS. Sin ayuda nativa el
 * sistema congela ese trabajo poco después de salir de la app; aquí levantamos
 * un servicio en primer plano mientras dura la descarga, lo que consigue dos
 * cosas a la vez: el proceso sigue vivo y el usuario ve el avance en la barra
 * de notificaciones.
 *
 * En iOS/web es un no-op silencioso.
 */
import { NativeModules, NativeEventEmitter, Platform } from 'react-native';

interface ShowOptions {
    title: string;
    text?: string;
    /** Total de canciones. 0 o ausente ⇒ barra indeterminada. */
    total?: number;
    completed?: number;
    indeterminate?: boolean;
    /** Añade la acción "Cancelar" a la notificación. */
    cancelable?: boolean;
}

interface DownloadNotificationNativeModule {
    show(options: ShowOptions): void;
    stop(summary: string | null): void;
}

const CANCEL_EVENT = 'DownloadNotificationCancelRequested';

const native: DownloadNotificationNativeModule | undefined =
    Platform.OS === 'android'
        ? (NativeModules.DownloadNotificationModule as DownloadNotificationNativeModule | undefined)
        : undefined;

const emitter = native ? new NativeEventEmitter(NativeModules.DownloadNotificationModule) : null;

/** Muestra o actualiza la notificación de descarga en curso. */
export function showDownloadNotification(options: ShowOptions): void {
    try {
        native?.show(options);
    } catch (error) {
        console.warn('[DownloadNotification] show failed:', error);
    }
}

/**
 * Retira la notificación de progreso. Si se pasa `summary`, deja un aviso final
 * descartable con ese texto.
 */
export function hideDownloadNotification(summary?: string | null): void {
    try {
        native?.stop(summary ?? null);
    } catch (error) {
        console.warn('[DownloadNotification] stop failed:', error);
    }
}

/** Se dispara cuando el usuario pulsa "Cancelar" en la notificación. */
export function onDownloadNotificationCancel(handler: () => void): () => void {
    if (!emitter) return () => { };
    const subscription = emitter.addListener(CANCEL_EVENT, handler);
    return () => subscription.remove();
}

export function onDownloadNotificationInterrupted(handler: () => void): () => void {
    const subscription = emitter?.addListener('DownloadNotificationInterrupted', handler);
    return () => subscription?.remove();
}
