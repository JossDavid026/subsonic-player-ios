import { Platform } from 'react-native';
import type { Song } from '../../types';
import { useConfigStore } from '../../store/configStore';
import { useDownloadStore } from '../../store/downloadStore';
import { offlineStems, playlistStemSong } from '../automix/stemsNative';
import { bridge } from './native';

interface PreparationQueue {
  plugged: boolean; fast: boolean; playing: boolean; whilePlaying?: boolean;
  batches: { id: string; mode: string; ready: number; total: number; failed: number; stage?: string;
    tracks?: { state: string; reason?: string }[] }[];
}
export interface StemPreparationState { fast: boolean; waitingForPlayback: boolean }
export type Progress = (message: string, stems?: StemPreparationState) => void;

export async function setFastStemPreparation(fast: boolean) {
  if (!offlineStems) throw new Error(Platform?.OS === 'ios'
    ? 'El motor de Stems no está disponible en este paquete.'
    : 'La preparación de stems requiere Android de 64 bits.');
  await offlineStems.setFast('STEMS', fast);
}

const batchesInUse = new Set<string>();
export async function prepareStems(id: string, inputs: {song: Song; uri: string}[], guard: () => void,
  stage: Progress, own: (id?: string) => void) {
  while (batchesInUse.has(id)) {
    guard();
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  batchesInUse.add(id);
  try { return await runBatch(id, inputs, guard, stage, own); }
  finally { batchesInUse.delete(id); }
}

async function runBatch(id: string, inputs: {song: Song; uri: string}[], guard: () => void,
  stage: Progress, own: (id?: string) => void) {
  if (!inputs.length) return;
  if (!offlineStems || !bridge?.stemSupport) throw new Error(Platform?.OS === 'ios'
    ? 'El motor de Stems no está disponible en este paquete.'
    : 'La preparación de stems requiere Android de 64 bits.');
  await useDownloadStore.getState().loadDownloads();
  guard();
  const quality = useConfigStore.getState().defaultStemQuality ?? 'flac';
  // Stable batch per workspace; the queue retains its resumable SHA-keyed blocks across attempts.
  const entries = inputs.map(({ song, uri }) => ({ song: playlistStemSong(song), uri, quality }));
  const queue = offlineStems;
  const status = async () => JSON.parse(await queue.playlistStemsStatus(id)) as PreparationQueue;
  const old = (await status()).batches.find(batch => batch.id === id);
  guard();
  if (old && old.ready + old.failed < old.total && old.mode !== 'cancelled') {
    await queue.controlPlaylistStems(id, 'cancelled');
    guard();
  }
  await queue.enqueuePlaylistStems(id, 'Mashup', JSON.stringify(entries), false);
  own(id);
  try {
    for (;;) {
      guard();
      const state = await status();
      guard();
      const batch = state.batches.find(item => item.id === id);
      if (!batch || batch.mode === 'cancelled') throw new Error('Preparación cancelada.');
      if (batch.ready + batch.failed === batch.total) return batch.tracks?.filter(item => item.state === 'failed')
        .map(item => item.reason || 'No se pudo separar un stem.') ?? [];
      const waitingForPlayback = state.playing && !state.whilePlaying;
      const waiting = waitingForPlayback ? 'Pausa la música para preparar los stems' : !state.fast && !state.plugged
        ? 'Conecta el cargador o activa Modo rápido' : batch.stage || 'Separando stems';
      stage(waiting + ' · ' + batch.ready + '/' + batch.total + ' canciones listas', { fast: state.fast, waitingForPlayback });
      await new Promise(resolve => setTimeout(resolve, 900));
    }
  } catch (error) {
    await queue.controlPlaylistStems(id, 'cancelled').catch(() => {});
    throw error;
  } finally { own(); }
}
