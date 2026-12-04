import { NativeModules, Platform } from 'react-native';
import { isTelevision } from '../../services/television';
import type { RawTrackAnalysis } from './types';

interface MashupBridge {
  stemSupport: boolean;
  exportAudio?(uri: string, title: string): Promise<void>;
  begin(scope: string, session: string): Promise<void>;
  cancel(session: string): void;
  release(scope: string, session: string): void;
  cachedProfile(uri: string): Promise<string>;
  readableAudio(uri: string): Promise<boolean>;
  inspect(session: string, uri: string, song: string): Promise<string>;
  render(scope: string, session: string, key: string, plan: string): Promise<string>;
  list(scope: string, session: string): Promise<string>;
  open(scope: string, session: string, key: string): Promise<string>;
  available(scope: string, session: string, key: string, saved: boolean): Promise<boolean>;
  save(scope: string, session: string, key: string, saved: boolean, id: string, project: string): Promise<void>;
  remove(scope: string, session: string, key: string): Promise<void>;
  drop(scope: string, session: string, key: string): Promise<void>;
  listen(scope: string, session: string, key: string, saved: boolean, restart: boolean): Promise<void>;
  control(session: string, action: 'pause' | 'stop' | 'state'): Promise<'playing' | 'paused' | 'stopped'>;
  activateLanguage?(scope: string): Promise<void>;
  languageStatus?(scope: string): Promise<string>;
  configureLanguage?(scope: string, field: 'quality' | 'mode', value: string): Promise<void>;
  whisperModel?(scope: string, action: 'download' | 'cancel' | 'remove'): Promise<void>;
  queueWhisper?(scope: string, uri: string, fingerprint: string, title: string, automatic: boolean): Promise<void>;
  cancelWhisper?(scope: string, fingerprint: string): Promise<void>;
  languageEvidence?(scope: string, uri: string, fingerprint: string, includeWhisper: boolean): Promise<string>;
  readMashupLrc?(uri: string, sidecar: boolean): Promise<string | null>;
  storeMashupLrc?(scope: string, uri: string, fingerprint: string, encoded: string): Promise<string>;
  storeLanguageEvents?(scope: string, uri: string, fingerprint: string, source: string, events: string): Promise<string | null>;
}
export const bridge: MashupBridge | undefined = (Platform.OS === 'ios' || Platform.OS === 'android' && !isTelevision) ? NativeModules.Mashup : undefined;
export type MusicNotes = { profile: RawTrackAnalysis; hasStems: boolean };
