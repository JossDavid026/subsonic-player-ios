import { FastDraggableList } from '../components/fastScroll/FastLists';
import { usePlaylistCsvCompare } from '../components/PlaylistCsvCompare';
import { usePersonalLibraryStore } from '../store/personalLibraryStore';
import { LibraryRequestError, type LibraryPlaylist } from '../api/personalLibrary';
import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
    ActivityIndicator,
    View,
    Text,
    StyleSheet,
    TouchableOpacity,
    Modal,
    TouchableWithoutFeedback,
    Image,
    TextInput,
    ScrollView,
    Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useLibraryStore, useThemeStore, useConfigStore, useModalStore, useDownloadStore, useNetworkStore, useLocalPlaylistStore, useDialogStore } from '../store';
import { EmptyStateCard, SongItem, PlaylistEditModal, PlaylistAddSongsModal } from '../components';
import type { Song, Playlist } from '../types';
import { subsonicApi } from '../api/subsonic';
import { getPlaylistDuplicateIndices, getPlaylistDuplicatePreview } from '../utils/playlistDedupe';
import { useLocalMetadataStore } from '../store/localMetadataStore';
import { CacheManager } from '../services/CacheManager';
import type { DialogAction } from '../store/dialogStore';
import { getOnPrimaryColor, withOpacity } from '../theme/chrome';
import { PlaylistSnakeModal } from '../components/PlaylistSnakeModal';
import { RemoteSongQueueActions } from '../components/RemoteSongQueueActions';
import { PlaylistStemsPanel } from '../features/automix/PlaylistStemsPanel';
import { offlineStems } from '../features/automix/stemsNative';
import { requestPlaylistDownload, showPlaylistConversion } from '../components/downloadQualityDialog';
import { downloadAudioNative } from '../services/downloadAudioNative';
import { qualityLabel } from '../services/downloadQuality';

function isDirectImageUri(value?: string | null): boolean {
    if (!value) return false;
    return value.startsWith('http://') || value.startsWith('https://') || value.startsWith('file://') || value.startsWith('content://') || value.startsWith('/') || value.startsWith('data:');
}

interface PlaylistDetailScreenProps {
    navigation?: any;
    route?: { params?: { playlistId: string; playlistName: string } };
}

