import React, { useEffect, useState, useMemo } from 'react';
import {
    View,
    Text,
    FlatList,
    StyleSheet,
    TouchableOpacity,
    Image,
    Alert,
    TextInput,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useLibraryStore, useThemeStore, useConfigStore, useModalStore, useDownloadStore, useNetworkStore, useLocalPlaylistStore } from '../store';
import { SongItem, PlaylistEditModal, PlaylistAddSongsModal } from '../components';
import type { Song, Playlist } from '../types';
import { subsonicApi } from '../api/subsonic';

interface PlaylistDetailScreenProps {
    navigation?: any;
    route?: { params?: { playlistId: string; playlistName: string } };
}

export const PlaylistDetailScreen: React.FC<PlaylistDetailScreenProps> = ({ navigation, route }) => {
    const playlistId = route?.params?.playlistId;
    const playlistName = route?.params?.playlistName;

    const [playlist, setPlaylist] = useState<Playlist | null>(null);
    const [songs, setSongs] = useState<Song[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isEditModalVisible, setIsEditModalVisible] = useState(false);
    const [isAddSongsModalVisible, setIsAddSongsModalVisible] = useState(false);

    const { playSong } = usePlayerStore();
    const { customPlaylistImages, removeSongFromPlaylist } = useLibraryStore();
    const setOptionsModalSong = useModalStore(state => state.setOptionsModalSong);
    const { currentTheme } = useThemeStore();
    const { isOffline } = useNetworkStore();
    const { appMode } = useConfigStore();
    const { downloadedSongs, downloadedPlaylists } = useDownloadStore();
    const {
        playlists: localPlaylists,
        loadPlaylists: loadLocalPlaylists,
        renamePlaylist: renameLocalPlaylist,
        deletePlaylist: deleteLocalPlaylist,
        removeSongAtIndex: removeLocalSongAtIndex,
        toPlaylist: localToPlaylist,
    } = useLocalPlaylistStore();

    const isLocalMode = isOffline || appMode === 'local';
    const isPureLocalMode = appMode === 'local';

    // Rename state for local playlists
    const [isRenaming, setIsRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState('');

    useEffect(() => {
        if (isPureLocalMode) {
            loadLocalPlaylists();
        }
        loadPlaylistDetails();
    }, [playlistId, isPureLocalMode]);

    // Re-load when local playlists change (e.g. after adding/removing songs)
    useEffect(() => {
        if (isPureLocalMode && playlistId) {
            const lp = localPlaylists.find(p => p.id === playlistId);
            if (lp) {
                setPlaylist(localToPlaylist(lp));
                setSongs(lp.songs);
            }
        }
    }, [localPlaylists, isPureLocalMode, playlistId]);

    const loadPlaylistDetails = async () => {
        if (!playlistId) return;

        setIsLoading(true);
        try {
            if (isPureLocalMode) {
                // Pure local mode: load from localPlaylistStore
                const lp = useLocalPlaylistStore.getState().playlists.find(p => p.id === playlistId);
                if (lp) {
                    setPlaylist(localToPlaylist(lp));
                    setSongs(lp.songs);
                } else {
                    setPlaylist(null);
                    setSongs([]);
                }
            } else if (isOffline) {
                // Offline (cloud mode): use the downloaded playlist cache
                const offlinePlaylists = useDownloadStore.getState().downloadedPlaylists;
                if (offlinePlaylists && offlinePlaylists[playlistId]) {
                    setPlaylist(offlinePlaylists[playlistId].playlist);
                    setSongs(offlinePlaylists[playlistId].songs);
                }
            } else {
                const { playlist: playlistData, songs: playlistSongs } = await subsonicApi.getPlaylist(playlistId);
                setPlaylist(playlistData);
                setSongs(playlistSongs);
            }
        } catch (error) {
            console.error('Error loading playlist from API, checking offline cache...', error);
            // Fallback to offline downloaded version if available
            const offlinePlaylists = useDownloadStore.getState().downloadedPlaylists;
            if (offlinePlaylists && offlinePlaylists[playlistId]) {
                setPlaylist(offlinePlaylists[playlistId].playlist);
                setSongs(offlinePlaylists[playlistId].songs);
            }
        } finally {
            setIsLoading(false);
        }
    };

    // When offline (cloud mode), filter to only downloaded songs
    // In pure local mode, show all songs (they're already local files)
    const displaySongs = useMemo(() => {
        if (isPureLocalMode) return songs;
        if (!isLocalMode) return songs;
        return songs.filter(s => !!downloadedSongs[s.id]);
    }, [songs, isLocalMode, isPureLocalMode, downloadedSongs]);

    const handlePlayAll = () => {
        if (displaySongs.length > 0) {
            playSong(displaySongs[0], displaySongs);
        }
    };

    const handleShufflePlay = () => {
        if (displaySongs.length > 0) {
            const shuffled = [...displaySongs].sort(() => Math.random() - 0.5);
            playSong(shuffled[0], shuffled);
        }
    };

    const handleSongPress = (song: Song) => {
        playSong(song, displaySongs);
    };

    const formatDuration = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const hours = Math.floor(mins / 60);
        const remainingMins = mins % 60;

        if (hours > 0) {
            return `${hours}h ${remainingMins}m`;
        }
        return `${mins} min`;
    };

    const handleRemoveFromPlaylist = (song: Song, index: number) => {
        Alert.alert(
            "Eliminar de la playlist",
            `¿Estás seguro de que deseas eliminar "${song.title}" de la playlist?`,
            [
                { text: "Cancelar", style: "cancel" },
                {
                    text: "Eliminar",
                    style: "destructive",
                    onPress: async () => {
                        if (playlistId) {
                            if (isPureLocalMode) {
                                await removeLocalSongAtIndex(playlistId, index);
                            } else {
                                await removeSongFromPlaylist(playlistId, index);
                                loadPlaylistDetails();
                            }
                        }
                    }
                }
            ]
        );
    };

    const handleDeleteLocalPlaylist = () => {
        Alert.alert(
            "Eliminar playlist",
            `¿Eliminar la playlist "${playlist?.name}"?`,
            [
                { text: "Cancelar", style: "cancel" },
                {
                    text: "Eliminar",
                    style: "destructive",
                    onPress: async () => {
                        if (playlistId) {
                            await deleteLocalPlaylist(playlistId);
                            navigation?.goBack();
                        }
                    }
                }
            ]
        );
    };

    const handleRenameLocalPlaylist = async () => {
        if (renameValue.trim() && playlistId) {
            await renameLocalPlaylist(playlistId, renameValue.trim());
            setIsRenaming(false);
        }
    };

    const handleSongOptions = (song: Song, index: number) => {
        // We can show an ActionSheet in iOS/Android, or use a custom modal
        // Since we already have SongOptionsModal but it's global, we can use Alert for quick actions
        // Or if we want to integrate with standard UI, we can use a local state for the modal.
        // The simplest and most native react-native way without extra packages is Alert ActionSheet or simple Alert
        Alert.alert(
            "Opciones de Canción",
            `${song.title} - ${song.artist}`,
            [
                {
                    text: "Añadir a la cola",
                    onPress: () => {
                        usePlayerStore.getState().addToQueue(song);
                    }
                },
                {
                    text: "Eliminar de la playlist",
                    style: "destructive",
                    onPress: () => handleRemoveFromPlaylist(song, index)
                },
                {
                    text: "Más opciones",
                    onPress: () => setOptionsModalSong(song)
                },
                { text: "Cancelar", style: "cancel" }
            ]
        );
    };

    if (isLoading) {
        return (
            <View style={[styles.loadingContainer, { backgroundColor: currentTheme.colors.background }]}>
                <Text style={[styles.loadingText, { color: currentTheme.colors.textSecondary }]}>Cargando...</Text>
            </View>
        );
    }

    return (
        <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
            <FlatList
                data={displaySongs}
                keyExtractor={(item, index) => `${item.id}-${index}`}
                contentContainerStyle={styles.listContent}
                ListHeaderComponent={
                    <View style={styles.header}>
                        <View style={styles.headerTop}>
                            <TouchableOpacity
                                style={styles.backButton}
                                onPress={() => navigation?.goBack()}
                            >
                                <Ionicons name="arrow-back" size={28} color={currentTheme.colors.text} />
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={styles.optionsButton}
                                onPress={() => {
                                    if (isPureLocalMode) {
                                        Alert.alert(
                                            playlist?.name || 'Playlist',
                                            undefined,
                                            [
                                                {
                                                    text: 'Renombrar',
                                                    onPress: () => {
                                                        setRenameValue(playlist?.name || '');
                                                        setIsRenaming(true);
                                                    }
                                                },
                                                {
                                                    text: 'Eliminar playlist',
                                                    style: 'destructive',
                                                    onPress: handleDeleteLocalPlaylist,
                                                },
                                                { text: 'Cancelar', style: 'cancel' },
                                            ]
                                        );
                                    } else {
                                        setIsEditModalVisible(true);
                                    }
                                }}
                            >
                                <Ionicons name="ellipsis-vertical" size={24} color={currentTheme.colors.text} />
                            </TouchableOpacity>
                        </View>

                        {/* Rename input for local playlists */}
                        {isPureLocalMode && isRenaming && (
                            <View style={[styles.renameContainer, { backgroundColor: currentTheme.colors.surface }]}>
                                <TextInput
                                    style={[styles.renameInput, { color: currentTheme.colors.text, borderColor: currentTheme.colors.textSecondary }]}
                                    value={renameValue}
                                    onChangeText={setRenameValue}
                                    autoFocus
                                    placeholder="Nuevo nombre"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                />
                                <View style={styles.renameActions}>
                                    <TouchableOpacity onPress={() => setIsRenaming(false)} style={styles.renameCancelBtn}>
                                        <Text style={[styles.renameCancelText, { color: currentTheme.colors.textSecondary }]}>Cancelar</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity onPress={handleRenameLocalPlaylist} style={[styles.renameSaveBtn, { backgroundColor: currentTheme.colors.primary }]}>
                                        <Text style={[styles.renameSaveText, { color: currentTheme.colors.black }]}>Guardar</Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        )}

                        <View style={styles.infoContainer}>
                            {playlistId && customPlaylistImages[playlistId] ? (
                                <Image source={{ uri: customPlaylistImages[playlistId] }} style={styles.playlistCover} />
                            ) : null}
                            <Text style={[styles.playlistName, { color: currentTheme.colors.text }]} numberOfLines={2}>
                                {playlist?.name || playlistName}
                            </Text>
                            <Text style={[styles.metaInfo, { color: currentTheme.colors.textSecondary }]}>
                                {displaySongs.length} canciones{isLocalMode && songs.length !== displaySongs.length ? ` (de ${songs.length})` : ''} • {formatDuration(playlist?.duration || 0)}
                            </Text>
                        </View>

                        {/* Local Mode / Offline Banner */}
                        {isLocalMode && (
                            <View style={[offlineStyles.offlineBanner, appMode === 'local' && { backgroundColor: currentTheme.colors.primary }]}>
                                <Ionicons name={appMode === 'local' ? "folder-outline" : "cloud-offline-outline"} size={16} color={appMode === 'local' ? currentTheme.colors.text : "#fff"} />
                                <Text style={[offlineStyles.offlineBannerText, appMode === 'local' && { color: currentTheme.colors.text }]}>
                                    {appMode === 'local' ? 'Modo Local — mostrando local/descargadas' : 'Sin conexión — mostrando solo canciones descargadas'}
                                </Text>
                            </View>
                        )}

                        <View style={styles.actionButtons}>
                            <TouchableOpacity
                                style={[styles.playButton, { backgroundColor: currentTheme.colors.primary }]}
                                onPress={handlePlayAll}
                            >
                                <Ionicons name="play" size={24} color={currentTheme.colors.black} />
                                <Text style={[styles.playButtonText, { color: currentTheme.colors.black }]}>Reproducir</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.shuffleButton, { backgroundColor: currentTheme.colors.surface }]}
                                onPress={handleShufflePlay}
                            >
                                <Ionicons name="shuffle" size={24} color={currentTheme.colors.text} />
                                <Text style={[styles.shuffleButtonText, { color: currentTheme.colors.text }]}>Aleatorio</Text>
                            </TouchableOpacity>
                        </View>

                        <Text style={[styles.songsTitle, { color: currentTheme.colors.text }]}>Canciones</Text>
                    </View>
                }
                initialNumToRender={15}
                maxToRenderPerBatch={10}
                windowSize={5}
                getItemLayout={(data, index) => ({
                    length: 66, // Includes album art
                    offset: 66 * index,
                    index,
                })}
                renderItem={({ item, index }) => (
                    <SongItem
                        song={item}
                        onPress={handleSongPress}
                        onOptionsPress={() => handleSongOptions(item, index)}
                        showArt={true}
                        index={index}
                    />
                )}
                ListEmptyComponent={
                    isLocalMode ? (
                        <View style={offlineStyles.emptyContainer}>
                            <Ionicons name={appMode === 'local' ? "folder-outline" : "download-outline"} size={48} color={currentTheme.colors.textSecondary} />
                            <Text style={[offlineStyles.emptyTitle, { color: currentTheme.colors.text }]}>
                                No hay canciones descargadas en esta playlist
                            </Text>
                            <Text style={[offlineStyles.emptySubtitle, { color: currentTheme.colors.textSecondary }]}>
                                {appMode === 'local' ? 'No se encontraron archivos locales.' : 'Descarga canciones de esta playlist cuando tengas conexión.'}
                            </Text>
                        </View>
                    ) : undefined
                }
            />
            <PlaylistEditModal
                visible={isEditModalVisible}
                playlist={playlist}
                songs={songs}
                onClose={() => {
                    setIsEditModalVisible(false);
                    loadPlaylistDetails(); // Refresh details after possible rename
                }}
                onDeleted={() => {
                    navigation?.goBack();
                }}
                onAddSongs={() => {
                    setIsAddSongsModalVisible(true);
                }}
            />
            {playlistId && (
                <PlaylistAddSongsModal
                    visible={isAddSongsModalVisible}
                    playlistId={playlistId}
                    onClose={() => {
                        setIsAddSongsModalVisible(false);
                        loadPlaylistDetails(); // Refresh to show newly added songs
                    }}
                />
            )}
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    loadingContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    loadingText: {
        fontSize: 16,
    },
    listContent: {
        paddingBottom: 100,
    },
    header: {
        paddingTop: 60,
        paddingBottom: 16,
    },
    headerTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        position: 'absolute',
        top: 60,
        left: 0,
        right: 0,
        zIndex: 10,
        paddingHorizontal: 16,
    },
    backButton: {
        padding: 8,
    },
    optionsButton: {
        padding: 8,
    },
    infoContainer: {
        paddingHorizontal: 24,
        paddingTop: 48,
        marginBottom: 24,
        alignItems: 'center',
    },
    playlistCover: {
        width: 180,
        height: 180,
        borderRadius: 8,
        marginBottom: 16,
    },
    playlistName: {
        fontSize: 28,
        fontWeight: 'bold',
        marginBottom: 8,
        textAlign: 'center',
    },
    metaInfo: {
        fontSize: 14,
    },
    actionButtons: {
        flexDirection: 'row',
        paddingHorizontal: 24,
        marginBottom: 32,
        gap: 12,
    },
    playButton: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 14,
        borderRadius: 25,
        gap: 8,
    },
    playButtonText: {
        fontSize: 16,
        fontWeight: '600',
    },
    shuffleButton: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 14,
        borderRadius: 25,
        gap: 8,
    },
    shuffleButtonText: {
        fontSize: 16,
        fontWeight: '600',
    },
    songsTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        paddingHorizontal: 24,
        marginBottom: 8,
    },
    renameContainer: {
        marginHorizontal: 24,
        marginTop: 56,
        marginBottom: 8,
        borderRadius: 12,
        padding: 16,
    },
    renameInput: {
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        fontSize: 16,
        marginBottom: 12,
    },
    renameActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 12,
    },
    renameCancelBtn: {
        paddingHorizontal: 16,
        paddingVertical: 10,
    },
    renameCancelText: {
        fontSize: 14,
        fontWeight: '500',
    },
    renameSaveBtn: {
        paddingHorizontal: 20,
        paddingVertical: 10,
        borderRadius: 20,
    },
    renameSaveText: {
        fontSize: 14,
        fontWeight: '700',
    },
});

const offlineStyles = StyleSheet.create({
    offlineBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#e74c3c',
        paddingVertical: 8,
        paddingHorizontal: 16,
        marginHorizontal: 24,
        marginBottom: 16,
        borderRadius: 10,
        gap: 8,
    },
    offlineBannerText: {
        color: '#fff',
        fontSize: 12,
        fontWeight: '600',
    },
    emptyContainer: {
        alignItems: 'center',
        paddingVertical: 48,
        paddingHorizontal: 32,
    },
    emptyTitle: {
        fontSize: 16,
        fontWeight: 'bold',
        marginTop: 16,
        textAlign: 'center',
    },
    emptySubtitle: {
        fontSize: 13,
        marginTop: 8,
        textAlign: 'center',
    },
});

export default PlaylistDetailScreen;
