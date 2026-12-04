import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import type { Song } from '../../types';
import { MashupWorkspace, type MashupWorkspaceHandle } from '../mashup/MashupWorkspace';
import { mashupAvailable } from '../mashup/session';
import { AnalysisStatus, FORCED_DJ, autoMix, type AutoMixConfiguration, type AutoMixSettings } from './native';
import { useAutoMixPreparation } from './preparation';
import { FastPreparationSwitch, PreparationProgress } from './PreparationControls';

const personalities = [
    { name: 'Suave', description: 'Fundidos más largos y discretos.' },
    { name: 'DJ', description: 'Da prioridad a las mezclas largas sincronizadas al ritmo.' },
    { name: 'Adaptive', description: 'Elige entre mezcla DJ y fundido según cada pista.' },
    { name: 'DJ forzado', description: 'Mezcla al ritmo aunque el tempo, el tono o la confianza del análisis difieran.' },
];

const fallbackReasons: Record<string, string> = {
    no_analysis: 'falta el análisis de una pista',
    downbeat_starvation: 'faltan beats o inicios de compás',
    no_window_fit: 'no cabe un cruce DJ en el audio disponible',
    processing_failed: 'falló la preparación del audio',
    crossfade_unavailable: 'no había un fundido disponible',
    bpm_drift_excessive: 'los tempos difieren demasiado',
    low_confidence: 'la compatibilidad o la confianza es baja',
};

