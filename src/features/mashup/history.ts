import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DiscoveryHistoryEntry } from './types';

export interface MashupHistory extends DiscoveryHistoryEntry {
  proposalId: string; baseId: string; stems: string[];
}
const key = (scope: string) => '@mashup/discovery/1/' + scope;
let writing: Promise<void> = Promise.resolve();

export async function history(scope: string): Promise<MashupHistory[]> {
  await writing;
  return read(scope);
}
async function read(scope: string): Promise<MashupHistory[]> {
  const records: MashupHistory[] = JSON.parse(await AsyncStorage.getItem(key(scope)) ?? '[]');
  const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
  return records.filter(record => record.timestamp >= cutoff).slice(-128);
}
export function record(scope: string, entry: MashupHistory): Promise<void> {
  const operation = writing.then(async () => {
    const records = await read(scope);
    await AsyncStorage.setItem(key(scope), JSON.stringify([...records.filter(item => item.proposalId !== entry.proposalId), entry].slice(-128)));
  });
  writing = operation.catch(() => {});
  return operation;
}
