import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';
import { featuredRecapYear, recapAvailable } from '../features/listening/model';
import { useRecapDate } from '../features/listening/useRecapDate';
import { useRecapAvailability } from '../features/recap/RecapAvailability';
import { RECAP_YEAR } from '../features/recap/availability';

export function AnnualRecapCard({ onPress }: { onPress: (year: number) => void }) {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const now = useRecapDate();
  const year = featuredRecapYear(now);
  const available = recapAvailable(year, now);
  const launch = useRecapAvailability();
  if (year === RECAP_YEAR && !launch.available) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${available ? 'Ver resumen' : 'Ver avance'} musical de ${year}`} onPress={() => onPress(year)}
    style={({ pressed }) => [styles.card, { backgroundColor: pressed ? chrome.pressedSurface : theme.colors.surface, borderColor: chrome.border }]}>
    <View style={[styles.year, { backgroundColor: chrome.primarySoft }]}><Text style={[styles.yearText, { color: theme.colors.text }]}>{String(year).slice(0, 2)}{'\n'}{String(year).slice(2)}</Text></View>
    <View style={{ flex: 1, gap: 4 }}><Text style={[styles.title, { color: theme.colors.text }]}>{available ? `Tu ${year} en música` : 'Tu año se está escribiendo'}</Text><Text style={[styles.copy, { color: theme.colors.textSecondary }]}>{available ? 'Tus canciones, tus artistas, tu resumen.' : `Ya estamos guardando tus escuchas de ${year}.`}</Text><Text style={{ color: theme.colors.text, fontSize: 13, fontWeight: '700' }}>{available ? 'Ver resumen' : 'Ver avance'}</Text></View>
    <Ionicons name="arrow-forward" size={22} color={theme.colors.text} />
  </Pressable>;
}
const styles = StyleSheet.create({
  card: { marginHorizontal: 20, marginBottom: 24, padding: 16, borderRadius: 24, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 14 },
  year: { width: 60, minHeight: 76, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  yearText: { fontSize: 27, lineHeight: 28, fontWeight: '900', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  title: { fontSize: 16, fontWeight: '800' },
  copy: { fontSize: 13, lineHeight: 19 },
});
