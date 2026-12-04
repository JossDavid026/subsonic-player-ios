import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import type { MashupMode, MashupStem } from './types';

export const modeLabels: Record<MashupMode, string> = {
    manual: 'Manual',
    automatic: 'Automático',
    professional: 'Automático profesional',
};

export const stemLabels: Record<MashupStem, string> = {
    mix: 'Mezcla original',
    instrumental: 'Instrumental',
    vocals: 'Voz',
    drums: 'Batería',
    bass: 'Bajo',
    other: 'Otros',
};

export function mashupTime(seconds: number) {
    const whole = Math.max(0, Math.round(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function useMashupTheme() {
    const theme = useThemeStore(state => state.currentTheme);
    return { colors: theme.colors, chrome: getThemeChrome(theme) };
}

type Icon = keyof typeof Ionicons.glyphMap;

export function MashupButton({
    label, onPress, icon, variant = 'quiet', disabled = false, selected, accessibilityLabel, style,
}: {
    label: string;
    onPress: () => void;
    icon?: Icon;
    variant?: 'quiet' | 'primary' | 'accent' | 'danger';
    disabled?: boolean;
    selected?: boolean;
    accessibilityLabel?: string;
    style?: StyleProp<ViewStyle>;
}) {
    const { colors, chrome } = useMashupTheme();
    const active = selected || variant === 'primary';
    const color = active ? chrome.onPrimary : variant === 'danger' ? chrome.danger : colors.text;
    const background = active ? colors.primary : variant === 'accent' ? chrome.primarySoft : chrome.mutedSurface;
    return (
        <Pressable
            accessibilityRole={selected === undefined ? 'button' : 'radio'}
            accessibilityLabel={accessibilityLabel ?? label}
            accessibilityState={{ disabled, ...(selected === undefined ? {} : { checked: selected, selected }) }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
                styles.button, { backgroundColor: background, opacity: disabled ? 0.45 : pressed ? 0.72 : 1 },
                style,
            ]}
        >
            {icon && <Ionicons name={icon} size={19} color={color} accessible={false} />}
            <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
        </Pressable>
    );
}

export function MashupIconButton({
    icon, label, onPress, disabled = false,
}: { icon: Icon; label: string; onPress: () => void; disabled?: boolean }) {
    const { colors, chrome } = useMashupTheme();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
                styles.iconButton, { backgroundColor: pressed ? chrome.pressedSurface : undefined, opacity: disabled ? 0.45 : 1 },
            ]}
        >
            <Ionicons name={icon} size={22} color={colors.text} accessible={false} />
        </Pressable>
    );
}

export function MashupHeading({ title, onBack, onClose, locked = false }: {
    title: string;
    onBack: () => void;
    onClose: () => void;
    locked?: boolean;
}) {
    const { colors, chrome } = useMashupTheme();
    return (
        <View style={[styles.heading, { borderBottomColor: chrome.border }]}>
            <MashupIconButton icon="chevron-back" label="Volver" onPress={onBack} disabled={locked} />
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{title}</Text>
            <MashupIconButton icon="close" label="Cerrar Mashup" onPress={onClose} disabled={locked} />
        </View>
    );
}

export function MashupSection({ title, children }: { title: string; children: React.ReactNode }) {
    const { colors } = useMashupTheme();
    return (
        <View style={styles.section}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{title}</Text>
            {children}
        </View>
    );
}

export const mashupStyles = StyleSheet.create({
    content: { padding: 16, gap: 20 },
    caption: { fontSize: 14, lineHeight: 20 },
    buttons: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    input: { minHeight: 48, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 16 },
});

const styles = StyleSheet.create({
    heading: {
        flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56,
        paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth,
    },
    title: { flex: 1, fontSize: 22, fontWeight: '700' },
    button: {
        minHeight: 48, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
        flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center',
    },
    buttonLabel: { fontSize: 15, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
    iconButton: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    section: { gap: 8 },
    sectionTitle: { fontSize: 17, fontWeight: '700' },
});
