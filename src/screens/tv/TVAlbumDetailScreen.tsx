import React, { useCallback } from 'react';
import { View } from 'react-native';
import { subsonicApi } from '../../api/subsonic';
import { useLibrarySelection } from '../../hooks/usePersonalLibrary';
import { useDownloadStore } from '../../store/downloadStore';
import { useNetworkStore } from '../../store/networkStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, tvStyles } from './TVUI';
import { TVCollection } from './TVCollection';
import { useTVResource } from './useTVResource';

export function TVAlbumDetailScreen({ navigation, route }: TVScreenProps<'TVAlbumDetail'>) {
    const { albumId, albumName } = route.params;
    const offline = useNetworkStore(state => state.isOffline);
    const load = useCallback(async () => {
        if (!offline) return subsonicApi.getAlbum(albumId);
        await useDownloadStore.getState().loadDownloads();
        const songs = Object.values(useDownloadStore.getState().downloadedSongs)
            .map(record => record.song).filter(song => song.albumId === albumId || song.parent === albumId);
        if (!songs.length) throw new Error('Álbum no descargado');
        return { album: { id: albumId, name: songs[0].album, artist: songs[0].artist,
            artistId: songs[0].artistId, coverArt: songs[0].coverArt }, songs };
    }, [albumId, offline]);
    const album = useTVResource(load);
    const saved = useLibrarySelection('albums', albumId);
    const item = album.value?.album;
    const artistId = item?.artistId;
    return <TVCollection navigation={navigation} title={item?.name || albumName || 'Álbum'}
        detail={item?.artist} cover={item?.coverArt} icon="disc" loading={album.loading} failed={album.failed}
        retry={album.reload} songs={album.value?.songs}
        extras={item && <View style={tvStyles.row}>
            {artistId && <TVAction label="Ver artista" icon="person-outline" focusKey="album/artist"
                onPress={() => navigation.push('TVArtistDetail', { artistId, artistName: item.artist })} />}
            {saved.available && <TVAction label={saved.label} icon="bookmark-outline" focusKey="album/save" onPress={() => {
                if (!saved.pending) void saved.run();
            }} />}
        </View>} />;
}
