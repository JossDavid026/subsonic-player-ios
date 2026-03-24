import React, { useEffect, useState, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, findNodeHandle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useThemeStore } from '../../store';
import { AlbumArt, AlbumCard, TVFocusable } from '../../components';
import type { Album, Artist, Song } from '../../types';
import { subsonicApi } from '../../api/subsonic';

export const TVArtistDetailScreen = ({ navigation, route }: any) => {
    const artistId = route?.params?.artistId;
    const artistName = route?.params?.artistName;

    const [artist, setArtist] = useState<Artist | null>(null);
    const [albums, setAlbums] = useState<Album[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    const { playSong } = usePlayerStore();
    const { currentTheme } = useThemeStore();
    const colors = currentTheme.colors;

    const playButtonRef = useRef<any>(null);
    const backButtonRef = useRef<any>(null);
    const [playNodeHandle, setPlayNodeHandle] = useState<number | undefined>(undefined);
    const [backNodeHandle, setBackNodeHandle] = useState<number | undefined>(undefined);

    useEffect(() => { loadArtistDetails(); }, [artistId]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (playButtonRef.current) setPlayNodeHandle(findNodeHandle(playButtonRef.current) ?? undefined);
            if (backButtonRef.current) setBackNodeHandle(findNodeHandle(backButtonRef.current) ?? undefined);
        }, 500);
        return () => clearTimeout(timer);
    }, [albums]);

    const loadArtistDetails = async () => {
        if (!artistId) return;
        setIsLoading(true);
        try {
            const { artist: artistData, albums: artistAlbums } = await subsonicApi.getArtist(artistId);
            let allAlbums = [...artistAlbums];
            if (artistName) {
                try {
                    const searchResults = await subsonicApi.search(artistName);
                    if (searchResults.album) {
                        const existingIds = new Set(allAlbums.map(a => a.id));
                        for (const album of searchResults.album) {
                            if (!existingIds.has(album.id) && album.artist?.toLowerCase().includes(artistName.toLowerCase())) {
                                allAlbums.push(album);
                                existingIds.add(album.id);
                            }
                        }
                    }
                } catch (e) { /* ignore */ }
            }
            setArtist(artistName ? { ...artistData, name: artistName } : artistData);
            setAlbums(allAlbums);
        } catch (error) {
            console.error('Error loading artist:', error);
        } finally {
            setIsLoading(false);
        }
    };

    const handlePlayAll = async () => {
        const allSongs: Song[] = [];
        for (const album of albums) {
            try { const { songs } = await subsonicApi.getAlbum(album.id); allSongs.push(...songs); } catch (e) { }
        }
        if (allSongs.length > 0) { playSong(allSongs[0], allSongs); navigation.navigate('TVPlayer'); }
    };

    const handleShufflePlay = async () => {
        const allSongs: Song[] = [];
        for (const album of albums) {
            try { const { songs } = await subsonicApi.getAlbum(album.id); allSongs.push(...songs); } catch (e) { }
        }
        if (allSongs.length > 0) {
            const shuffled = [...allSongs].sort(() => Math.random() - 0.5);
            playSong(shuffled[0], shuffled); navigation.navigate('TVPlayer');
        }
    };

    if (isLoading) {
        return (
            <View style={[styles.container, styles.centered]}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Cargando artista...</Text>
            </View>
        );
    }

    return (
        <View style={styles.container}>
            {/* Back button */}
            <TVFocusable
                btnRef={backButtonRef}
                onPress={() => navigation.goBack()}
                primaryColor={colors.primary}
                focusScale={1.15}
                borderRadius={25}
                borderWidth={3}
                style={styles.backButton}
                nextFocusRight={playNodeHandle}
                nextFocusDown={playNodeHandle}
            >
                <Ionicons name="arrow-back" size={32} color={colors.text} />
            </TVFocusable>

            <ScrollView style={styles.scrollContent} showsVerticalScrollIndicator={false}>
                {/* Artist Header */}
                <View style={styles.header}>
                    <View style={styles.artWrapper}>
                        <AlbumArt coverArtId={artist?.coverArt} size={160} borderRadius={80} iconSize={80} placeholderIcon="person" />
                    </View>
                    <View style={styles.headerInfo}>
                        <Text style={[styles.artistName, { color: colors.text }]} numberOfLines={2}>
                            {artist?.name || artistName}
                        </Text>
                        <Text style={[styles.artistMeta, { color: colors.textSecondary }]}>{albums.length} álbumes</Text>

                        <View style={styles.actionRow}>
                            <TVFocusable
                                btnRef={playButtonRef}
                                onPress={handlePlayAll}
                                hasTVPreferredFocus
                                primaryColor={colors.primary}
                                focusScale={1.10}
                                borderRadius={25}
                                borderWidth={3}
                                nextFocusUp={backNodeHandle}
                                nextFocusLeft={backNodeHandle}
                                style={[styles.actionButton, { backgroundColor: colors.primary }]}
                            >
                                <Ionicons name="play" size={24} color={colors.black} />
                                <Text style={[styles.actionButtonText, { color: colors.black }]}>Reproducir</Text>
                            </TVFocusable>
                            <TVFocusable
                                onPress={handleShufflePlay}
                                primaryColor={colors.primary}
                                focusScale={1.10}
                                borderRadius={25}
                                borderWidth={3}
                                nextFocusUp={backNodeHandle}
                                style={[styles.actionButton, { backgroundColor: colors.surface }]}
                            >
                                <Ionicons name="shuffle" size={24} color={colors.text} />
                                <Text style={[styles.actionButtonText, { color: colors.text }]}>Aleatorio</Text>
                            </TVFocusable>
                        </View>
                    </View>
                </View>

                {/* Albums Grid */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Álbumes</Text>
                <View style={styles.albumsGrid}>
                    {albums.map((album) => (
                        <TVFocusable
                            key={album.id}
                            onPress={() => navigation.navigate('TVAlbumDetail', { albumId: album.id, albumName: album.name })}
                            primaryColor={colors.primary}
                            focusScale={1.10}
                            borderRadius={12}
                            borderWidth={4}
                            style={styles.albumCard}
                        >
                            <View pointerEvents="none">
                                <AlbumCard album={album} size={150} onPress={() => { }} />
                            </View>
                        </TVFocusable>
                    ))}
                </View>

                <View style={{ height: 80 }} />
            </ScrollView>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: 'transparent', padding: 27, overflow: 'hidden' },
    centered: { justifyContent: 'center', alignItems: 'center' },
    loadingText: { fontSize: 20, marginTop: 16 },
    backButton: {
        position: 'absolute', top: 30, left: 30, zIndex: 10,
        width: 50, height: 50, borderRadius: 25,
        backgroundColor: 'rgba(0,0,0,0.4)',
        justifyContent: 'center', alignItems: 'center',
    },
    scrollContent: { flex: 1, paddingTop: 40, paddingHorizontal: 60 },
    header: { flexDirection: 'row', alignItems: 'center', marginBottom: 50, marginTop: 40 },
    artWrapper: {
        shadowColor: '#000', shadowOffset: { width: 0, height: 15 },
        shadowOpacity: 0.6, shadowRadius: 25, elevation: 15, marginRight: 40,
    },
    headerInfo: { flex: 1 },
    artistName: { fontSize: 48, fontWeight: 'bold', marginBottom: 8 },
    artistMeta: { fontSize: 20, marginBottom: 24 },
    actionRow: { flexDirection: 'row', gap: 12 },
    actionButton: {
        flexDirection: 'row', alignItems: 'center',
        paddingVertical: 14, paddingHorizontal: 24, borderRadius: 25, gap: 8,
    },
    actionButtonText: { fontSize: 18, fontWeight: '600' },
    sectionTitle: { fontSize: 28, fontWeight: 'bold', marginBottom: 25 },
    albumsGrid: { flexDirection: 'row', flexWrap: 'wrap' },
    albumCard: { marginRight: 20, marginBottom: 20, borderRadius: 12 },
});

export default TVArtistDetailScreen;
