import { NativeModules, Platform } from 'react-native';
import { isTelevision } from '../../services/television';

export enum AnalysisStatus {
    Unavailable = -1,
    Missing,
    Quick,
    Ready,
    Crossfade,
    ForcedReady,
}

export const FORCED_DJ = 3;

export interface AutoMixSettings {
    enabled: boolean;
    fadeSeconds: number;
    personality: number;
}

export interface AutoMixConfiguration extends AutoMixSettings {
    available: boolean;
    usingRust: boolean;
    lastStrategy: number;
    lastReason: string | null;
}

interface AutoMixBridge {
    getAutoMixConfiguration(): Promise<AutoMixConfiguration>;
    configureAutoMix(enabled: boolean, seconds: number, personality: number): Promise<AutoMixConfiguration>;
    getAutoMixAnalysis(uris: string[]): Promise<AnalysisStatus[]>;
    analyzeAutoMix(uri: string, trackId: string, whenEnabled: boolean): Promise<AnalysisStatus>;
    getAutoMixFileIdentity(uri: string): Promise<string>;
    publishAutoMixDownload(temporary: string, destination: string, expected: string, bytes: number): Promise<void>;
}

const bridge = Platform.OS === 'ios' ? NativeModules.SubsonicAudioProcessing as AutoMixBridge | undefined
    : Platform.OS === 'android' && !isTelevision ? NativeModules.TrackPlayerModule as AutoMixBridge | undefined : undefined;
export const autoMix = typeof bridge?.getAutoMixConfiguration === 'function' ? bridge : undefined;

export { offlineStems, onPreparationResume, onStemTransferPaused } from './stemsNative';
