/**
 * AutoEQ optimization engine: iterative peak-flattening parametric EQ solver.
 * Ported from Monochrome's js/autoeq-engine.js (MIT, monochrome-music/monochrome),
 * itself ported from the "Seap Engine" AutoEqEngine.ts. Pure math, no I/O.
 *
 * Given a headphone's measured frequency response and a target curve, produces
 * a small set of parametric (peaking) EQ bands that correct the measurement
 * towards the target.
 */
import type { FreqGainPoint } from './autoEqData';

const MAX_BOOST = 30.0;
const MAX_CUT = 30.0;
const MIN_Q = 0.6;
const DEFAULT_SR = 48000;

export interface EqBandResult {
    id: number;
    type: 'peaking';
    freq: number;
    gain: number;
    q: number;
    enabled: boolean;
}

/** Magnitude response (dB) of a peaking biquad filter at frequency f. */
export function calculateBiquadResponse(f: number, band: EqBandResult, sr: number = DEFAULT_SR): number {
    if (!band.enabled) return 0;
    const w = (2 * Math.PI * band.freq) / sr;
    const p = (2 * Math.PI * f) / sr;
    const effectiveQ = band.q;
    const s = Math.sin(w) / (2 * effectiveQ);
    const A = Math.pow(10, band.gain / 40);
    const c = Math.cos(w);

    const b0 = 1 + s * A;
    const b1 = -2 * c;
    const b2 = 1 - s * A;
    const a0 = 1 + s / A;
    const a1 = -2 * c;
    const a2 = 1 - s / A;

    const _a0 = 1 / a0;
    const b0n = b0 * _a0;
    const b1n = b1 * _a0;
    const b2n = b2 * _a0;
    const a1n = a1 * _a0;
    const a2n = a2 * _a0;
    const cp = Math.cos(p);
    const c2p = Math.cos(2 * p);
    const n = b0n * b0n + b1n * b1n + b2n * b2n + 2 * (b0n * b1n + b1n * b2n) * cp + 2 * b0n * b2n * c2p;
    const d = 1 + a1n * a1n + a2n * a2n + 2 * (a1n + a1n * a2n) * cp + 2 * a2n * c2p;
    return 10 * Math.log10(n / d);
}

/** Linear interpolation on frequency response data (flat outside range). */
export function interpolate(freq: number, data: FreqGainPoint[]): number {
    if (data.length === 0) return 0;
    if (freq <= data[0].freq) return data[0].gain;
    if (freq >= data[data.length - 1].freq) return data[data.length - 1].gain;
    for (let i = 0; i < data.length - 1; i++) {
        if (freq >= data[i].freq && freq <= data[i + 1].freq) {
            return (
                data[i].gain +
                ((freq - data[i].freq) / (data[i + 1].freq - data[i].freq)) * (data[i + 1].gain - data[i].gain)
            );
        }
    }
    return 0;
}

/** Alignment offset between a measurement and a target curve, using the 250-2500Hz midrange average. */
export function getNormalizationOffset(measurement: FreqGainPoint[], target?: FreqGainPoint[]): number {
    if (!target) {
        let sum = 0;
        let count = 0;
        for (const p of measurement) {
            if (p.freq >= 250 && p.freq <= 2500) {
                sum += p.gain;
                count++;
            }
        }
        return count > 0 ? sum / count : interpolate(1000, measurement);
    }
    let sumTarget = 0;
    let sumMeasurement = 0;
    let count = 0;
    for (const p of measurement) {
        if (p.freq >= 250 && p.freq <= 2500) {
            sumTarget += interpolate(p.freq, target);
            sumMeasurement += p.gain;
            count++;
        }
    }
    if (count > 0) return sumTarget / count - sumMeasurement / count;
    return interpolate(1000, target) - interpolate(1000, measurement);
}

/**
 * Iterative peak-flattening: on each pass, finds the largest weighted error
 * between measurement and target, places a corrective peaking filter there,
 * updates the residual error, and repeats up to bandCount times.
 */
