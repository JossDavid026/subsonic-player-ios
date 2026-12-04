import type { Song } from '../../types';

interface WorkspaceSelection {
    songs: Song[];
    baseId: string;
}

type SelectionAction =
    | { type: 'toggle'; song: Song }
    | { type: 'base' | 'remove'; id: string };

export function updateWorkspaceSelection(state: WorkspaceSelection, action: SelectionAction): WorkspaceSelection {
    const id = action.type === 'toggle' ? action.song.id : action.id;
    const alreadySelected = state.songs.some(song => song.id === id);
    if (action.type === 'base') return alreadySelected ? { ...state, baseId: id } : state;
    if (action.type === 'toggle') {
        if (state.baseId === id) return state;
        if (!alreadySelected) return { songs: [...state.songs, action.song], baseId: state.baseId || id };
    }
    if (!alreadySelected) return state;
    const songs = state.songs.filter(song => song.id !== id);
    return { songs, baseId: state.baseId === id ? songs[0]?.id ?? '' : state.baseId };
}
