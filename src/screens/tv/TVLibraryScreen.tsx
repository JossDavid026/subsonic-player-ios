import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useLibraryStore } from '../../store/libraryStore';
import { useNetworkStore } from '../../store/networkStore';
import { usePersonalLibraryStore } from '../../store/personalLibraryStore';
import { useLibraryRefresh } from '../../hooks/usePersonalLibrary';
import type { TVLibrarySection, TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVFeedback, TVHeading, TVPage, TVSongs, TVTiles, tvStyles } from './TVUI';
import { albumTile, artistTile, playlistTile, playTVTrack } from './tvMedia';

const sections = [
    { id: 'playlists', label: 'Playlists' }, { id: 'albums', label: 'Álbumes' },
    { id: 'artists', label: 'Artistas' }, { id: 'saved', label: 'Guardados' },
] as const;
const pageSize = 48;

export function TVLibraryScreen({ navigation, route }: TVScreenProps<'TVLibrary'>) {
    const [section, setSection] = useState<TVLibrarySection>(route.params?.section ?? 'playlists');
    const [limit, setLimit] = useState(pageSize);
    const [refreshing, setRefreshing] = useState(false);
    const { albums, artists, playlists, customPlaylistImages, isLoadingAlbums, isLoadingArtists, isLoadingPlaylists, playlistLoadFailed } = useLibraryStore();
    const { selections, connectionKey, status } = usePersonalLibraryStore();
    const online = useNetworkStore(state => state.isConnected);

    useLibraryRefresh(section === 'saved');
    useEffect(() => {
        setSection(route.params?.section ?? 'playlists');
        setLimit(pageSize);
    }, [route.params?.section]);

    useEffect(() => {
        const library = useLibraryStore.getState();
        if (section === 'playlists' && online && !library.playlists.length && !library.isLoadingPlaylists) void library.fetchPlaylists();
    }, [section, connectionKey, online]);

    useEffect(() => {
        const library = useLibraryStore.getState();
        if (section === 'albums' && !library.albums.length && !library.isLoadingAlbums) void library.fetchAlbums();
        if (section === 'artists' && !library.artists.length && !library.isLoadingArtists) void library.fetchArtists();
    }, [section]);

    const refresh = async () => {
        if (refreshing) return;
        setRefreshing(true);
        try {
            const library = useLibraryStore.getState();
            if (section === 'saved') await usePersonalLibraryStore.getState().load();
            else await { playlists: library.fetchPlaylists, albums: library.fetchAlbums, artists: library.fetchArtists }[section]();
        } finally {
            setRefreshing(false);
        }
    };
    const items = section === 'playlists' ? playlists : section === 'albums' ? albums : artists;
    const loading = section === 'playlists' ? isLoadingPlaylists : section === 'albums' ? isLoadingAlbums : isLoadingArtists;
    const playlistError = section === 'playlists' && playlistLoadFailed;
    const savedSize = selections.albums.length + selections.artists.length + selections.songs.length;

    return <TVPage preferred={`tab/${section}`}>
        <TVHeading title="Biblioteca" detail="Explora tu servidor y vuelve a lo que guardaste." />
        <View style={tvStyles.row}>
            {sections.map(item => <TVAction key={item.id} focusKey={`tab/${item.id}`} selected={section === item.id}
                label={item.label} onPress={() => { setSection(item.id); setLimit(pageSize); }} />)}
            <TVAction label={refreshing ? 'Actualizando…' : playlistError ? 'Reintentar' : 'Actualizar'} icon="refresh-outline" focusKey="library/refresh" onPress={() => void refresh()} />
        </View>
        {section === 'playlists' && <TVTiles namespace="library/playlists"
            items={playlists.slice(0, limit).map(item => playlistTile(item, navigation, customPlaylistImages[item.id]))} />}
        {section === 'albums' && <TVTiles namespace="library/albums" items={albums.slice(0, limit).map(item => albumTile(item, navigation))} />}
        {section === 'artists' && <TVTiles namespace="library/artists" items={artists.slice(0, limit).map(item => artistTile(item, navigation))} />}
        {section === 'saved' ? <>
            <TVTiles title="Álbumes guardados" namespace="saved/albums" rail items={selections.albums.slice(0, limit).map(item => albumTile(item, navigation))} />
            <TVTiles title="Artistas que sigues" namespace="saved/artists" rail items={selections.artists.slice(0, limit).map(item => artistTile(item, navigation))} />
            {selections.songs.length > 0 && <View style={tvStyles.section}>
                <TVHeading title="Canciones guardadas" />
                <TVSongs songs={selections.songs.slice(0, limit)} onPlay={song => void playTVTrack(song, selections.songs, navigation)} />
            </View>}
            {!savedSize && <TVFeedback title={!connectionKey ? 'Vincula tu cuenta' : status === 'loading' ? 'Cargando guardados…'
                : status === 'error' || status === 'legacy' || status === 'unlinked' ? 'Guardados no disponibles' : 'Aún no has guardado música'}
                detail={!connectionKey ? 'Conecta tu cuenta desde Ajustes para ver tu biblioteca personal.'
                    : status === 'ready' ? 'Guarda una canción, un álbum o un artista para encontrarlo aquí.' : undefined}
                busy={status === 'loading'} />}
        </> : !items.length && <TVFeedback busy={loading}
            title={loading ? 'Cargando…' : playlistError ? 'No se pudieron cargar las playlists' : 'Esta sección está vacía'} />}
        {(section === 'saved' ? Math.max(selections.albums.length, selections.artists.length, selections.songs.length) : items.length) > limit &&
            <View style={tvStyles.section}>
                <TVAction label="Mostrar más" icon="chevron-down" focusKey="library/more" onPress={() => setLimit(value => value + pageSize)} />
            </View>}
    </TVPage>;
}
