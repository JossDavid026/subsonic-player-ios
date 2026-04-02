import React, { useState, useEffect, useCallback, memo, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, findNodeHandle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLibraryStore, useThemeStore, useConfigStore, usePlayerStore } from '../../store';
import { AlbumCard, ArtistCard, AlbumArt, TVFocusable } from '../../components';
import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';

function resolvePlaylistCoverUri(playlistId: string, customUri?: string | null, remoteUri?: string | null): string | null {
    const candidate = customUri || remoteUri || playlistId;
    if (!candidate) return null;
    if (/^https?:\/\//i.test(candidate)) {
        return CacheManager.getPlaylistCoverUri(playlistId, candidate) || candidate;
    }
    if (/^\/|^file:\/\/|^content:\/\//i.test(candidate)) return candidate;
    return CacheManager.getCoverArtUri(candidate, subsonicApi.getCoverArtUrl(candidate, 300) || null);
}

// ── Sidebar menu button ──
const TVMenuButton = memo(({
    id, icon, label, onPress, colors, hasTVPreferredFocus, btnRef, nextFocusRight,
}: any) => (
    <TVFocusable
        btnRef={btnRef}
        onPress={onPress}
        hasTVPreferredFocus={hasTVPreferredFocus}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={3}
        nextFocusRight={nextFocusRight}
        solidHighlight
        style={styles.menuButton}
    >
        <Ionicons name={icon} size={22} color={colors.textSecondary} />
        <Text style={[styles.menuLabel, { color: colors.textSecondary }]}>{label}</Text>
    </TVFocusable>
));

// ── Focusable card wrapper for albums/artists ──
const FocusableCard = memo(({ children, onPress, colors, itemRef, nextFocusLeft }: any) => (
    <TVFocusable
        btnRef={itemRef}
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

// ── Focusable playlist card ──
const FocusablePlaylistCard = memo(({ playlist, onPress, colors, customImage, itemRef, nextFocusLeft }: any) => (
    <TVFocusable
        btnRef={itemRef}
        onPress={onPress}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={4}
        nextFocusLeft={nextFocusLeft}
        solidHighlight
        style={[styles.playlistCard, { backgroundColor: colors.surface }]}
    >
        <View style={styles.playlistIconContainer}>
            {customImage ? (
                <Image source={{ uri: customImage }} style={styles.playlistCardImage} />
            ) : (
                <Ionicons name="musical-notes" size={48} color={colors.textSecondary} />
            )}
        </View>
        <View style={styles.playlistCardInfo}>
            <Text style={[styles.playlistCardName, { color: colors.text }]} numberOfLines={1}>
                {playlist.name}
            </Text>
            <Text style={[styles.playlistCardMeta, { color: colors.textSecondary }]}>
                {playlist.songCount} canciones
            </Text>
        </View>
    </TVFocusable>
));

export const TVHomeScreen = ({ navigation }: any) => {
    const { albums, artists, playlists, customPlaylistImages, fetchAlbums, fetchArtists, fetchPlaylists } = useLibraryStore();
    const { isConfigured } = useConfigStore();
    const { currentTheme } = useThemeStore();
    const { player, playSong } = usePlayerStore();
    const colors = currentTheme.colors;

    useEffect(() => {
        if (isConfigured) {
            fetchAlbums();
            fetchArtists();
            fetchPlaylists();
        }
    }, [isConfigured]);

    // Refs for cross-panel focus navigation
    const homeButtonRef = useRef<any>(null);
    const firstContentRef = useRef<any>(null);
    const [homeNodeHandle, setHomeNodeHandle] = useState<number | undefined>(undefined);
    const [firstContentNodeHandle, setFirstContentNodeHandle] = useState<number | undefined>(undefined);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (homeButtonRef.current) setHomeNodeHandle(findNodeHandle(homeButtonRef.current) ?? undefined);
            if (firstContentRef.current) setFirstContentNodeHandle(findNodeHandle(firstContentRef.current) ?? undefined);
        }, 400);
        return () => clearTimeout(timer);
    }, [albums, playlists, artists]);

    const handlePlaylistPress = useCallback((playlist: any) => {
        navigation.navigate('TVPlaylistDetail', {
            playlistId: playlist.id,
            playlistName: playlist.name,
            customImage: customPlaylistImages[playlist.id]
        });
    }, [navigation, customPlaylistImages]);

    const hasPlaylists = playlists && playlists.length > 0;
    const hasAlbums = albums && albums.length > 0;

    return (
        <View style={styles.container}>
            {/* Sidebar */}
            <View style={[styles.sidebar, { backgroundColor: colors.surface + '90' }]}>
                {/* Top area: Now Playing card (with album art) or Logo */}
                {player.currentSong ? (
                    <TVFocusable
                        onPress={() => navigation.navigate('TVPlayer')}
                        primaryColor={colors.primary}
                        borderRadius={16}
                        borderWidth={3}
                        nextFocusRight={firstContentNodeHandle}
                        solidHighlight
                        style={[styles.nowPlayingCard, { backgroundColor: colors.primary + '20' }]}
                    >
                        <AlbumArt
                            coverArtId={player.currentSong.coverArt}
                            size={70}
                            borderRadius={10}
                            iconSize={30}
                        />
                        <Text style={[styles.nowPlayingTitle, { color: colors.text }]} numberOfLines={1}>
                            {player.currentSong.title}
                        </Text>
                        <Text style={[styles.nowPlayingArtist, { color: colors.textSecondary }]} numberOfLines={1}>
                            {player.currentSong.artist}
                        </Text>
                        <View style={styles.nowPlayingBadge}>
                            <Ionicons name={player.isPlaying ? 'pause' : 'play'} size={14} color={colors.primary} />
                            <Text style={[styles.nowPlayingBadgeText, { color: colors.primary }]}>
                                {player.isPlaying ? 'Reproduciendo' : 'En pausa'}
                            </Text>
                        </View>
                    </TVFocusable>
                ) : (
                    <View style={styles.logoContainer}>
                        <Ionicons name="musical-notes" size={60} color={colors.primary} />
                    </View>
                )}

                <TVMenuButton id="home" icon="home" label="Inicio" onPress={() => { }}
                    colors={colors} hasTVPreferredFocus btnRef={homeButtonRef} nextFocusRight={firstContentNodeHandle} />
                <TVMenuButton id="search" icon="search" label="Buscar" onPress={() => navigation.navigate('TVSearch')}
                    colors={colors} nextFocusRight={firstContentNodeHandle} />
                <TVMenuButton id="library" icon="library" label="Biblioteca" onPress={() => navigation.navigate('TVLibrary')}
                    colors={colors} nextFocusRight={firstContentNodeHandle} />
                <TVMenuButton id="settings" icon="color-palette" label="Temas" onPress={() => navigation.navigate('TVSettings')}
                    colors={colors} nextFocusRight={firstContentNodeHandle} />
            </View>

            <ScrollView style={styles.mainContent} showsVerticalScrollIndicator={false}>
                <Text style={[styles.greeting, { color: colors.text }]}>Buenos días</Text>

                {/* Playlists */}
                {hasPlaylists && (
                    <>
                        <Text style={[styles.sectionTitle, { color: colors.text }]}>Tus Playlists</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                            {playlists.slice(0, 10).map((playlist, idx) => (
                                <FocusablePlaylistCard
                                    key={`pl-${playlist.id}`}
                                    playlist={playlist}
                                    onPress={() => handlePlaylistPress(playlist)}
                                    colors={colors}
                                    customImage={resolvePlaylistCoverUri(playlist.id, customPlaylistImages[playlist.id], playlist.coverArt)}
                                    itemRef={idx === 0 ? firstContentRef : undefined}
                                    nextFocusLeft={homeNodeHandle}
                                />
                            ))}
                        </ScrollView>
                    </>
                )}

                {/* Albums */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Agregados Recientemente</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                    {albums.slice(0, 15).map((album, idx) => (
                        <FocusableCard
                            key={album.id}
                            colors={colors}
                            onPress={() => navigation.navigate('TVAlbumDetail', { albumId: album.id, albumName: album.name })}
                            itemRef={(!hasPlaylists && idx === 0) ? firstContentRef : undefined}
                            nextFocusLeft={homeNodeHandle}
                        >
                            <View pointerEvents="none">
                                <AlbumCard album={album} size={90} onPress={() => { }} />
                            </View>
                        </FocusableCard>
                    ))}
                </ScrollView>

                {/* Artists */}
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Artistas Populares</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalRow}>
                    {artists.slice(0, 10).map((artist, idx) => (
                        <FocusableCard
                            key={artist.id}
                            colors={colors}
                            onPress={() => navigation.navigate('TVArtistDetail', { artistId: artist.id, artistName: artist.name })}
                            itemRef={(!hasPlaylists && !hasAlbums && idx === 0) ? firstContentRef : undefined}
                            nextFocusLeft={homeNodeHandle}
                        >
                            <View pointerEvents="none">
                                <ArtistCard artist={artist} size={80} onPress={() => { }} />
                            </View>
                        </FocusableCard>
                    ))}
                </ScrollView>

                <View style={{ height: 100 }} />
            </ScrollView>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, flexDirection: 'row', padding: 27, overflow: 'hidden' },
    sidebar: { width: 230, paddingTop: 20, paddingHorizontal: 16, flexDirection: 'column' },
    logoContainer: { marginBottom: 20, alignItems: 'center', paddingVertical: 10 },
    // ── Now Playing card at the top of the sidebar ──
    nowPlayingCard: {
        alignItems: 'center',
        paddingVertical: 12,
        paddingHorizontal: 10,
        borderRadius: 14,
        marginBottom: 16,
    },
    nowPlayingTitle: {
        fontSize: 13,
        fontWeight: 'bold',
        textAlign: 'center',
        marginTop: 6,
    },
    nowPlayingArtist: {
        fontSize: 11,
        textAlign: 'center',
        marginTop: 2,
    },
    nowPlayingBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 4,
        gap: 4,
    },
    nowPlayingBadgeText: {
        fontSize: 10,
        fontWeight: '600',
    },
    menuButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 12,
        marginBottom: 8,
    },
    menuLabel: { fontSize: 16, marginLeft: 12 },
    mainContent: { flex: 1, padding: 30, paddingLeft: 40 },
    greeting: { fontSize: 32, fontWeight: 'bold', marginBottom: 30 },
    sectionTitle: { fontSize: 20, fontWeight: 'bold', marginBottom: 15, marginTop: 10 },
    horizontalRow: { marginBottom: 30, paddingBottom: 15, paddingTop: 5, paddingLeft: 4 },
    cardWrapper: { marginRight: 15, borderRadius: 12 },
    playlistCard: {
        width: 130,
        height: 130,
        borderRadius: 12,
        marginRight: 15,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 10,
    },
    playlistIconContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', width: '100%' },
    playlistCardImage: { width: 60, height: 60, borderRadius: 10 },
    playlistCardInfo: { width: '100%', alignItems: 'center', marginTop: 10 },
    playlistCardName: { fontSize: 13, fontWeight: 'bold', textAlign: 'center', marginBottom: 2 },
    playlistCardMeta: { fontSize: 11, textAlign: 'center' },
});

export default TVHomeScreen;
