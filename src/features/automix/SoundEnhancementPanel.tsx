import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import { soundEnhancement, type SoundConfiguration, type SoundSettings } from './soundNative';
import type { Song } from '../../types';
import { OfflineStemsPanel } from './OfflineStemsPanel';

const modes = ['Off', 'Suave', 'Inmersivo'];
const profiles = ['KEMAR', 'KU100', 'CIPIC'];
const comparisonLabels = ['A · Original', 'B · Con efectos', 'C · Con efectos, mismo volumen'];
const descriptions = [
    'Conserva la imagen estéreo de la grabación.',
    'Suaviza el paneo extremo y añade un reflejo corto.',
    'Sitúa cinco altavoces virtuales alrededor de ti. Usa audífonos.',
];

export function SoundEnhancementPanel({ visible, onClose, song }: { visible: boolean; onClose: () => void; song: Song }) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    const { primary, text, textSecondary } = theme.colors;
    const insets = useSafeAreaInsets();
    const [settings, setSettings] = useState<SoundConfiguration>();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(false);
    const revision = useRef(0);
    const writing = useRef(false);

    useEffect(() => {
        if (!visible || !soundEnhancement) return;
        const bridge = soundEnhancement;
        let open = true;
        const refresh = () => {
            if (writing.current) return;
            const startingRevision = revision.current;
            void bridge.getSoundEnhancement().then(value => {
                if (open && revision.current === startingRevision) {
                    setSettings(value);
                    setError(false);
                }
            }).catch(() => {
                if (open && revision.current === startingRevision) setError(true);
            });
        };
        refresh();
        const poll = setInterval(refresh, 1200);
        return () => { open = false; clearInterval(poll); };
    }, [visible]);

    const save = async (configure: () => Promise<SoundConfiguration>) => {
        if (!settings?.available || !soundEnhancement || writing.current) return;
        writing.current = true;
        revision.current += 1;
        setSaving(true);
        try {
            setSettings(await configure());
            setError(false);
        } catch {
            setError(true);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    };

    const update = (changes: Partial<SoundSettings>) => {
        if (!settings || !soundEnhancement) return;
        const bridge = soundEnhancement;
        const next = { ...settings, ...changes };
        return save(() => bridge.configureSoundEnhancement(next.enabled, next.spatial, next.hrtf, next.original));
    };

    const compare = (position: number) => {
        const configureComparison = soundEnhancement?.compareSoundEnhancement;
        if (configureComparison) return save(() => configureComparison(position));
        return update({ original: position === 0 });
    };

    const available = Boolean(settings?.available);
    const active = Boolean(settings?.enabled || settings?.spatial);
    const disabled = !available || saving;
    const comparison = settings?.comparison ?? Number(!settings?.original);
    const comparisonDescriptions = [
        'Audio de la grabación al nivel original.',
        settings?.enabled ? 'Efectos con sonoridad normalizada a −23 LUFS.' : 'Efectos espaciales seleccionados.',
        'Los mismos efectos con la sonoridad de la grabación.',
    ];
    const choices = (labels: string[], current: number, select: (index: number) => void, locked: (index: number) => boolean) => (
        <View style={styles.choices}>
            {labels.map((label, index) => {
                const selected = current === index;
                const blocked = disabled || locked(index);
                return (
                    <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: blocked }}
                        disabled={blocked} onPress={() => select(index)}
                        style={[styles.choice, { backgroundColor: selected ? primary : chrome.mutedSurface, opacity: blocked ? 0.55 : 1 }]}>
                        <Text style={{ color: selected ? chrome.onPrimary : text, fontWeight: '600' }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );

    return (
        <Modal visible={visible} onRequestClose={onClose} transparent animationType="slide">
            <View style={[styles.backdrop, { backgroundColor: chrome.scrim }]}>
                <Pressable accessibilityLabel="Cerrar mejora de sonido" onPress={onClose} style={StyleSheet.absoluteFill} />
                <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: chrome.sheetSurface }]}>
                    <View style={[styles.heading, { borderBottomColor: chrome.border }]}>
                        <Text accessibilityRole="header" style={[styles.title, { color: text }]}>Mejora de sonido</Text>
                        <Pressable accessibilityRole="button" accessibilityLabel="Cerrar" style={styles.close} onPress={onClose}>
                            <Ionicons name="close" color={text} size={23} />
                        </Pressable>
                    </View>
                    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 20 }]}>
                        <View style={styles.row}>
                            <Text style={[styles.label, { color: text }]}>Mejora</Text>
                            <Switch accessibilityLabel="Mejora de sonido" value={Boolean(settings?.enabled)} disabled={disabled}
                                trackColor={{ false: chrome.border, true: primary }}
                                onValueChange={enabled => void update({ enabled })} />
                        </View>
                        <View style={styles.group}>
                            <Text style={[styles.label, { color: text }]}>Espacial</Text>
                            {choices(modes, settings?.spatial ?? 0, spatial => void update({ spatial }),
                                index => index === 2 && !settings?.hrtfAvailable)}
                            <Text style={{ color: textSecondary }}>{descriptions[settings?.spatial ?? 0]}</Text>
                            {available && !settings?.hrtfAvailable && (
                                <Text style={{ color: textSecondary }}>Inmersivo requiere los perfiles HRTF en esta compilación.</Text>
                            )}
                        </View>
                        {settings?.spatial === 2 && (
                            <View style={styles.group}>
                                <Text style={[styles.label, { color: text }]}>Perfil HRTF</Text>
                                {choices(profiles, settings.hrtf, hrtf => void update({ hrtf }), () => false)}
                            </View>
                        )}
                        <View style={[styles.group, styles.comparison, { borderTopColor: chrome.border }]}>
                            <Text style={[styles.label, { color: text }]}>Comparación A/B/C</Text>
                            {choices(comparisonLabels, comparison, index => void compare(index),
                                index => !active || Boolean(settings?.failed) || (index === 2 && !soundEnhancement?.compareSoundEnhancement))}
                            <Text style={{ color: textSecondary }}>{comparisonDescriptions[comparison]}</Text>
                            {comparison === 2 && !settings?.failed && (settings?.matchLimited || !settings?.matchReady) && (
                                <Text accessibilityLiveRegion="polite" style={{ color: settings?.matchLimited ? chrome.warning : textSecondary }}>
                                    {settings?.matchLimited ? 'El limitador protege los picos de C.' : 'Midiendo el volumen original…'}
                                </Text>
                            )}
                        </View>
                        {settings?.spatial === 2 && (
                            <Text style={{ color: textSecondary }}>
                                {'KEMAR · Bill Gardner y Keith Martin, © 1994 MIT Media Laboratory.\n'
                                    + 'KU100 · SADIE II D1, © 2018 University of York, Apache 2.0.\n'
                                    + 'CIPIC · © 2001 The Regents of the University of California.'}
                            </Text>
                        )}
                        {error || settings?.available === false || settings?.failed ? (
                            <Text accessibilityLiveRegion="polite" style={{ color: chrome.warning }}>
                                {settings?.failed ? 'La mejora se apagó por un fallo. La canción sigue con el audio original.'
                                    : 'El ajuste no está disponible en la salida actual.'}
                            </Text>
                        ) : null}
                        {visible && <OfflineStemsPanel key={song.id} song={song} />}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
    sheet: { width: '100%', maxWidth: 580, maxHeight: '90%', borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' },
    heading: { paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { fontSize: 22, fontWeight: '700', flexShrink: 1 },
    close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    content: { padding: 20, gap: 18 },
    group: { gap: 8 },
    comparison: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14 },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    label: { fontSize: 16, fontWeight: '600' },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    choice: { borderRadius: 10, minHeight: 48, paddingHorizontal: 16, paddingVertical: 8, justifyContent: 'center' },
});
