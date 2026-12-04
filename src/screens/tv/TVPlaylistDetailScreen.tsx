import React, { useCallback } from 'react';
import { subsonicApi } from '../../api/subsonic';
import { useLibraryStore } from '../../store/libraryStore';
import { useNetworkStore } from '../../store/networkStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVCollection } from './TVCollection';
import { playlistArt } from './tvMedia';
import { useTVResource } from './useTVResource';

export function TVPlaylistDetailScreen({ navigation, route }: TVScreenProps<'TVPlaylistDetail'>) {
    const { playlistId, playlistName } = route.params;
    const online = useNetworkStore(state => state.isConnected);
    const load = useCallback(() => {
        if (!online) return Promise.reject(new Error('Sin conexión'));
        return subsonicApi.getPlaylist(playlistId);
    }, [playlistId, online]);
    const playlist = useTVResource(load);
    const item = playlist.value?.playlist;
    const songs = playlist.value?.songs;
    const custom = useLibraryStore(state => state.customPlaylistImages[playlistId]);

    return <TVCollection navigation={navigation} title={item?.name || playlistName || 'Playlist'}
        detail={songs ? `${songs.length} canciones` : undefined} icon="musical-notes"
        uri={item ? playlistArt(item, custom) : undefined} loading={playlist.loading} failed={playlist.failed}
        retry={playlist.reload} songs={songs} />;
}
