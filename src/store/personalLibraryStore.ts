import { create } from 'zustand/react';
import { useAuthStore } from './authStore';
import { useConfigStore } from './configStore';
import { useModalStore } from './modalStore';
import {
  LibraryRequestError, LibraryUnavailable, requestPersonalLibrary,
  type LibraryConnection, type LibrarySelections, type SelectionKind,
} from '../api/personalLibrary';

export function getLibraryConnection(): LibraryConnection | null {
  const { token } = useAuthStore.getState();
  const { appMode, serverConfig } = useConfigStore.getState();
  if (!token || appMode !== 'cloud' || !serverConfig) return null;
  const server = serverConfig.url.trim().replace(/\/+$/, '');
  const username = serverConfig.username.trim();
  return { token, server, username, key: JSON.stringify([token, server, username]) };
}

const emptySelections: LibrarySelections = { songs: [], albums: [], artists: [] };
type Selection = LibrarySelections[SelectionKind][number];
type Status = 'idle' | 'loading' | 'ready' | 'legacy' | 'unlinked' | 'error';

interface PersonalLibraryState {
  selections: LibrarySelections;
  status: Status;
  connectionKey: string | null;
  pending: string[];
  load: () => Promise<void>;
  toggle: (kind: SelectionKind, id: string) => Promise<boolean>;
}

let loadInFlight: Promise<void> | null = null;
let generation = 0;
let revision = 0;

export const usePersonalLibraryStore = create<PersonalLibraryState>((set, get) => ({
  selections: emptySelections,
  status: 'idle',
  connectionKey: getLibraryConnection()?.key ?? null,
  pending: [],
  load: async () => {
    const connection = getLibraryConnection();
    if (!connection) return;
    if (loadInFlight) return loadInFlight;
    const session = generation;
    const initialRevision = revision;
    if (get().status === 'idle') set({ status: 'loading' });
    const request = (async () => {
      try {
        const selections = await requestPersonalLibrary<LibrarySelections>(connection);
        if (session === generation && initialRevision === revision && !get().pending.length) {
          set({ selections, status: 'ready' });
        }
      } catch (error) {
        if (session !== generation) return;
        if (error instanceof LibraryUnavailable) set({ status: 'legacy' });
        else if (error instanceof LibraryRequestError &&
          ['navidrome_credentials_missing', 'library_connection_changed'].includes(error.code)) {
          set({ selections: emptySelections, status: 'unlinked' });
        } else if (error instanceof LibraryRequestError && ['unauthorized', 'session_required'].includes(error.code)) {
          set({ selections: emptySelections, status: 'error' });
        } else if (get().status !== 'ready') set({ status: 'error' });
      }
    })();
    loadInFlight = request;
    await request;
    if (loadInFlight === request) loadInFlight = null;
  },
  toggle: async (kind, id) => {
    const connection = getLibraryConnection();
    const { selections, pending, status } = get();
    const key = `${kind}/${id}`;
    if (!connection || status !== 'ready' || pending.includes(key)) return false;
    const session = generation;
    const saved = selections[kind].some(item => item.id === id);
    set({ pending: [...pending, key] });
    try {
      const result = await requestPersonalLibrary<{ item: Selection }>(
        connection, `/${kind}/${encodeURIComponent(id)}`, saved ? 'DELETE' : 'PUT',
      );
      if (session !== generation) return false;
      revision++;
      set(state => {
        const others: Selection[] = state.selections[kind].filter(item => item.id !== id);
        return { selections: { ...state.selections, [kind]: result ? [result.item, ...others] : others } };
      });
      return true;
    } catch {
      return false;
    } finally {
      if (session === generation) set(state => ({ pending: state.pending.filter(item => item !== key) }));
    }
  },
}));

function reconcileConnection() {
  const key = getLibraryConnection()?.key ?? null;
  if (usePersonalLibraryStore.getState().connectionKey === key) return;
  generation++;
  loadInFlight = null;
  useModalStore.setState({ optionsModalSong: null, playlistModalSongs: null });
  usePersonalLibraryStore.setState({ connectionKey: key, selections: emptySelections, pending: [], status: 'idle' });
}

useConfigStore.subscribe(reconcileConnection);
useAuthStore.subscribe(reconcileConnection);