export function runAutoEqAlgorithm(
    measurement: FreqGainPoint[],
    target: FreqGainPoint[],
    bandCount: number,
    maxFreq = 16000,
    minFreq = 20,
    maxQ = 5.0,
    sampleRate = DEFAULT_SR
): EqBandResult[] {
    if (minFreq > maxFreq) return [];
    const off = getNormalizationOffset(measurement, target);
    let err = measurement.map((p) => ({ freq: p.freq, gain: p.gain + off - interpolate(p.freq, target) }));

    const hasInRangePoints = err.some((p) => p.freq >= minFreq && p.freq <= maxFreq);
    if (!hasInRangePoints) return [];

    const out: EqBandResult[] = [];

    for (let i = 0; i < bandCount; i++) {
        let maxDev = 0;
        let maxWeightedDev = 0;
        let peakFreq = 1000;
        let peakIdx = 0;

        for (let j = 0; j < err.length; j++) {
            const p = err[j];
            if (p.freq < minFreq || p.freq > maxFreq) continue;

            let v = p.gain;
            if (j > 0 && j < err.length - 1) {
                v = (err[j - 1].gain + v + err[j + 1].gain) / 3;
            }

            let w = 1.0;
            if (p.freq < 300) w = 1.5;
            else if (p.freq < 4000) w = 1.0;
            else if (p.freq < 8000) w = 0.5;
            else w = 0.25;

            if (Math.abs(v * w) > Math.abs(maxWeightedDev)) {
                maxWeightedDev = Math.abs(v * w);
                maxDev = v;
                peakFreq = p.freq;
                peakIdx = j;
            }
        }

        let gain = -maxDev;

        let safeBoost = MAX_BOOST;
        if (peakFreq > 3000) safeBoost = 6.0;
        if (peakFreq > 6000) safeBoost = 3.0;
        if (gain > safeBoost) gain = safeBoost;
        if (gain < -MAX_CUT) gain = -MAX_CUT;
        if (Math.abs(gain) < 0.2) break;

        let upperFreq = peakFreq;
        let lowerFreq = peakFreq;
        let foundLower = false;
        let foundUpper = false;
        const thresholdError = maxDev / 2;
        for (let k = peakIdx; k >= 0; k--) {
            if (Math.abs(err[k].gain) < Math.abs(thresholdError)) {
                lowerFreq = err[k].freq;
                foundLower = true;
                break;
            }
        }
        for (let k = peakIdx; k < err.length; k++) {
            if (Math.abs(err[k].gain) < Math.abs(thresholdError)) {
                upperFreq = err[k].freq;
                foundUpper = true;
                break;
            }
        }

        if (!foundLower && foundUpper) {
            lowerFreq = (peakFreq * peakFreq) / upperFreq;
        } else if (!foundUpper && foundLower) {
            upperFreq = (peakFreq * peakFreq) / lowerFreq;
        } else if (!foundLower && !foundUpper) {
            lowerFreq = peakFreq / Math.SQRT2;
            upperFreq = peakFreq * Math.SQRT2;
        }

        let bandwidth = Math.log2(upperFreq / Math.max(1, lowerFreq));
        if (bandwidth < 0.1) bandwidth = 0.1;
        let q = Math.sqrt(Math.pow(2, bandwidth)) / (Math.pow(2, bandwidth) - 1);
        q = Math.max(MIN_Q, Math.min(maxQ, q));
        if (peakFreq > 5000 && q > 3.0) q = 3.0;
        if (gain > 0 && q > 2.0) q = 2.0;

        const newBand: EqBandResult = { id: i, type: 'peaking', freq: peakFreq, gain, q, enabled: true };

        let cumulativeGain = gain;
        for (const existing of out) {
            cumulativeGain += calculateBiquadResponse(peakFreq, existing, sampleRate);
        }
        const cumulativeLimit = MAX_BOOST;
        if (cumulativeGain > cumulativeLimit) {
            newBand.gain = gain - (cumulativeGain - cumulativeLimit);
            if (newBand.gain < 0.2) continue;
        }

        out.push(newBand);

        err = err.map((p) => ({ ...p, gain: p.gain + calculateBiquadResponse(p.freq, newBand, sampleRate) }));
    }

    return out.sort((a, b) => a.freq - b.freq).map((b, i) => ({ ...b, id: i }));
}
