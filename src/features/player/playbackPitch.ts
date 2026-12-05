import { NativeModules, Platform } from 'react-native';
import { tvAccountKey } from '../../services/tvAccountStorage';
import type { Song } from '../../types';

export const MIN_PITCH = -6;
export const MAX_PITCH = 6;

export interface PlaybackPitchStatus {
    available: boolean;
    semitones: number;
    pending?: boolean;
    error?: string;
}

interface PlaybackPitchBridge {
    getPlaybackPitch(key: string): Promise<PlaybackPitchStatus>;
    setPlaybackPitch(key: string, semitones: number): Promise<PlaybackPitchStatus>;
}

const bridge: PlaybackPitchBridge | undefined = Platform.OS === 'android' ? NativeModules?.TrackPlayerModule
    : Platform.OS === 'ios' ? NativeModules?.SubsonicPlaybackPitch : undefined;

export const playbackPitch = typeof bridge?.getPlaybackPitch === 'function'
    && typeof bridge.setPlaybackPitch === 'function' ? bridge : undefined;

export function playbackPitchKey(song: Song, server: string | null) {
    if (song.id.startsWith('local-')) {
        // Android assigns scan-order IDs. iOS IDs already survive rescans and container moves.
        return JSON.stringify(['local', Platform.OS === 'android' ? song.path ?? song.id : song.id]);
    }
    return JSON.stringify(['subsonic', tvAccountKey(''), server, song.id]);
}

export function pitchLabel(value: number) {
    return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0';
}
