export interface StemMix {
    gains: readonly number[];
    muted: number;
}

export const stemChannels = [
    { title: 'Voz', index: 3 },
    { title: 'Batería', index: 0 },
    { title: 'Bajo', index: 1 },
    { title: 'Otros', index: 2 },
];

const minGain = -6;
const maxGain = 6;

export function stemMix(gains?: readonly number[], muted = 0): StemMix {
    return { gains: Array.from({ length: 4 }, (_, index) => gains?.[index] ?? 0), muted };
}

export function stemMuted(mix: StemMix, index: number) {
    return (mix.muted & (1 << index)) !== 0;
}

export function stemMixChanged(mix: StemMix) {
    return mix.muted !== 0 || mix.gains.some(gain => gain !== 0);
}

export function adjustStemMix(mix: StemMix, index: number, delta?: -1 | 1): StemMix {
    if (delta === undefined) return { ...mix, muted: mix.muted ^ (1 << index) };
    if (stemMuted(mix, index)) return mix;
    const gain = Math.max(minGain, Math.min(maxGain, mix.gains[index] + delta));
    if (gain === mix.gains[index]) return mix;
    return { ...mix, gains: mix.gains.map((previous, channel) => channel === index ? gain : previous) };
}
