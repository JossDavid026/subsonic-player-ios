import { accountStorage as AsyncStorage } from '../../services/tvAccountStorage';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import md5 from 'md5';

const pointerKey = (scope: string) => `@listening_journal:${md5(scope)}`;

/** Fuera del límite de tamaño por fila de AsyncStorage, con una copia anterior válida. */
export async function readJournal(scope: string): Promise<any | null> {
  const pointer = await AsyncStorage.getItem(pointerKey(scope));
  if (!pointer) return null;
  if (!FileSystem.documentDirectory) return JSON.parse(pointer);
  return JSON.parse(await FileSystem.readAsStringAsync(`${FileSystem.documentDirectory}listening/${pointer}`));
}

export async function writeJournal(scope: string, serialized: string): Promise<void> {
  if (!FileSystem.documentDirectory) return AsyncStorage.setItem(pointerKey(scope), serialized);
  const directory = `${FileSystem.documentDirectory}listening/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const previous = await AsyncStorage.getItem(pointerKey(scope));
  const filename = `${md5(scope)}-${randomUUID()}.json`;
  await FileSystem.writeAsStringAsync(`${directory}${filename}`, serialized);
  // El lector cambia de archivo sólo después de terminar toda la escritura.
  await AsyncStorage.setItem(pointerKey(scope), filename);
  if (previous) await FileSystem.deleteAsync(`${directory}${previous}`, { idempotent: true }).catch(() => {});
}
