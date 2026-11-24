import { requestSongDownload } from './downloadQualityDialog';
import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, TouchableWithoutFeedback, TextInput, Alert, Image, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useLibraryStore, useDownloadStore, useThemeStore } from '../store';
import { useLocalPlaylistStore } from '../store/localPlaylistStore';
import type { Playlist, Song } from '../types';
import { subsonicApi } from '../api/subsonic';
import { getPlaylistDuplicateIndices } from '../utils/playlistDedupe';
import { CacheManager } from '../services/CacheManager';

function isDirectImageUri(value?: string | null): boolean {
    if (!value) return false;
    return value.startsWith('http://') || value.startsWith('https://') || value.startsWith('file://') || value.startsWith('content://') || value.startsWith('/') || value.startsWith('data:');
}

interface Props {
    visible: boolean;
    playlist: Playlist | null;
    onClose: () => void;
    onDeleted?: () => void;
    onAddSongs?: () => void;
    songs?: Song[];
}

export const PlaylistEditModal: React.FC<Props> = ({ visible, playlist, onClose, onDeleted, onAddSongs, songs }) => {
    const { updatePlaylistName, deletePlaylist, setCustomPlaylistImage, customPlaylistImages, removeDuplicateSongsFromPlaylist } = useLibraryStore();
    const { renamePlaylist: renameLocalPlaylist, deletePlaylist: deleteLocalPlaylist, dedupePlaylist } = useLocalPlaylistStore();
    const { downloadPlaylist, removeDownload, isDownloaded, playlistDownloadProgress, cancelPlaylistDownload } = useDownloadStore();
    const currentTheme = useThemeStore(state => state.currentTheme);
    const [isEditing, setIsEditing] = useState(false);
    const [newName, setNewName] = useState('');

    useEffect(() => {
        if (visible && playlist) {
            setNewName(playlist.name);
            setIsEditing(false);
        }
    }, [visible, playlist]);

    if (!playlist) return null;
    const isLocalPlaylist = playlist.id.startsWith('local-playlist-');

    const isDownloadingThisPlaylist = playlistDownloadProgress?.playlistId === playlist.id;

    // Check if all songs in the playlist are downloaded
    const allSongsDownloaded = songs && songs.length > 0 && songs.every((s) => isDownloaded(s.id));
    const someSongsDownloaded = songs && songs.some((s) => isDownloaded(s.id));

    const handleSaveName = async () => {
        if (newName.trim() && newName !== playlist.name) {
            if (isLocalPlaylist) {
                await renameLocalPlaylist(playlist.id, newName.trim());
            } else {
                await updatePlaylistName(playlist.id, newName.trim());
            }
            onClose();
        } else {
            setIsEditing(false);
        }
    };

    const handleDelete = () => {
        Alert.alert(
            "Eliminar Playlist",
            `¿Estás seguro de que deseas eliminar la playlist "${playlist.name}"?`,
            [
                { text: "Cancelar", style: "cancel" },
                {
                    text: "Eliminar",
                    style: "destructive",
                    onPress: async () => {
                        if (isLocalPlaylist) {
                            await deleteLocalPlaylist(playlist.id);
                        } else {
                            await deletePlaylist(playlist.id);
                        }
                        onClose();
                        if (onDeleted) onDeleted();
                    }
                }
            ]
        );
    };

    const handlePickImage = async () => {
        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.8,
        });

        if (!result.canceled && result.assets && result.assets.length > 0) {
            await setCustomPlaylistImage(playlist.id, result.assets[0].uri);
        }
    };

    const handleRemoveImage = async () => {
        await setCustomPlaylistImage(playlist.id, null);
    };

    const handleDownloadPlaylist = async () => {
        if (!songs || songs.length === 0) {
            // If songs weren't passed, fetch them
            try {
                const { songs: playlistSongs } = await subsonicApi.getPlaylist(playlist.id);
                onClose();
                await requestSongDownload(playlistSongs, quality => downloadPlaylist(playlist, playlistSongs, { quality }));
            } catch (error) {
                console.error('Error fetching playlist songs for download:', error);
            }
        } else {
            onClose();
            await requestSongDownload(songs, quality => downloadPlaylist(playlist, songs, { quality }));
        }
    };

    const handleRemovePlaylistDownloads = () => {
        if (!songs) return;
        Alert.alert(
            "Eliminar descargas",
            `¿Eliminar todas las descargas de "${playlist.name}"?`,
            [
                { text: "Cancelar", style: "cancel" },
                {
                    text: "Eliminar",
                    style: "destructive",
                    onPress: async () => {
                        for (const song of songs) {
                            if (isDownloaded(song.id)) {
                                await removeDownload(song.id);
                            }
                        }
                        useDownloadStore.getState().removePlaylistDownload(playlist.id);
                        onClose();
                    }
                }
            ]
        );
    };

    const handleCancelDownload = () => {
        cancelPlaylistDownload();
    };

    const handleRemoveDuplicates = () => {
        if (!songs || songs.length === 0) {
            Alert.alert('Sin canciones', 'No hay canciones cargadas en esta playlist.');
            return;
        }
        const dupIndices = getPlaylistDuplicateIndices(songs);
        if (dupIndices.length === 0) {
            Alert.alert('Sin duplicados', 'No se encontraron canciones duplicadas.');
            return;
        }
        Alert.alert(
            'Eliminar duplicados',
            `Se quitarán ${dupIndices.length} entradas repetidas: mismo id, mismo título+artista+duración, o preview corto (≈30s) cuando ya existe la versión larga del mismo tema.`,
            [
                { text: 'Cancelar', style: 'cancel' },
                {
                    text: 'Eliminar duplicados',
                    style: 'destructive',
                    onPress: async () => {
                        try {
                            let removed: number;
                            if (isLocalPlaylist) {
                                removed = await dedupePlaylist(playlist.id);
                            } else {
                                removed = await removeDuplicateSongsFromPlaylist(playlist.id, songs);
                            }
                            if (removed > 0) {
                                Alert.alert('Listo', `Se eliminaron ${removed} duplicado(s).`);
                            }
                            onClose();
                        } catch (e) {
                            console.error('[PlaylistEdit] dedupe failed:', e);
                            Alert.alert('Error', 'No se pudieron eliminar los duplicados.');
                        }
                    },
                },
            ]
        );
    };

    const customImage = customPlaylistImages[playlist?.id || ''] || playlist?.coverArt;
    const resolvedPlaylistImage =
        playlist?.id && isDirectImageUri(customImage)
            ? (CacheManager.getPlaylistCoverUri(playlist.id, customImage || null) || customImage)
            : customImage;

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
            <TouchableWithoutFeedback onPress={onClose}>
                <View style={styles.overlay}>
                    <TouchableWithoutFeedback>
                        <View style={[styles.container, { backgroundColor: currentTheme.colors.surface }]}>
                            <View style={styles.header}>
                                <Text style={[styles.title, { color: currentTheme.colors.text }]}>Opciones de Playlist</Text>
                                <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
                                    <Ionicons name="close" size={24} color={currentTheme.colors.text} />
                                </TouchableOpacity>
                            </View>

                            {isEditing ? (
                                <View style={styles.editContainer}>
                                    <TextInput
                                        style={[styles.input, { backgroundColor: currentTheme.colors.background, color: currentTheme.colors.text }]}
                                        value={newName}
                                        onChangeText={setNewName}
                                        placeholder="Nombre de la playlist"
                                        placeholderTextColor={currentTheme.colors.textSecondary}
                                        autoFocus
                                        selectionColor={currentTheme.colors.primary}
                                    />
                                    <View style={styles.actions}>
                                        <TouchableOpacity style={styles.cancelButton} onPress={() => setIsEditing(false)}>
                                            <Text style={[styles.cancelButtonText, { color: currentTheme.colors.textSecondary }]}>Cancelar</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity style={[styles.saveButton, { backgroundColor: currentTheme.colors.primary }]} onPress={handleSaveName}>
                                            <Text style={[styles.saveButtonText, { color: currentTheme.colors.black }]}>Guardar</Text>
                                        </TouchableOpacity>
                                    </View>
                                </View>
                            ) : (
                                <>
                                    <View style={[styles.playlistInfo, { borderBottomColor: currentTheme.colors.textSecondary + '33' }]}>
                                        {resolvedPlaylistImage ? (
                                            <Image source={{ uri: resolvedPlaylistImage }} style={styles.customImage} />
                                        ) : (
                                            <Ionicons name="musical-notes" size={48} color={currentTheme.colors.textSecondary} />
                                        )}
                                        <Text style={[styles.playlistName, { color: currentTheme.colors.text }]} numberOfLines={2}>{playlist.name}</Text>
                                    </View>

                                    <TouchableOpacity style={styles.option} onPress={() => setIsEditing(true)}>
                                        <Ionicons name="pencil" size={24} color={currentTheme.colors.text} />
                                        <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Renombrar playlist</Text>
                                    </TouchableOpacity>

                                    <TouchableOpacity style={styles.option} onPress={handlePickImage}>
                                        <Ionicons name="image" size={24} color={currentTheme.colors.text} />
                                        <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Cambiar imagen de portada</Text>
                                    </TouchableOpacity>

                                    {/* Add songs custom option */}
                                    <TouchableOpacity style={styles.option} onPress={() => {
                                        if (onAddSongs) {
                                            onClose();
                                            onAddSongs();
                                        }
                                    }}>
                                        <Ionicons name="add-circle-outline" size={24} color={currentTheme.colors.text} />
                                        <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Añadir canciones</Text>
                                    </TouchableOpacity>

                                    <TouchableOpacity style={styles.option} onPress={handleRemoveDuplicates}>
                                        <Ionicons name="copy-outline" size={24} color={currentTheme.colors.text} />
                                        <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Detectar duplicados y eliminar</Text>
                                    </TouchableOpacity>

                                    {Boolean(customImage) && (
                                        <TouchableOpacity style={styles.option} onPress={handleRemoveImage}>
                                            <Ionicons name="trash-outline" size={24} color={currentTheme.colors.text} />
                                            <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>Quitar imagen personalizada</Text>
                                        </TouchableOpacity>
                                    )}

                                    {/* Download playlist options */}
                                    {isDownloadingThisPlaylist ? (
                                        <TouchableOpacity style={styles.option} onPress={handleCancelDownload}>
                                            <ActivityIndicator size={24} color="#1DB954" />
                                            <View style={styles.downloadProgressContainer}>
                                                <Text style={[styles.optionText, { color: '#1DB954' }]}>
                                                    Descargando {playlistDownloadProgress.completed}/{playlistDownloadProgress.total}
                                                </Text>
                                                <Text style={[styles.downloadProgressSong, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                                                    {playlistDownloadProgress.currentSongTitle}
                                                </Text>
                                            </View>
                                        </TouchableOpacity>
                                    ) : allSongsDownloaded ? (
                                        <TouchableOpacity style={styles.option} onPress={handleRemovePlaylistDownloads}>
                                            <Ionicons name="cloud-done" size={24} color="#1DB954" />
                                            <Text style={[styles.optionText, { color: '#1DB954' }]}>Eliminar descargas de playlist</Text>
                                        </TouchableOpacity>
                                    ) : (
                                        <TouchableOpacity style={styles.option} onPress={handleDownloadPlaylist}>
                                            <Ionicons name="download-outline" size={24} color={currentTheme.colors.text} />
                                            <Text style={[styles.optionText, { color: currentTheme.colors.text }]}>
                                                {someSongsDownloaded ? 'Descargar canciones restantes' : 'Descargar playlist'}
                                            </Text>
                                        </TouchableOpacity>
                                    )}

                                    <TouchableOpacity style={styles.optionDestructive} onPress={handleDelete}>
                                        <Ionicons name="trash" size={24} color="#B22222" />
                                        <Text style={[styles.optionTextDestructive, { color: '#B22222' }]}>Eliminar playlist</Text>
                                    </TouchableOpacity>
                                </>
                            )}
                        </View>
                    </TouchableWithoutFeedback>
                </View>
            </TouchableWithoutFeedback>
        </Modal>
    );
};

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'flex-end',
    },
    container: {
        backgroundColor: '#121212',
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        padding: 16,
        paddingBottom: 32,
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 16,
    },
    title: {
        color: '#ffffff',
        fontSize: 18,
        fontWeight: 'bold',
    },
    playlistInfo: {
        alignItems: 'center',
        paddingVertical: 16,
        borderBottomWidth: 1,
        borderBottomColor: '#282828',
        marginBottom: 8,
    },
    customImage: {
        width: 100,
        height: 100,
        borderRadius: 8,
    },
    playlistName: {
        color: '#ffffff',
        fontSize: 20,
        fontWeight: 'bold',
        marginTop: 12,
        textAlign: 'center',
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
    optionDestructive: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 16,
    },
    optionTextDestructive: {
        color: '#B22222',
        fontSize: 16,
        marginLeft: 16,
    },
    downloadProgressContainer: {
        marginLeft: 16,
        flex: 1,
    },
    downloadProgressSong: {
        color: '#b3b3b3',
        fontSize: 12,
        marginTop: 2,
    },
    editContainer: {
        marginTop: 8,
    },
    input: {
        backgroundColor: '#282828',
        color: '#ffffff',
        padding: 16,
        borderRadius: 8,
        fontSize: 18,
        marginBottom: 16,
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 16,
    },
    cancelButton: {
        paddingVertical: 12,
        paddingHorizontal: 24,
    },
    cancelButtonText: {
        color: '#ffffff',
        fontSize: 16,
        fontWeight: '500',
    },
    saveButton: {
        backgroundColor: '#B22222',
        paddingVertical: 12,
        paddingHorizontal: 24,
        borderRadius: 24,
    },
    saveButtonText: {
        color: '#ffffff',
        fontSize: 16,
        fontWeight: 'bold',
    },
});

export default PlaylistEditModal;
