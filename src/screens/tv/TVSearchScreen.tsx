import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLibraryStore } from '../../store/libraryStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import type { GlobalSearchSnapshot } from '../../types';
import { TVAction, TVFeedback, TVHeading, TVPage, TVSongs, TVTiles, tv, tvStyles } from './TVUI';
import { albumTile, artistTile, playlistTile, playTVTrack } from './tvMedia';

function unique<T>(items: T[], key: (item: T) => string): T[] {
    return [...new Map(items.map(item => [key(item), item])).values()];
}

export function TVSearchScreen({ navigation }: TVScreenProps<'TVSearch'>) {
    const [query, setQuery] = useState('');
    const [requested, setRequested] = useState('');
    const [search, setSearch] = useState<GlobalSearchSnapshot | null>(null);
    const [focused, setFocused] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);
    const generation = useRef(0);
    const input = useRef<TextInput>(null);
    useEffect(() => () => { generation.current++; }, []);

    const submit = async () => {
        const term = query.trim();
        if (!term) { input.current?.focus(); return; }
        Keyboard.dismiss();
        const request = ++generation.current;
        setRequested(term);
        setSearch(null);
        setError(false);
        setLoading(true);
        try {
            const snapshot = await useLibraryStore.getState().searchGlobal(term, {
                onUpdate: partial => { if (request === generation.current) setSearch(partial); },
            });
            if (request === generation.current) setSearch(snapshot);
        } catch {
            if (request === generation.current) setError(true);
        } finally {
            if (request === generation.current) setLoading(false);
        }
    };

    const results = search?.results;
    const songs = results ? unique([...results.remoteSongs, ...results.recentSongs, ...results.localSongs], item => item.id) : [];
    const albums = results ? unique([...results.localAlbums, ...results.remoteAlbums], item => item.id) : [];
    const artists = results ? unique([...results.localArtists, ...results.remoteArtists], item => item.id) : [];
    const playlists = results ? unique([...results.localPlaylists, ...results.remotePlaylists.map(item => item.playlist)], item => item.id) : [];
    const found = songs.length + albums.length + artists.length + playlists.length;

    return <TVPage preferred="search">
        <TVHeading title="Buscar" detail="Encuentra canciones, álbumes, artistas y playlists." />
        <Text nativeID="tv-search-label" style={tvStyles.fieldLabel}>Nombre o título</Text>
        <View style={tvStyles.row}>
            <TextInput ref={input} accessibilityLabel="Nombre o título" style={[tvStyles.input, styles.input, focused && styles.focus]}
                value={query} onChangeText={setQuery} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
                placeholder="Escribe para buscar" placeholderTextColor={tv.muted} returnKeyType="search"
                autoCapitalize="none" onSubmitEditing={() => void submit()} />
            <TVAction label="Buscar" focusKey="search" icon="search-outline" filled onPress={() => void submit()} />
        </View>
        {loading && !found && <TVFeedback title={`Buscando «${requested}»…`} busy />}
        {error && <TVFeedback title="No se pudo completar la búsqueda" detail="Vuelve a intentarlo." />}
        {!loading && !error && requested && !found && <TVFeedback title={`Sin resultados para «${requested}»`}
            detail={search?.meta.isOffline ? 'Solo se consultaron los datos disponibles sin conexión.' : 'Prueba con otro nombre o título.'} />}
        <TVTiles title="Álbumes" namespace="search/album" rail items={albums.map(item => albumTile(item, navigation))} />
        <TVTiles title="Artistas" namespace="search/artist" rail items={artists.map(item => artistTile(item, navigation))} />
        <TVTiles title="Playlists" namespace="search/playlist" rail items={playlists.map(playlist => playlistTile(playlist, navigation))} />
        {songs.length > 0 && <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Canciones</Text>
            <TVSongs songs={songs} onPlay={song => void playTVTrack(song, songs, navigation)} />
        </View>}
    </TVPage>;
}

const styles = StyleSheet.create({
    input: { flex: 1, minWidth: 160 },
    focus: { borderColor: tv.accent },
});
