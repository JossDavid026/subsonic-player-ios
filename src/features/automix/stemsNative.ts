import { AppState, DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { isTelevision } from '../../services/television';
import type { Song } from '../../types';
import type { DownloadQuality } from '../../services/downloadQuality';

export interface AudioPreparationProgress {
    stage: string;
    title: string;
    percent: number;
    seconds: number | null;
}

export interface AutoMixPreparationStatus {
    fast: boolean;
    plugged: boolean;
    paused: boolean;
    total: number;
    remaining: number;
    failures: number;
    progress: AudioPreparationProgress | null;
}

export interface StemPreparationResult {
    preparationMs?: number | null;
    engine?: string | null;
    engineReason?: string | null;
}

export interface StemStatus extends StemPreparationResult {
    available: boolean;
    phase: 'none' | 'separate' | 'ready' | 'render' | 'compare' | 'failed';
    fast: boolean;
    accelerated?: boolean;
    whilePlaying?: boolean;
    plugged: boolean;
    remaining: number;
    progress: AudioPreparationProgress | null;
    error: string | null;
    hasStems: boolean;
    quality?: DownloadQuality | null;
    gains: number[];
    muted?: number;
    editedGains?: number[];
    editedMuted?: number;
    active: boolean;
    playing: boolean;
    waitingForPlayback: boolean;
    compared: boolean;
    saved: boolean;
}

interface StemBridge {
    status(uri: string | null): Promise<StemStatus>;
    stemSongStatus?(uri: string | null, songId: string): Promise<StemStatus>;
    setFast(kind: 'STEMS' | 'AUTOMIX', fast: boolean): Promise<void>;
    setStemAcceleration?(enabled: boolean): Promise<void>;
    setStemsWhilePlaying?(enabled: boolean): Promise<void>;
    setAutoMixScope(scope: string): Promise<void>;
    configurePlaylistStems(scope: string, waiting: string | null): Promise<void>;
    enqueuePlaylistStems(id: string, name: string, entries: string, force: boolean): Promise<void>;
    controlPlaylistStems(id: string, mode: 'running' | 'paused' | 'cancelled'): Promise<void>;
    prioritizePlaylistStem?(id: string, task: string): Promise<void>;
    enqueueStemSong?(song: string, uri: string | null, quality: DownloadQuality): Promise<void>;
    playlistStemsStatus(selected: string | null): Promise<string>;
    finishPlaylistStemDownload(ticket: string, uri: string | null, reason: string | null): Promise<void>;
    beginStemTransfer(title: string): Promise<string>;
    stemTransferProgress(ticket: string, percent: number): Promise<boolean>;
    endStemTransfer(ticket: string): Promise<void>;
    publishStemDownload(ticket: string, temporary: string, destination: string, expected: string, bytes: number): Promise<void>;
    autoMixStatus(): Promise<AutoMixPreparationStatus>;
    prepareAutoMix(songs: { uri: string; id: string; title: string }[]): Promise<void>;
    pauseAutoMix(): Promise<void>;
    onAutoMixDownload(uri: string, id: string, title: string): Promise<void>;
    enqueueQuality?(uri: string, title: string, quality: DownloadQuality, ticket: string | null): Promise<boolean>;
    enqueue(uri: string, title: string): Promise<void>;
    enqueueDownloaded(uri: string, title: string, ticket: string | null): Promise<boolean>;
    setLiveMix?(uri: string, gains: number[], muted: number): Promise<boolean>;
    saveLiveMix?(uri: string, gains: number[], muted: number): Promise<void>;
    requestStemComparison?(uri: string, gains: number[], muted: number): Promise<void>;
    requestMix(uri: string, gain: number[]): Promise<void>;
    compare(uri: string): Promise<void>;
    stopComparison(): Promise<void>;
    approve(uri: string): Promise<void>;
    cancel(uri: string): Promise<void>;
    useOriginal(uri: string): Promise<void>;
    resolve(uri: string): Promise<string | null>;
}

const bridge = (Platform.OS === 'ios' || Platform.OS === 'android' && !isTelevision) ? NativeModules?.OfflineStems as StemBridge | undefined : undefined;
export const offlineStems = typeof bridge?.status === 'function' ? bridge : undefined;

export function playlistStemSong(song: Song) {
    const { id, parent, isDir, title, album, albumId, artist, artistId, track, year, genre,
        coverArt, duration, bitRate, size, contentType, suffix, replayGain, isrc } = song;
    return { id, parent, isDir, title, album, albumId, artist, artistId, track, year, genre,
        coverArt, duration, bitRate, size, contentType, suffix, replayGain, isrc };
}

export function onStemTransferPaused(listener: (ticket: string) => void): () => void {
    const events = Platform.OS === 'ios' && bridge ? new NativeEventEmitter(bridge as any) : DeviceEventEmitter;
    const subscription = events.addListener('StemTransferPaused', listener);
    return () => subscription.remove();
}

export function onPreparationResume(listener: () => void): () => void {
    const subscription = AppState.addEventListener('change', state => {
        if (state === 'active') listener();
    });
    return () => subscription.remove();
}

export function onIOSPlaylistStemDownload(
    listener: (request: { ticket: string; scope: string; song: string }) => void
): void {
    if (Platform.OS === 'ios' && bridge) {
        new NativeEventEmitter(bridge as any).addListener('SubsonicIOSStemDownload', listener);
    }
}
