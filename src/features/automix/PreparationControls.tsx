import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import type { AudioPreparationProgress } from './stemsNative';

export function FastPreparationSwitch({ value, disabled, onChange }: {
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
}) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    return (
        <View style={styles.details}>
            <View style={styles.row}>
                <Text style={[styles.label, { color: theme.colors.text }]}>Modo rápido</Text>
                <Switch accessibilityLabel="Modo rápido" value={value} disabled={disabled} onValueChange={onChange}
                    trackColor={{ false: chrome.border, true: theme.colors.primary }} />
            </View>
            <Text style={{ color: value ? chrome.warning : theme.colors.textSecondary }}>
                {value ? 'Puede gastar más batería y calentar el teléfono.' : 'Apagado · la preparación espera a que el dispositivo esté cargando.'}
            </Text>
        </View>
    );
}

export function PreparationProgress({ progress, remaining, waiting }: {
    progress: AudioPreparationProgress | null | undefined;
    remaining: number;
    waiting: string;
}) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    const percent = progress && progress.percent >= 0 ? progress.percent : undefined;
    const seconds = progress?.seconds;
    const eta = seconds == null
        ? 'Estimando…'
        : seconds < 60 ? `≈ ${seconds} s` : `≈ ${Math.floor(seconds / 60)} min ${seconds % 60} s`;
    return (
        <View style={styles.details}>
            {progress && <Text numberOfLines={1} style={{ color: theme.colors.text }}>{progress.title}</Text>}
            <Text style={{ color: theme.colors.text }} accessibilityLiveRegion="polite">
                {[progress?.stage ?? waiting, percent === undefined ? null : `${percent} %`, progress ? eta : null].filter(Boolean).join(' · ')}
            </Text>
            <View accessibilityRole="progressbar"
                accessibilityValue={percent === undefined ? undefined : { min: 0, max: 100, now: percent }}
                style={[styles.progress, { backgroundColor: chrome.border }]}>
                {percent !== undefined && <View style={[styles.fill, { width: `${percent}%`, backgroundColor: theme.colors.primary }]} />}
            </View>
            <Text style={{ color: theme.colors.textSecondary }}>
                {remaining === 1 ? '1 canción restante' : `${remaining} canciones restantes`}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    details: { gap: 6 },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    label: { fontWeight: '600', fontSize: 16 },
    progress: { borderRadius: 3, height: 6, overflow: 'hidden' },
    fill: { height: '100%', borderRadius: 3 },
});
