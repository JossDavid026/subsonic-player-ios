import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';

export type NoticeTone = 'success' | 'warning' | 'error' | 'info';

export function InlineNotice({ tone = 'info', children }: { tone?: NoticeTone; children: React.ReactNode }) {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const color = tone === 'error' ? chrome.danger : tone === 'success' ? chrome.success
    : tone === 'warning' ? chrome.warning : theme.colors.textSecondary;
  const icon = tone === 'error' ? 'alert-circle-outline' : tone === 'success' ? 'checkmark-circle-outline'
    : tone === 'warning' ? 'time-outline' : 'information-circle-outline';
  return (
    <View accessibilityLiveRegion="polite" style={[styles.container, { backgroundColor: chrome.mutedSurface }]}>
      <Ionicons name={icon} size={20} color={color} accessible={false} />
      <Text style={[styles.message, { color: theme.colors.text }]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 14, borderRadius: 14, marginTop: 12 },
  message: { flex: 1, fontSize: 14, lineHeight: 21 },
});
