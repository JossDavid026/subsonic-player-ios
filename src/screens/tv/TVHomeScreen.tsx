import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { AlbumArt } from '../../components/AlbumArt';
import { useLibraryStore } from '../../store/libraryStore';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVFeedback, TVPage, TVTiles, tv, tvStyles } from './TVUI';
import { albumTile, artistTile, playlistTile } from './tvMedia';
import { RecapEntry } from '../../features/recap/RecapEntry';

export function TVHomeScreen({ navigation }: TVScreenProps<'TVHome'>) {
    const albums = useLibraryStore(state => state.albums);
    const artists = useLibraryStore(state => state.artists);
    const playlists = useLibraryStore(state => state.playlists);
    const custom = useLibraryStore(state => state.customPlaylistImages);
    const currentSong = usePlayerStore(state => state.player.currentSong);
    const savedSession = usePlayerStore(state => state.lastPlaybackSession);
    const offline = useNetworkStore(state => !state.isConnected);
    const [loading, setLoading] = useState(true);
    const { width } = useWindowDimensions();
    const featured = albums[0];
    const inPlayback = currentSong ?? savedSession?.currentSong;
    const artwork = inPlayback?.coverArt ?? featured?.coverArt;
    const hasFeature = Boolean(inPlayback || featured);
    const coverSize = width < 900 ? 149 : 189;

    const refresh = async () => {
        const library = useLibraryStore.getState();
        setLoading(true);
        try {
            await Promise.all([library.fetchAlbums(), library.fetchArtists(), library.fetchPlaylists()]);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { void refresh(); }, [offline]);

    return <TVPage preferred="featured">
        <RecapEntry onOpen={() => navigation.navigate('ListeningRecap2026')} />
        <LinearGradient colors={['#33252E', '#29242D', '#211B23']} start={{ x: 1, y: 0 }} end={{ x: 0, y: 1 }}
            style={styles.hero}>
            <View style={styles.heroCopy}>
                <Text style={styles.kicker}>{inPlayback ? 'Sigue escuchando' : featured ? 'Álbum destacado' : 'Disaylix'}</Text>
                <Text accessibilityRole="header" numberOfLines={2} style={styles.heroTitle}>
                    {inPlayback?.title ?? featured?.name ?? 'Tu música en la tele'}
                </Text>
                {(inPlayback || featured) && <Text style={styles.heroMeta} numberOfLines={1}>{inPlayback?.artist ?? featured?.artist}</Text>}
                <View style={tvStyles.row}>
                    <TVAction focusKey="featured" label={inPlayback ? 'Abrir reproductor' : featured ? 'Ver álbum' : 'Buscar música'}
                        filled icon={inPlayback ? 'play' : featured ? 'disc-outline' : 'search-outline'}
                        onPress={() => {
                            if (inPlayback) navigation.navigate('TVPlayer');
                            else if (featured) albumTile(featured, navigation).onPress();
                            else navigation.navigate('TVSearch');
                        }} />
                    {inPlayback && <TVAction label="Opciones" icon="ellipsis-vertical" focusKey="hero/options"
                        onPress={() => navigation.push('TVTrackOptions', { song: inPlayback })} />}
                    <TVAction label="Ver playlists" icon="albums-outline" focusKey="hero/playlists"
                        onPress={() => navigation.navigate('TVLibrary', { section: 'playlists' })} />
                </View>
            </View>
            {hasFeature && <View style={[styles.record, { width: coverSize + 52, height: coverSize + 25 }]} pointerEvents="none">
                <View style={[styles.vinyl, { width: coverSize + 17, height: coverSize + 17, borderRadius: coverSize }]} />
                <View style={[styles.coverSleeve, { width: coverSize + 4, height: coverSize + 4 }]}>
                    <AlbumArt coverArtId={artwork} size={coverSize} borderRadius={9} iconSize={58} />
                </View>
            </View>}
        </LinearGradient>
        {offline && <Text style={styles.offline}>Sin conexión</Text>}
        {!hasFeature && !playlists.length && !artists.length && (
            <TVFeedback busy={loading} title={loading ? 'Cargando tu biblioteca…' : 'Todavía no hay música para mostrar'}
                detail={loading ? undefined : offline ? 'Conecta la televisión para cargar tu música.' : 'Agrega música a tu servidor o vuelve a cargar la biblioteca.'} />
        )}
        <TVTiles title="Álbumes recientes" namespace="home/albums" rail items={albums.slice(0, 12).map(item => albumTile(item, navigation))} />
        <TVTiles title="Tus playlists" namespace="home/playlists" rail items={playlists.slice(0, 12).map(item => playlistTile(item, navigation, custom[item.id]))} />
        <TVTiles title="Artistas" namespace="home/artists" rail items={artists.slice(0, 12).map(item => artistTile(item, navigation))} />
        <View style={[tvStyles.row, styles.footer]}>
            <TVAction label="Mi resumen" icon="stats-chart-outline" focusKey="home/recap" onPress={() => navigation.navigate('TVRecap')} />
            <TVAction label="Actualizar biblioteca" icon="refresh-outline" focusKey="home/refresh" onPress={() => { if (!loading) void refresh(); }} />
        </View>
    </TVPage>;
}

const styles = StyleSheet.create({
    hero: { flexDirection: 'row', minHeight: 223, borderRadius: 17, borderWidth: 1, borderColor: '#5B4651',
        padding: 21, gap: 13, alignItems: 'center', overflow: 'hidden' },
    heroCopy: { flex: 1, gap: 13, justifyContent: 'center' },
    kicker: { color: tv.accent, fontSize: 15, fontWeight: '800' },
    heroTitle: { color: tv.text, fontSize: 42, lineHeight: 47, fontFamily: tv.display },
    heroMeta: { color: tv.muted, fontSize: 18, marginTop: -7 },
    record: { justifyContent: 'center' },
    vinyl: { position: 'absolute', right: 0, backgroundColor: '#19171D', borderColor: '#3D363D', borderWidth: 8 },
    coverSleeve: { backgroundColor: '#66525B', borderRadius: 11, padding: 2 },
    offline: { color: tv.accent, marginTop: 13, fontSize: 15 },
    footer: { marginTop: 18 },
});
