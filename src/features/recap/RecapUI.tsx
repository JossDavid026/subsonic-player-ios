import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg from 'react-native-svg';
import { PressingLines } from './CardArtwork';
import { recapMonth, recapNumber, recapTime, type RecapArtwork } from './recapData';
import { recapInk, recapPaper, type RecapPalette } from './story';

export const recapMuted = '#E0D2E6';
export type ArtworkResolver = (artwork: RecapArtwork) => string | undefined;

export function RecapButton({ label, onPress, icon, iconOnly = false, primary = false, disabled = false, chosen, accent = '#FFD595' }: {
  label: string; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap; iconOnly?: boolean;
  primary?: boolean; disabled?: boolean; chosen?: boolean; accent?: string;
}) {
  const [focused, setFocused] = useState(false);
  const color = primary ? recapInk : recapPaper;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected: chosen }}
    disabled={disabled} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => [styles.button, iconOnly && styles.iconButton,
      { backgroundColor: primary ? accent : chosen ? '#FFF4E020' : '#160F25',
        borderColor: focused ? '#FFFFFF' : primary || chosen ? accent : '#807087' },
      pressed && { opacity: 0.78 }, disabled && { opacity: 0.5 }]}>
    {icon && <Ionicons name={icon} size={19} color={color} />}
    {!iconOnly && <Text style={[styles.buttonLabel, { color }]}>{label}</Text>}
  </Pressable>;
}

export function RecapCover({ artwork, resolve, size }: { artwork?: RecapArtwork; resolve: ArtworkResolver; size: number }) {
  const uri = artwork && resolve(artwork);
  const [failedUri, setFailedUri] = useState<string>();
  return <View style={[styles.cover, { width: size, height: size }]} importantForAccessibility="no-hide-descendants">
    <Svg width={size} height={size} viewBox="0 0 100 100"><PressingLines x={50} y={50} radius={44} color="#DBB591" /></Svg>
    {uri && uri !== failedUri && <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill}
      onError={() => setFailedUri(uri)} accessibilityIgnoresInvertColors />}
  </View>;
}

export function CountedMinutes({ value, motion, color, size }: { value: number; motion: boolean; color: string; size: number }) {
  const timeline = useRef(new Animated.Value(1)).current;
  const [fraction, setFraction] = useState(1);
  useEffect(() => {
    if (!motion) return;
    timeline.setValue(0);
    setFraction(0);
    let displayed = -1;
    const listener = timeline.addListener(({ value: next }) => {
      const frame = Math.round(next * 42);
      if (frame !== displayed) {
        displayed = frame;
        setFraction(frame / 42);
      }
    });
    const animation = Animated.timing(timeline, { toValue: 1, duration: 850, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start();
    return () => {
      timeline.removeListener(listener);
      animation.stop();
    };
  }, [motion, timeline, value]);
  return <Text accessibilityLabel={`${recapNumber(value)} minutos`} numberOfLines={1} adjustsFontSizeToFit
    style={[styles.counter, { color, fontSize: size }]}>{recapNumber(Math.round(value * (motion ? fraction : 1)))}</Text>;
}

export function RecapMonths({ amounts, palette }: { amounts: number[]; palette: RecapPalette }) {
  const peak = Math.max(1, ...amounts);
  const [month, setMonth] = useState(() => amounts.indexOf(Math.max(...amounts)));

  return <View style={styles.chart}>
    <View style={styles.chartBars} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {amounts.map((seconds, index) => <View key={index} style={styles.chartMonth}>
        <View style={[styles.chartBar, {
          height: seconds > 0 ? Math.max(3, seconds / peak * 80) : 2,
          backgroundColor: month === index ? palette.accent : '#B9A6C080',
        }]} />
        <Text style={[styles.monthInitial, { color: month === index ? palette.accent : recapMuted }]}>{recapMonth(index)[0]}</Text>
      </View>)}
    </View>
    <View style={styles.chartNav}>
      <RecapButton label="Mes anterior" icon="chevron-back" iconOnly disabled={month === 0} onPress={() => setMonth(value => value - 1)} />
      <Text style={styles.chartDetail} accessibilityLiveRegion="polite">
        {recapMonth(month)} · {recapTime(amounts[month])}
      </Text>
      <RecapButton label="Mes siguiente" icon="chevron-forward" iconOnly disabled={month === 11} onPress={() => setMonth(value => value + 1)} />
    </View>
  </View>;
}

export const recapText = StyleSheet.create({
  title: { color: recapPaper, fontFamily: 'serif', fontWeight: '700', fontSize: 36, letterSpacing: -0.7 },
  body: { color: recapMuted, fontSize: 16, lineHeight: 23 },
  note: { color: recapMuted, fontSize: 13, lineHeight: 20 },
});

const styles = StyleSheet.create({
  button: { minHeight: 48, minWidth: 48, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 10, borderWidth: 2,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  iconButton: { paddingHorizontal: 0 },
  buttonLabel: { fontSize: 14, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  cover: { backgroundColor: '#1F122E', borderRadius: 8, overflow: 'hidden', flexShrink: 0 },
  counter: { fontFamily: 'serif', fontWeight: '700', fontVariant: ['tabular-nums'], letterSpacing: -1.5, maxWidth: '100%' },
  chart: { backgroundColor: '#100A1C80', borderRadius: 12, padding: 12, gap: 11 },
  chartBars: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 3, minHeight: 104 },
  chartMonth: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 5 },
  chartBar: { width: '80%', maxWidth: 24, borderRadius: 2 },
  monthInitial: { fontSize: 11, fontWeight: '700' },
  chartNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chartDetail: { color: recapPaper, fontSize: 13, fontWeight: '800', textAlign: 'center', flex: 1 },
});
