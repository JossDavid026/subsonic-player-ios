import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store';
import { getThemeChrome } from '../theme/chrome';

interface EmptyStateCardProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
}

export const EmptyStateCard: React.FC<EmptyStateCardProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  compact = false,
}) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(currentTheme);

  return (
    <View style={[styles.card, { backgroundColor: currentTheme.colors.surface, borderColor: chrome.border }, compact && styles.compactCard]}>
      <View style={[styles.iconWrap, { backgroundColor: chrome.primarySoft }]}>
        <Ionicons name={icon} size={compact ? 22 : 28} color={currentTheme.colors.primary} />
      </View>
      <Text style={[styles.title, { color: currentTheme.colors.text }, compact && styles.compactTitle]}>{title}</Text>
      <Text style={[styles.description, { color: currentTheme.colors.textSecondary }]}>
        {description}
      </Text>
      {actionLabel && onAction ? (
        <TouchableOpacity accessibilityRole="button" style={[styles.actionButton, { backgroundColor: currentTheme.colors.primary }]} onPress={onAction}>
          <Text style={[styles.actionLabel, { color: chrome.onPrimary }]}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    alignItems: 'center',
    borderRadius: 24,
    borderWidth: 1,
    marginHorizontal: 20,
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  compactCard: {
    borderRadius: 20,
    paddingVertical: 20,
  },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
  },
  compactTitle: {
    fontSize: 18,
  },
  description: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
  },
  actionButton: {
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: 999,
    marginTop: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  actionLabel: {
    fontSize: 14,
    fontWeight: '800',
  },
});

export default EmptyStateCard;
