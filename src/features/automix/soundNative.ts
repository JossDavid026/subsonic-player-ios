import { NativeModules, Platform } from 'react-native';

export interface SoundSettings {
    enabled: boolean;
    spatial: number;
    hrtf: number;
    original: boolean;
}

export interface SoundConfiguration extends SoundSettings {
    available: boolean;
    hrtfAvailable: boolean;
    failed: boolean;
    comparison?: number;
    matchReady?: boolean;
    matchLimited?: boolean;
}

interface SoundBridge {
    getSoundEnhancement(): Promise<SoundConfiguration>;
    configureSoundEnhancement(enabled: boolean, spatial: number, hrtf: number, original: boolean): Promise<SoundConfiguration>;
    compareSoundEnhancement?(position: number): Promise<SoundConfiguration>;
}

const bridge = Platform.OS === 'ios' ? NativeModules.SubsonicAudioProcessing as SoundBridge | undefined
    : Platform.OS === 'android' ? NativeModules.TrackPlayerModule as SoundBridge | undefined : undefined;
export const soundEnhancement = typeof bridge?.getSoundEnhancement === 'function' ? bridge : undefined;
