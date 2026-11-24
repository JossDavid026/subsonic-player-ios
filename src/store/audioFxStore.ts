import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setEqBands, setGraphicEqGains, type EqBand } from '../services/equalizerNative';
import {
    setBassBoost as setBassBoostNative,
    setVirtualizer as setVirtualizerNative,
} from '../services/audioEffectsNative';
import { EQ_FREQUENCIES, EQ_PRESETS } from '../services/eqPresets';
import type { EqBandResult } from '../services/autoEqEngine';
import type { Song } from '../types';

export type EqMode = 'off' | 'manual' | 'autoeq';
export type NormalizationMode = 'track' | 'album';

// The player store registers here so it can re-apply the effective output
// volume whenever the normalization factor changes. Using a callback (instead
// of importing the player store) keeps the dependency one-directional: the
// player store depends on this store, never the reverse (Dependency Inversion).
let onNormalizationChange: (() => void) | null = null;
export function registerNormalizationListener(fn: (() => void) | null): void {
    onNormalizationChange = fn;
}

// Q ~1.41 = one octave wide, a reasonable default for a fixed ISO-frequency band.
const MANUAL_BAND_Q = 1.41;

// Volume normalization is applied as an *attenuation* of the player output
// volume (TrackPlayer can go below 1.0 but never above it without clipping).
// This matches real-world libraries whose masters are hot and whose ReplayGain
// values are therefore mostly negative (they need to be turned DOWN). A track
// quieter than the reference (positive gain) can't be boosted past full scale,
// so its factor is clamped to 1.0. The preamp shifts the reference: raising it
// reduces how much everything is attenuated (louder overall, but less headroom
// and less normalization for tracks that clamp at 1.0). Default 0 = pure
// ReplayGain to the reference level.
const DEFAULT_NORMALIZATION_PREAMP_DB = 0;
// Floor to avoid collapsing very hot tracks to near-silence.
const MIN_NORMALIZATION_FACTOR = 0.05;

// Bump when persisted defaults change so existing installs migrate.
const AUDIO_FX_PERSIST_VERSION = 1;

interface AudioFxState {
    // ── Equalizer ──
    eqMode: EqMode;
    presetId: string;
    manualGains: number[]; // 16 values, one per EQ_FREQUENCIES
    autoEqHeadphoneName: string | null;
    autoEqBands: EqBandResult[];

    // ── Standalone effects ──
    bassBoost: number; // 0..1 (0 = off)
    virtualizer: number; // 0..1 (0 = off)

    // ── Volume normalization (ReplayGain via output-volume attenuation) ──
    normalizationEnabled: boolean;
    normalizationMode: NormalizationMode;
    normalizationPreampDb: number;
    /** Output volume multiplier (0..1) for the current track; 1 = no change. */
    normalizationFactor: number;
    /** Last active song, kept (non-persisted) so setting changes re-normalize it. */
    lastSong: Song | null;

    setPreset: (presetId: string) => void;
    setManualGain: (index: number, gainDb: number) => void;
    setAutoEq: (headphoneName: string, bands: EqBandResult[]) => void;
    setEqMode: (mode: EqMode) => void;
    applyToGraph: () => void;

    setBassBoost: (strength: number) => void;
    setVirtualizer: (strength: number) => void;
    applyEffectsToGraph: () => void;

    setNormalizationEnabled: (enabled: boolean) => void;
    setNormalizationMode: (mode: NormalizationMode) => void;
    setNormalizationPreamp: (db: number) => void;
    /** Recomputes the make-up gain for the given (now playing) song. */
    applyNormalization: (song: Song | null) => void;
}

function bandsFromState(state: Pick<AudioFxState, 'eqMode' | 'manualGains' | 'autoEqBands'>): EqBand[] {
    if (state.eqMode === 'manual') {
        return EQ_FREQUENCIES.map((freq, i) => ({ freq, gain: state.manualGains[i] ?? 0, q: MANUAL_BAND_Q }));
    }
    if (state.eqMode === 'autoeq') {
        return state.autoEqBands.map((b) => ({ freq: b.freq, gain: b.gain, q: b.q }));
    }
    return [];
}

/**
 * Computes the output volume multiplier (0..1) for a song from its ReplayGain
 * tags. Returns 1 (no change) when normalization is off or the server provided
 * no usable data. Positive gains (track quieter than reference) clamp to 1
 * because the player volume cannot exceed full scale.
 */
