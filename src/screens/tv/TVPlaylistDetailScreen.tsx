import React, { useEffect, useState, useRef, memo } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, findNodeHandle, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useThemeStore } from '../../store';
import { AlbumArt, TVFocusable } from '../../components';
import type { Song, Playlist } from '../../types';
import { subsonicApi } from '../../api/subsonic';

export const TVPlaylistDetailScreen = ({ navigation, route }: any) => {
    const playlistId = route?.params?.playlistId;
    const playlistName = route?.params?.playlistName;
    const customImage = route?.params?.customImage;

    const [playlist, setPlaylist] = useState<Playlist | null>(null);
    const [songs, setSongs] = useState<Song[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    const { playSong } = usePlayerStore();
    const { currentTheme } = useThemeStore();
    const colors = currentTheme.colors;

    // Refs for cross-panel navigation
    const playButtonRef = useRef<any>(null);
    const firstSongRef = useRef<any>(null);
    const backButtonRef = useRef<any>(null);
    const [playNodeHandle, setPlayNodeHandle] = useState<number | undefined>(undefined);
    const [firstSongNodeHandle, setFirstSongNodeHandle] = useState<number | undefined>(undefined);
    const [backNodeHandle, setBackNodeHandle] = useState<number | undefined>(undefined);

    useEffect(() => { loadPlaylistDetails(); }, [playlistId]);

    useEffect(() => {
        const timer = setTimeout(() => {
            if (playButtonRef.current) setPlayNodeHandle(findNodeHandle(playButtonRef.current) ?? undefined);
            if (firstSongRef.current) setFirstSongNodeHandle(findNodeHandle(firstSongRef.current) ?? undefined);
            if (backButtonRef.current) setBackNodeHandle(findNodeHandle(backButtonRef.current) ?? undefined);
        }, 500);
        return () => clearTimeout(timer);
    }, [songs]);

    const loadPlaylistDetails = async () => {
        if (!playlistId) return;
        setIsLoading(true);
        try {
            const data = await subsonicApi.getPlaylist(playlistId);
            // The API response depends on the library. Usually returns the playlist and its songs.
            // Some implementations return { playlist: metadata, songs: [] }, some just return a single playlist with songs embedded.
            if (data.playlist && data.songs) {
                setPlaylist(data.playlist as Playlist);
                setSongs(data.songs);
            } else if (data.songs) {
                setPlaylist(data as unknown as Playlist);
                setSongs(data.songs);
            }
        } catch (err) {
            console.error('Error loading playlist:', err);
        } finally {
            setIsLoading(false);
        }
    };

    const handlePlayAll = () => {
        if (songs.length > 0) { playSong(songs[0], songs); navigation.navigate('TVPlayer'); }
    };
    const handleShufflePlay = () => {
        if (songs.length > 0) {
            const shuffled = [...songs].sort(() => Math.random() - 0.5);
            playSong(shuffled[0], shuffled); navigation.navigate('TVPlayer');
        }
    };
    const handleSongPress = (song: Song) => { playSong(song, songs); navigation.navigate('TVPlayer'); };

    const formatDuration = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };
    const formatPlaylistDuration = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const hours = Math.floor(mins / 60);
        const remainingMins = mins % 60;
        return hours > 0 ? `${hours}h ${remainingMins}m` : `${mins} min`;
    };

    if (isLoading) {
        return (
            <View style={[styles.container, styles.centered]}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Cargando playlist...</Text>
            </View>
        );
    }

    const totalDuration = songs.reduce((acc, song) => acc + song.duration, 0);

    return (
        <View style={styles.container}>
            {/* Back button */}
            <TVFocusable
                btnRef={backButtonRef}
                onPress={() => navigation.goBack()}
                primaryColor={colors.primary}
                focusScale={1.15}
                borderRadius={20}
                borderWidth={3}
                nextFocusRight={firstSongNodeHandle}
                nextFocusDown={playNodeHandle}
                style={styles.backButton}
            >
                <Ionicons name="arrow-back" size={24} color={colors.text} />
            </TVFocusable>

            <View style={styles.content}>
                {/* Left: Art & Info */}
                <View style={styles.leftPanel}>
                    <View style={styles.artWrapper}>
                        {customImage ? (
                            <Image
                                source={{ uri: customImage }}
                                style={{ width: 160, height: 160, borderRadius: 12 }}
                            />
                        ) : (
                            <AlbumArt coverArtId={playlist?.coverArt} size={160} borderRadius={12} iconSize={60} />
                        )}
                    </View>
                    <Text style={[styles.albumTitle, { color: colors.text }]} numberOfLines={2}>
                        {playlist?.name || playlistName}
                    </Text>
                    <Text style={[styles.albumArtist, { color: colors.primary }]}>Playlist</Text>
                    <Text style={[styles.albumMeta, { color: colors.textSecondary }]}>
                        {songs.length} canciones • {formatPlaylistDuration(totalDuration)}
                    </Text>

                    {/* Action Buttons */}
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
                            nextFocusRight={firstSongNodeHandle}
                            style={[styles.actionButton, { backgroundColor: colors.primary }]}
                        >
                            <Ionicons name="play" size={20} color={colors.black} />
                            <Text style={[styles.actionButtonText, { color: colors.black }]}>Reproducir</Text>
                        </TVFocusable>
                        <TVFocusable
                            onPress={handleShufflePlay}
                            primaryColor={colors.primary}
                            focusScale={1.10}
                            borderRadius={20}
                            borderWidth={3}
                            nextFocusUp={backNodeHandle}
                            nextFocusRight={firstSongNodeHandle}
                            style={[styles.actionButton, { backgroundColor: colors.surface }]}
                        >
                            <Ionicons name="shuffle" size={20} color={colors.text} />
                            <Text style={[styles.actionButtonText, { color: colors.text }]}>Aleatorio</Text>
                        </TVFocusable>
                    </View>
                </View>

                {/* Right: Song List */}
                <View style={styles.rightPanel}>
                    <Text style={[styles.sectionTitle, { color: colors.text }]}>Canciones</Text>
                    <ScrollView style={styles.songList} showsVerticalScrollIndicator={false}>
                        {songs.map((song, index) => (
                            <TVFocusable
                                key={`${song.id}-${index}`}
                                btnRef={index === 0 ? firstSongRef : undefined}
                                onPress={() => handleSongPress(song)}
                                primaryColor={colors.primary}
                                focusScale={1.05}
                                borderRadius={12}
                                borderWidth={3}
                                nextFocusUp={index === 0 ? backNodeHandle : undefined}
                                solidHighlight
                                style={[styles.songItem, { borderBottomColor: colors.surface + '40' }]}
                            >
                                <Text style={[styles.songNumber, { color: colors.textSecondary }]}>{index + 1}</Text>
                                <View style={styles.songInfo}>
                                    <Text style={[styles.songTitle, { color: colors.text }]} numberOfLines={1}>{song.title}</Text>
                                    <Text style={[styles.songArtist, { color: colors.textSecondary }]} numberOfLines={1}>{song.artist}</Text>
                                </View>
                                <Text style={[styles.songDuration, { color: colors.textSecondary }]}>{formatDuration(song.duration)}</Text>
                            </TVFocusable>
                        ))}
                        <View style={{ height: 60 }} />
                    </ScrollView>
                </View>
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: 'transparent', padding: 27, overflow: 'hidden' },
    centered: { justifyContent: 'center', alignItems: 'center' },
    loadingText: { fontSize: 20, marginTop: 16 },
    backButton: {
        position: 'absolute', top: 20, left: 20, zIndex: 10,
        width: 40, height: 40, borderRadius: 20,
        backgroundColor: 'rgba(0,0,0,0.4)',
        justifyContent: 'center', alignItems: 'center',
    },
    content: { flex: 1, flexDirection: 'row', paddingTop: 30 },
    leftPanel: { width: 240, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
    artWrapper: {
        shadowColor: '#000', shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.5, shadowRadius: 15, elevation: 12, marginBottom: 16,
    },
    albumTitle: { fontSize: 26, fontWeight: 'bold', textAlign: 'center', marginBottom: 4 },
    albumArtist: { fontSize: 18, textAlign: 'center', marginBottom: 4 },
    albumMeta: { fontSize: 14, textAlign: 'center', marginBottom: 16 },
    actionRow: { flexDirection: 'row', gap: 8 },
    actionButton: {
        flexDirection: 'row', alignItems: 'center',
        paddingVertical: 10, paddingHorizontal: 16, borderRadius: 20, gap: 6,
    },
    actionButtonText: { fontSize: 16, fontWeight: '600' },
    rightPanel: { flex: 1, paddingRight: 40, paddingTop: 10 },
    sectionTitle: { fontSize: 24, fontWeight: 'bold', marginBottom: 16 },
    songList: { flex: 1 },
    songItem: {
        flexDirection: 'row', alignItems: 'center',
        paddingVertical: 10, paddingHorizontal: 12,
        borderBottomWidth: 1, borderRadius: 8, marginBottom: 2,
    },
    songNumber: { fontSize: 14, width: 30, textAlign: 'center' },
    songInfo: { flex: 1, marginLeft: 10 },
    songTitle: { fontSize: 16, fontWeight: '500', marginBottom: 2 },
    songArtist: { fontSize: 14 },
    songDuration: { fontSize: 14, marginLeft: 12 },
});

export default TVPlaylistDetailScreen;
