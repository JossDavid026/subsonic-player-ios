import { useEffect, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';

export function useTVNativeState<T>(read: () => Promise<T>, interval = 1200) {
    const focused = useIsFocused();
    const operation = useRef(false);
    const revision = useRef(0);
    const [value, setValue] = useState<T>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!focused) return;
        let open = true;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            if (!operation.current) {
                const startingRevision = revision.current;
                try {
                    const response = await read();
                    if (open && revision.current === startingRevision) setValue(response);
                } catch {
                    if (open && revision.current === startingRevision) setError('No se pudo consultar esta función.');
                }
            }
            if (open) timer = setTimeout(poll, interval);
        };
        void poll();
        return () => { open = false; clearTimeout(timer); };
    }, [focused, interval, read]);

    const run = async (change: () => Promise<unknown>) => {
        if (operation.current) return;
        operation.current = true;
        revision.current++;
        setBusy(true);
        setError('');
        try {
            await change();
            setValue(await read());
        } catch {
            setError('No se pudo completar la operación. Inténtalo de nuevo.');
        } finally {
            operation.current = false;
            setBusy(false);
        }
    };
    return { value, busy, error, run };
}
