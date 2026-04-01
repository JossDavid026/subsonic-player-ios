import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, TouchableWithoutFeedback, FlatList, TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLibraryStore, useConfigStore, useLocalPlaylistStore, useNetworkStore, useAuthStore, useThemeStore } from '../store';
import type { Song } from '../types';

export interface PlaylistSelectModalProps {
    visible: boolean;
    songs: Song[] | null;
    onClose: () => void;
}

export const PlaylistSelectModal: React.FC<PlaylistSelectModalProps> = ({ visible, songs, onClose }) => {
    const { playlists: serverPlaylists, fetchPlaylists, createPlaylist: createServerPlaylist, addSongToPlaylist: addServerSong, addSongsToPlaylist: addServerSongs } = useLibraryStore();
    const { appMode } = useConfigStore();
    const { isOffline } = useNetworkStore();
    const { isReady: isAuthReady, token: authToken } = useAuthStore();
    const {
        playlists: localPlaylists,
        loadPlaylists: loadLocalPlaylists,
        createPlaylist: createLocalPlaylist,
        addSong: addLocalSong,
        addSongs: addLocalSongs,
    } = useLocalPlaylistStore();
    const currentTheme = useThemeStore(state => state.currentTheme);

    const isLocalMode = appMode === 'local' || (appMode === 'tidal' && isOffline);

    const [isCreating, setIsCreating] = useState(false);
    const [newPlaylistName, setNewPlaylistName] = useState('');

    useEffect(() => {
        if (visible) {
            if (isLocalMode) {
                loadLocalPlaylists();
            } else if (appMode !== 'tidal' || (isAuthReady && !!authToken)) {
                fetchPlaylists();
            }
            setIsCreating(false);
            setNewPlaylistName('');
        }
    }, [visible, isLocalMode, appMode, isAuthReady, authToken]);

    if (!songs || songs.length === 0) return null;

    const handleSelectPlaylist = async (playlistId: string) => {
        if (isLocalMode) {
            if (songs.length === 1) {
                await addLocalSong(playlistId, songs[0]);
            } else {
                await addLocalSongs(playlistId, songs);
            }
        } else {
            const songIds = songs.map(s => s.id);
            if (songIds.length === 1) {
                await addServerSong(playlistId, songIds[0]);
            } else {
                await addServerSongs(playlistId, songIds);
            }
        }
        onClose();
    };

    const handleCreatePlaylist = async () => {
        const playlistName = newPlaylistName.trim();
        if (!playlistName) return;
        if (isLocalMode) {
            const newPl = await createLocalPlaylist(playlistName);
            // Immediately add the songs to the newly created playlist
            if (songs.length === 1) {
                await addLocalSong(newPl.id, songs[0]);
            } else {
                await addLocalSongs(newPl.id, songs);
            }
        } else {
            await createServerPlaylist(playlistName);
            await fetchPlaylists();
            const created = useLibraryStore
                .getState()
                .playlists
                .find((p) => p.name === playlistName);
            if (created) {
                const songIds = songs.map((s) => s.id);
                if (songIds.length === 1) {
                    await addServerSong(created.id, songIds[0]);
                } else if (songIds.length > 1) {
                    await addServerSongs(created.id, songIds);
                }
            }
        }
        setIsCreating(false);
        setNewPlaylistName('');
        onClose();
    };

    const displayPlaylists = isLocalMode
        ? localPlaylists.map(lp => ({ id: lp.id, name: lp.name, songCount: lp.songs.length }))
        : serverPlaylists.map(p => ({ id: p.id, name: p.name, songCount: p.songCount }));

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
            <TouchableWithoutFeedback onPress={onClose}>
                <View style={styles.overlay}>
                    <TouchableWithoutFeedback>
                        <View style={[styles.container, { backgroundColor: currentTheme.colors.surface }]}>
                            <View style={styles.header}>
                                <Text style={[styles.title, { color: currentTheme.colors.text }]}>Añadir a playlist</Text>
                                <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
                                    <Ionicons name="close" size={24} color={currentTheme.colors.text} />
                                </TouchableOpacity>
                            </View>

                            {isCreating ? (
                                <View style={styles.createContainer}>
                                    <TextInput
                                        style={[styles.input, { backgroundColor: currentTheme.colors.background, color: currentTheme.colors.text }]}
                                        placeholder="Nombre de la nueva playlist"
                                        placeholderTextColor={currentTheme.colors.textSecondary}
                                        value={newPlaylistName}
                                        onChangeText={setNewPlaylistName}
                                        autoFocus
                                    />
                                    <View style={styles.createActions}>
                                        <TouchableOpacity style={styles.cancelButton} onPress={() => setIsCreating(false)}>
                                            <Text style={[styles.cancelButtonText, { color: currentTheme.colors.textSecondary }]}>Cancelar</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity style={[styles.saveButton, { backgroundColor: currentTheme.colors.primary }]} onPress={handleCreatePlaylist}>
                                            <Text style={[styles.saveButtonText, { color: currentTheme.colors.black }]}>Guardar</Text>
                                        </TouchableOpacity>
                                    </View>
                                </View>
                            ) : (
                                <>
                                    <TouchableOpacity style={[styles.createOption, { borderBottomColor: currentTheme.colors.textSecondary + '33' }]} onPress={() => setIsCreating(true)}>
                                        <View style={[styles.createIcon, { backgroundColor: currentTheme.colors.background }]}>
                                            <Ionicons name="add" size={24} color={currentTheme.colors.text} />
                                        </View>
                                        <Text style={[styles.createOptionText, { color: currentTheme.colors.text }]}>Nueva playlist</Text>
                                    </TouchableOpacity>

                                    <FlatList
                                        data={displayPlaylists}
                                        keyExtractor={(item, index) => `${item.id}-${index}`}
                                        renderItem={({ item }) => (
                                            <TouchableOpacity style={styles.playlistItem} onPress={() => handleSelectPlaylist(item.id)}>
                                                <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>{item.name}</Text>
                                                <Text style={[styles.playlistCount, { color: currentTheme.colors.textSecondary }]}>
                                                    {item.songCount >= 0 ? `${item.songCount} canciones` : 'Canciones: —'}
                                                </Text>
                                            </TouchableOpacity>
                                        )}
                                        style={styles.list}
                                        ListEmptyComponent={
                                            <View style={styles.emptyContainer}>
                                                <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>No hay playlists. Crea una nueva.</Text>
                                            </View>
                                        }
                                    />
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
        height: '70%',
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
    createOption: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 12,
        borderBottomWidth: 1,
        borderBottomColor: '#282828',
        marginBottom: 8,
    },
    createIcon: {
        width: 48,
        height: 48,
        backgroundColor: '#282828',
        justifyContent: 'center',
        alignItems: 'center',
        borderRadius: 4,
    },
    createOptionText: {
        color: '#ffffff',
        fontSize: 16,
        marginLeft: 12,
    },
    list: {
        flex: 1,
    },
    playlistItem: {
        paddingVertical: 12,
    },
    playlistName: {
        color: '#ffffff',
        fontSize: 16,
        marginBottom: 4,
    },
    playlistCount: {
        color: '#b3b3b3',
        fontSize: 14,
    },
    createContainer: {
        marginTop: 16,
    },
    input: {
        backgroundColor: '#282828',
        color: '#ffffff',
        padding: 16,
        borderRadius: 8,
        fontSize: 16,
        marginBottom: 16,
    },
    createActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 16,
    },
    cancelButton: {
        paddingTop: 12,
        paddingBottom: 12,
        paddingLeft: 24,
        paddingRight: 24,
    },
    cancelButtonText: {
        color: '#ffffff',
        fontSize: 16,
        fontWeight: '500',
    },
    saveButton: {
        backgroundColor: '#B22222',
        paddingTop: 12,
        paddingBottom: 12,
        paddingLeft: 24,
        paddingRight: 24,
        borderRadius: 24,
    },
    saveButtonText: {
        color: '#ffffff',
        fontSize: 16,
        fontWeight: 'bold',
    },
    emptyContainer: {
        paddingVertical: 32,
        alignItems: 'center',
    },
    emptyText: {
        color: '#b3b3b3',
        fontSize: 14,
    },
});