export const PlaylistDetailScreen: React.FC<PlaylistDetailScreenProps> = ({ navigation, route }) => {
    const playlistId = route?.params?.playlistId;
    const playlistName = route?.params?.playlistName;

    const [playlist, setPlaylist] = useState<LibraryPlaylist | null>(null);
    const [showImportReport, setShowImportReport] = useState(false);
    const [songs, setSongs] = useState<Song[]>([]);
    const csvComparison = usePlaylistCsvCompare(songs);
    const [changingSharing, setChangingSharing] = useState(false);
    const connectionKey = usePersonalLibraryStore(state => state.connectionKey);
    const readOnly = !playlist || playlist.ownedByAccount === false;
    const handleSharing = async () => {
        if (!playlist?.ownedByAccount || !playlistId || changingSharing) return;
        setChangingSharing(true);
        try {
            await subsonicApi.setPlaylistShared(playlistId, !playlist.public);
            await loadPlaylistDetails();
        } catch {
            showMessage('No se pudo cambiar la visibilidad', 'Vuelve a intentarlo.');
        } finally {
            setChangingSharing(false);
        }
    };
    const [isLoading, setIsLoading] = useState(true);
    const [isEditModalVisible, setIsEditModalVisible] = useState(false);
    const [snakeVisible, setSnakeVisible] = useState(false);
    const [playlistStemsOpen, setPlaylistStemsOpen] = useState(false);
    const [isAddSongsModalVisible, setIsAddSongsModalVisible] = useState(false);
    const [isSelectionMode, setIsSelectionMode] = useState(false);
    const [selectedSongIds, setSelectedSongIds] = useState<string[]>([]);
    const [songOptionsContext, setSongOptionsContext] = useState<{ song: Song; index: number } | null>(null);
    const [filterQuery, setFilterQuery] = useState('');
    const [isReorderMode, setIsReorderMode] = useState(false);
    const [isBatchEditVisible, setIsBatchEditVisible] = useState(false);
    const [batchArtist, setBatchArtist] = useState('');
    const [batchAlbum, setBatchAlbum] = useState('');
    const [batchGenre, setBatchGenre] = useState('');
    const [batchYear, setBatchYear] = useState('');

    const { playSong } = usePlayerStore();
    const { customPlaylistImages, removeSongFromPlaylist, removeDuplicateSongsFromPlaylist, reorderPlaylistSongs } = useLibraryStore();
    const setOptionsModalSong = useModalStore(state => state.setOptionsModalSong);
    const { currentTheme } = useThemeStore();
    const showActionSheet = useDialogStore(state => state.showActionSheet);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showMessage = useDialogStore(state => state.showMessage);
    const setSongOverride = useLocalMetadataStore(state => state.setSongOverride);
    const { isOffline } = useNetworkStore();
    const { appMode } = useConfigStore();
    const { downloadedPlaylists, downloadedSongs, playlistConversionProgress, refreshCachedPlaylistIfAny } = useDownloadStore();
    const {
        playlists: localPlaylists,
        loadPlaylists: loadLocalPlaylists,
        renamePlaylist: renameLocalPlaylist,
        deletePlaylist: deleteLocalPlaylist,
        removeSongAtIndex: removeLocalSongAtIndex,
        reorderSongs: reorderLocalSongs,
        toPlaylist: localToPlaylist,
    } = useLocalPlaylistStore();

    const isLocalMode = isOffline || appMode === 'local';
    const isPureLocalMode = appMode === 'local';
    const resolvedPlaylistCover =
        playlistId && isDirectImageUri(customPlaylistImages[playlistId] || playlist?.coverArt)
            ? (CacheManager.getPlaylistCoverUri(playlistId, customPlaylistImages[playlistId] || playlist?.coverArt || null)
                || customPlaylistImages[playlistId]
                || playlist?.coverArt)
            : (playlistId ? customPlaylistImages[playlistId] : undefined) || playlist?.coverArt;

    // Rename state for local playlists
    const [isRenaming, setIsRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState('');

    useEffect(() => {
        if (isPureLocalMode) {
            loadLocalPlaylists();
        }
        setPlaylist(null);
        setSongs([]);
        setIsEditModalVisible(false);
        setIsReorderMode(false);
        setIsSelectionMode(false);
        setPlaylistStemsOpen(false);
        setSongOptionsContext(null);
        void loadPlaylistDetails();
    }, [playlistId, isPureLocalMode, connectionKey, isOffline]);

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

        const isCurrent = () => usePersonalLibraryStore.getState().connectionKey === connectionKey;
        if (!isCurrent()) return;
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
                if (isCurrent()) {
                    setPlaylist(playlistData);
                    setSongs(playlistSongs);
                }
            }
        } catch (error) {
            if (!isCurrent()) return;
            if (error instanceof LibraryRequestError && ['not_found', 'library_connection_changed', 'navidrome_credentials_missing'].includes(error.code)) {
                setPlaylist(null);
                setSongs([]);
                return;
            }
            console.error('Error loading playlist from API, checking offline cache...', error);
            // Fallback to offline downloaded version if available
            const offlinePlaylists = useDownloadStore.getState().downloadedPlaylists;
            if (offlinePlaylists && offlinePlaylists[playlistId]) {
                setPlaylist(offlinePlaylists[playlistId].playlist);
                setSongs(offlinePlaylists[playlistId].songs);
            }
        } finally {
            if (isCurrent()) setIsLoading(false);
        }
    };

    // When offline (cloud mode), filter to only downloaded songs
    // In pure local mode, show all songs (they're already local files)
    const displaySongs = useMemo(() => {
        if (isPureLocalMode) return songs;
        if (!isLocalMode) return songs;
        return songs.filter(s => !!downloadedSongs[s.id]);
    }, [songs, isLocalMode, isPureLocalMode, downloadedSongs]);

    const filteredSongs = useMemo(() => {
        const q = filterQuery.trim().toLowerCase();
        if (!q) return displaySongs;
        return displaySongs.filter((song) =>
            song.title.toLowerCase().includes(q) ||
            song.artist.toLowerCase().includes(q) ||
            song.album.toLowerCase().includes(q)
        );
    }, [displaySongs, filterQuery]);

    const comment = playlist?.id === playlistId ? playlist?.comment : undefined;
    const importReport = /^(En esta playlist faltan ficheros|Coincidencias ambiguas|Errores de servicio) \(/.test(comment || '')
        ? comment : undefined;

    useEffect(() => setShowImportReport(false), [playlistId]);

    const duplicateIndices = useMemo(() => getPlaylistDuplicateIndices(songs), [songs]);
    const duplicatePreview = useMemo(() => getPlaylistDuplicatePreview(songs), [songs]);
    const duplicateSongIds = useMemo(() => {
        const ids = new Set<string>();
        duplicatePreview.forEach((item) => {
            ids.add(item.removeSong.id);
            ids.add(item.keepSong.id);
        });
        return ids;
    }, [duplicatePreview]);

    const canPersistReorder = isPureLocalMode || !isLocalMode;

    const handlePlayAll = () => {
        if (filteredSongs.length > 0) {
            playSong(filteredSongs[0], filteredSongs);
        }
    };

    const handleShufflePlay = () => {
        if (filteredSongs.length > 0) {
            const shuffled = [...filteredSongs].sort(() => Math.random() - 0.5);
            playSong(shuffled[0], shuffled);
        }
    };

    const handleSongPress = (song: Song) => {
        if (isSelectionMode) {
            setSelectedSongIds((prev) => (
                prev.includes(song.id) ? prev.filter((id) => id !== song.id) : [...prev, song.id]
            ));
            return;
        }
        playSong(song, filteredSongs);
    };

    const exitSelectionMode = () => {
        setIsSelectionMode(false);
        setSelectedSongIds([]);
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

    const resolveServerTrackIndex = (row: Song): number => {
        // Misma referencia que en `songs` (p. ej. fila del FlatList = elemento filtrado de `songs`)
        const byRef = songs.indexOf(row);
        if (byRef >= 0) return byRef;
        // Objetos recreados (poco frecuente): primera coincidencia por id
        return songs.findIndex((s) => s.id === row.id);
    };

    const handleRemoveFromPlaylist = (song: Song, index: number) => {
        showConfirm({
            title: 'Eliminar de la playlist',
            message: `¿Estas seguro de que deseas eliminar "${song.title}" de la playlist?`,
            actions: [
                { label: 'Cancelar', variant: 'cancel' },
                {
                    label: 'Eliminar',
                    variant: 'danger',
                    onPress: async () => {
                        if (!playlistId) return;
                        if (isPureLocalMode) {
                            const trackIndex = resolveServerTrackIndex(song);
                            await removeLocalSongAtIndex(playlistId, trackIndex >= 0 ? trackIndex : index);
                            return;
                        }
                        if (isLocalMode && !isPureLocalMode) {
                            showMessage(
                                'Sin conexion',
                                'Para quitar canciones de la playlist en el servidor, necesitas conexion. En modo offline solo puedes gestionar playlists locales.'
                            );
                            return;
                        }
                        const trackIndex = resolveServerTrackIndex(song);
                        const idx = trackIndex >= 0 ? trackIndex : index;
                        const ok = await removeSongFromPlaylist(playlistId, idx);
                        if (ok) {
                            await refreshCachedPlaylistIfAny(playlistId);
                            loadPlaylistDetails();
                        } else {
                            showMessage(
                                'Error',
                                'No se pudo eliminar la cancion en el servidor. Comprueba la conexion y que la playlist siga existiendo.'
                            );
                        }
                    }
                }
            ]
        });
    };

    const handleDeleteLocalPlaylist = () => {
        showConfirm({
            title: 'Eliminar playlist',
            message: `¿Eliminar la playlist "${playlist?.name}"?`,
            actions: [
                { label: 'Cancelar', variant: 'cancel' },
                {
                    label: 'Eliminar',
                    variant: 'danger',
                    onPress: async () => {
                        if (playlistId) {
                            await deleteLocalPlaylist(playlistId);
                            navigation?.goBack();
                        }
                    }
                }
            ]
        });
    };

    const handleRenameLocalPlaylist = async () => {
        if (renameValue.trim() && playlistId) {
            await renameLocalPlaylist(playlistId, renameValue.trim());
            setIsRenaming(false);
        }
    };

    const handleSongOptions = (song: Song, index: number) => {
        if (readOnly) {
            setOptionsModalSong(song);
            return;
        }
        setSongOptionsContext({ song, index });
    };

    const handleSelectAllFiltered = () => {
        setSelectedSongIds(filteredSongs.map((song) => song.id));
    };

    const selectedSongs = useMemo(
        () => songs.filter((song) => selectedSongIds.includes(song.id)),
        [selectedSongIds, songs]
    );

    const handleDeduplicate = () => {
        if (!playlistId) return;
        if (duplicatePreview.length === 0) {
            showMessage('Sin duplicados', 'No se encontraron canciones repetidas en esta playlist.');
            return;
        }

        const previewText = duplicatePreview
            .slice(0, 5)
            .map((item) => {
                const reason =
                    item.reason === 'preview_vs_full'
                        ? 'preview corta vs version completa'
                        : item.reason === 'same_id'
                            ? 'misma cancion repetida'
                            : 'mismo titulo, artista y duracion';
                return `• ${item.removeSong.title} -> se conserva ${item.keepSong.title} (${reason})`;
            })
            .join('\n');

        showConfirm({
            title: 'Eliminar duplicados',
            message: `Se detectaron ${duplicatePreview.length} entradas duplicadas.\n\n${previewText}${duplicatePreview.length > 5 ? '\n• ...' : ''}`,
            actions: [
                { label: 'Cancelar', variant: 'cancel' },
                {
                    label: 'Deduplicar',
                    variant: 'danger',
                    onPress: async () => {
                        let removed = 0;
                        if (isPureLocalMode) {
                            removed = await useLocalPlaylistStore.getState().dedupePlaylist(playlistId);
                        } else if (!isLocalMode) {
                            removed = await removeDuplicateSongsFromPlaylist(playlistId, songs);
                            if (removed > 0) {
                                await refreshCachedPlaylistIfAny(playlistId);
                                await loadPlaylistDetails();
                            }
                        } else {
                            showMessage('Sin conexion', 'Para deduplicar playlists del servidor necesitas conexión.');
                            return;
                        }
                        showMessage('Listo', `Se eliminaron ${removed} duplicado(s).`);
                    },
                },
            ],
        });
    };

    const handleDragEnd = useCallback(async ({ data, from, to }: { data: Song[]; from: number; to: number }) => {
        if (from === to || !playlistId) return;

        if (!canPersistReorder) {
            showMessage('Sin conexion', 'Para reordenar playlists del servidor necesitas conexión.');
            setIsReorderMode(false);
            return;
        }

        if (filterQuery.trim()) {
            showMessage('Filtro activo', 'Quita el filtro antes de reordenar para evitar mover una lista parcial.');
            return;
        }

        if (isPureLocalMode) {
            await reorderLocalSongs(playlistId, from, to);
            return;
        }

        const ok = await reorderPlaylistSongs(playlistId, songs, from, to);
        if (ok) {
            await refreshCachedPlaylistIfAny(playlistId);
            await loadPlaylistDetails();
        } else {
            showMessage('Error', 'No se pudo guardar el nuevo orden de la playlist.');
        }
    }, [canPersistReorder, filterQuery, isPureLocalMode, loadPlaylistDetails, playlistId, refreshCachedPlaylistIfAny, reorderLocalSongs, reorderPlaylistSongs, showMessage, songs]);

    const moveSelectedBlock = useCallback(async (target: 'top' | 'bottom') => {
        if (!playlistId || selectedSongIds.length === 0) return;
        if (!canPersistReorder) {
            showMessage('Sin conexion', 'Para mover canciones en playlists del servidor necesitas conexión.');
            return;
        }
        if (filterQuery.trim()) {
            showMessage('Filtro activo', 'Quita el filtro antes de mover la selección para evitar resultados inesperados.');
            return;
        }
        const selectedSet = new Set(selectedSongIds);
        const selectedBlock = songs.filter((song) => selectedSet.has(song.id));
        const remaining = songs.filter((song) => !selectedSet.has(song.id));
        const reordered = target === 'top' ? [...selectedBlock, ...remaining] : [...remaining, ...selectedBlock];
        if (reordered.length !== songs.length) return;

        if (isPureLocalMode) {
            const currentSongs = [...songs];
            for (let i = 0; i < reordered.length; i++) {
                const desiredId = reordered[i].id;
                const fromIndex = currentSongs.findIndex((song) => song.id === desiredId);
                if (fromIndex !== i) {
                    await reorderLocalSongs(playlistId, fromIndex, i);
                    const [moved] = currentSongs.splice(fromIndex, 1);
                    currentSongs.splice(i, 0, moved);
                }
            }
            exitSelectionMode();
            return;
        }

        try {
            const removeIndexes = songs.map((_, idx) => idx).sort((a, b) => b - a);
            await subsonicApi.updatePlaylist(playlistId, undefined, undefined, undefined, removeIndexes);
            await subsonicApi.updatePlaylist(playlistId, reordered.map((song) => song.id));
            await refreshCachedPlaylistIfAny(playlistId);
            await loadPlaylistDetails();
            showMessage('Listo', target === 'top' ? 'Selección movida al inicio.' : 'Selección movida al final.');
            exitSelectionMode();
        } catch {
            showMessage('Error', 'No se pudo mover la selección.');
        }
    }, [canPersistReorder, exitSelectionMode, filterQuery, isPureLocalMode, loadPlaylistDetails, playlistId, refreshCachedPlaylistIfAny, reorderLocalSongs, reorderPlaylistSongs, selectedSongIds, showMessage, songs]);

    const handleOpenBatchEdit = () => {
        if (!isPureLocalMode) {
            showMessage('Solo local', 'La edición por lote está disponible primero para playlists locales.');
            return;
        }
        if (selectedSongs.length === 0) {
            showMessage('Sin selección', 'Selecciona al menos una canción.');
            return;
        }
        setBatchArtist('');
        setBatchAlbum('');
        setBatchGenre('');
        setBatchYear('');
        setIsBatchEditVisible(true);
    };

    const handleApplyBatchEdit = async () => {
        if (selectedSongs.length === 0) {
            setIsBatchEditVisible(false);
            return;
        }
        const parsedYear = batchYear.trim() ? parseInt(batchYear.trim(), 10) || undefined : undefined;
        for (const song of selectedSongs) {
            await setSongOverride(song.id, {
                artist: batchArtist.trim() || undefined,
                album: batchAlbum.trim() || undefined,
                genre: batchGenre.trim() || undefined,
                year: parsedYear,
            });
        }
        useLibraryStore.getState().applyLocalMetadataOverrides();
        setIsBatchEditVisible(false);
        showMessage('Cambios aplicados', `Se actualizaron ${selectedSongs.length} canción(es).`);
    };

    const handleDeleteSelected = () => {
        if (!playlistId || selectedSongIds.length === 0) return;
        showConfirm({
            title: 'Eliminar seleccion',
            message: `¿Eliminar ${selectedSongIds.length} cancion(es) de la playlist?`,
            actions: [
                { label: 'Cancelar', variant: 'cancel' },
                {
                    label: 'Eliminar',
                    variant: 'danger',
                    onPress: async () => {
                        if (isLocalMode && !isPureLocalMode) {
                            showMessage('Sin conexion', 'Para quitar canciones del servidor necesitas conexion.');
                            return;
                        }
                        const indexes = songs
                            .map((s, idx) => ({ id: s.id, idx }))
                            .filter((x) => selectedSongIds.includes(x.id))
                            .map((x) => x.idx)
                            .sort((a, b) => b - a);
                        if (indexes.length === 0) {
                            exitSelectionMode();
                            return;
                        }

                        if (isPureLocalMode) {
                            for (const idx of indexes) {
                                await removeLocalSongAtIndex(playlistId, idx);
                            }
                            exitSelectionMode();
                            return;
                        }

                        let okCount = 0;
                        for (const idx of indexes) {
                            const ok = await removeSongFromPlaylist(playlistId, idx);
                            if (ok) okCount++;
                        }
                        if (okCount > 0) {
                            await refreshCachedPlaylistIfAny(playlistId);
                            await loadPlaylistDetails();
                        }
                        if (okCount !== indexes.length) {
                            showMessage('Aviso', 'Algunas canciones no se pudieron eliminar.');
                        }
                        exitSelectionMode();
                    }
                }
            ]
        });
    };

    const canCompareCsv = Boolean(playlist && (isPureLocalMode || !isOffline || playlist.songCount === songs.length));
    const openPlaylistActions = () => {
        const actions: DialogAction[] = [];
        if (canCompareCsv && !csvComparison.busy) {
            actions.push({ label: 'Comparar con CSV', onPress: csvComparison.pickCsv });
        }
        if (!readOnly && isPureLocalMode) {
            actions.push(
                {
                    label: 'Renombrar',
                    onPress: () => {
                        setRenameValue(playlist?.name || '');
                        setIsRenaming(true);
                    },
                },
                { label: 'Eliminar playlist', variant: 'danger', onPress: handleDeleteLocalPlaylist },
            );
        } else if (!readOnly) {
            actions.push({ label: 'Editar playlist', onPress: () => setIsEditModalVisible(true) });
        } else if (playlist && !isLocalMode && songs.length > 0) {
            actions.push({ label: 'Descargar playlist', onPress: () => requestPlaylistDownload(playlist, songs) });
        }
        actions.push({ label: 'Cancelar', variant: 'cancel' });
        showActionSheet({ title: 'Opciones de playlist', actions });
    };

    if (isLoading) {
        return (
            <View style={[styles.loadingContainer, { backgroundColor: currentTheme.colors.background }]}>
                <Text style={[styles.loadingText, { color: currentTheme.colors.textSecondary }]}>Cargando...</Text>
            </View>
        );
    }

    const { colors } = currentTheme;
    const playTextColor = getOnPrimaryColor(colors.primary);
    const secondaryAction = {
        backgroundColor: colors.surfaceElevated ?? colors.surface,
        borderColor: withOpacity(colors.text, 0.28),
    };
    const playbackDisabled = filteredSongs.length === 0;
    const sharingLabel = playlist?.public ? 'Hacer privada' : 'Compartir en Buscar';
    const conversionProgress = playlistConversionProgress?.playlistId === playlistId ? playlistConversionProgress : null;
    const downloadedCount = songs.filter(song => downloadedSongs[song.id]).length;
    const canConvertQuality = downloadAudioNative && playlistId && playlist?.id === playlistId && downloadedCount > 0
        && (downloadedPlaylists[playlistId] || downloadedCount === songs.length);

    return (
        <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
            <FastDraggableList
                disableFastScroll={isReorderMode}
                data={filteredSongs}
                keyExtractor={(item, index) => `${item.id}-${index}`}
                contentContainerStyle={styles.listContent}
                ListHeaderComponent={
                    <View style={styles.header}>
                        <View style={styles.headerTop}>
                            <TouchableOpacity
                                style={styles.backButton}
                                accessibilityRole="button"
                                accessibilityLabel="Volver"
                                onPress={() => navigation?.goBack()}
                            >
                                <Ionicons name="arrow-back" size={28} color={currentTheme.colors.text} />
                            </TouchableOpacity>
                            {csvComparison.busy && Platform.OS !== 'web' && (
                                <TouchableOpacity
                                    style={[styles.optionsButton, styles.csvCancelButton, secondaryAction]}
                                    accessibilityRole="button"
                                    accessibilityLabel="Cancelar comparación CSV"
                                    onPress={csvComparison.cancel}
                                >
                                    <Text style={{ color: colors.text, fontWeight: '700' }}>Cancelar</Text>
                                </TouchableOpacity>
                            )}
                            {!readOnly || canCompareCsv ? (
                                <TouchableOpacity
                                    style={[styles.optionsButton, secondaryAction]}
                                    accessibilityRole="button"
                                    accessibilityLabel="Opciones de playlist"
                                    accessibilityState={{ busy: csvComparison.busy, disabled: readOnly && csvComparison.busy }}
                                    disabled={readOnly && csvComparison.busy}
                                    onPress={openPlaylistActions}
                                >
                                    <Ionicons name="ellipsis-vertical" size={21} color={colors.text} />
                                </TouchableOpacity>
                            ) : null}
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
                            {playlistId &&
                            resolvedPlaylistCover ? (
                                <Image
                                    source={{ uri: resolvedPlaylistCover }}
                                    style={styles.playlistCover}
                                />
                            ) : null}
                            <Text style={[styles.playlistName, { color: currentTheme.colors.text }]} numberOfLines={2}>
                                {playlist?.name || playlistName}
                            </Text>
                            <View style={styles.metaRow}>
                                <Text style={[styles.metaInfo, { color: colors.textSecondary }]}>
                                    {filteredSongs.length} canciones{filterQuery ? ` filtradas de ${displaySongs.length}` : ''}{isLocalMode && songs.length !== displaySongs.length ? ` (de ${songs.length})` : ''} • {formatDuration(playlist?.duration || 0)}
                                </Text>
                                {playlist?.ownedByAccount && !isOffline ? (
                                    <TouchableOpacity
                                        style={[styles.sharingButton, secondaryAction, changingSharing && styles.actionDisabled]}
                                        accessibilityRole="button"
                                        accessibilityLabel={sharingLabel}
                                        accessibilityState={{ busy: changingSharing, disabled: changingSharing }}
                                        disabled={changingSharing}
                                        onPress={handleSharing}
                                    >
                                        <Ionicons name={playlist.public ? 'lock-closed-outline' : 'globe-outline'} size={16} color={colors.text} />
                                        <Text style={[styles.sharingText, { color: colors.text }]}>
                                            {sharingLabel}
                                        </Text>
                                    </TouchableOpacity>
                                ) : null}
                            </View>
                        </View>

                        {importReport && (
                            <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
                                <TouchableOpacity
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: showImportReport }}
                                    onPress={() => setShowImportReport(!showImportReport)}
                                >
                                    <Text style={{ color: currentTheme.colors.primary }}>
                                        {showImportReport ? 'Ocultar reporte' : importReport.split('\n')[0]}
                                    </Text>
                                </TouchableOpacity>
                                {showImportReport && (
                                    <Text selectable style={{ color: currentTheme.colors.textSecondary }}>{importReport}</Text>
                                )}
                            </View>
                        )}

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
                                style={[styles.playbackButton, styles.playButton, { backgroundColor: colors.primary }, playbackDisabled && styles.actionDisabled]}
                                accessibilityRole="button"
                                accessibilityLabel="Reproducir"
                                disabled={playbackDisabled}
                                onPress={handlePlayAll}
                            >
                                <Ionicons name="play" size={20} color={playTextColor} />
                                <Text style={[styles.playbackText, { color: playTextColor }]}>Reproducir</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[styles.playbackButton, secondaryAction, playbackDisabled && styles.actionDisabled]}
                                accessibilityRole="button"
                                accessibilityLabel="Aleatorio"
                                disabled={playbackDisabled}
                                onPress={handleShufflePlay}
                            >
                                <Ionicons name="shuffle" size={20} color={colors.text} />
                                <Text style={[styles.playbackText, { color: colors.text }]}>Aleatorio</Text>
                            </TouchableOpacity>
                        </View>

                        {conversionProgress ? (
                            <View style={[styles.playlistSecondaryButton, styles.conversionProgress, secondaryAction]}
                                accessible accessibilityRole="progressbar" accessibilityLiveRegion="polite"
                                accessibilityValue={{ min: 0, max: conversionProgress.total, now: conversionProgress.completed }}>
                                <ActivityIndicator size="small" color={colors.primary} />
                                <View style={styles.conversionProgressText}>
                                    <Text style={[styles.playbackText, { color: colors.text }]}>
                                        Convirtiendo a {qualityLabel(conversionProgress.quality)} · {conversionProgress.completed}/{conversionProgress.total}
                                    </Text>
                                    <Text numberOfLines={1} style={{ color: colors.textSecondary }}>
                                        {conversionProgress.currentSongTitle || 'Guardando cambios'}
                                    </Text>
                                </View>
                            </View>
                        ) : canConvertQuality ? (
                            <TouchableOpacity accessibilityRole="button" disabled={Boolean(playlistConversionProgress)}
                                accessibilityState={{ disabled: Boolean(playlistConversionProgress) }}
                                onPress={() => showPlaylistConversion(playlist, songs)}
                                style={[styles.playlistSecondaryButton, secondaryAction, playlistConversionProgress && styles.actionDisabled]}>
                                <Ionicons name="swap-horizontal-outline" size={20} color={colors.text} />
                                <Text style={[styles.playbackText, { color: colors.text }]}>Convertir calidad</Text>
                            </TouchableOpacity>
                        ) : null}

                        {offlineStems?.playlistStemsStatus && playlist && songs.length > 0 && (
                            <TouchableOpacity accessibilityRole="button" onPress={() => setPlaylistStemsOpen(true)}
                                style={[styles.playlistSecondaryButton, secondaryAction]}>
                                <Ionicons name="musical-notes-outline" size={20} color={colors.text} />
                                <Text style={[styles.playbackText, { color: colors.text }]}>Stems de la playlist</Text>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Jugar al gusanito con esta playlist"
                            disabled={displaySongs.length === 0} onPress={() => setSnakeVisible(true)}
                            style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 16, marginBottom: 16, backgroundColor: currentTheme.colors.surface, opacity: displaySongs.length ? 1 : 0.4 }}>
                            <Ionicons name="game-controller-outline" size={24} color={currentTheme.colors.text} />
                            <Text style={{ color: currentTheme.colors.text, fontSize: 15, fontWeight: '700' }}>Cómete la playlist</Text>
                        </TouchableOpacity>

                        <View style={[styles.selectionBar, readOnly && { display: 'none' }]}>
                            <ScrollView
                                horizontal
                                showsHorizontalScrollIndicator={false}
                                contentContainerStyle={styles.selectionBarContent}
                            >
                            {!isSelectionMode ? (
                                <>
                                    <TouchableOpacity
                                        style={[styles.selectionButton, { backgroundColor: currentTheme.colors.surface }]}
                                        onPress={() => setIsSelectionMode(true)}
                                    >
                                        <Ionicons name="checkmark-circle-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Seleccionar</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.selectionButton, { backgroundColor: currentTheme.colors.surface }]}
                                        onPress={() => setIsReorderMode((prev) => !prev)}
                                    >
                                        <Ionicons name="reorder-three-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>
                                            {isReorderMode ? 'Salir de ordenar' : 'Ordenar'}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            ) : (
                                <>
                                    <View style={[styles.selectionCountChip, { backgroundColor: currentTheme.colors.surface }]}>
                                        <Text style={[styles.selectionCountText, { color: currentTheme.colors.textSecondary }]}>
                                            {selectedSongIds.length} seleccionada(s)
                                        </Text>
                                    </View>
                                    <TouchableOpacity
                                        style={[styles.selectionButton, { backgroundColor: currentTheme.colors.surface }]}
                                        onPress={exitSelectionMode}
                                    >
                                        <Ionicons name="close-circle-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Cancelar</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.selectionButton, { backgroundColor: currentTheme.colors.surface }]}
                                        onPress={handleSelectAllFiltered}
                                    >
                                        <Ionicons name="scan-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Todo filtrado</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[
                                            styles.selectionButton,
                                            { backgroundColor: currentTheme.colors.surface },
                                            (selectedSongIds.length === 0 || !!filterQuery.trim()) ? styles.selectionButtonDisabled : undefined,
                                        ]}
                                        onPress={() => moveSelectedBlock('top')}
                                        disabled={selectedSongIds.length === 0 || !!filterQuery.trim()}
                                    >
                                        <Ionicons name="arrow-up-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Al inicio</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[
                                            styles.selectionButton,
                                            { backgroundColor: currentTheme.colors.surface },
                                            (selectedSongIds.length === 0 || !!filterQuery.trim()) ? styles.selectionButtonDisabled : undefined,
                                        ]}
                                        onPress={() => moveSelectedBlock('bottom')}
                                        disabled={selectedSongIds.length === 0 || !!filterQuery.trim()}
                                    >
                                        <Ionicons name="arrow-down-outline" size={18} color={currentTheme.colors.text} />
                                        <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Al final</Text>
                                    </TouchableOpacity>
                                    {isPureLocalMode ? (
                                        <TouchableOpacity
                                            style={[styles.selectionButton, { backgroundColor: currentTheme.colors.surface }]}
                                            onPress={handleOpenBatchEdit}
                                            disabled={selectedSongIds.length === 0}
                                        >
                                            <Ionicons name="create-outline" size={18} color={currentTheme.colors.text} />
                                            <Text style={[styles.selectionText, { color: currentTheme.colors.text }]}>Editar lote</Text>
                                        </TouchableOpacity>
                                    ) : null}
                                    <TouchableOpacity
                                        style={[
                                            styles.selectionButton,
                                            { backgroundColor: '#8B1A1A' },
                                            selectedSongIds.length === 0 ? styles.selectionButtonDisabled : undefined,
                                        ]}
                                        onPress={handleDeleteSelected}
                                        disabled={selectedSongIds.length === 0}
                                    >
                                        <Ionicons name="trash-outline" size={18} color="#fff" />
                                        <Text style={[styles.selectionText, { color: '#fff' }]}>
                                            Eliminar ({selectedSongIds.length})
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                            </ScrollView>
                        </View>

                        <View style={[styles.filterRow, { backgroundColor: currentTheme.colors.surface }]}>
                            <Ionicons name="search" size={18} color={currentTheme.colors.textSecondary} />
                            <TextInput
                                style={[styles.filterInput, { color: currentTheme.colors.text }]}
                                value={filterQuery}
                                onChangeText={setFilterQuery}
                                placeholder="Filtrar por canción, artista o álbum"
                                placeholderTextColor={currentTheme.colors.textSecondary}
                            />
                            {filterQuery ? (
                                <TouchableOpacity onPress={() => setFilterQuery('')}>
                                    <Ionicons name="close-circle" size={18} color={currentTheme.colors.textSecondary} />
                                </TouchableOpacity>
                            ) : null}
                        </View>

                        {!readOnly && duplicateIndices.length > 0 ? (
                            <TouchableOpacity
                                style={[styles.duplicatesBanner, { backgroundColor: currentTheme.colors.surface }]}
                                onPress={handleDeduplicate}
                                activeOpacity={0.85}
                            >
                                <Ionicons name="copy-outline" size={18} color={currentTheme.colors.primary} />
                                <View style={styles.duplicatesCopy}>
                                    <Text style={[styles.duplicatesTitle, { color: currentTheme.colors.text }]}>
                                        {duplicateIndices.length} duplicado(s) detectado(s)
                                    </Text>
                                    <Text style={[styles.duplicatesText, { color: currentTheme.colors.textSecondary }]}>
                                        Toca para revisar y limpiar la playlist.
                                    </Text>
                                </View>
                                <Ionicons name="chevron-forward" size={18} color={currentTheme.colors.textSecondary} />
                            </TouchableOpacity>
                        ) : null}

                        <Text style={[styles.songsTitle, { color: currentTheme.colors.text }]}>Canciones</Text>
                    </View>
                }
                initialNumToRender={15}
                maxToRenderPerBatch={10}
                windowSize={5}
                renderItem={({ item, index, drag }: any) => (
                    <View
                        style={[
                            isSelectionMode && selectedSongIds.includes(item.id) ? styles.selectedRow : undefined,
                            duplicateSongIds.has(item.id) ? styles.duplicateRow : undefined,
                        ]}
                    >
                        <View style={styles.songRowContainer}>
                            <View style={styles.songItemFlex}>
                                <SongItem
                                    song={item}
                                    onPress={handleSongPress}
                                    onOptionsPress={isSelectionMode ? undefined : () => handleSongOptions(item, index)}
                                    showArt={true}
                                    index={index}
                                />
                            </View>
                            {isReorderMode ? (
                                <TouchableOpacity style={styles.dragHandle} onLongPress={drag}>
                                    <Ionicons name="reorder-three" size={22} color={currentTheme.colors.textSecondary} />
                                </TouchableOpacity>
                            ) : null}
                        </View>
                    </View>
                )}
                onDragEnd={handleDragEnd}
                activationDistance={10}
                ListEmptyComponent={
                    isLocalMode || filterQuery ? (
                        <View style={offlineStyles.emptyContainer}>
                            <EmptyStateCard
                                icon={filterQuery ? 'search-outline' : appMode === 'local' ? 'folder-outline' : 'download-outline'}
                                title={filterQuery ? 'Sin resultados para el filtro' : appMode === 'local' ? 'Playlist sin canciones locales' : 'No hay canciones descargadas'}
                                description={filterQuery ? 'Prueba con otro término o limpia el filtro.' : appMode === 'local' ? 'No se encontraron archivos locales en esta playlist.' : 'Descarga canciones de esta playlist cuando tengas conexión para verla completa offline.'}
                                actionLabel={filterQuery ? 'Limpiar filtro' : appMode === 'local' ? 'Ir a biblioteca' : 'Abrir centro'}
                                onAction={() => filterQuery ? setFilterQuery('') : navigation?.navigate(appMode === 'local' ? 'Library' : 'Downloads')}
                            />
                        </View>
                    ) : undefined
                }
            />
            <PlaylistSnakeModal visible={snakeVisible} songs={displaySongs} playlistName={playlist?.name || playlistName || 'Tu playlist'} onClose={() => setSnakeVisible(false)} />
            {playlist && playlistStemsOpen && <PlaylistStemsPanel visible source={{ ...playlist, songs }}
                onClose={() => setPlaylistStemsOpen(false)} />}
            {csvComparison.report}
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
            {playlistId ? (
                <PlaylistAddSongsModal
                    visible={isAddSongsModalVisible}
                    playlistId={playlistId}
                    onClose={() => {
                        setIsAddSongsModalVisible(false);
                        loadPlaylistDetails(); // Refresh to show newly added songs
                    }}
                />
            ) : null}
            <Modal
                visible={!readOnly && !!songOptionsContext}
                transparent
                animationType="fade"
                onRequestClose={() => setSongOptionsContext(null)}
            >
                <TouchableWithoutFeedback onPress={() => setSongOptionsContext(null)}>
                    <View style={styles.songOptionsOverlay}>
                        <TouchableWithoutFeedback>
                            <ScrollView style={[styles.songOptionsSheet, { backgroundColor: currentTheme.colors.surface }]}
                                contentContainerStyle={styles.songOptionsCard}>
                                <View style={[styles.songOptionsHeader, { borderBottomColor: currentTheme.colors.textSecondary + '33' }]}>
                                    <Text style={[styles.songOptionsTitle, { color: currentTheme.colors.text }]}>
                                        Opciones de canción
                                    </Text>
                                    <Text
                                        style={[styles.songOptionsSubtitle, { color: currentTheme.colors.textSecondary }]}
                                        numberOfLines={2}
                                    >
                                        {songOptionsContext?.song.title} - {songOptionsContext?.song.artist}
                                    </Text>
                                </View>

                                <TouchableOpacity
                                    style={styles.songOptionsAction}
                                    onPress={() => {
                                        if (!songOptionsContext) return;
                                        usePlayerStore.getState().addToQueue(songOptionsContext.song);
                                        setSongOptionsContext(null);
                                    }}
                                >
                                    <Ionicons name="list" size={22} color={currentTheme.colors.text} />
                                    <Text style={[styles.songOptionsActionText, { color: currentTheme.colors.text }]}>
                                        Añadir a la cola
                                    </Text>
                                </TouchableOpacity>

                                {songOptionsContext && <RemoteSongQueueActions song={songOptionsContext.song}
                                    onComplete={() => setSongOptionsContext(null)} />}

                                <TouchableOpacity
                                    style={styles.songOptionsAction}
                                    onPress={() => {
                                        if (!songOptionsContext) return;
                                        setSongOptionsContext(null);
                                        setOptionsModalSong(songOptionsContext.song);
                                    }}
                                >
                                    <Ionicons name="ellipsis-horizontal-circle-outline" size={22} color={currentTheme.colors.text} />
                                    <Text style={[styles.songOptionsActionText, { color: currentTheme.colors.text }]}>
                                        Más opciones
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={styles.songOptionsAction}
                                    onPress={() => {
                                        if (!songOptionsContext) return;
                                        const { song, index } = songOptionsContext;
                                        setSongOptionsContext(null);
                                        handleRemoveFromPlaylist(song, index);
                                    }}
                                >
                                    <Ionicons name="trash-outline" size={22} color="#ff6b6b" />
                                    <Text style={[styles.songOptionsActionText, { color: '#ff6b6b' }]}>
                                        Eliminar de la playlist
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[styles.songOptionsCancel, { backgroundColor: currentTheme.colors.background }]}
                                    onPress={() => setSongOptionsContext(null)}
                                >
                                    <Text style={[styles.songOptionsCancelText, { color: currentTheme.colors.textSecondary }]}>
                                        Cancelar
                                    </Text>
                                </TouchableOpacity>
                            </ScrollView>
                        </TouchableWithoutFeedback>
                    </View>
                </TouchableWithoutFeedback>
            </Modal>
            <Modal
                visible={isBatchEditVisible}
                transparent
                animationType="slide"
                onRequestClose={() => setIsBatchEditVisible(false)}
            >
                <TouchableWithoutFeedback onPress={() => setIsBatchEditVisible(false)}>
                    <View style={styles.songOptionsOverlay}>
                        <TouchableWithoutFeedback>
                            <View style={[styles.songOptionsCard, { backgroundColor: currentTheme.colors.surface }]}>
                                <Text style={[styles.songOptionsTitle, { color: currentTheme.colors.text }]}>Editar seleccion</Text>
                                <Text style={[styles.songOptionsSubtitle, { color: currentTheme.colors.textSecondary }]}>
                                    Se aplicará a {selectedSongs.length} canción(es) locales. Deja vacío un campo para no cambiarlo.
                                </Text>

                                <TextInput
                                    style={[styles.batchInput, { color: currentTheme.colors.text, backgroundColor: currentTheme.colors.background, borderColor: currentTheme.colors.textSecondary + '33' }]}
                                    value={batchArtist}
                                    onChangeText={setBatchArtist}
                                    placeholder="Artista"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                />
                                <TextInput
                                    style={[styles.batchInput, { color: currentTheme.colors.text, backgroundColor: currentTheme.colors.background, borderColor: currentTheme.colors.textSecondary + '33' }]}
                                    value={batchAlbum}
                                    onChangeText={setBatchAlbum}
                                    placeholder="Álbum"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                />
                                <TextInput
                                    style={[styles.batchInput, { color: currentTheme.colors.text, backgroundColor: currentTheme.colors.background, borderColor: currentTheme.colors.textSecondary + '33' }]}
                                    value={batchGenre}
                                    onChangeText={setBatchGenre}
                                    placeholder="Género"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                />
                                <TextInput
                                    style={[styles.batchInput, { color: currentTheme.colors.text, backgroundColor: currentTheme.colors.background, borderColor: currentTheme.colors.textSecondary + '33' }]}
                                    value={batchYear}
                                    onChangeText={setBatchYear}
                                    placeholder="Año"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                    keyboardType="numeric"
                                />

                                <View style={styles.batchActions}>
                                    <TouchableOpacity
                                        style={[styles.batchButton, { backgroundColor: currentTheme.colors.background }]}
                                        onPress={() => setIsBatchEditVisible(false)}
                                    >
                                        <Text style={[styles.batchButtonText, { color: currentTheme.colors.textSecondary }]}>Cancelar</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.batchButton, { backgroundColor: currentTheme.colors.primary }]}
                                        onPress={handleApplyBatchEdit}
                                    >
                                        <Text style={[styles.batchButtonText, { color: currentTheme.colors.black }]}>Aplicar</Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        </TouchableWithoutFeedback>
                    </View>
                </TouchableWithoutFeedback>
            </Modal>
        </View>
    );
};

