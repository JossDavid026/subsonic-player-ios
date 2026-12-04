import { create } from 'zustand';
import type { Song } from '../types';
import type { EditTarget } from '../components/LocalMetadataEditModal';

/**
 * Isolated store for modal state.
 * This prevents the global musicStore from triggering O(N) re-renders
 * across song lists when modals are opened/closed.
 */
interface ModalStore {
    optionsModalSong: Song | null;
    playlistModalSongs: Song[] | null;
    /** Target for the local metadata edit modal */
    editMetadataTarget: EditTarget | null;
    setOptionsModalSong: (song: Song | null) => void;
    setPlaylistModalSongs: (songs: Song[] | null) => void;
    setEditMetadataTarget: (target: EditTarget | null) => void;
}

export const useModalStore = create<ModalStore>((set) => ({
    optionsModalSong: null,
    playlistModalSongs: null,
    editMetadataTarget: null,
    setOptionsModalSong: (song) => set({ optionsModalSong: song }),
    setPlaylistModalSongs: (songs) => set({ playlistModalSongs: songs }),
    setEditMetadataTarget: (target) => set({ editMetadataTarget: target }),
}));

export default useModalStore;
