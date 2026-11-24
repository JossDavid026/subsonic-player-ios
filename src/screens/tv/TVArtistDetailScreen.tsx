import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { subsonicApi } from '../../api/subsonic';
import { useLibrarySelection } from '../../hooks/usePersonalLibrary';
import type { Song } from '../../types';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVTiles, tvStyles } from './TVUI';
import { TVCollection } from './TVCollection';
import { useTVResource } from './useTVResource';
import { albumTile, playTVTrack, shuffleTVTracks } from './tvMedia';

export function TVArtistDetailScreen({ navigation, route }: TVScreenProps<'TVArtistDetail'>) {
    const { artistId, artistName } = route.params;
    const load = useCallback(() => subsonicApi.getArtist(artistId), [artistId]);
    const artist = useTVResource(load);
    const followed = useLibrarySelection('artists', artistId);
    const result = artist.value;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const playArtist = async (shuffle: boolean) => {
        if (busy || !result?.albums.length) return;
        setBusy(true);
        setError('');
        try {
            const songs: Song[] = [];
            const parallel = 4;
            for (let offset = 0; offset < result.albums.length; offset += parallel) {
                const batch = result.albums.slice(offset, offset + parallel);
                const entries = await Promise.all(batch.map(album => subsonicApi.getAlbum(album.id).catch(() => null)));
                if (!navigation.isFocused()) return;
                for (const entry of entries) if (entry) songs.push(...entry.songs);
            }
            if (!songs.length) throw new Error('No se encontraron canciones');
            const queue = shuffle ? shuffleTVTracks(songs) : songs;
            await playTVTrack(queue[0], queue, navigation);
        } catch {
            setError('No se pudo cargar la música del artista.');
        } finally {
            setBusy(false);
        }
    };
    return <TVCollection navigation={navigation} title={result?.artist.name || artistName || 'Artista'}
        detail={result ? `${result.albums.length} álbumes` : undefined} cover={result?.artist.coverArt} icon="person"
        loading={artist.loading} failed={artist.failed} retry={artist.reload}
        extras={result && <View style={tvStyles.row}>
            {result.albums.length > 0 && <>
                <TVAction label={busy ? 'Preparando música…' : 'Reproducir artista'} icon="play" filled focusKey="artist/play"
                    onPress={() => void playArtist(false)} />
                <TVAction label="Aleatorio" icon="shuffle" focusKey="artist/shuffle" onPress={() => void playArtist(true)} />
            </>}
            {followed.available && <TVAction label={followed.label} icon="bookmark-outline" focusKey="artist/follow" onPress={() => {
                if (!followed.pending) void followed.run();
            }} />}
        </View>}>
        {!!error && <Text style={tvStyles.error}>{error}</Text>}
        <TVTiles title="Álbumes" namespace="artist/albums" items={result?.albums.map(item => albumTile(item, navigation)) ?? []} />
    </TVCollection>;
}
