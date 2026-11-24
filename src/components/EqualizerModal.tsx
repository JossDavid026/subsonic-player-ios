import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    View,
    Text,
    TouchableOpacity,
    Modal,
    StyleSheet,
    ScrollView,
    TextInput,
    ActivityIndicator,
    useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store';
import { useAudioFxStore, type NormalizationMode } from '../store/audioFxStore';
import { EQ_PRESETS } from '../services/eqPresets';
import { GraphicEqualizer } from './GraphicEqualizer';
import { TARGET_CURVES } from '../services/autoEqData';
import { runAutoEqAlgorithm, type EqBandResult } from '../services/autoEqEngine';
import {
    fetchAutoEqIndex,
    fetchHeadphoneData,
    searchHeadphones,
    POPULAR_HEADPHONES,
    type HeadphoneEntry,
} from '../services/autoEqImporter';

interface EqualizerModalProps {
    visible: boolean;
    onClose: () => void;
}

type Tab = 'graphic' | 'presets' | 'autoeq' | 'effects' | 'volume';

// Discrete levels for the bass/virtualizer chips (SRP: pure UI mapping 0..1).
const LEVELS: { id: string; label: string; value: number }[] = [
    { id: 'off', label: 'Off', value: 0 },
    { id: 'low', label: 'Bajo', value: 0.33 },
    { id: 'mid', label: 'Medio', value: 0.66 },
    { id: 'high', label: 'Alto', value: 1 },
];

function levelIdFor(value: number): string {
    return LEVELS.reduce((best, l) => (Math.abs(l.value - value) < Math.abs(best.value - value) ? l : best)).id;
}

const PREAMP_MIN_DB = 0;
const PREAMP_MAX_DB = 15;

const TAB_LABELS: Record<Tab, string> = {
    graphic: 'Barras',
    presets: 'Presets',
    autoeq: 'AutoEQ',
    effects: 'Efectos',
    volume: 'Volumen',
};

