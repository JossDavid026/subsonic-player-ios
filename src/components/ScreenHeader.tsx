import React from 'react';
import { StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';

interface HeaderIconButtonProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}

export const HeaderIconButton: React.FC<HeaderIconButtonProps> = ({ icon, label, onPress }) => {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);

  return (
    <TouchableOpacity
      style={[styles.iconButton, { backgroundColor: theme.colors.surface, borderColor: chrome.border }]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={22} color={theme.colors.text} />
    </TouchableOpacity>
  );
};

interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  actions?: React.ReactNode;
  onBack?: () => void;
}

export const ScreenHeader: React.FC<ScreenHeaderProps> = ({ title, subtitle, eyebrow, actions, onBack }) => {
  const theme = useThemeStore(state => state.currentTheme);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isCompact = width > height && height < 500;

  return (
    <View style={[styles.header, { paddingTop: insets.top + (isCompact ? 8 : 16), paddingBottom: isCompact ? 12 : 24 }]}>
      {(eyebrow || actions) && (
        <View style={styles.toolbar}>
          <Text style={[styles.eyebrow, { color: theme.colors.textSecondary }]}>{eyebrow}</Text>
          <View style={styles.actions}>{actions}</View>
        </View>
      )}
      <View style={styles.titleRow}>
        {onBack && <HeaderIconButton icon="arrow-back" label="Volver" onPress={onBack} />}
        <View style={styles.copy}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.colors.text }, isCompact && styles.compactTitle]}>{title}</Text>
          {subtitle && !isCompact && <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>{subtitle}</Text>}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  header: { paddingHorizontal: 20, paddingBottom: 24 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 20 },
  eyebrow: { flexShrink: 1, fontSize: 12, fontWeight: '700', letterSpacing: 1.5, textTransform: 'uppercase' },
  actions: { flexDirection: 'row', gap: 8 },
  iconButton: { width: 48, height: 48, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  copy: { flex: 1, minWidth: 0 },
  title: { fontSize: 30, fontWeight: '800', letterSpacing: -0.7 },
  compactTitle: { fontSize: 24 },
  subtitle: { fontSize: 14, lineHeight: 21, marginTop: 8, maxWidth: 560 },
});
