import React, { useCallback } from 'react';
import { View } from 'react-native';
import { subsonicApi } from '../../api/subsonic';
import { useLibrarySelection } from '../../hooks/usePersonalLibrary';
import { useNetworkStore } from '../../store/networkStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, tvStyles } from './TVUI';
import { TVCollection } from './TVCollection';
import { useTVResource } from './useTVResource';

export function TVAlbumDetailScreen({ navigation, route }: TVScreenProps<'TVAlbumDetail'>) {
    const { albumId, albumName } = route.params;
    const online = useNetworkStore(state => state.isConnected);
    const load = useCallback(() => {
        if (!online) return Promise.reject(new Error('Sin conexión'));
        return subsonicApi.getAlbum(albumId);
    }, [albumId, online]);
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