export const EqualizerModal: React.FC<EqualizerModalProps> = ({ visible, onClose }) => {
    const { currentTheme } = useThemeStore();
    const colors = currentTheme.colors;
    const isGlassmorphism = currentTheme.flags?.useGlassmorphism;
    const insets = useSafeAreaInsets();
    const compact = useWindowDimensions().height < 500;

    const {
        eqMode,
        presetId,
        autoEqHeadphoneName,
        setPreset,
        setEqMode,
        setAutoEq,
        bassBoost,
        virtualizer,
        setBassBoost,
        setVirtualizer,
        normalizationEnabled,
        normalizationMode,
        normalizationPreampDb,
        setNormalizationEnabled,
        setNormalizationMode,
        setNormalizationPreamp,
    } = useAudioFxStore();

    const [tab, setTab] = useState<Tab>('graphic');
    const [query, setQuery] = useState('');
    const [allHeadphones, setAllHeadphones] = useState<HeadphoneEntry[]>(POPULAR_HEADPHONES);
    const [loadingIndex, setLoadingIndex] = useState(false);
    const [targetId, setTargetId] = useState('harman_oe_2018');
    const [runningEntry, setRunningEntry] = useState<string | null>(null);
    const [runError, setRunError] = useState<string | null>(null);

    useEffect(() => {
        if (!visible || tab !== 'autoeq') return;
        let cancelled = false;
        setLoadingIndex(true);
        fetchAutoEqIndex()
            .then((entries) => {
                if (!cancelled) setAllHeadphones(entries);
            })
            .finally(() => {
                if (!cancelled) setLoadingIndex(false);
            });
        return () => {
            cancelled = true;
        };
    }, [visible, tab]);

    const results = useMemo(() => searchHeadphones(query, allHeadphones, 'all', 40), [query, allHeadphones]);

    const handleRunAutoEq = useCallback(
        async (entry: HeadphoneEntry) => {
            setRunningEntry(entry.name);
            setRunError(null);
            try {
                const measurement = await fetchHeadphoneData(entry);
                const target = TARGET_CURVES.find((t) => t.id === targetId) ?? TARGET_CURVES[0];
                const bands: EqBandResult[] = runAutoEqAlgorithm(measurement, target.data, 10, 16000, 20, 5.0, 48000);
                if (bands.length === 0) {
                    setRunError('Este audifono ya esta cerca del objetivo, no se necesita correccion.');
                    return;
                }
                setAutoEq(entry.name, bands);
            } catch (e) {
                setRunError(e instanceof Error ? e.message : 'No se pudo calcular el AutoEQ.');
            } finally {
                setRunningEntry(null);
            }
        },
        [targetId, setAutoEq]
    );

    const eqEnabled = eqMode !== 'off';

    return (
        <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
            <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
                <TouchableOpacity
                    activeOpacity={1}
                    style={[
                        styles.container,
                        {
                            backgroundColor: isGlassmorphism ? 'rgba(30, 30, 30, 0.92)' : colors.surface,
                            paddingBottom: Math.max(insets.bottom, 32),
                        },
                        compact && { maxHeight: '96%', paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12) },
                    ]}
                >
                    <View style={[styles.header, compact && { marginBottom: 8 }]}>
                        <View style={styles.headerLeft}>
                            <Ionicons name="options" size={24} color={colors.primary} />
                            <Text style={[styles.title, { color: colors.text }]}>Audio</Text>
                        </View>
                        <TouchableOpacity onPress={onClose} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                            <Ionicons name="close" size={24} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    {(tab === 'graphic' || tab === 'presets' || tab === 'autoeq') && (
                        <TouchableOpacity
                            style={[styles.toggleRow, compact && { marginBottom: 8, paddingVertical: 6, minHeight: 44 }]}
                            activeOpacity={0.7}
                            onPress={() => setEqMode(eqEnabled ? 'off' : 'manual')}
                        >
                            <View style={styles.toggleLeft}>
                                <Ionicons name="power" size={18} color={eqEnabled ? colors.primary : colors.textSecondary} />
                                <Text style={[styles.toggleLabel, { color: colors.text }]}>
                                    {eqEnabled ? 'Ecualizador activo' : 'Ecualizador apagado'}
                                </Text>
                            </View>
                            <View
                                style={[
                                    styles.toggleSwitch,
                                    { backgroundColor: eqEnabled ? colors.primary : '#444' },
                                ]}
                            >
                                <View style={[styles.toggleThumb, eqEnabled && styles.toggleThumbActive]} />
                            </View>
                        </TouchableOpacity>
                    )}

                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={[styles.tabs, { borderColor: '#333' }, compact && { marginBottom: 8 }]}
                        contentContainerStyle={styles.tabsContent}
                    >
                        {(['graphic', 'presets', 'autoeq', 'effects', 'volume'] as Tab[]).map((t) => (
                            <TouchableOpacity
                                key={t}
                                style={[styles.tabButton, tab === t && { borderBottomColor: colors.primary, borderBottomWidth: 2 }]}
                                onPress={() => setTab(t)}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: tab === t }}
                            >
                                <Text style={[styles.tabLabel, { color: tab === t ? colors.primary : colors.textSecondary }]}>
                                    {TAB_LABELS[t]}
                                </Text>
                            </TouchableOpacity>
                        ))}
                    </ScrollView>

                    {tab === 'graphic' && <GraphicEqualizer />}

                    {tab === 'presets' && (
                        <ScrollView style={styles.scroll} contentContainerStyle={styles.presetGrid}>
                            {EQ_PRESETS.map((preset) => {
                                const selected = eqMode === 'manual' && presetId === preset.id;
                                return (
                                    <TouchableOpacity
                                        key={preset.id}
                                        style={[
                                            styles.presetChip,
                                            {
                                                borderColor: selected ? colors.primary : '#333',
                                                backgroundColor: selected ? `${colors.primary}22` : 'transparent',
                                            },
                                        ]}
                                        onPress={() => setPreset(preset.id)}
                                    >
                                        <Text style={[styles.presetLabel, { color: selected ? colors.primary : colors.text }]}>
                                            {preset.name}
                                        </Text>
                                    </TouchableOpacity>
                                );
                            })}
                        </ScrollView>
                    )}

                    {tab === 'autoeq' && (
                        <View style={styles.autoEqContainer}>
                            {autoEqHeadphoneName && eqMode === 'autoeq' && (
                                <View style={[styles.activeAutoEq, { backgroundColor: `${colors.primary}15` }]}>
                                    <Ionicons name="checkmark-circle" size={18} color={colors.primary} />
                                    <Text style={[styles.activeAutoEqText, { color: colors.primary }]} numberOfLines={1}>
                                        Aplicado: {autoEqHeadphoneName}
                                    </Text>
                                </View>
                            )}

                            <View style={styles.targetRow}>
                                {TARGET_CURVES.map((t) => (
                                    <TouchableOpacity
                                        key={t.id}
                                        style={[
                                            styles.targetChip,
                                            {
                                                borderColor: targetId === t.id ? colors.primary : '#333',
                                                backgroundColor: targetId === t.id ? `${colors.primary}22` : 'transparent',
                                            },
                                        ]}
                                        onPress={() => setTargetId(t.id)}
                                    >
                                        <Text
                                            style={[
                                                styles.targetLabel,
                                                { color: targetId === t.id ? colors.primary : colors.textSecondary },
                                            ]}
                                        >
                                            {t.label}
                                        </Text>
                                    </TouchableOpacity>
                                ))}
                            </View>

                            <TextInput
                                value={query}
                                onChangeText={setQuery}
                                placeholder="Buscar audifono (ej: Sony WH-1000XM5)"
                                placeholderTextColor={colors.textSecondary}
                                style={[styles.searchInput, { color: colors.text, borderColor: '#333' }]}
                            />

                            {runError && (
                                <Text style={[styles.errorText, { color: '#ff6b6b' }]} numberOfLines={2}>
                                    {runError}
                                </Text>
                            )}

                            {loadingIndex ? (
                                <ActivityIndicator color={colors.primary} style={{ marginTop: 20 }} />
                            ) : (
                                <ScrollView style={styles.scroll}>
                                    {results.map((entry) => (
                                        <TouchableOpacity
                                            key={`${entry.path}/${entry.fileName}`}
                                            style={[styles.headphoneRow, { borderColor: '#2a2a2a' }]}
                                            onPress={() => handleRunAutoEq(entry)}
                                            disabled={runningEntry !== null}
                                        >
                                            <Ionicons
                                                name={entry.type === 'in-ear' ? 'headset-outline' : 'headset'}
                                                size={18}
                                                color={colors.textSecondary}
                                            />
                                            <Text style={[styles.headphoneLabel, { color: colors.text }]} numberOfLines={1}>
                                                {entry.name}
                                            </Text>
                                            {runningEntry === entry.name && (
                                                <ActivityIndicator size="small" color={colors.primary} />
                                            )}
                                        </TouchableOpacity>
                                    ))}
                                </ScrollView>
                            )}
                        </View>
                    )}

                    {tab === 'effects' && (
                        <View style={styles.fxContainer}>
                            <Text style={[styles.fxLabel, { color: colors.text }]}>Realce de graves</Text>
                            <View style={styles.levelRow}>
                                {LEVELS.map((l) => {
                                    const selected = levelIdFor(bassBoost) === l.id;
                                    return (
                                        <TouchableOpacity
                                            key={l.id}
                                            style={[
                                                styles.levelChip,
                                                {
                                                    borderColor: selected ? colors.primary : '#333',
                                                    backgroundColor: selected ? `${colors.primary}22` : 'transparent',
                                                },
                                            ]}
                                            onPress={() => setBassBoost(l.value)}
                                        >
                                            <Text style={[styles.levelLabel, { color: selected ? colors.primary : colors.textSecondary }]}>
                                                {l.label}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>

                            <Text style={[styles.fxLabel, { color: colors.text, marginTop: 20 }]}>Envolvente</Text>
                            <View style={styles.levelRow}>
                                {LEVELS.map((l) => {
                                    const selected = levelIdFor(virtualizer) === l.id;
                                    return (
                                        <TouchableOpacity
                                            key={l.id}
                                            style={[
                                                styles.levelChip,
                                                {
                                                    borderColor: selected ? colors.primary : '#333',
                                                    backgroundColor: selected ? `${colors.primary}22` : 'transparent',
                                                },
                                            ]}
                                            onPress={() => setVirtualizer(l.value)}
                                        >
                                            <Text style={[styles.levelLabel, { color: selected ? colors.primary : colors.textSecondary }]}>
                                                {l.label}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>

                            <Text style={[styles.fxHint, { color: colors.textSecondary }]}>
                                Efectos sobre la salida de audio (Android 9+). Pueden no estar disponibles en todos los dispositivos.
                            </Text>
                        </View>
                    )}

                    {tab === 'volume' && (
                        <View style={styles.fxContainer}>
                            <TouchableOpacity
                                style={styles.toggleRow}
                                activeOpacity={0.7}
                                onPress={() => setNormalizationEnabled(!normalizationEnabled)}
                            >
                                <View style={styles.toggleLeft}>
                                    <Ionicons name="pulse" size={18} color={normalizationEnabled ? colors.primary : colors.textSecondary} />
                                    <Text style={[styles.toggleLabel, { color: colors.text }]}>
                                        {normalizationEnabled ? 'Normalización activa' : 'Normalización apagada'}
                                    </Text>
                                </View>
                                <View style={[styles.toggleSwitch, { backgroundColor: normalizationEnabled ? colors.primary : '#444' }]}>
                                    <View style={[styles.toggleThumb, normalizationEnabled && styles.toggleThumbActive]} />
                                </View>
                            </TouchableOpacity>

                            <Text style={[styles.fxLabel, { color: colors.text, marginTop: 20 }]}>Referencia</Text>
                            <View style={styles.levelRow}>
                                {(['track', 'album'] as NormalizationMode[]).map((m) => {
                                    const selected = normalizationMode === m;
                                    return (
                                        <TouchableOpacity
                                            key={m}
                                            disabled={!normalizationEnabled}
                                            style={[
                                                styles.levelChip,
                                                {
                                                    borderColor: selected ? colors.primary : '#333',
                                                    backgroundColor: selected ? `${colors.primary}22` : 'transparent',
                                                    opacity: normalizationEnabled ? 1 : 0.5,
                                                },
                                            ]}
                                            onPress={() => setNormalizationMode(m)}
                                        >
                                            <Text style={[styles.levelLabel, { color: selected ? colors.primary : colors.textSecondary }]}>
                                                {m === 'track' ? 'Por pista' : 'Por álbum'}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>

                            <Text style={[styles.fxLabel, { color: colors.text, marginTop: 20 }]}>Preamplificación</Text>
                            <View style={styles.stepperRow}>
                                <TouchableOpacity
                                    disabled={!normalizationEnabled}
                                    style={[styles.stepBtn, { borderColor: '#333', opacity: normalizationEnabled ? 1 : 0.5 }]}
                                    onPress={() => setNormalizationPreamp(Math.max(PREAMP_MIN_DB, normalizationPreampDb - 1))}
                                >
                                    <Ionicons name="remove" size={22} color={colors.text} />
                                </TouchableOpacity>
                                <Text style={[styles.stepValue, { color: colors.text }]}>{normalizationPreampDb} dB</Text>
                                <TouchableOpacity
                                    disabled={!normalizationEnabled}
                                    style={[styles.stepBtn, { borderColor: '#333', opacity: normalizationEnabled ? 1 : 0.5 }]}
                                    onPress={() => setNormalizationPreamp(Math.min(PREAMP_MAX_DB, normalizationPreampDb + 1))}
                                >
                                    <Ionicons name="add" size={22} color={colors.text} />
                                </TouchableOpacity>
                            </View>

                            <Text style={[styles.fxHint, { color: colors.textSecondary }]}>
                                Iguala el volumen entre canciones atenuando las más fuertes según las etiquetas ReplayGain del servidor.
                                La preamplificación sube el nivel de referencia: súbela si el volumen general queda demasiado bajo (a costa
                                de menos margen y menos normalización). Requiere que el servidor OpenSubsonic envíe ReplayGain.
                            </Text>
                        </View>
                    )}
                </TouchableOpacity>
            </TouchableOpacity>
        </Modal>
    );
};

const styles = StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.6)', justifyContent: 'flex-end' },
    container: {
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        paddingTop: 20,
        paddingBottom: 32,
        paddingHorizontal: 24,
        maxHeight: '85%',
    },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
    headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    title: { fontSize: 18, fontWeight: '700' },
    toggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 14,
        marginBottom: 16,
        backgroundColor: 'rgba(255,255,255,0.04)',
    },
    toggleLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    toggleLabel: { fontSize: 14, fontWeight: '600' },
    toggleSwitch: { width: 48, height: 28, borderRadius: 14, justifyContent: 'center', paddingHorizontal: 3 },
    toggleThumb: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' },
    toggleThumbActive: { alignSelf: 'flex-end' },
    tabs: { flexGrow: 0, borderBottomWidth: 1, marginBottom: 16 },
    tabsContent: { alignItems: 'center' },
    tabButton: { paddingVertical: 10, paddingHorizontal: 16 },
    tabLabel: { fontSize: 13, fontWeight: '600' },
    scroll: { maxHeight: 380 },
    presetGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingBottom: 8 },
    presetChip: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1 },
    presetLabel: { fontSize: 13, fontWeight: '600' },
    autoEqContainer: { flex: 1 },
    infoText: { fontSize: 13, textAlign: 'center', paddingVertical: 20 },
    activeAutoEq: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 12,
        marginBottom: 12,
    },
    activeAutoEqText: { fontSize: 13, fontWeight: '600', flex: 1 },
    targetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    targetChip: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1 },
    targetLabel: { fontSize: 12, fontWeight: '600' },
    searchInput: {
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 10,
        fontSize: 14,
        marginBottom: 12,
    },
    errorText: { fontSize: 12, marginBottom: 8 },
    headphoneRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headphoneLabel: { fontSize: 13, flex: 1 },
    fxContainer: { paddingTop: 4, paddingBottom: 8 },
    fxLabel: { fontSize: 14, fontWeight: '600', marginBottom: 10 },
    levelRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    levelChip: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1 },
    levelLabel: { fontSize: 13, fontWeight: '600' },
    fxHint: { fontSize: 12, lineHeight: 17, marginTop: 20 },
    stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 20 },
    stepBtn: {
        width: 44,
        height: 44,
        borderRadius: 22,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    stepValue: { fontSize: 16, fontWeight: '700', minWidth: 60, textAlign: 'center' },
});

export default EqualizerModal;
