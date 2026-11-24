import { useRef, useState } from 'react';
import { offlineStems, type StemStatus } from './stemsNative';
import { adjustStemMix, stemMix, type StemMix } from './stemMix';

export function useStemMix(uri: string | null, status: StemStatus | undefined, onError: (message: string) => void) {
    const [edited, setEdited] = useState<StemMix>();
    const latest = useRef<StemMix | undefined>(undefined);
    const initial = stemMix(status?.editedGains, status?.editedMuted);
    const read = () => latest.current ?? initial;

    const reset = () => {
        latest.current = undefined;
        setEdited(undefined);
    };

    const change = (index: number, delta?: -1 | 1) => {
        if (!uri || !status?.hasStems) return;
        const previous = read();
        const next = adjustStemMix(previous, index, delta);
        if (next === previous) return;
        latest.current = next;
        setEdited(next);
        void offlineStems?.setLiveMix?.(uri, [...next.gains], next.muted)
            .then(applied => {
                if (!applied) throw new Error('Los stems de esta canción ya no están disponibles.');
            })
            .catch(error => {
                if (latest.current !== next) return;
                reset();
                onError(error instanceof Error ? error.message : 'No se pudo ajustar la remezcla.');
            });
    };

    const compare = async (file: string) => {
        const current = read();
        return offlineStems?.requestStemComparison?.(file, [...current.gains], current.muted)
            ?? offlineStems?.requestMix(file, [...current.gains]);
    };

    const save = async (file: string) => {
        const current = read();
        return offlineStems?.saveLiveMix?.(file, [...current.gains], current.muted);
    };

    return { mix: edited ?? initial, edited: edited !== undefined, reset, change, compare, save };
}
