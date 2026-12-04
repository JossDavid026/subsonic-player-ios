import React from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import { curveEnergy, curveLabels, type EnergyProfile } from './context';

export function useRadioTheme() {
    const theme = useThemeStore(state => state.currentTheme);
    return { colors: theme.colors, chrome: getThemeChrome(theme) };
}

type Icon = React.ComponentProps<typeof Ionicons>['name'];

export function RadioButton({ label, accessibilityLabel, onPress, icon, selected, disabled, filled, danger }: {
    label: string;
    accessibilityLabel?: string;
    onPress: () => void;
    icon?: Icon;
    selected?: boolean;
    disabled?: boolean;
    filled?: boolean;
    danger?: boolean;
}) {
    const { colors, chrome } = useRadioTheme();
    const foreground = filled ? chrome.onPrimary : danger ? chrome.danger : colors.text;
    return (
        <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected, disabled }} disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [styles.button, {
                backgroundColor: filled ? colors.primary : selected ? chrome.primarySoft : pressed ? chrome.pressedSurface : chrome.mutedSurface,
                borderColor: selected ? colors.primary : chrome.border,
                opacity: disabled ? 0.5 : pressed && filled ? 0.82 : 1,
            }]}>
            {icon && <Ionicons name={icon} color={foreground} size={17} accessible={false} />}
            <Text style={[styles.buttonText, { color: foreground }]}>{label}</Text>
        </Pressable>
    );
}

export function RadioHeading({ children }: { children: React.ReactNode }) {
    const { colors } = useRadioTheme();
    return <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{children}</Text>;
}

export function RadioCaption({ children }: { children: React.ReactNode }) {
    const { colors } = useRadioTheme();
    return <Text style={[styles.caption, { color: colors.textSecondary }]}>{children}</Text>;
}

export function RadioCard({ children }: { children: React.ReactNode }) {
    const { colors, chrome } = useRadioTheme();
    return <View style={[styles.card, { backgroundColor: colors.surface, borderColor: chrome.border }]}>{children}</View>;
}

export function RadioOptions<T extends string>({ options, value, onChange }: {
    options: Readonly<Record<T, string>>;
    value: T;
    onChange: (value: T) => void;
}) {
    return <View style={styles.wrap}>{(Object.keys(options) as T[]).map(option => (
        <RadioButton key={option} label={options[option]} selected={value === option} onPress={() => onChange(option)} />
    ))}</View>;
}

export function RadioInput({ label, ...input }: TextInputProps & { label: string }) {
    const { colors, chrome } = useRadioTheme();
    return (
        <View style={styles.field}>
            <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
            <TextInput accessibilityLabel={label} {...input}
                placeholderTextColor={colors.textSecondary}
                style={[styles.input, { color: colors.text, borderColor: chrome.border, backgroundColor: chrome.mutedSurface }, input.style]} />
        </View>
    );
}

export function RadioSwitch({ label, checked, onChange }: {
    label: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
    const { colors, chrome } = useRadioTheme();
    return (
        <View style={styles.toggle}>
            <Text style={[styles.label, styles.flex, { color: colors.text }]}>{label}</Text>
            <Switch accessibilityLabel={label} value={checked} onValueChange={onChange}
                trackColor={{ true: colors.primary, false: chrome.pressedSurface }} />
        </View>
    );
}

export function RadioStepper({ label, value, onChange, min = 0, max = 100, step = 5, suffix = '%' }: {
    label: string; value: number; onChange: (value: number) => void;
    min?: number; max?: number; step?: number; suffix?: string;
}) {
    const { colors, chrome } = useRadioTheme();
    return (
        <View style={[styles.toggle, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chrome.border }]}>
            <Text style={[styles.label, styles.flex, { color: colors.text }]}>{label}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Reducir ${label.toLowerCase()}`}
                accessibilityState={{ disabled: value <= min }} disabled={value <= min}
                onPress={() => onChange(Math.max(min, value - step))}
                style={[styles.stepButton, { backgroundColor: chrome.mutedSurface, opacity: value <= min ? 0.4 : 1 }]}>
                <Ionicons name="remove" size={19} color={colors.text} accessible={false} />
            </Pressable>
            <Text accessibilityLiveRegion="polite" style={[styles.value, { color: colors.text }]}>{value}{suffix}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Aumentar ${label.toLowerCase()}`}
                accessibilityState={{ disabled: value >= max }} disabled={value >= max}
                onPress={() => onChange(Math.min(max, value + step))}
                style={[styles.stepButton, { backgroundColor: chrome.mutedSurface, opacity: value >= max ? 0.4 : 1 }]}>
                <Ionicons name="add" size={19} color={colors.text} accessible={false} />
            </Pressable>
        </View>
    );
}

export function EnergyChart({ points, compact = false }: { points: readonly [number, number, number]; compact?: boolean }) {
    const { colors, chrome } = useRadioTheme();
    const percents = points.map(point => Math.round(point * 100));
    return (
        <View accessible accessibilityLabel={`Energía, inicio ${percents[0]} por ciento, medio ${percents[1]} por ciento, final ${percents[2]} por ciento`}
            style={[styles.chart, compact && styles.compactChart]}>
            {['Inicio', 'Medio', 'Final'].map((label, index) => (
                <View key={label} style={styles.chartColumn}>
                    <View style={[styles.chartTrack, { backgroundColor: chrome.mutedSurface }]}>
                        <View style={[styles.chartBar, { backgroundColor: colors.primary, height: `${percents[index]}%` }]} />
                    </View>
                    {!compact && <Text style={[styles.chartLabel, { color: colors.textSecondary }]}>{label} · {percents[index]}%</Text>}
                </View>
            ))}
        </View>
    );
}

export function EnergyEditor({ profile, onChange }: { profile: EnergyProfile; onChange: (profile: EnergyProfile) => void }) {
    return (
        <>
            <RadioStepper label="Energía base" value={Math.round(profile.energy * 100)}
                onChange={energy => onChange({ ...profile, energy: energy / 100 })} />
            <RadioCaption>Curva de energía</RadioCaption>
            <RadioOptions options={curveLabels} value={profile.shape} onChange={shape => onChange({ ...profile, shape })} />
            <EnergyChart points={curveEnergy(profile)} />
        </>
    );
}

export const radioLayout = StyleSheet.create({
    wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' },
    column: { gap: 10 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    flex: { flex: 1 },
});

const styles = StyleSheet.create({
    ...radioLayout,
    card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 10 },
    button: {
        minHeight: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
        borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8,
    },
    buttonText: { fontWeight: '600', fontSize: 14, flexShrink: 1 },
    heading: { fontSize: 18, fontWeight: '700' },
    caption: { fontSize: 14, lineHeight: 20 },
    label: { fontSize: 15, fontWeight: '600' },
    field: { gap: 5 },
    input: {
        minHeight: 46, borderRadius: 9, borderWidth: 1, paddingVertical: 10, paddingHorizontal: 12, fontSize: 16,
    },
    toggle: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52 },
    stepButton: { width: 44, minHeight: 44, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
    value: { minWidth: 38, textAlign: 'center', fontVariant: ['tabular-nums'], fontWeight: '600' },
    chart: { flexDirection: 'row', gap: 8, height: 65 },
    compactChart: { height: 30, width: 70, gap: 4 },
    chartColumn: { flex: 1, gap: 2 },
    chartTrack: { flex: 1, minHeight: 12, borderRadius: 4, overflow: 'hidden', justifyContent: 'flex-end' },
    chartBar: { borderRadius: 4 },
    chartLabel: { fontSize: 12, fontVariant: ['tabular-nums'] },
});
