import React, { useState, useEffect, useCallback, memo, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, findNodeHandle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLibraryStore, useThemeStore, useConfigStore, usePlayerStore } from '../../store';
import { AlbumCard, ArtistCard, TVFocusable, TVSidebar } from '../../components';
import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';

function resolvePlaylistCoverUri(playlistId: string, customUri?: string | null, remoteUri?: string | null): string | null {
    const candidate = customUri || remoteUri || null;
    if (!candidate) return null;
    if (/^https?:\/\//i.test(candidate)) {
        return CacheManager.getPlaylistCoverUri(playlistId, candidate) || candidate;
    }
    return candidate;
}

type LibraryTab = 'albums' | 'artists' | 'playlists';

const TVTabButton = memo(({ tab, label, isActive, onPress, onFocusChange, colors, hasTVPreferredFocus, btnRef, nextFocusLeft }: any) => (
    <TVFocusable
        btnRef={btnRef}
        onPress={() => onPress(tab)}
        onFocus={() => onFocusChange?.(`tab-${tab}`)}
        hasTVPreferredFocus={hasTVPreferredFocus}
        primaryColor={colors.primary}
        borderRadius={25}
        borderWidth={3}
        nextFocusLeft={nextFocusLeft}
        style={[
            styles.tabButton,
            isActive && { backgroundColor: colors.primary },
        ]}
    >
        <Text style={[styles.tabButtonText, { color: isActive ? colors.black : colors.text }]}>
            {label}
        </Text>
    </TVFocusable>
));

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

const TVPlaylistListItem = memo(({ playlist, customImage, onPress, colors, nextFocusLeft }: any) => (
    <TVFocusable
        onPress={onPress}
        primaryColor={colors.primary}
        focusScale={1.05}
        borderRadius={12}
        borderWidth={3}
        nextFocusLeft={nextFocusLeft}
        solidHighlight
        style={[styles.playlistItem, { borderBottomColor: colors.surface + '40' }]}
    >
        {customImage ? (
            <Image source={{ uri: customImage }} style={styles.playlistIcon} />
        ) : (
            <View style={[styles.playlistIcon, { backgroundColor: colors.surface }]}>
                <Ionicons name="musical-notes" size={32} color={colors.textSecondary} />
            </View>
        )}
        <View style={styles.playlistInfo}>
            <Text style={[styles.playlistName, { color: colors.text }]}>{playlist.name}</Text>
            <Text style={[styles.playlistMeta, { color: colors.textSecondary }]}>
                {playlist.songCount} canciones • {Math.floor(playlist.duration / 60)} min
            </Text>
        </View>
        <Ionicons name="chevron-forward" size={24} color={colors.textSecondary} />
    </TVFocusable>
));

