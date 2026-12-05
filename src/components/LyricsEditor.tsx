import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import TrackPlayer from 'react-native-track-player';
import { useNetworkStore, usePlayerStore, useThemeStore } from '../store';
import { useLyricsStore } from '../store/lyricsStore';
import { LyricsService } from '../services/LyricsService';
import { LyricsConflictError } from '../services/SavedLyrics';
import { canGenerateLyrics, generateLyricDraft } from '../services/lyricsWhisper';
import { createLyricsDraft, MAX_LYRIC_LENGTH, nextUntimedLyric, stampNextLyric, type LyricsDraft } from '../services/lyrics';
import type { Song } from '../types';

export interface LyricsEditorSeed {
    song: Song;
    songKey: string;
    content: string;
    revision: number;
    origin: LyricsDraft['origin'];
}

export function LyricsEditor({ seed, onClose }: { seed: LyricsEditorSeed; onClose: () => void }) {
    const { song, songKey } = seed;
    const { colors } = useThemeStore(state => state.currentTheme);
    const isOffline = useNetworkStore(state => state.isOffline);
    const playingSong = usePlayerStore(state => state.player.currentSong);
    const isPlaying = usePlayerStore(state => state.player.isPlaying);
    const radioPrivate = usePlayerStore(state => state.player.radioPrivate);
    const [content, setContent] = useState(seed.content);
    const [origin, setOrigin] = useState(seed.origin);
    const [revision, setRevision] = useState(seed.revision);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const generation = useRef<AbortController | null>(null);
    const savingNow = useRef(false);
    const nextLine = nextUntimedLyric(content);
    const currentTrack = !radioPrivate && !!playingSong && LyricsService.songKey(playingSong) === songKey;

    useEffect(() => () => generation.current?.abort(), []);

    const verifyTrack = () => {
        const player = usePlayerStore.getState().player;
        if (player.radioPrivate || !player.currentSong || LyricsService.songKey(player.currentSong) !== songKey) {
            throw new Error('Selecciona esta canción en el reproductor para marcar sus versos.');
        }
    };

    const markLine = async () => {
        try {
            verifyTrack();
            const { position } = await TrackPlayer.getProgress();
            verifyTrack();
            if (!Number.isFinite(position)) throw new Error('El reproductor todavía no tiene una posición.');
            setContent(text => stampNextLyric(text, position));
            setError('');
        } catch (error) {
            setError(error instanceof Error ? error.message : 'No se pudo leer el tiempo de reproducción.');
        }
    };

    const generate = async () => {
        if (generation.current || content.trim()) return;
        const job = new AbortController();
        generation.current = job;
        setStatus('Preparando Whisper…');
        setError('');
        try {
            verifyTrack();
            const player = usePlayerStore.getState();
            if (player.player.isPlaying) await player.pauseFromPlaybackService();
            verifyTrack();
            const draft = await generateLyricDraft(song, job.signal, message => {
                if (!job.signal.aborted) setStatus(message);
            });
            if (job.signal.aborted) return;
            setContent(draft.content);
            setOrigin(draft.origin);
        } catch (error) {
            if (!job.signal.aborted) setError(error instanceof Error ? error.message : 'No se pudo generar la letra.');
        } finally {
            if (generation.current === job) {
                generation.current = null;
                if (!job.signal.aborted) setStatus('');
            }
        }
    };

    const save = async () => {
        if (savingNow.current || generation.current) return;
        savingNow.current = true;
        setSaving(true);
        setError('');
        try {
            const draft = createLyricsDraft(content, origin);
            await useLyricsStore.getState().saveSong(song, songKey, draft, revision, !isOffline);
            onClose();
        } catch (error) {
            if (error instanceof LyricsConflictError) setRevision(error.revision);
            setError(error instanceof Error ? error.message : 'No se pudo guardar la letra.');
        } finally {
            savingNow.current = false;
            setSaving(false);
        }
    };

    const close = () => { if (!savingNow.current) onClose(); };
    const busy = saving || !!status;
    const button = (label: string, icon: keyof typeof Ionicons.glyphMap, onPress: () => void, disabled = false) => (
        <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={onPress}
            style={[styles.button, { backgroundColor: colors.surface, opacity: disabled ? 0.55 : 1 }]}>
            <Ionicons name={icon} color={colors.text} size={18} />
            <Text style={[styles.buttonText, { color: colors.text }]}>{label}</Text>
        </TouchableOpacity>
    );

    return (
        <Modal visible animationType="slide" onRequestClose={close}>
            <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
                <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
                    <View style={styles.header}>
                        {button('Cerrar', 'close', close, saving)}
                        {button(saving ? 'Guardando…' : 'Guardar letra', 'checkmark', () => void save(), busy || !content.trim())}
                    </View>
                    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
                        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{song.title}</Text>
                        <Text style={[styles.secondary, { color: colors.textSecondary }]}>{song.artist}</Text>
                        <Text style={[styles.secondary, { color: colors.textSecondary }]}>
                            Escribe un verso por línea o pega una letra LRC con marcas como [00:12.500].
                        </Text>
                        <TextInput accessibilityLabel="Letra de la canción" value={content} onChangeText={setContent}
                            editable={!busy} multiline maxLength={MAX_LYRIC_LENGTH} textAlignVertical="top" autoCorrect={false}
                            placeholder="Escribe o pega la letra" placeholderTextColor={colors.textSecondary}
                            style={[styles.input, { backgroundColor: colors.surface, color: colors.text }]} />
                        {status ? (
                            <View style={styles.controls}>
                                <ActivityIndicator color={colors.primary} />
                                <Text accessibilityLiveRegion="polite" style={[styles.secondary, { color: colors.text }]}>{status}</Text>
                                {button('Cancelar', 'close', () => {
                                    generation.current?.abort();
                                    generation.current = null;
                                    setStatus('');
                                })}
                            </View>
                        ) : null}
                        {canGenerateLyrics && !content.trim() && !status ? (
                            <View style={styles.section}>
                                {button('Generar con Whisper', 'sparkles-outline', () => void generate(), busy || !currentTrack)}
                                <Text style={[styles.secondary, { color: colors.textSecondary }]}>Transcripción local con Tiny Q5_1 (30.7 MB). Revisa el texto y los tiempos antes de guardar.</Text>
                            </View>
                        ) : null}
                        {nextLine ? (
                            <View style={styles.section}>
                                <Text style={[styles.buttonText, { color: colors.text }]}>Marcar tiempos al escuchar</Text>
                                <Text style={[styles.secondary, { color: colors.textSecondary }]} numberOfLines={2}>{nextLine}</Text>
                                <View style={styles.controls}>
                                    {button('Inicio', 'play-skip-back-outline', () => void usePlayerStore.getState().seekTo(0), busy || !currentTrack)}
                                    {button(isPlaying && currentTrack ? 'Pausar' : 'Reproducir', isPlaying && currentTrack ? 'pause' : 'play',
                                        () => void usePlayerStore.getState().togglePlay(), busy || !currentTrack)}
                                    {button('Marcar verso', 'time-outline', () => void markLine(), busy || !currentTrack)}
                                </View>
                            </View>
                        ) : null}
                        {error ? <Text accessibilityRole="alert" style={[styles.secondary, { color: colors.text }]}>{error}</Text> : null}
                    </ScrollView>
                </KeyboardAvoidingView>
            </SafeAreaView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    header: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 20, paddingTop: 8 },
    body: { padding: 20, gap: 14 },
    title: { fontSize: 25, fontWeight: '700' },
    secondary: { fontSize: 15, lineHeight: 21 },
    input: { fontSize: 16, lineHeight: 24, minHeight: 200, maxHeight: 360, borderRadius: 12, padding: 14 },
    section: { alignItems: 'flex-start', gap: 8 },
    controls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    button: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, borderRadius: 12 },
    buttonText: { fontSize: 14, fontWeight: '700' },
});
