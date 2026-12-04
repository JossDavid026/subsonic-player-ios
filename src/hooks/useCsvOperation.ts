import { useEffect, useRef, useState } from 'react';

export function useCsvOperation() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      await operation(controller.signal);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function cancel() {
    const controller = active.current;
    active.current = null;
    controller?.abort();
    setBusy(false);
  }

  return { busy, run, cancel };
}

export async function readCsvFile(source: string | File, signal: AbortSignal): Promise<string> {
  if (typeof source === 'string') return (await fetch(source, { signal })).text();

  const reader = new FileReader();
  const abort = () => reader.abort();
  signal.addEventListener('abort', abort);
  try {
    return await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(new Error('Lectura del CSV cancelada'));
      reader.readAsText(source);
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
