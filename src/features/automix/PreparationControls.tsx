import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import type { AudioPreparationProgress, StemPreparationResult } from './stemsNative';

interface PreparationSwitchProps {
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
}

export function FastPreparationSwitch({ value, disabled, onChange }: PreparationSwitchProps) {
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

export function StemPlaybackSwitch({ value, disabled, onChange }: PreparationSwitchProps) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    return (
        <View style={styles.details}>
            <View style={[styles.row, styles.accelerationRow]}>
                <Text style={[styles.label, styles.accelerationLabel, { color: theme.colors.text }]}>Preparar con audio en reproducción</Text>
                <Switch accessibilityLabel="Preparar con audio en reproducción" value={value} disabled={disabled} onValueChange={onChange}
                    trackColor={{ false: chrome.border, true: theme.colors.primary }} />
            </View>
            <Text style={{ color: value ? chrome.warning : theme.colors.textSecondary }}>
                El audio puede entrecortarse durante la separación, incluso en otras apps.
            </Text>
        </View>
    );
}

export function StemAccelerationSwitch({ value, disabled, onChange }: PreparationSwitchProps) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    return (
        <View style={styles.details}>
            <View style={[styles.row, styles.accelerationRow]}>
                <Text style={[styles.label, styles.accelerationLabel, { color: theme.colors.text }]}>Aceleración NNAPI</Text>
                <Switch accessibilityLabel="Aceleración NNAPI" value={value} disabled={disabled} onValueChange={onChange}
                    style={styles.accelerationSwitch} trackColor={{ false: chrome.border, true: theme.colors.primary }} />
            </View>
            <Text style={{ color: theme.colors.textSecondary }}>
                Prueba NNAPI al separar stems. Para comparar tiempos, usa «Reprocesar todos» en la misma playlist con NNAPI activada y luego desactivada.
            </Text>
        </View>
    );
}

const stemEngineLabels: Readonly<Partial<Record<string, string>>> = {
    nnapi: 'Motor NNAPI', xnnpack: 'Motor XNNPACK (CPU)', cpu: 'Motor CPU', mixed: 'Motores NNAPI y CPU',
    cache: 'Caché reutilizada', none: 'Sin inferencia',
    resumed_nnapi: 'Motor NNAPI en bloques nuevos',
    resumed_xnnpack: 'Motor XNNPACK (CPU) en bloques nuevos',
    resumed_cpu: 'Motor CPU en bloques nuevos',
    resumed_constant_audio: 'Bloques nuevos sin inferencia',
};

const stemEngineReasons: Readonly<Partial<Record<string, string>>> = {
    disabled: 'NNAPI desactivada',
    unsupported: 'NNAPI no compatible',
    unavailable: 'NNAPI no disponible',
    no_accelerator: 'Sin acelerador NNAPI',
    no_delegation: 'NNAPI sin operaciones del modelo',
    initialization_failed: 'NNAPI no pudo iniciar',
    inference_failed: 'Falló la inferencia con NNAPI',
    too_slow: 'NNAPI sin mejora suficiente',
    output_mismatch: 'NNAPI dio un resultado distinto',
    constant_audio: 'Audio constante',
    xnnpack_unavailable: 'XNNPACK no disponible',
};

function stemPreparationTime(milliseconds: number) {
    if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
    const tenths = Math.round(milliseconds / 100);
    const minutes = Math.floor(tenths / 600);
    const seconds = ((tenths % 600) / 10).toString().replace('.', ',');
    return `${minutes > 0 ? `${minutes} min ` : ''}${seconds} s`;
}

export function StemPreparationDetails({ result }: { result: StemPreparationResult }) {
    const color = useThemeStore(state => state.currentTheme.colors.textSecondary);
    const { engine, engineReason, preparationMs } = result;
    const engineKey = engine === 'mixed' && engineReason?.startsWith('resumed_') ? engineReason : engine;
    const label = engineKey && stemEngineLabels[engineKey];
    const reason = engineReason && stemEngineReasons[engineReason];
    const time = typeof preparationMs === 'number' && Number.isFinite(preparationMs) && preparationMs >= 0
        ? `Preparación ${stemPreparationTime(preparationMs)}` : null;
    const detail = [time, label, reason].filter(Boolean).join(' · ');
    return detail ? <Text style={{ color }}>{detail}</Text> : null;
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
    accelerationRow: { gap: 8 },
    accelerationLabel: { flexShrink: 1 },
    accelerationSwitch: { minWidth: 48, minHeight: 48 },
    progress: { borderRadius: 3, height: 6, overflow: 'hidden' },
    fill: { height: '100%', borderRadius: 3 },
});
