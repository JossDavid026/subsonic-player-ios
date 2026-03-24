import React, { useState, useCallback, useRef, memo, useEffect } from 'react';
import { View, Text, TextInput, StyleSheet, ScrollView, findNodeHandle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLibraryStore, useThemeStore, useConfigStore, usePlayerStore } from '../../store';
import { AlbumCard, ArtistCard, TVFocusable, TVSidebar } from '../../components';
const FocusableCard = memo(({ children, onPress, colors, nextFocusLeft }: any) => (
    <TVFocusable
        onPress={onPress}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={4}
        nextFocusLeft={nextFocusLeft}
        style={styles.cardWrapper}
    >
        {children}
    </TVFocusable>
));

const FocusableSongCard = memo(({ song, onPress, colors, nextFocusLeft }: any) => (
    <TVFocusable
        onPress={onPress}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={3}
        nextFocusLeft={nextFocusLeft}
        solidHighlight
        style={[styles.songCard, { backgroundColor: colors.surface }]}
    >
        <Text style={[styles.songTitle, { color: colors.text }]} numberOfLines={1}>{song.title}</Text>
        <Text style={[styles.songArtist, { color: colors.textSecondary }]} numberOfLines={1}>{song.artist}</Text>
    </TVFocusable>
));

export const TVSearchScreen = ({ navigation }: any) => {
    const [query, setQuery] = useState('');
    const [isSearching, setIsSearching] = useState(false);
    const [searchResults, setSearchResults] = useState<{ artists: any[]; albums: any[]; songs: any[] }>({
        artists: [], albums: [], songs: []
    });

    const { currentTheme } = useThemeStore();
    const { search } = useLibraryStore();
    const { playSong } = usePlayerStore();
    const { isConfigured } = useConfigStore();
    const colors = currentTheme.colors;

    const inputRef = useRef<TextInput>(null);
    const homeButtonRef = useRef<any>(null);
    const [homeNodeHandle, setHomeNodeHandle] = useState<number | undefined>(undefined);
    const [inputNodeHandle, setInputNodeHandle] = useState<number | undefined>(undefined);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (homeButtonRef.current) setHomeNodeHandle(findNodeHandle(homeButtonRef.current) ?? undefined);
            if (inputRef.current) setInputNodeHandle(findNodeHandle(inputRef.current) ?? undefined);
        }, 400);
        return () => clearTimeout(timer);
    }, []);

    const handleSearch = useCallback(async () => {
        if (!query.trim() || !isConfigured) return;
        setIsSearching(true);
        try {
            const results = await search(query.trim());
            setSearchResults({
                artists: results.artist || [],
                albums: results.album || [],
                songs: results.song || [],
            });
        } catch (error) {
            console.error('Search failed', error);
        } finally {
            setIsSearching(false);
        }
    }, [query, isConfigured, search]);

    return (
        <View style={styles.container}>
            <TVSidebar homeButtonRef={homeButtonRef} firstContentNodeHandle={inputNodeHandle} />

            <View style={styles.mainContent}>
                <View style={[styles.searchHeader, { borderBottomColor: 'rgba(255,255,255,0.1)' }]}>
                    <Ionicons name="search" size={24} color={colors.textSecondary} style={{ marginRight: 10 }} />
                    <TextInput
                        ref={inputRef}
                        style={[styles.searchInput, { color: colors.text }]}
                        placeholder="Buscar artistas, álbumes o canciones..."
                        placeholderTextColor={colors.textSecondary}
                        value={query}
                        onChangeText={setQuery}
                        onSubmitEditing={handleSearch}
                        returnKeyType="search"
                    />
                </View>

                {isSearching ? (
                    <Text style={[styles.message, { color: colors.textSecondary }]}>Buscando...</Text>
                ) : (
                    <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
                        {searchResults.songs.length > 0 && (
                            <>
                                <Text style={[styles.sectionTitle, { color: colors.text }]}>Canciones</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                                    {searchResults.songs.map((song) => (
                                        <FocusableSongCard key={song.id} song={song} colors={colors}
                                            onPress={() => playSong(song, searchResults.songs)}
                                            nextFocusLeft={homeNodeHandle} />
                                    ))}
                                </ScrollView>
                            </>
                        )}
                        {searchResults.albums.length > 0 && (
                            <>
                                <Text style={[styles.sectionTitle, { color: colors.text }]}>Álbumes</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                                    {searchResults.albums.map((album) => (
                                        <FocusableCard key={album.id} colors={colors}
                                            onPress={() => navigation.navigate('TVAlbumDetail', { albumId: album.id, albumName: album.name })}
                                            nextFocusLeft={homeNodeHandle}>
                                            <View pointerEvents="none">
                                                <AlbumCard album={album} size={90} onPress={() => { }} />
                                            </View>
                                        </FocusableCard>
                                    ))}
                                </ScrollView>
                            </>
                        )}
                        {searchResults.artists.length > 0 && (
                            <>
                                <Text style={[styles.sectionTitle, { color: colors.text }]}>Artistas</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                                    {searchResults.artists.map((artist) => (
                                        <FocusableCard key={artist.id} colors={colors}
                                            onPress={() => navigation.navigate('TVArtistDetail', { artistId: artist.id, artistName: artist.name })}
                                            nextFocusLeft={homeNodeHandle}>
                                            <View pointerEvents="none">
                                                <ArtistCard artist={artist} size={80} onPress={() => { }} />
                                            </View>
                                        </FocusableCard>
                                    ))}
                                </ScrollView>
                            </>
                        )}
                        <View style={{ height: 100 }} />
                    </ScrollView>
                )}
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, flexDirection: 'row', padding: 27, overflow: 'hidden' },
    mainContent: { flex: 1, padding: 30, paddingLeft: 40 },
    searchHeader: {
        flexDirection: 'row', alignItems: 'center',
        marginBottom: 20, borderBottomWidth: 2, paddingBottom: 10,
    },
    searchInput: { flex: 1, fontSize: 18, fontWeight: 'bold' },
    message: { fontSize: 18, marginTop: 40, textAlign: 'center' },
    sectionTitle: { fontSize: 20, fontWeight: 'bold', marginBottom: 15, marginTop: 10 },
    horizontalRow: { marginBottom: 30, paddingBottom: 15, paddingTop: 5, paddingLeft: 4 },
    cardWrapper: { marginRight: 15, borderRadius: 12 },
    songCard: { width: 160, padding: 12, borderRadius: 12, justifyContent: 'center', marginRight: 15 },
    songTitle: { fontSize: 14, fontWeight: 'bold', marginBottom: 4 },
    songArtist: { fontSize: 12 },
});

export default TVSearchScreen;
