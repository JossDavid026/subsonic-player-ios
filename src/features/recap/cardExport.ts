import { Image, PixelRatio, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library';
import { randomUUID } from 'expo-crypto';
import type Svg from 'react-native-svg';
import { cardFormats, type CardFormat } from './cardLayout';
import { storedZip } from './zip';

const pngMagic = [137, 80, 78, 71, 13, 10, 26, 10];
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const coverLimit = 2_500_000;

export function decodeBase64(value: string) {
  const source = value.replace(/\s+/g, '').replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor(source.length * 6 / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of source) {
    const part = base64Alphabet.indexOf(char);
    if (part === -1) throw new Error('Imagen inválida.');
    buffer = (buffer << 6) | part;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = buffer >>> bits;
    }
  }
  return bytes;
}

export function pngSize(base64: string) {
  const header = decodeBase64(base64.slice(0, 36));
  if (header.length < 24 || !pngMagic.every((byte, index) => byte === header[index])
    || String.fromCharCode(...header.subarray(12, 16)) !== 'IHDR') throw new Error('No se pudo generar la imagen.');
  const view = new DataView(header.buffer);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function renderCardPng(svg: Svg, format: CardFormat): Promise<string> {
  const { width, height } = cardFormats[format];
  const scale = Platform.OS === 'ios' ? PixelRatio.get() : 1;
  const size = { width: Math.round(width / scale), height: Math.round(height / scale) };
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('La imagen tardó demasiado en generarse.')), 8_000);
    svg.toDataURL(base64 => {
      clearTimeout(timeout);
      try {
        const png = pngSize(base64 || '');
        if (Math.abs(png.width - width) >= scale || Math.abs(png.height - height) >= scale) {
          throw new Error('La imagen no tiene el tamaño esperado.');
        }
        resolve(base64);
      } catch (error) {
        reject(error);
      }
    }, size);
  });
}

async function coverBase64(uri: string, signal: AbortSignal) {
  if (uri.startsWith('data:image/')) return uri.length < coverLimit * 1.4 ? uri.split(',', 2)[1] || '' : '';
  const url = Platform.OS === 'web' ? new URL(uri, window.location.href).href : uri;
  if (/^https?:\/\//i.test(url) || (Platform.OS === 'web' && url.startsWith('blob:'))) {
    const response = await fetch(url, { signal });
    if (!response.ok || Number(response.headers.get('content-length')) > coverLimit) return '';
    const blob = await response.blob();
    if (blob.size > coverLimit) return '';
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  if (Platform.OS === 'web' || !/^(file|content):\/\//i.test(uri)) return '';
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || info.size > coverLimit) return '';
  return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
}

export async function loadPrintCover(uri: string): Promise<string | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = async () => {
    const bytes = await coverBase64(uri, controller.signal);
    const signature = decodeBase64(bytes.slice(0, 16));
    const webp = String.fromCharCode(...signature.subarray(8, 12)) === 'WEBP';
    const mime = pngMagic.every((byte, index) => byte === signature[index]) ? 'png'
      : signature[0] === 0xff && signature[1] === 0xd8 ? 'jpeg' : webp ? 'webp' : null;
    if (!mime || controller.signal.aborted) return;
    const dataUri = `data:image/${mime};base64,${bytes}`;
    // On Android this also warms the decoded Fresco entry used by the SVG renderer.
    await new Promise<void>((resolve, reject) => Image.getSize(dataUri, () => resolve(), reject));
    return dataUri;
  };
  try {
    return await Promise.race([load(), new Promise<undefined>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(undefined); }, 4_000);
    })]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export type CardDestination =
  | { type: 'web' }
  | { type: 'photos' }
  | { type: 'folder'; uri: string };

export async function prepareCardDestination(): Promise<CardDestination> {
  if (Platform.OS === 'web') return { type: 'web' };
  if (!await MediaLibrary.isAvailableAsync()) throw new Error('Aquí no está disponible la galería de fotos.');
  if (Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) < 33)) {
    const permission = await MediaLibrary.requestPermissionsAsync(true, ['photo']);
    if (!permission.granted && Platform.OS === 'android') {
      const folder = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (folder.granted) return { type: 'folder', uri: folder.directoryUri };
    }
    if (!permission.granted) throw new Error('Permite que Subsonic guarde fotos o elige una carpeta cuando el dispositivo lo permita.');
  }
  return { type: 'photos' };
}

export async function saveCard(destination: Exclude<CardDestination, { type: 'web' }>, name: string, base64: string, canSave: () => boolean) {
  if (destination.type === 'folder') {
    const file = await FileSystem.StorageAccessFramework.createFileAsync(destination.uri, name.replace(/\.png$/, ''), 'image/png');
    try {
      if (!canSave()) throw new Error('La descarga se interrumpió.');
      await FileSystem.writeAsStringAsync(file, base64, { encoding: FileSystem.EncodingType.Base64 });
    } catch (error) {
      await FileSystem.deleteAsync(file, { idempotent: true }).catch(() => undefined);
      throw error;
    }
    return;
  }
  if (!FileSystem.cacheDirectory) throw new Error('No hay espacio de caché disponible para preparar la tarjeta.');
  const directory = `${FileSystem.cacheDirectory}recap-${randomUUID()}/`;
  await FileSystem.makeDirectoryAsync(directory);
  try {
    const uri = `${directory}${name}`;
    await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
    if (!canSave()) throw new Error('La descarga se interrumpió.');
    await MediaLibrary.saveToLibraryAsync(uri);
  } finally {
    await FileSystem.deleteAsync(directory, { idempotent: true }).catch(() => undefined);
  }
}

export function downloadOnWeb(files: { name: string; bytes: Uint8Array<ArrayBuffer> }[], archiveName: string) {
  const blob = files.length === 1 ? new Blob([files[0].bytes], { type: 'image/png' }) : storedZip(files);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = files.length === 1 ? files[0].name : archiveName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
