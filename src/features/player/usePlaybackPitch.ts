import { useEffect, useRef, useState } from 'react';
import { MAX_PITCH, MIN_PITCH, playbackPitch, type PlaybackPitchStatus } from './playbackPitch';

export function usePlaybackPitch(songKey: string) {
    const [status, setStatus] = useState<PlaybackPitchStatus>();
    const mounted = useRef(false);
    const writing = useRef(false);
    const revision = useRef(0);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const pending = status?.pending;
    useEffect(() => {
        let cancelled = false;
        const read = async () => {
            const before = revision.current;
            try {
                if (writing.current) return;
                const next = await playbackPitch?.getPlaybackPitch(songKey);
                if (!cancelled && before === revision.current) setStatus(next);
            } catch {
                if (!cancelled && before === revision.current) {
                    setStatus({ available: false, semitones: 0, error: 'El control de tono no está disponible.' });
                }
            }
        };
        void read();
        const interval = pending ? setInterval(read, 350) : undefined;
        return () => {
            cancelled = true;
            if (interval !== undefined) clearInterval(interval);
        };
    }, [songKey, pending]);

    const setPitch = async (semitones: number) => {
        if (!playbackPitch || !status?.available || writing.current || semitones < MIN_PITCH || semitones > MAX_PITCH) return;
        revision.current++;
        writing.current = true;
        try {
            const next = await playbackPitch.setPlaybackPitch(songKey, semitones);
            if (mounted.current) setStatus(next);
        } catch {
            if (mounted.current) setStatus({ ...status, error: 'No se pudo guardar el tono.' });
        } finally {
            writing.current = false;
        }
    };

    return { status, setPitch };
}
