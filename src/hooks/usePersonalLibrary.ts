import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useDialogStore } from '../store/dialogStore';
import { useNetworkStore } from '../store/networkStore';
import { usePersonalLibraryStore } from '../store/personalLibraryStore';
import type { SelectionKind } from '../api/personalLibrary';

export function useLibraryRefresh(active: boolean) {
  const connectionKey = usePersonalLibraryStore(state => state.connectionKey);
  const load = usePersonalLibraryStore(state => state.load);
  const offline = useNetworkStore(state => state.isOffline);
  useEffect(() => {
    if (!active || !connectionKey || offline) return;
    void load();
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') void load();
    });
    const timer = setInterval(() => {
      if (AppState.currentState !== 'background') void load();
    }, 20_000);
    return () => {
      foreground.remove();
      clearInterval(timer);
    };
  }, [active, connectionKey, load, offline]);
}

export function useLibrarySelection(kind: SelectionKind, id?: string | null) {
  const availableItem = Boolean(id && !id.startsWith('local-'));
  useLibraryRefresh(availableItem);
  const offline = useNetworkStore(state => state.isOffline);
  const ready = usePersonalLibraryStore(state => state.status === 'ready');
  const saved = usePersonalLibraryStore(state => state.selections[kind].some(item => item.id === id));
  const pending = usePersonalLibraryStore(state => state.pending.includes(`${kind}/${id}`));
  const toggle = usePersonalLibraryStore(state => state.toggle);
  const showMessage = useDialogStore(state => state.showMessage);
  return {
    available: availableItem && ready && !offline,
    saved,
    pending,
    label: kind === 'artists' ? (saved ? 'Dejar de seguir' : 'Seguir')
      : (saved ? 'Quitar de mi biblioteca' : 'Guardar en mi biblioteca'),
    run: async () => {
      if (id && !await toggle(kind, id)) {
        showMessage('No se pudo actualizar tu biblioteca', 'Vuelve a intentarlo.');
      }
    },
  };
}