function normalizationFactorFor(
    state: Pick<AudioFxState, 'normalizationEnabled' | 'normalizationMode' | 'normalizationPreampDb'>,
    song: Song | null
): number {
    if (!state.normalizationEnabled) return 1;
    const rg = song?.replayGain;
    const base = state.normalizationMode === 'album' ? rg?.albumGain ?? rg?.trackGain : rg?.trackGain ?? rg?.albumGain;
    if (base == null || !Number.isFinite(base)) return 1;
    const gainDb = state.normalizationPreampDb + base;
    const factor = Math.pow(10, gainDb / 20);
    return Math.max(MIN_NORMALIZATION_FACTOR, Math.min(1, factor));
}

export const useAudioFxStore = create<AudioFxState>()(
    persist(
        (set, get) => ({
            eqMode: 'off',
            presetId: 'flat',
            manualGains: EQ_PRESETS[0].gains.slice(),
            autoEqHeadphoneName: null,
            autoEqBands: [],

            bassBoost: 0,
            virtualizer: 0,

            normalizationEnabled: false,
            normalizationMode: 'track',
            normalizationPreampDb: DEFAULT_NORMALIZATION_PREAMP_DB,
            normalizationFactor: 1,
            lastSong: null,

            setPreset: (presetId) => {
                const preset = EQ_PRESETS.find((p) => p.id === presetId) ?? EQ_PRESETS[0];
                set({ presetId, manualGains: preset.gains.slice(), eqMode: 'manual' });
                get().applyToGraph();
            },

            setManualGain: (index, gainDb) => {
                if (!Number.isInteger(index) || index < 0 || index >= EQ_FREQUENCIES.length || !Number.isFinite(gainDb)) return;
                const gains = get().manualGains.slice();
                gains[index] = Math.round(Math.max(-12, Math.min(12, gainDb)) * 2) / 2;
                set({ manualGains: gains, eqMode: 'manual', presetId: 'custom' });
                get().applyToGraph();
            },

            setAutoEq: (headphoneName, bands) => {
                set({ eqMode: 'autoeq', autoEqHeadphoneName: headphoneName, autoEqBands: bands });
                get().applyToGraph();
            },

            setEqMode: (mode) => {
                set({ eqMode: mode });
                get().applyToGraph();
            },

            applyToGraph: () => {
                const state = get();
                if (state.eqMode === 'manual') setGraphicEqGains(state.manualGains);
                else setEqBands(bandsFromState(state));
            },

            setBassBoost: (strength) => {
                set({ bassBoost: strength });
                setBassBoostNative(strength);
            },

            setVirtualizer: (strength) => {
                set({ virtualizer: strength });
                setVirtualizerNative(strength);
            },

            applyEffectsToGraph: () => {
                const s = get();
                setBassBoostNative(s.bassBoost);
                setVirtualizerNative(s.virtualizer);
            },

            setNormalizationEnabled: (enabled) => {
                set({ normalizationEnabled: enabled });
                get().applyNormalization(get().lastSong);
            },

            setNormalizationMode: (mode) => {
                set({ normalizationMode: mode });
                get().applyNormalization(get().lastSong);
            },

            setNormalizationPreamp: (db) => {
                set({ normalizationPreampDb: db });
                get().applyNormalization(get().lastSong);
            },

            applyNormalization: (song) => {
                const factor = normalizationFactorFor(get(), song);
                set({ lastSong: song, normalizationFactor: factor });
                // Ask the player store to re-apply the effective output volume.
                onNormalizationChange?.();
            },
        }),
        {
            name: 'subsonic-audio-fx',
            version: AUDIO_FX_PERSIST_VERSION,
            storage: createJSONStorage(() => AsyncStorage),
            // v0 usaba el preamp para un enfoque boost-only ya descartado; se
            // reinicia al nuevo valor por defecto (atenuación). El resto se conserva.
            migrate: (persisted: any, version: number) => {
                if (persisted && version < 1) {
                    persisted.normalizationPreampDb = DEFAULT_NORMALIZATION_PREAMP_DB;
                }
                return persisted;
            },
            // No persistir la canción en curso ni las funciones: solo los ajustes.
            partialize: (state) => ({
                eqMode: state.eqMode,
                presetId: state.presetId,
                manualGains: state.manualGains,
                autoEqHeadphoneName: state.autoEqHeadphoneName,
                autoEqBands: state.autoEqBands,
                bassBoost: state.bassBoost,
                virtualizer: state.virtualizer,
                normalizationEnabled: state.normalizationEnabled,
                normalizationMode: state.normalizationMode,
                normalizationPreampDb: state.normalizationPreampDb,
            }),
            // Los efectos nativos se recrean cuando arranca la sesión de audio, así
            // que hay que re-aplicar el estado persistido al terminar de hidratar.
            // La normalización se aplicará en el próximo cambio de pista.
            onRehydrateStorage: () => (state) => {
                state?.applyToGraph();
                state?.applyEffectsToGraph();
            },
        }
    )
);
