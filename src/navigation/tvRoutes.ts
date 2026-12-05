import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { Song } from '../types';

export type TVLibrarySection = 'playlists' | 'albums' | 'artists' | 'saved';

export type TVRoutes = {
    TVBoot: undefined;
    TVAccounts: undefined;
    TVConnect: { edit?: boolean } | undefined;
    TVHome: undefined;
    TVLibrary: { section?: TVLibrarySection } | undefined;
    TVSearch: undefined;
    TVRadio: undefined;
    TVPlayer: undefined;
    TVQueue: undefined;
    TVSound: undefined;
    TVTrackOptions: { song: Song; queueIndex?: number };
    TVAlbumDetail: { albumId: string; albumName?: string };
    TVArtistDetail: { artistId: string; artistName?: string };
    TVPlaylistDetail: { playlistId: string; playlistName?: string };
    TVSettings: undefined;
    TVAbout: undefined;
    TVRecap: undefined;
    ListeningRecap2026: undefined;
    TVJam: { code?: string } | undefined;
};

export type TVScreenProps<Name extends keyof TVRoutes> = NativeStackScreenProps<TVRoutes, Name>;
export type TVNavigation = Pick<TVScreenProps<'TVHome'>['navigation'], 'push' | 'navigate' | 'popTo' | 'goBack' | 'isFocused'>;
