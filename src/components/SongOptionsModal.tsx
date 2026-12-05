import { useLibrarySelection } from '../hooks/usePersonalLibrary';
import React from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, TouchableWithoutFeedback, ActivityIndicator, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { usePlayerStore, useDownloadStore, useThemeStore } from '../store';
import { useModalStore } from '../store/modalStore';
import type { Song } from '../types';
import { AlbumArt } from './AlbumArt';
import { RemoteSongQueueActions } from './RemoteSongQueueActions';
import { requestSongDownload, showSongConversion } from './downloadQualityDialog';
import { downloadAudioNative } from '../services/downloadAudioNative';
import { useLocalMetadataStore } from '../store/localMetadataStore';
import type { RootStackParamList } from '../navigation/MobileNavigator';

interface Props {
    visible: boolean;
    song: Song | null;
    onClose: () => void;
    onAddToPlaylist: () => void;
}

const isLocalSong = (song: Song) => song.id.startsWith('local-');

export const SongOptionsModal: React.FC<Props> = React.memo(({ visible, song, onClose, onAddToPlaylist }) => {
    const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
    const addToQueue = usePlayerStore(state => state.addToQueue);
    const currentTheme = useThemeStore(state => state.currentTheme);
    const { downloadSong, removeDownload, isDownloaded, currentDownload } = useDownloadStore();
    const setEditMetadataTarget = useModalStore(state => state.setEditMetadataTarget);
    const songCoverArtUri = useLocalMetadataStore(state => song ? state.getSongCoverArtUri(song.id) : undefined);

    const selection = useLibrarySelection('songs', visible ? song?.id : null);
    if (!song) return null;

    const songIsDownloaded = isDownloaded(song.id);
    const isCurrentlyDownloading = currentDownload?.songId === song.id;
    const isLocal = isLocalSong(song);

    // Effective cover art: local override URI takes priority
    const effectiveCoverArtUri = songCoverArtUri || undefined;

    const handlePlayNext = () => {
        usePlayerStore.getState().addNext(song);
        onClose();
    };

    const handleAddToQueue = () => {
        addToQueue(song);
        onClose();
    };

    const handleDownload = () => {
        onClose();
        requestSongDownload([song], quality => {
            void downloadSong(song, quality).catch(error => console.warn('[Downloads] Could not start song download:', error));
        });
    };

    const handleRemoveDownload = async () => {
        await removeDownload(song.id);
        onClose();
    };

    const handleEditMetadata = () => {
        onClose();
        setEditMetadataTarget({ type: 'song', item: song });
    };

    const handleViewArtist = () => {
        if (!song.artistId) return;
        onClose();
        navigation.navigate('ArtistDetail', {
            artistId: song.artistId,
            artistName: song.artist,
        });
    };

    const handleViewAlbum = () => {
        if (!song.albumId) return;
        onClose();
        navigation.navigate('AlbumDetail', {
            albumId: song.albumId,
            albumName: song.album,
        });
    };

    return (
        <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
            <TouchableWithoutFeedback onPress={onClose}>
                <View style={styles.overlay}>
                    <TouchableWithoutFeedback>
                        <ScrollView style={[styles.container, { backgroundColor: currentTheme.colors.surface }]}
                            contentContainerStyle={styles.content}>
                            <View style={[styles.header, { borderBottomColor: currentTheme.colors.textSecondary + '33' }]}>
                                <AlbumArt
                                    coverArtId={song.coverArt}
                                    localUri={effectiveCoverArtUri}
                                    size={48}
                                    borderRadius={4}
                                    iconSize={24}
                                />
                                <View style={styles.headerInfo}>
                                    <Text style={[styles.title, { color: currentTheme.colors.text }]} numberOfLines={1}>{song.title}</Text>
                                    <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>{song.artist}</Text>
                                </View>
                                {songIsDownloaded && (
                                    <Ionicons name="checkmark-circle" size={20} color="#1DB954" style={styles.downloadedBadge} />
                                )}
                            </View>

                            <TouchableOpacity style={styles.option} onPress={handlePlayNext}>
                                <Ionicons name="play-forward" size={24} color={currentTheme.colors.textSecondary} />
                                <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Reproducir a continuación</Text>
                            </TouchableOpacity>

                            <TouchableOpacity style={styles.option} onPress={handleAddToQueue}>
                                <Ionicons name="list" size={24} color={currentTheme.colors.textSecondary} />
                                <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Añadir a la cola</Text>
                            </TouchableOpacity>

                            {visible && <RemoteSongQueueActions song={song} onComplete={onClose} />}

                            {selection.available && (
                                <TouchableOpacity style={styles.option} accessibilityRole="button" disabled={selection.pending} onPress={selection.run}>
                                    <Ionicons name={selection.saved ? 'bookmark' : 'bookmark-outline'} size={24} color={currentTheme.colors.textSecondary} />
                                    <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>{selection.label}</Text>
                                </TouchableOpacity>
                            )}

                            <TouchableOpacity style={styles.option} onPress={onAddToPlaylist}>
                                <Ionicons name="add-circle-outline" size={24} color={currentTheme.colors.textSecondary} />
                                <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Añadir a playlist</Text>
                            </TouchableOpacity>

                            {song.artistId && (
                                <TouchableOpacity style={styles.option} onPress={handleViewArtist}>
                                    <Ionicons name="person-outline" size={24} color={currentTheme.colors.textSecondary} />
                                    <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Ver artista</Text>
                                </TouchableOpacity>
                            )}

                            {song.albumId && (
                                <TouchableOpacity style={styles.option} onPress={handleViewAlbum}>
                                    <Ionicons name="disc-outline" size={24} color={currentTheme.colors.textSecondary} />
                                    <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Ver álbum</Text>
                                </TouchableOpacity>
                            )}

                            {/* Edit metadata — only for local songs */}
                            {isLocal && (
                                <TouchableOpacity style={styles.option} onPress={handleEditMetadata}>
                                    <Ionicons name="pencil-outline" size={24} color={currentTheme.colors.textSecondary} />
                                    <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Editar metadatos</Text>
                                </TouchableOpacity>
                            )}

                            {songIsDownloaded && downloadAudioNative ? (
                                <TouchableOpacity accessibilityRole="button" style={styles.option} onPress={() => {
                                    onClose();
                                    showSongConversion(song);
                                }}>
                                    <Ionicons name="swap-horizontal-outline" size={24} color={currentTheme.colors.textSecondary} />
                                    <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Convertir calidad</Text>
                                </TouchableOpacity>
                            ) : null}
                            {songIsDownloaded ? (
                                <TouchableOpacity style={styles.option} onPress={handleRemoveDownload}>
                                    <Ionicons name="trash-outline" size={24} color="#ff6b6b" />
                                    <Text style={[styles.optionText, { color: '#ff6b6b' }]}>Eliminar descarga</Text>
                                </TouchableOpacity>
                            ) : (
                                !isLocal && (
                                    <TouchableOpacity
                                        style={styles.option}
                                        onPress={handleDownload}
                                        disabled={isCurrentlyDownloading}
                                    >
                                        {isCurrentlyDownloading ? (
                                            <>
                                                <ActivityIndicator size={24} color="#1DB954" />
                                                <Text style={[styles.optionText, { color: '#1DB954' }]}>Descargando...</Text>
                                            </>
                                        ) : (
                                            <>
                                                <Ionicons name="download-outline" size={24} color={currentTheme.colors.textSecondary} />
                                                <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Descargar</Text>
                                            </>
                                        )}
                                    </TouchableOpacity>
                                )
                            )}
                        </ScrollView>
                    </TouchableWithoutFeedback>
                </View>
            </TouchableWithoutFeedback>
        </Modal>
    );
});

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'flex-end',
    },
    container: {
        backgroundColor: '#282828',
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        flexGrow: 0,
        maxHeight: '90%',
    },
    content: {
        padding: 16,
        paddingBottom: 32,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 24,
        borderBottomWidth: 1,
        borderBottomColor: '#404040',
        paddingBottom: 16,
    },
    headerInfo: {
        marginLeft: 12,
        flex: 1,
    },
    title: {
        color: '#ffffff',
        fontSize: 16,
        fontWeight: 'bold',
    },
    artist: {
        color: '#b3b3b3',
        fontSize: 14,
        marginTop: 4,
    },
    downloadedBadge: {
        marginLeft: 8,
    },
    option: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 16,
    },
    optionText: {
        color: '#ffffff',
        fontSize: 16,
        marginLeft: 16,
    },
});