const styles = StyleSheet.create({
    playlistSecondaryButton: { minHeight: 48, marginBottom: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    conversionProgress: { paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'flex-start' },
    conversionProgressText: { flex: 1, gap: 2 },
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
        width: 44,
        height: 44,
        borderWidth: 1,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
    },
    csvCancelButton: {
        width: 'auto',
        marginLeft: 'auto',
        marginRight: 8,
        paddingHorizontal: 14,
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
    metaRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        columnGap: 12,
        rowGap: 4,
    },
    metaInfo: {
        fontSize: 14,
        textAlign: 'center',
        flexShrink: 1,
    },
    sharingButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 44,
        borderRadius: 22,
        borderWidth: 1,
        paddingHorizontal: 12,
        paddingVertical: 6,
        gap: 6,
        flexShrink: 1,
    },
    sharingText: {
        fontSize: 13,
        fontWeight: '600',
        flexShrink: 1,
    },
    actionButtons: {
        flexDirection: 'row',
        alignSelf: 'center',
        width: '100%',
        maxWidth: 488,
        paddingHorizontal: 24,
        marginBottom: 24,
        gap: 10,
    },
    playbackButton: {
        flex: 1,
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 10,
        paddingVertical: 10,
        borderWidth: 1,
        borderRadius: 14,
        gap: 8,
    },
    playButton: {
        borderColor: 'transparent',
    },
    playbackText: {
        fontSize: 15,
        fontWeight: '700',
        flexShrink: 1,
    },
    actionDisabled: {
        opacity: 0.48,
    },
    songsTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        paddingHorizontal: 24,
        marginBottom: 8,
    },
    selectionBar: {
        paddingHorizontal: 24,
        marginBottom: 12,
    },
    selectionBarContent: {
        gap: 10,
        alignItems: 'center',
    },
    selectionButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 18,
        gap: 6,
    },
    selectionText: {
        fontSize: 13,
        fontWeight: '600',
    },
    selectionButtonDisabled: {
        opacity: 0.45,
    },
    selectionCountChip: {
        borderRadius: 16,
        paddingHorizontal: 10,
        paddingVertical: 6,
    },
    selectionCountText: {
        fontSize: 12,
        fontWeight: '600',
    },
    selectedRow: {
        backgroundColor: 'rgba(178,34,34,0.14)',
    },
    duplicateRow: {
        backgroundColor: 'rgba(29,185,84,0.08)',
    },
    songRowContainer: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    songItemFlex: {
        flex: 1,
    },
    dragHandle: {
        paddingHorizontal: 14,
        paddingVertical: 18,
    },
    filterRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginHorizontal: 24,
        marginBottom: 12,
        borderRadius: 14,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
    },
    filterInput: {
        flex: 1,
        fontSize: 14,
    },
    duplicatesBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        marginHorizontal: 24,
        marginBottom: 14,
        borderRadius: 16,
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 10,
    },
    duplicatesCopy: {
        flex: 1,
    },
    duplicatesTitle: {
        fontSize: 14,
        fontWeight: '700',
    },
    duplicatesText: {
        fontSize: 12,
        marginTop: 2,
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
    songOptionsOverlay: {
        flex: 1,
        justifyContent: 'flex-end',
        backgroundColor: 'rgba(0,0,0,0.45)',
        padding: 16,
    },
    songOptionsCard: {
        borderRadius: 20,
        padding: 18,
    },
    songOptionsSheet: {
        borderRadius: 20,
        flexGrow: 0,
        maxHeight: '90%',
    },
    songOptionsHeader: {
        paddingBottom: 14,
        marginBottom: 6,
        borderBottomWidth: 1,
    },
    songOptionsTitle: {
        fontSize: 22,
        fontWeight: '700',
    },
    songOptionsSubtitle: {
        marginTop: 6,
        fontSize: 15,
        lineHeight: 20,
    },
    songOptionsAction: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 14,
    },
    songOptionsActionText: {
        marginLeft: 14,
        fontSize: 16,
        fontWeight: '600',
    },
    songOptionsCancel: {
        marginTop: 10,
        borderRadius: 14,
        alignItems: 'center',
        paddingVertical: 14,
    },
    songOptionsCancelText: {
        fontSize: 15,
        fontWeight: '600',
    },
    batchInput: {
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 12,
        marginTop: 12,
        fontSize: 15,
    },
    batchActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 10,
        marginTop: 16,
    },
    batchButton: {
        borderRadius: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
    },
    batchButtonText: {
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
