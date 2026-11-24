import { useEffect, useState } from 'react';

export function useTVResource<T>(load: () => Promise<T>) {
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState<{ source: () => Promise<T>; value?: T; failed: boolean }>();
    useEffect(() => {
        let current = true;
        void load().then(value => {
            if (current) setResult({ source: load, value, failed: false });
        }).catch(() => {
            if (current) setResult({ source: load, failed: true });
        });
        return () => { current = false; };
    }, [load, revision]);
    return {
        value: result?.source === load ? result.value : undefined,
        failed: result?.source === load && result.failed,
        loading: result?.source !== load,
        reload: () => { setResult(undefined); setRevision(value => value + 1); },
    };
}
