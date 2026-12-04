import React from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import type { Song } from '../types';
import { songFormat } from '../services/downloadQuality';
import { useDownloadStore } from '../store/downloadStore';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';

export function SongQualityBadge({ song }: { song: Song }) {
    const downloaded = useDownloadStore(state => state.downloadedSongs[song.id]);
    const theme = useThemeStore(state => state.currentTheme);
    const format = songFormat(downloaded?.song ?? song, downloaded?.quality, downloaded?.format);
    if (Platform.OS !== 'android' || !format) return null;
    const chrome = getThemeChrome(theme);
    return <Text style={[styles.badge, { color: theme.colors.textSecondary, backgroundColor: chrome.mutedSurface }]}
        accessibilityLabel={`Calidad ${format}`}>{format}</Text>;
}

const styles = StyleSheet.create({
    badge: { fontSize: 10, fontWeight: '700', paddingHorizontal: 5, paddingVertical: 2, borderRadius: 4, overflow: 'hidden' },
});
