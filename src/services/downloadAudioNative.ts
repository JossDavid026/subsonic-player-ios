import { NativeModules, Platform } from 'react-native';
import type { DownloadQuality } from './downloadQuality';

interface DownloadAudioBridge {
    transcode(input: string, output: string, quality: DownloadQuality): Promise<void>;
    publish(input: string, output: string, preserveStems: boolean): Promise<void>;
}

export const downloadAudioNative = Platform.OS === 'android'
    ? NativeModules?.DownloadAudio as DownloadAudioBridge | undefined : undefined;