export function AutoMixPanel({ visible, onClose, songId, song }: {
    visible: boolean;
    onClose: () => void;
    songId: string;
    song?: Song;
}) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    const { text, textSecondary, primary } = theme.colors;
    const insets = useSafeAreaInsets();
    const isOffline = useNetworkStore(state => state.isOffline);
    const { songs, scan, scanning, poll, prepare, pause, status: preparation, setFast, error: preparationError } = useAutoMixPreparation();
    const running = Boolean(preparation && preparation.remaining > 0 && !preparation.paused);
    const [settings, setSettings] = useState<AutoMixConfiguration | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [mashup, setMashup] = useState<{ song: Song; positionSeconds: number }>();
    const workspace = useRef<MashupWorkspaceHandle>(null);
    const showMashup = visible && mashup !== undefined;
    const showAutoMix = visible && !showMashup;

    useEffect(() => {
        if (!visible) setMashup(undefined);
    }, [visible]);

    useEffect(() => {
        if (!showAutoMix || !autoMix) return;
        let open = true;
        setError('');
        autoMix.getAutoMixConfiguration().then(value => {
            if (!open) return;
            setSettings(value);
            if (value.available && value.enabled) void scan();
        }).catch(() => {
            if (open) setError('No se pudo abrir AutoMix. La reproducción sigue disponible.');
        });
        return () => { open = false; };
    }, [showAutoMix, scan]);

    useEffect(() => {
        if (!showAutoMix) return;
        void poll();
        const timer = setInterval(() => void poll(), 500);
        return () => clearInterval(timer);
    }, [showAutoMix, poll]);

    const update = async (changes: Partial<AutoMixSettings>) => {
        if (!autoMix || !settings?.available || saving) return;
        setSaving(true);
        setError('');
        try {
            const next = { ...settings, ...changes };
            const response = await autoMix.configureAutoMix(next.enabled, next.fadeSeconds, next.personality);
            setSettings(response);
            if (changes.enabled) void scan();
            if (changes.enabled === false && running) await pause();
        } catch {
            setError('No se pudo guardar el ajuste de AutoMix.');
        } finally {
            setSaving(false);
        }
    };

    const forced = settings?.personality === FORCED_DJ;
    const isReady = (status?: AnalysisStatus) => status === AnalysisStatus.Ready
        || (forced && status === AnalysisStatus.ForcedReady);
    const ready = songs.filter(song => isReady(song.status)).length;
    const pending = songs.filter(song => song.status === AnalysisStatus.Missing || song.status === AnalysisStatus.Quick).length;
    const crossfade = songs.length - ready - pending;
    const current = songs.find(song => song.record.song.id === songId);
    const analyzed = isReady(current?.status);
    const status = analyzed ? 'Pista analizada'
        : current?.status === AnalysisStatus.Quick ? 'Análisis básico guardado'
        : current?.status === AnalysisStatus.Missing ? 'Pista descargada · pendiente de análisis'
        : current ? 'Pista descargada · Smart Crossfade' : 'Pista actual fuera de la biblioteca descargada';
    const activeMode = personalities[settings?.personality ?? 2] ?? personalities[2];
    const available = Boolean(settings?.available);
    const lastFallback = settings?.lastReason && fallbackReasons[settings.lastReason];
    const fade = settings?.fadeSeconds ?? 6;
    const controlText = { color: text };

    return (
        <Modal visible={visible} onRequestClose={() => showMashup ? workspace.current?.back() : onClose()}
            transparent animationType="slide">
            <View style={[styles.backdrop, { backgroundColor: chrome.scrim }]}>
                {showMashup && mashup && (
                    <View style={[styles.mashupSheet, {
                        backgroundColor: chrome.sheetSurface,
                        paddingTop: insets.top, paddingBottom: insets.bottom,
                        paddingLeft: insets.left, paddingRight: insets.right,
                    }]}>
                        <MashupWorkspace ref={workspace} song={mashup.song} positionSeconds={mashup.positionSeconds}
                            onBack={() => setMashup(undefined)} onClose={() => { setMashup(undefined); onClose(); }} />
                    </View>
                )}
                {!showMashup && <Pressable accessibilityLabel="Cerrar AutoMix" onPress={onClose} style={StyleSheet.absoluteFill} />}
                {!showMashup && <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: chrome.sheetSurface }]}>
                    <View style={[styles.heading, { borderBottomColor: chrome.border }]}>
                        <View style={styles.titleWrap}>
                            <Ionicons name="shuffle" color={primary} size={25} />
                            <Text accessibilityRole="header" style={[styles.title, controlText]}>AutoMix</Text>
                        </View>
                        <Pressable accessibilityRole="button" accessibilityLabel="Cerrar" style={styles.touch} onPress={onClose}>
                            <Ionicons name="close" color={text} size={23} />
                        </Pressable>
                    </View>
                    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 20 }]}>
                        {mashupAvailable && song && (
                            <Pressable accessibilityRole="button"
                                onPress={() => {
                                    const player = usePlayerStore.getState().player;
                                    setMashup({
                                        song,
                                        positionSeconds: player.currentSong?.id === song.id ? player.position / 1000 : 0,
                                    });
                                }}
                                style={({ pressed }) => [styles.mashup, { backgroundColor: pressed ? chrome.pressedSurface : chrome.primarySoft }]}>
                                <Ionicons name="musical-notes-outline" size={21} color={primary} accessible={false} />
                                <Text style={[styles.mashupLabel, controlText]}>Mashup</Text>
                                <Ionicons name="chevron-forward" size={20} color={textSecondary} accessible={false} />
                            </Pressable>
                        )}
                        <View style={styles.row}>
                            <Text style={[styles.label, controlText]}>Mezcla automática</Text>
                            <Switch accessibilityLabel="Mezcla automática" value={Boolean(settings?.enabled)}
                                disabled={!available || saving} onValueChange={(enabled) => void update({ enabled })}
                                trackColor={{ false: chrome.border, true: primary }} />
                        </View>
                        {settings && !available && <Text style={{ color: textSecondary }}>AutoMix no está disponible en este dispositivo.</Text>}
                        {available && (
                            <>
                                <View style={styles.options}>
                                    <Text style={[styles.label, controlText]}>Personalidad</Text>
                                    <View style={styles.choices}>
                                        {personalities.map(({ name }, index) => {
                                            const selected = settings?.personality === index;
                                            return (
                                                <Pressable key={name} disabled={saving} accessibilityRole="radio" accessibilityState={{ selected, checked: selected }}
                                                    onPress={() => void update({ personality: index })}
                                                    style={[styles.choice, { backgroundColor: selected ? primary : chrome.mutedSurface }]}>
                                                    <Text style={{ color: selected ? chrome.onPrimary : text, fontWeight: '600' }}>{name}</Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                    <Text style={{ color: textSecondary }}>{activeMode.description}</Text>
                                </View>
                                <View style={styles.row}>
                                    <Text style={[styles.label, controlText]}>{forced ? 'Fundido de respaldo' : 'Duración del fundido'}</Text>
                                    <View style={styles.stepper}>
                                        <Pressable accessibilityRole="button" accessibilityLabel="Acortar fundido" disabled={saving || fade <= 0}
                                            style={[styles.touch, { opacity: fade <= 0 ? 0.35 : 1 }]} onPress={() => void update({ fadeSeconds: fade - 1 })}>
                                            <Ionicons name="remove" size={22} color={text} />
                                        </Pressable>
                                        <Text accessibilityLiveRegion="polite" style={[styles.seconds, controlText]}>{fade === 0 ? 'Off' : `${fade} s`}</Text>
                                        <Pressable accessibilityRole="button" accessibilityLabel="Alargar fundido" disabled={saving || fade >= 12}
                                            style={[styles.touch, { opacity: fade >= 12 ? 0.35 : 1 }]} onPress={() => void update({ fadeSeconds: fade + 1 })}>
                                            <Ionicons name="add" size={22} color={text} />
                                        </Pressable>
                                    </View>
                                </View>
                                {settings?.enabled && lastFallback && (
                                    <Text style={{ color: textSecondary }}>
                                        {settings.lastStrategy === 0 ? 'Último cambio normal' : 'Último Smart Crossfade'} · {lastFallback}
                                    </Text>
                                )}
                                {settings?.enabled && (
                                    <View style={[styles.library, { borderTopColor: chrome.border }]}>
                                        <View style={styles.options}>
                                            <Text style={[styles.label, controlText]}>Biblioteca descargada</Text>
                                            <Text style={{ color: textSecondary }}>{isOffline ? 'Sin conexión' : 'Con conexión'} · {status}</Text>
                                            <Text accessibilityLiveRegion="polite" style={controlText}>
                                                {scanning ? 'Comprobando canciones…' : `${ready} de ${songs.length} preparadas para ${forced ? 'DJ forzado' : 'Adaptive'}`}
                                            </Text>
                                        </View>
                                        <FastPreparationSwitch value={Boolean(preparation?.fast)} disabled={!preparation}
                                            onChange={fast => void setFast(fast)} />
                                        {preparation && preparation.remaining > 0 && (
                                            <PreparationProgress progress={preparation.progress} remaining={preparation.remaining}
                                                waiting={preparation.paused ? 'Pausado' : preparation.fast || preparation.plugged ? 'En cola' : 'En espera de carga'} />
                                        )}
                                        {!scanning && crossfade > 0 && (
                                            <Text style={{ color: textSecondary }}>{crossfade} con Smart Crossfade cuando estén disponibles en el dispositivo.</Text>
                                        )}
                                        {preparation && preparation.failures > 0 && (
                                            <Text style={{ color: textSecondary }}>{preparation.failures} con respaldo de reproducción</Text>
                                        )}
                                        {preparationError && <Text style={{ color: chrome.warning }}>{preparationError}</Text>}
                                        {running ? (
                                            <Pressable accessibilityRole="button" style={[styles.action, { backgroundColor: chrome.mutedSurface }]} onPress={() => void pause()}>
                                                <Text style={controlText}>Pausar preparación</Text>
                                            </Pressable>
                                        ) : (pending > 0 || Boolean(preparation?.remaining)) && !scanning ? (
                                            <Pressable accessibilityRole="button" style={[styles.action, { backgroundColor: primary }]} onPress={() => void prepare()}>
                                                <Text style={{ color: chrome.onPrimary, fontWeight: '700' }}>{preparation?.paused ? 'Continuar preparación' : 'Preparar biblioteca'}</Text>
                                            </Pressable>
                                        ) : null}
                                    </View>
                                )}
                            </>
                        )}
                        {error !== '' && <Text accessibilityLiveRegion="polite" style={{ color: chrome.warning }}>{error}</Text>}
                    </ScrollView>
                </View>}
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
    sheet: { width: '100%', maxWidth: 580, maxHeight: '90%', borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' },
    mashupSheet: { width: '100%', maxWidth: 760, height: '100%', overflow: 'hidden' },
    mashup: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
    mashupLabel: { flex: 1, fontSize: 16, fontWeight: '700' },
    heading: { paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    titleWrap: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    title: { fontSize: 22, fontWeight: '700' },
    content: { padding: 20, gap: 17 },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    label: { fontSize: 16, fontWeight: '600' },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    choice: { borderRadius: 10, minHeight: 44, paddingHorizontal: 17, justifyContent: 'center' },
    options: { gap: 8 },
    stepper: { flexDirection: 'row', alignItems: 'center' },
    touch: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    seconds: { minWidth: 40, textAlign: 'center', fontVariant: ['tabular-nums'] },
    library: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 15, gap: 11 },
    action: { minHeight: 44, borderRadius: 10, paddingHorizontal: 15, paddingVertical: 11, justifyContent: 'center', alignItems: 'center' },
});
