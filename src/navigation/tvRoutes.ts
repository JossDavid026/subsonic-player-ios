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
    TVDownloads: undefined;
    TVPlayer: undefined;
    TVQueue: undefined;
    TVSound: undefined;
    TVStems: { song: Song };
    TVPlaylistStems: { playlistId: string; playlistName: string };
    TVTrackOptions: { song: Song; queueIndex?: number };
    TVAlbumDetail: { albumId: string; albumName?: string };
    TVArtistDetail: { artistId: string; artistName?: string };
    TVPlaylistDetail: { playlistId: string; playlistName?: string };
    TVSettings: undefined;
    TVRecap: undefined;
    TVDeemix: undefined;
    TVJam: { code?: string } | undefined;
};

export type TVScreenProps<Name extends keyof TVRoutes> = NativeStackScreenProps<TVRoutes, Name>;
export type TVNavigation = Pick<TVScreenProps<'TVHome'>['navigation'], 'push' | 'navigate' | 'popTo' | 'goBack' | 'isFocused'>;
