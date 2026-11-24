import React, { useRef, useState } from 'react';
import { PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useThemeStore } from '../store/themeStore';
import { useAudioFxStore } from '../store/audioFxStore';
import { EQ_FREQUENCIES, EQ_FREQUENCY_LABELS } from '../services/eqPresets';

const LIMIT = 12;
export const clampEqGain = (value: number) => Math.round(Math.max(-LIMIT, Math.min(LIMIT, value)) * 2) / 2;

function BandSlider({ index, gain, height }: { index: number; gain: number; height: number }) {
    const colors = useThemeStore(s => s.currentTheme.colors);
    const setGain = useAudioFxStore(s => s.setManualGain);
    const track = useRef<View>(null);
    const currentGain = useRef(gain);
    const startGain = useRef(gain);
    const heightRef = useRef(height);
    heightRef.current = height;
    const [dragging, setDragging] = useState(false);
    currentGain.current = gain;
    const change = (value: number) => setGain(index, clampEqGain(value));
    const changeRef = useRef(change);
    changeRef.current = change;
    const pan = useRef(PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderGrant: () => { startGain.current = currentGain.current; setDragging(true); },
        onPanResponderMove: (_, g) => changeRef.current(startGain.current - g.dy / heightRef.current * LIMIT * 2),
        onPanResponderRelease: () => setDragging(false),
        onPanResponderTerminate: () => setDragging(false),
        onPanResponderTerminationRequest: () => false,
    })).current;
    const fromTop = (LIMIT - gain) / (LIMIT * 2) * height;
    const valueLabel = `${gain > 0 ? '+' : ''}${gain}`;
    return (
        <View style={styles.band}>
            <Text style={[styles.value, { color: gain === 0 ? colors.textSecondary : colors.primary }]}>{valueLabel}</Text>
            <View {...pan.panHandlers}>
                <Pressable
                    ref={track}
                    style={[styles.touchTrack, { height: height + 24 }]}
                    accessibilityRole="adjustable"
                    accessibilityLabel={`${EQ_FREQUENCIES[index]} hercios`}
                    accessibilityValue={{ min: -LIMIT, max: LIMIT, now: gain, text: `${valueLabel} decibelios` }}
                    aria-valuemin={-LIMIT}
                    aria-valuemax={LIMIT}
                    aria-valuenow={gain}
                    aria-valuetext={`${valueLabel} decibelios`}
                    {...(Platform.OS === 'web' ? { onKeyDown: (event: any) => {
                        if (['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
                            event.preventDefault();
                            change(event.key === 'Home' ? -LIMIT : event.key === 'End' ? LIMIT : gain + (event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 0.5 : -0.5));
                        }
                    } } : {})}
                    accessibilityHint="Desliza hacia arriba o abajo para ajustar esta frecuencia"
                    accessibilityActions={[{ name: 'increment', label: 'Subir medio decibelio' }, { name: 'decrement', label: 'Bajar medio decibelio' }]}
                    onAccessibilityAction={e => change(gain + (e.nativeEvent.actionName === 'increment' ? 0.5 : -0.5))}
                    onPress={e => {
                        const pageY = e.nativeEvent.pageY;
                        track.current?.measureInWindow((_x, y) => change(LIMIT - (pageY - y - 12) / height * LIMIT * 2));
                    }}
                >
                    <View pointerEvents="none" style={[styles.rail, { height, backgroundColor: colors.borderSubtle || colors.textSecondary }]} />
                    <View pointerEvents="none" style={[styles.zero, { top: height / 2 + 12, backgroundColor: colors.textSecondary }]} />
                    <View pointerEvents="none" style={[styles.fill, { backgroundColor: colors.primary, top: 12 + Math.min(fromTop, height / 2), height: Math.max(1, Math.abs(fromTop - height / 2)) }]} />
                    <View pointerEvents="none" style={[styles.thumb, { top: fromTop, backgroundColor: colors.primary, transform: [{ scale: dragging ? 1.12 : 1 }] }]}>
                        <View style={[styles.thumbLine, { backgroundColor: colors.background }]} />
                    </View>
                </Pressable>
            </View>
            <Text style={[styles.frequency, { color: colors.text }]}>{EQ_FREQUENCY_LABELS[index]}</Text>
        </View>
    );
}

export function GraphicEqualizer() {
    const { height: windowHeight } = useWindowDimensions();
    const bandHeight = Math.max(88, Math.min(176, windowHeight * 0.85 - 390));
    const colors = useThemeStore(s => s.currentTheme.colors);
    const gains = useAudioFxStore(s => s.manualGains);
    const setPreset = useAudioFxStore(s => s.setPreset);
    return (
        <ScrollView style={{ maxHeight: 370 }} contentContainerStyle={{ paddingBottom: 12 }}>
            <View style={styles.heading}>
                <Text style={[styles.headingText, { color: colors.text }]}>16 bandas · ±12 dB</Text>
                <Pressable accessibilityRole="button" onPress={() => setPreset('flat')} style={[styles.reset, { borderColor: colors.borderSubtle || colors.textSecondary }]}>
                    <Text style={{ color: colors.primary, fontWeight: '600' }}>Poner a cero</Text>
                </Pressable>
            </View>
            <View style={[styles.graph, windowHeight < 500 && { marginTop: 8 }]}>
                <View style={styles.scale}>
                    {['+12', '0', '−12'].map(label => <Text key={label} style={[styles.scaleText, { color: colors.textSecondary }]}>{label}</Text>)}
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator nestedScrollEnabled contentContainerStyle={{ paddingRight: 8 }}>
                    {gains.map((gain, index) => <BandSlider key={index} index={index} gain={gain} height={bandHeight} />)}
                </ScrollView>
            </View>
            <Text style={[styles.hint, { color: colors.textSecondary }]}>Sube o baja las barras. Desliza hacia los lados para ver todas: graves a la izquierda, medios al centro y agudos a la derecha.</Text>
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
    headingText: { fontSize: 14, fontWeight: '600' },
    reset: { minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, justifyContent: 'center' },
    graph: { flexDirection: 'row', marginTop: 16 },
    band: { width: 48, alignItems: 'center', paddingBottom: 12 },
    value: { fontSize: 12, fontVariant: ['tabular-nums'], height: 24 },
    touchTrack: { width: 48, alignItems: 'center' },
    rail: { position: 'absolute', top: 12, width: 4, borderRadius: 2 },
    zero: { position: 'absolute', width: 26, height: 1, opacity: 0.55 },
    fill: { position: 'absolute', width: 4, borderRadius: 2 },
    thumb: { position: 'absolute', width: 30, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
    thumbLine: { height: 2, width: 18, opacity: 0.6 },
    frequency: { marginTop: 8, fontSize: 11, fontWeight: '600' },
    scale: { width: 28, paddingTop: 30, paddingBottom: 42, justifyContent: 'space-between' },
    scaleText: { fontSize: 10 },
    hint: { fontSize: 12, lineHeight: 18, marginTop: 12 },
});
