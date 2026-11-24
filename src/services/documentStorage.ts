/**
 * Documentos JSON grandes fuera de AsyncStorage.
 *
 * AsyncStorage en Android guarda cada valor en una fila de SQLite y no puede
 * leer filas de más de ~2 MB. El registro de descargas (un objeto con todas las
 * canciones) crece con la biblioteca y puede cruzar ese límite: a partir de ahí
 * la app deja de ver sus descargas. Aquí cada documento es un archivo privado y
 * en AsyncStorage solo queda un puntero pequeño.
 *
 * Mismo patrón que `features/listening/storage.ts`: se escribe un archivo nuevo
 * completo y solo después se cambia el puntero, así que un corte a media
 * escritura deja intacta la versión anterior.
 */
import { accountStorage as AsyncStorage, tvAccountDirectory } from './tvAccountStorage';
import * as FileSystem from 'expo-file-system/legacy';
import md5 from 'md5';

const DIRECTORY_NAME = 'app_documents';
let writeCounter = 0;

const pointerKey = (name: string) => `@document:${md5(name)}`;
const directory = () => `${FileSystem.documentDirectory}${tvAccountDirectory(DIRECTORY_NAME)}/`;

/** Devuelve el contenido del documento, o `null` si nunca se escribió. */
export async function readDocument(name: string): Promise<string | null> {
    const pointer = await AsyncStorage.getItem(pointerKey(name));
    if (!pointer) return null;
    if (!FileSystem.documentDirectory) return pointer; // web: el valor va en la propia clave
    return FileSystem.readAsStringAsync(`${directory()}${pointer}`);
}

export async function writeDocument(name: string, serialized: string): Promise<void> {
    if (!FileSystem.documentDirectory) {
        await AsyncStorage.setItem(pointerKey(name), serialized);
        return;
    }
    await FileSystem.makeDirectoryAsync(directory(), { intermediates: true });
    const previous = await AsyncStorage.getItem(pointerKey(name));
    const filename = `${md5(name)}-${Date.now().toString(36)}-${(writeCounter++).toString(36)}.json`;
    await FileSystem.writeAsStringAsync(`${directory()}${filename}`, serialized);
    // El lector cambia de archivo sólo después de terminar toda la escritura.
    await AsyncStorage.setItem(pointerKey(name), filename);
    if (previous && previous !== filename) {
        await FileSystem.deleteAsync(`${directory()}${previous}`, { idempotent: true }).catch(() => { });
    }
}

export async function removeDocument(name: string): Promise<void> {
    const pointer = await AsyncStorage.getItem(pointerKey(name));
    await AsyncStorage.removeItem(pointerKey(name));
    if (pointer && FileSystem.documentDirectory) {
        await FileSystem.deleteAsync(`${directory()}${pointer}`, { idempotent: true }).catch(() => { });
    }
}
