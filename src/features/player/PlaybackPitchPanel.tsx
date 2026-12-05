import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../../store/themeStore';
import { MAX_PITCH, MIN_PITCH, pitchLabel } from './playbackPitch';
import { usePlaybackPitch } from './usePlaybackPitch';

export function PlaybackPitchPanel({ songKey, onClose }: { songKey: string; onClose: () => void }) {
    const { colors } = useThemeStore(state => state.currentTheme);
    const { status, setPitch } = usePlaybackPitch(songKey);
    const semitones = status?.semitones ?? 0;
    const message = status?.error || (status?.pending ? 'Preparando el audio…'
        : status?.available === false ? 'El control de tono no está disponible.' : '');

    return <View accessibilityViewIsModal style={[styles.panel, { backgroundColor: colors.surface }]}>
        <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>Tono</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Cerrar tono" onPress={onClose} style={styles.button}>
                <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
        </View>
        <View style={styles.row}>
            {step(-1, 'remove', 'Bajar un semitono')}
            <View style={styles.reading} accessible accessibilityLiveRegion="polite"
                accessibilityLabel={`Tono: ${semitones} semitonos`}>
                <Text style={[styles.value, { color: colors.primary }]}>{status ? pitchLabel(semitones) : '…'}</Text>
                <Text style={{ color: colors.text }}>semitonos</Text>
            </View>
            {step(1, 'add', 'Subir un semitono')}
        </View>
        <Pressable accessibilityRole="button" disabled={!status?.available || (semitones === 0 && !message)}
            onPress={() => void setPitch(0)} style={styles.original}>
            <Text style={{ color: colors.text }}>Restaurar tono original</Text>
        </Pressable>
        {!!message && <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{message}</Text>}
    </View>;

    function step(delta: number, icon: 'remove' | 'add', label: string) {
        const next = semitones + delta;
        const disabled = !status?.available || next < MIN_PITCH || next > MAX_PITCH;
        return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
            onPress={() => void setPitch(next)} style={[styles.button, { opacity: disabled ? 0.4 : 1 }]}>
            <Ionicons name={icon} size={26} color={colors.text} />
        </Pressable>;
    }
}

const styles = StyleSheet.create({
    panel: { padding: 20, borderRadius: 18, width: '100%', maxWidth: 350, gap: 12 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    heading: { fontSize: 21, fontWeight: '700' },
    button: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
    reading: { minWidth: 106, alignItems: 'center' },
    value: { fontSize: 37, fontWeight: '700', fontVariant: ['tabular-nums'] },
    original: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
