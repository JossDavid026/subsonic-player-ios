/**
 * LocalMetadataEditModal.tsx
 *
 * A bottom-sheet modal for editing metadata of local songs, albums, or artists.
 * Supports:
 *  - Text field editing (title, artist, album, track, year, genre)
 *  - Artwork selection from device gallery or camera
 *  - Artwork removal
 *  - Persistence via localMetadataStore (AsyncStorage)
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
    View,
    Text,
    StyleSheet,
    Modal,
    TouchableOpacity,
    TextInput,
    ScrollView,
    Image,
    Alert,
    ActivityIndicator,
    KeyboardAvoidingView,
    Platform,
    Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useThemeStore } from '../store/themeStore';
import { useLocalMetadataStore } from '../store/localMetadataStore';
import type { Song, Album, Artist } from '../types';

// ---- Types ----

export type EditTarget =
    | { type: 'song'; item: Song }
    | { type: 'album'; item: Album }
    | { type: 'artist'; item: Artist };

interface Props {
    visible: boolean;
    target: EditTarget | null;
    onClose: () => void;
    /** Called after saving so the parent can refresh its data */
    onSaved?: () => void;
}

// ---- Component ----

export const LocalMetadataEditModal: React.FC<Props> = ({ visible, target, onClose, onSaved }) => {
    const { currentTheme } = useThemeStore();
    const {
        songOverrides,
        albumOverrides,
        artistOverrides,
        setSongOverride,
        setAlbumOverride,
        setArtistOverride,
    } = useLocalMetadataStore();

    // Form state
    const [title, setTitle] = useState('');
    const [artist, setArtist] = useState('');
    const [album, setAlbum] = useState('');
    const [track, setTrack] = useState('');
    const [year, setYear] = useState('');
    const [genre, setGenre] = useState('');
    const [coverArtUri, setCoverArtUri] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    // Populate form when target changes
    useEffect(() => {
        if (!target) return;

        if (target.type === 'song') {
            const song = target.item;
            const override = songOverrides[song.id] || {};
            setTitle(override.title ?? song.title ?? '');
            setArtist(override.artist ?? song.artist ?? '');
            setAlbum(override.album ?? song.album ?? '');
            setTrack(String(override.track ?? song.track ?? ''));
            setYear(String(override.year ?? song.year ?? ''));
            setGenre(override.genre ?? song.genre ?? '');
            setCoverArtUri(override.coverArtUri !== undefined ? (override.coverArtUri ?? null) : null);
        } else if (target.type === 'album') {
            const alb = target.item;
            const override = albumOverrides[alb.id] || {};
            setTitle(override.name ?? alb.name ?? '');
            setArtist(override.artist ?? alb.artist ?? '');
            setAlbum('');
            setTrack('');
            setYear(String(override.year ?? alb.year ?? ''));
            setGenre(override.genre ?? alb.genre ?? '');
            setCoverArtUri(override.coverArtUri !== undefined ? (override.coverArtUri ?? null) : null);
        } else if (target.type === 'artist') {
            const art = target.item;
            const override = artistOverrides[art.id] || {};
            setTitle(override.name ?? art.name ?? '');
            setArtist('');
            setAlbum('');
            setTrack('');
            setYear('');
            setGenre('');
            setCoverArtUri(override.coverArtUri !== undefined ? (override.coverArtUri ?? null) : null);
        }
    }, [target]);

    const handlePickImage = useCallback(async () => {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') {
            Alert.alert('Permiso requerido', 'Se necesita acceso a la galería para cambiar la imagen.');
            return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.85,
        });
        if (!result.canceled && result.assets[0]) {
            setCoverArtUri(result.assets[0].uri);
        }
    }, []);

    const handleTakePhoto = useCallback(async () => {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== 'granted') {
            Alert.alert('Permiso requerido', 'Se necesita acceso a la cámara para tomar una foto.');
            return;
        }
        const result = await ImagePicker.launchCameraAsync({
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.85,
        });
        if (!result.canceled && result.assets[0]) {
            setCoverArtUri(result.assets[0].uri);
        }
    }, []);

    const handleRemoveArtwork = useCallback(() => {
        Alert.alert(
            'Eliminar imagen',
            '¿Eliminar la imagen personalizada?',
            [
                { text: 'Cancelar', style: 'cancel' },
                { text: 'Eliminar', style: 'destructive', onPress: () => setCoverArtUri(null) },
            ]
        );
    }, []);

    const handleSave = useCallback(async () => {
        if (!target) return;
        setIsSaving(true);
        try {
            if (target.type === 'song') {
                const override: import('../store/localMetadataStore').SongMetadataOverride = {
                    title: title.trim() || undefined,
                    artist: artist.trim() || undefined,
                    album: album.trim() || undefined,
                    track: track ? parseInt(track, 10) || undefined : undefined,
                    year: year ? parseInt(year, 10) || undefined : undefined,
                    genre: genre.trim() || undefined,
                    coverArtUri: coverArtUri,
                };
                await setSongOverride(target.item.id, override);
            } else if (target.type === 'album') {
                const override: import('../store/localMetadataStore').AlbumMetadataOverride = {
                    name: title.trim() || undefined,
                    artist: artist.trim() || undefined,
                    year: year ? parseInt(year, 10) || undefined : undefined,
                    genre: genre.trim() || undefined,
                    coverArtUri: coverArtUri,
                };
                await setAlbumOverride(target.item.id, override);
            } else if (target.type === 'artist') {
                const override: import('../store/localMetadataStore').ArtistMetadataOverride = {
                    name: title.trim() || undefined,
                    coverArtUri: coverArtUri,
                };
                await setArtistOverride(target.item.id, override);
            }
            onSaved?.();
            onClose();
        } catch (error) {
            console.error('[LocalMetadataEditModal] Error saving:', error);
            Alert.alert('Error', 'No se pudo guardar los cambios.');
        } finally {
            setIsSaving(false);
        }
    }, [target, title, artist, album, track, year, genre, coverArtUri, setSongOverride, setAlbumOverride, setArtistOverride, onSaved, onClose]);

    if (!target) return null;

    const isSong = target.type === 'song';
    const isAlbum = target.type === 'album';
    const isArtist = target.type === 'artist';

    const headerTitle = isSong ? 'Editar canción' : isAlbum ? 'Editar álbum' : 'Editar artista';
    const titleLabel = isSong ? 'Título' : isAlbum ? 'Nombre del álbum' : 'Nombre del artista';
    const artLabel = isSong ? 'Portada del álbum' : isAlbum ? 'Portada del álbum' : 'Imagen del artista';

    const colors = currentTheme.colors;

    return (
        <Modal
            visible={visible}
            transparent
            animationType="slide"
            onRequestClose={onClose}
            statusBarTranslucent
        >
            <KeyboardAvoidingView
                style={styles.keyboardView}
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                keyboardVerticalOffset={0}
            >
                {/* Backdrop — tap to close */}
                <Pressable style={styles.backdrop} onPress={onClose} />

                {/* Sheet */}
                <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
                    {/* Handle bar */}
                    <View style={[styles.handle, { backgroundColor: colors.textSecondary }]} />

                    {/* Header */}
                    <View style={[styles.header, { borderBottomColor: 'rgba(255,255,255,0.1)' }]}>
                        <Text style={[styles.headerTitle, { color: colors.text }]}>{headerTitle}</Text>
                        <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                            <Ionicons name="close" size={24} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    <ScrollView
                        style={styles.scrollView}
                        contentContainerStyle={styles.scrollContent}
                        keyboardShouldPersistTaps="handled"
                        showsVerticalScrollIndicator={false}
                    >
                        {/* Artwork section */}
                        <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>{artLabel}</Text>
                        <View style={styles.artworkRow}>
                            <View style={[styles.artworkPreview, { backgroundColor: colors.background }]}>
                                {coverArtUri ? (
                                    <Image
                                        source={{ uri: coverArtUri }}
                                        style={styles.artworkImage}
                                        resizeMode="cover"
                                    />
                                ) : (
                                    <Ionicons
                                        name={isArtist ? 'person' : 'musical-note'}
                                        size={40}
                                        color={colors.textSecondary}
                                    />
                                )}
                            </View>
                            <View style={styles.artworkButtons}>
                                <TouchableOpacity
                                    style={[styles.artBtn, { backgroundColor: colors.primary }]}
                                    onPress={handlePickImage}
                                >
                                    <Ionicons name="image-outline" size={18} color={colors.black} />
                                    <Text style={[styles.artBtnText, { color: colors.black }]}>Galería</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={[styles.artBtn, { backgroundColor: colors.background }]}
                                    onPress={handleTakePhoto}
                                >
                                    <Ionicons name="camera-outline" size={18} color={colors.text} />
                                    <Text style={[styles.artBtnText, { color: colors.text }]}>Cámara</Text>
                                </TouchableOpacity>
                                {Boolean(coverArtUri) && (
                                    <TouchableOpacity
                                        style={[styles.artBtn, { backgroundColor: '#3a1a1a' }]}
                                        onPress={handleRemoveArtwork}
                                    >
                                        <Ionicons name="trash-outline" size={18} color="#ff6b6b" />
                                        <Text style={[styles.artBtnText, { color: '#ff6b6b' }]}>Eliminar</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        </View>

                        {/* Title / Name */}
                        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>{titleLabel}</Text>
                        <TextInput
                            style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                            value={title}
                            onChangeText={setTitle}
                            placeholder={titleLabel}
                            placeholderTextColor={colors.textSecondary}
                        />

                        {/* Artist (song & album only) */}
                        {(isSong || isAlbum) && (
                            <>
                                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Artista</Text>
                                <TextInput
                                    style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                                    value={artist}
                                    onChangeText={setArtist}
                                    placeholder="Artista"
                                    placeholderTextColor={colors.textSecondary}
                                />
                            </>
                        )}

                        {/* Album (song only) */}
                        {isSong && (
                            <>
                                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Álbum</Text>
                                <TextInput
                                    style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                                    value={album}
                                    onChangeText={setAlbum}
                                    placeholder="Álbum"
                                    placeholderTextColor={colors.textSecondary}
                                />
                            </>
                        )}

                        {/* Track number (song only) */}
                        {isSong && (
                            <>
                                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Número de pista</Text>
                                <TextInput
                                    style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                                    value={track}
                                    onChangeText={setTrack}
                                    placeholder="1"
                                    placeholderTextColor={colors.textSecondary}
                                    keyboardType="numeric"
                                />
                            </>
                        )}

                        {/* Year (song & album) */}
                        {(isSong || isAlbum) && (
                            <>
                                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Año</Text>
                                <TextInput
                                    style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                                    value={year}
                                    onChangeText={setYear}
                                    placeholder="2024"
                                    placeholderTextColor={colors.textSecondary}
                                    keyboardType="numeric"
                                />
                            </>
                        )}

                        {/* Genre (song & album) */}
                        {(isSong || isAlbum) && (
                            <>
                                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Género</Text>
                                <TextInput
                                    style={[styles.input, { color: colors.text, borderColor: colors.textSecondary, backgroundColor: colors.background }]}
                                    value={genre}
                                    onChangeText={setGenre}
                                    placeholder="Rock, Pop, Jazz..."
                                    placeholderTextColor={colors.textSecondary}
                                />
                            </>
                        )}

                        {/* Save button */}
                        <TouchableOpacity
                            style={[styles.saveButton, { backgroundColor: colors.primary }, isSaving && styles.saveButtonDisabled]}
                            onPress={handleSave}
                            disabled={isSaving}
                        >
                            {isSaving ? (
                                <ActivityIndicator size="small" color={colors.black} />
                            ) : (
                                <>
                                    <Ionicons name="checkmark" size={20} color={colors.black} />
                                    <Text style={[styles.saveButtonText, { color: colors.black }]}>Guardar cambios</Text>
                                </>
                            )}
                        </TouchableOpacity>
                    </ScrollView>
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
};

const styles = StyleSheet.create({
    keyboardView: {
        flex: 1,
        justifyContent: 'flex-end',
    },
    backdrop: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'rgba(0,0,0,0.6)',
    },
    sheet: {
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        maxHeight: '90%',
        paddingBottom: 32,
    },
    handle: {
        width: 40,
        height: 4,
        borderRadius: 2,
        alignSelf: 'center',
        marginTop: 12,
        marginBottom: 4,
        opacity: 0.4,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 20,
        paddingVertical: 16,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerTitle: {
        fontSize: 18,
        fontWeight: '700',
    },
    scrollView: {
        flexGrow: 0,
    },
    scrollContent: {
        paddingHorizontal: 20,
        paddingTop: 16,
        paddingBottom: 16,
    },
    sectionLabel: {
        fontSize: 12,
        fontWeight: '600',
        textTransform: 'uppercase',
        letterSpacing: 0.8,
        marginBottom: 12,
    },
    artworkRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        marginBottom: 24,
        gap: 16,
    },
    artworkPreview: {
        width: 100,
        height: 100,
        borderRadius: 8,
        justifyContent: 'center',
        alignItems: 'center',
        overflow: 'hidden',
    },
    artworkImage: {
        width: 100,
        height: 100,
    },
    artworkButtons: {
        flex: 1,
        gap: 8,
    },
    artBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 10,
        gap: 8,
    },
    artBtnText: {
        fontSize: 14,
        fontWeight: '600',
    },
    fieldLabel: {
        fontSize: 12,
        fontWeight: '600',
        textTransform: 'uppercase',
        letterSpacing: 0.8,
        marginBottom: 6,
        marginTop: 12,
    },
    input: {
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 14,
        paddingVertical: 12,
        fontSize: 16,
        marginBottom: 4,
    },
    saveButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 16,
        borderRadius: 25,
        marginTop: 24,
        gap: 8,
    },
    saveButtonDisabled: {
        opacity: 0.6,
    },
    saveButtonText: {
        fontSize: 16,
        fontWeight: '700',
    },
});

export default LocalMetadataEditModal;
