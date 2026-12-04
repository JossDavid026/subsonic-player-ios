/**
 * Native equalizer bridge for the mobile app.
 *
 * Replaces the web's Web Audio `audioGraph.ts`. The web builds a live cascade of
 * 16 peaking BiquadFilterNodes on the <audio> element; that is not possible here
 * because react-native-track-player creates its ExoPlayer through the compiled
 * kotlinaudio dependency, which exposes no hook for custom AudioProcessors.
 *
 * Instead we drive a native `android.media.audiofx.DynamicsProcessing` 16-band
 * EQ (API 28+) attached to the audio session. To keep parity with the web:
 *  - Manual/preset mode sends each band's gain directly with setGraphicEqGains.
 *  - AutoEQ produces arbitrary-Q parametric bands; we sample the *combined*
 *    magnitude response of those bands at the 16 ISO frequencies (identical
 *    math to the web's `calculateBiquadResponse`) and feed the resulting curve
 *    to the graphic EQ. Same audible correction, quantized to 16 points.
 */
import { NativeModules, Platform } from 'react-native';
import { EQ_FREQUENCIES } from './eqPresets';
import { calculateBiquadResponse, type EqBandResult } from './autoEqEngine';

export interface EqBand {
    freq: number;
    gain: number; // dB
    q: number;
}

export const EQ_BAND_COUNT = EQ_FREQUENCIES.length;

const SAMPLE_RATE = 48000;
// DynamicsProcessing accepts a wide range, but clamp to keep the output sane
// and avoid clipping when several parametric bands overlap at one frequency.
const MAX_ABS_GAIN_DB = 24;

interface EqualizerNativeModule {
    setAudioSessionId(id: number): void;
    isSupported(): Promise<boolean>;
    setEnabled(enabled: boolean): void;
    setBands(freqs: number[], gains: number[]): void;
    release(): void;
}

const native: EqualizerNativeModule | undefined =
    (Platform.OS === 'android' || Platform.OS === 'ios') ? (NativeModules.EqualizerModule as EqualizerNativeModule | undefined) : undefined;

let supportedCache: boolean | null = null;

/** Se llama tras preparar o cambiar la pista: nunca se usa la mezcla global. */
export async function syncEqAudioSession(): Promise<void> {
    if (!native || !NativeModules.TrackPlayerModule?.getAudioSessionId) return;
    try {
        const sessionId = await NativeModules.TrackPlayerModule.getAudioSessionId();
        if (Number.isInteger(sessionId) && sessionId >= 0) native.setAudioSessionId(sessionId);
    } catch { /* Antes de preparar una pista todavía no hay sesión. */ }
}

/** Whether a working native EQ is available on this device (Android 9+ with DynamicsProcessing). */
export async function isEqSupported(): Promise<boolean> {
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

/**
 * Collapses a set of parametric (freq/gain/Q) bands into the 16 fixed ISO-band
 * gains by evaluating their combined magnitude response at each center frequency.
 * AutoEQ renders its combined parametric curve onto the graphic bands.
 */
export function bandsToFixedGains(bands: EqBand[]): number[] {
    return EQ_FREQUENCIES.map((fc) => {
        let sum = 0;
        for (const b of bands) {
            const asResult: EqBandResult = {
                id: 0,
                type: 'peaking',
                freq: b.freq,
                gain: b.gain,
                q: b.q,
                enabled: true,
            };
            sum += calculateBiquadResponse(fc, asResult, SAMPLE_RATE);
        }
        return Math.max(-MAX_ABS_GAIN_DB, Math.min(MAX_ABS_GAIN_DB, sum));
    });
}

/** Applies a set of parametric bands to the native EQ. An empty array disables it. */
export function setEqBands(bands: EqBand[]): void {
    if (!native) return;
    if (!bands.length) {
        try {
            native.setEnabled(false);
        } catch {
            /* ignore */
        }
        return;
    }
    const gains = bandsToFixedGains(bands);
    try {
        native.setBands([...EQ_FREQUENCIES], gains);
        native.setEnabled(true);
    } catch {
        /* ignore */
    }
}

/** Las barras gráficas son ganancias directas, sin sumar filtros vecinos. */
export function setGraphicEqGains(gains: number[]): void {
    if (!native) return;
    const safeGains = EQ_FREQUENCIES.map((_, index) => {
        const gain = gains[index];
        return Number.isFinite(gain) ? Math.max(-12, Math.min(12, gain)) : 0;
    });
    try {
        native.setBands([...EQ_FREQUENCIES], safeGains);
        native.setEnabled(true);
    } catch { /* El módulo nativo informa de disponibilidad por separado. */ }
}

export function setEqEnabled(enabled: boolean): void {
    if (!native) return;
    try {
        native.setEnabled(enabled);
    } catch {
        /* ignore */
    }
}

export function releaseEq(): void {
    if (!native) return;
    try {
        native.release();
    } catch {
        /* ignore */
    }
}
