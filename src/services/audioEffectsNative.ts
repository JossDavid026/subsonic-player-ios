/**
 * Native audio-effects bridge (bass boost, virtualizer, volume normalization).
 *
 * Sibling of `equalizerNative.ts`: that file drives the 16-band graphic EQ; this
 * one drives the standalone `android.media.audiofx` effects exposed by the
 * native `AudioEffectsModule`. Kept separate so each concern owns its own bridge
 * (Single Responsibility). Every call degrades to a no-op when the native module
 * is missing on the current build so callers never need
 * platform guards.
 *
 * Units: strengths are normalized 0..1; the loudness make-up gain is in decibels.
 * The native side converts to the Android APIs (0..1000, millibels).
 */
import { NativeModules, Platform } from 'react-native';

interface AudioEffectsNativeModule {
    isSupported(): Promise<boolean>;
    setBassBoost(strength: number): void;
    setVirtualizer(strength: number): void;
    setLoudnessGain(gainDb: number): void;
    release(): void;
}

const native: AudioEffectsNativeModule | undefined =
    (Platform.OS === 'android' || Platform.OS === 'ios')
        ? (NativeModules.AudioEffectsModule as AudioEffectsNativeModule | undefined)
        : undefined;

let supportedCache: boolean | null = null;

/** Whether the native audio-effects module is present on this device. */
export async function isEffectsSupported(): Promise<boolean> {
    if (!native) return false;
    if (supportedCache === null) {
        try {
            supportedCache = await native.isSupported();
        } catch {
            supportedCache = false;
        }
    }
    return supportedCache;
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

/** @param strength 0..1 (0 disables the bass boost). */
export function setBassBoost(strength: number): void {
    if (!native) return;
    try {
        native.setBassBoost(clamp01(strength));
    } catch {
        /* ignore */
    }
}

/** @param strength 0..1 (0 disables the virtualizer / surround effect). */
export function setVirtualizer(strength: number): void {
    if (!native) return;
    try {
        native.setVirtualizer(clamp01(strength));
    } catch {
        /* ignore */
    }
}

/**
 * Applies a positive make-up gain in decibels for volume normalization.
 * The underlying `LoudnessEnhancer` only boosts, so pass 0 to disable; negative
 * values are treated as "no boost" by the native side.
 */
export function setLoudnessGainDb(gainDb: number): void {
    if (!native) return;
    try {
        native.setLoudnessGain(Number.isFinite(gainDb) ? gainDb : 0);
    } catch {
        /* ignore */
    }
}

export function releaseEffects(): void {
    if (!native) return;
    try {
        native.release();
    } catch {
        /* ignore */
    }
}
