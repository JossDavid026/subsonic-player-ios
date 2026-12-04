import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, InteractionManager } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AlbumArt } from './AlbumArt';
import { SongQualityBadge } from './SongQualityBadge';
import type { Song } from '../types';
import { usePlayerStore, useThemeStore, useDownloadStore } from '../store';
import { useModalStore } from '../store/modalStore';
import { getThemeChrome } from '../theme/chrome';

interface SongItemProps {
  song: Song;
  onPress?: (song: Song) => void;
  onOptionsPress?: (song: Song) => void;
  isPlaying?: boolean;
  showArt?: boolean;
  index?: number;
}

const formatDuration = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export const SongItem: React.FC<SongItemProps> = React.memo(({
  song,
  onPress,
  onOptionsPress,
  isPlaying = false,
  showArt = true,
  index,
}) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(currentTheme);
  const isCurrentSong = usePlayerStore(state => state.player.currentSong?.id === song.id);
  const isActive = isPlaying || isCurrentSong;
  const songIsDownloaded = useDownloadStore(state => state.isDownloaded(song.id));
  const hasOfflineLyrics = useDownloadStore(state => state.hasOfflineLyrics(song.id));
  const isCurrentlyDownloading = useDownloadStore(state => state.currentDownload?.songId === song.id);

  const [isStarred, setIsStarred] = React.useState(!!song.starred);

  // Sync with prop changes if it comes from server/store later
  React.useEffect(() => {
    setIsStarred(!!song.starred);
  }, [song.starred]);

  const handlePress = () => {
    onPress?.(song);
  };

  const handleOptionsPress = () => {
    if (onOptionsPress) {
      onOptionsPress(song);
    } else {
      // Defer state update to after touch animation completes
      InteractionManager.runAfterInteractions(() => {
        useModalStore.getState().setOptionsModalSong(song);
      });
    }
  };

  const handleStarPress = () => {
    const nextState = !isStarred;
    setIsStarred(nextState);
    usePlayerStore.getState().toggleStar(song.id, 'song', !nextState);
  };

  return (
    <View style={[styles.container, isActive && { backgroundColor: chrome.primarySoft }]}>
      <TouchableOpacity
        style={styles.songContent}
        onPress={handlePress}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={`${song.title}, ${song.artist}`}
        accessibilityState={{ selected: isActive }}
        aria-current={isActive ? 'true' : undefined}
      >
        {index !== undefined && (
          <View style={styles.indexContainer}>
            {isActive ? (
              <Ionicons name="volume-medium" size={16} color={currentTheme.colors.primary} />
            ) : (
              <Text style={[styles.index, { color: currentTheme.colors.textSecondary }]}>{index + 1}</Text>
            )}
          </View>
        )}

        {showArt && (
          <AlbumArt
            coverArtId={song.coverArt}
            size={50}
            borderRadius={10}
            iconSize={24}
          />
        )}

        <View style={styles.info}>
          <View style={styles.titleRow}>
            <Text
              style={[styles.title, { color: currentTheme.colors.text }, isActive && { fontWeight: '700' }]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {song.title}
            </Text>
            <SongQualityBadge song={song} />
            {songIsDownloaded && (
              <Ionicons name="arrow-down-circle" size={14} color="#1DB954" style={styles.downloadedIcon} />
            )}
            {isCurrentlyDownloading && (
              <Ionicons name="cloud-download-outline" size={14} color={currentTheme.colors.textSecondary} style={styles.downloadedIcon} />
            )}
          </View>
          <View style={styles.metaRow}>
            <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1} ellipsizeMode="tail">
              {song.artist}
            </Text>
            {hasOfflineLyrics && (
              <Ionicons name="document-text-outline" size={13} color={currentTheme.colors.textSecondary} accessibilityLabel="Letras disponibles sin conexión" />
            )}
            <Text style={[styles.duration, { color: currentTheme.colors.textSecondary }]}>
              {formatDuration(song.duration)}
            </Text>
          </View>
        </View>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.starButton}
        onPress={(event) => { event.stopPropagation(); handleStarPress(); }}
        accessibilityRole="button"
        accessibilityLabel={isStarred ? `Quitar ${song.title} de favoritos` : `Añadir ${song.title} a favoritos`}
        accessibilityState={{ selected: isStarred }}
        aria-pressed={isStarred}
      >
        <Ionicons
          name={isStarred ? "heart" : "heart-outline"}
          size={20}
          color={isStarred ? currentTheme.colors.primary : currentTheme.colors.textSecondary}
        />
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.optionsButton}
        onPress={(event) => { event.stopPropagation(); handleOptionsPress(); }}
        accessibilityRole="button"
        accessibilityLabel={`Opciones de ${song.title}`}
      >
        <Ionicons name="ellipsis-vertical" size={20} color={currentTheme.colors.textSecondary} />
      </TouchableOpacity>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 74,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  songContent: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', minHeight: 50 },
  indexContainer: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  index: {
    color: '#b3b3b3',
    fontSize: 14,
  },
  info: {
    flex: 1,
    minWidth: 0,
    marginLeft: 12,
  },
  titleRow: {
    columnGap: 5,
    flexDirection: 'row',
    alignItems: 'center',
  },
  title: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '500',
    flexShrink: 1,
  },
  downloadedIcon: {
    marginLeft: 6,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  artist: {
    color: '#b3b3b3',
    fontSize: 13,
    flex: 1,
  },
  duration: {
    color: '#b3b3b3',
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  starButton: {
    width: 44,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  optionsButton: {
    width: 44,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default SongItem;