export const TVLibraryScreen = ({ navigation }: any) => {
    const { albums, artists, playlists, fetchAlbums, fetchArtists, fetchPlaylists, customPlaylistImages } = useLibraryStore();
    const { isConfigured } = useConfigStore();
    const { currentTheme } = useThemeStore();
    const { playSong, player } = usePlayerStore();
    const colors = currentTheme.colors;

    const [activeTab, setActiveTab] = useState<LibraryTab>('albums');

    const homeButtonRef = useRef<any>(null);
    const firstTabRef = useRef<any>(null);
    const [homeNodeHandle, setHomeNodeHandle] = useState<number | undefined>(undefined);
    const [firstTabNodeHandle, setFirstTabNodeHandle] = useState<number | undefined>(undefined);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (homeButtonRef.current) setHomeNodeHandle(findNodeHandle(homeButtonRef.current) ?? undefined);
            if (firstTabRef.current) setFirstTabNodeHandle(findNodeHandle(firstTabRef.current) ?? undefined);
        }, 400);
        return () => clearTimeout(timer);
    }, []);

    useEffect(() => {
        if (isConfigured) { fetchAlbums(); fetchArtists(); fetchPlaylists(); }
    }, [isConfigured]);

    const handlePlaylistPress = useCallback((playlist: any) => {
        navigation.navigate('TVPlaylistDetail', {
            playlistId: playlist.id,
            playlistName: playlist.name,
            customImage: customPlaylistImages[playlist.id]
        });
    }, [navigation, customPlaylistImages]);

    return (
        <View style={styles.container}>
            <TVSidebar homeButtonRef={homeButtonRef} firstContentNodeHandle={firstTabNodeHandle} />

            <View style={styles.mainContent}>
                <Text style={[styles.title, { color: colors.text }]}>Tu Biblioteca</Text>

                {/* Tabs */}
                <View style={styles.tabsRow}>
                    <TVTabButton tab="albums" label="Álbumes" isActive={activeTab === 'albums'}
                        onPress={setActiveTab} colors={colors} hasTVPreferredFocus
                        btnRef={firstTabRef} nextFocusLeft={homeNodeHandle} />
                    <TVTabButton tab="artists" label="Artistas" isActive={activeTab === 'artists'}
                        onPress={setActiveTab} colors={colors} nextFocusLeft={homeNodeHandle} />
                    <TVTabButton tab="playlists" label="Playlists" isActive={activeTab === 'playlists'}
                        onPress={setActiveTab} colors={colors} nextFocusLeft={homeNodeHandle} />
                </View>

                {/* Content */}
                <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
                    {activeTab === 'albums' && (
                        <View style={styles.gridContent}>
                            {albums.map((album) => (
                                <FocusableCard key={album.id} colors={colors}
                                    onPress={() => navigation.navigate('TVAlbumDetail', { albumId: album.id, albumName: album.name })}
                                    nextFocusLeft={homeNodeHandle}>
                                    <View pointerEvents="none">
                                        <AlbumCard album={album} size={90} onPress={() => { }} />
                                    </View>
                                </FocusableCard>
                            ))}
                        </View>
                    )}
                    {activeTab === 'artists' && (
                        <View style={styles.gridContent}>
                            {artists.map((artist) => (
                                <FocusableCard key={artist.id} colors={colors}
                                    onPress={() => navigation.navigate('TVArtistDetail', { artistId: artist.id, artistName: artist.name })}
                                    nextFocusLeft={homeNodeHandle}>
                                    <View pointerEvents="none">
                                        <ArtistCard artist={artist} size={80} onPress={() => { }} />
                                    </View>
                                </FocusableCard>
                            ))}
                        </View>
                    )}
                    {activeTab === 'playlists' && (
                        <View style={styles.playlistList}>
                            {playlists.map((playlist) => (
                                <TVPlaylistListItem key={playlist.id} playlist={playlist}
                                    customImage={resolvePlaylistCoverUri(playlist.id, customPlaylistImages[playlist.id], playlist.coverArt)}
                                    onPress={() => handlePlaylistPress(playlist)}
                                    colors={colors} nextFocusLeft={homeNodeHandle} />
                            ))}
                        </View>
                    )}
                    <View style={{ height: 100 }} />
                </ScrollView>
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, flexDirection: 'row', padding: 27, overflow: 'hidden' },
    mainContent: { flex: 1, padding: 30, paddingLeft: 40 },
    title: { fontSize: 32, fontWeight: 'bold', marginBottom: 20 },
    tabsRow: { flexDirection: 'row', gap: 10, marginBottom: 20 },
    tabButton: {
        paddingHorizontal: 16, paddingVertical: 8,
        borderRadius: 20, borderWidth: 2, borderColor: 'transparent',
    },
    tabButtonText: { fontSize: 16, fontWeight: '600' },
    gridContent: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 10, paddingLeft: 4 },
    cardWrapper: { marginRight: 15, marginBottom: 15, borderRadius: 12 },
    playlistList: { flex: 1, marginTop: 10 },
    playlistItem: {
        flexDirection: 'row', alignItems: 'center',
        padding: 10, borderBottomWidth: 1, borderRadius: 10, marginBottom: 2,
    },
    playlistIcon: { width: 48, height: 48, borderRadius: 6, justifyContent: 'center', alignItems: 'center' },
    playlistInfo: { flex: 1, marginLeft: 15 },
    playlistName: { fontSize: 16, fontWeight: '600' },
    playlistMeta: { fontSize: 14, marginTop: 4 },
});

export default TVLibraryScreen;
