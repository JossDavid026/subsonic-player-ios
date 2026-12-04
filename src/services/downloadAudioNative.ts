import { NativeModules, Platform } from 'react-native';
import type { DownloadQuality } from './downloadQuality';
import type { TransferOutcome, TransferProgress } from './audioDownload';
import { isTelevision } from './television';

interface DownloadAudioBridge {
    transcode(input: string, output: string, quality: DownloadQuality): Promise<void>;
    publish(input: string, output: string, preserveStems: boolean): Promise<void>;
}

export const downloadAudioNative = (Platform?.OS === 'ios' || Platform?.OS === 'android' && !isTelevision)
    ? NativeModules?.DownloadAudio as DownloadAudioBridge | undefined : undefined;

interface IOSDownloadBridge extends DownloadAudioBridge {
    playbackUri(input: string): Promise<string>;
    start(url: string, destination: string, target: string, token: string): Promise<TransferOutcome>;
    cancelTransfer(token: string): void;
    transferProgress(token: string): Promise<TransferProgress | null>;
    discardTransfer(url: string, target: string): void;
}

export const iosDownloadAudio = Platform?.OS === 'ios'
    ? NativeModules?.DownloadAudio as IOSDownloadBridge | undefined : undefined;

export function preparedIOSAudio(uri: string): Promise<string> {
    return iosDownloadAudio && /^(file:\/\/|\/)/.test(uri)
        ? iosDownloadAudio.playbackUri(uri) : Promise.resolve(uri);
}
