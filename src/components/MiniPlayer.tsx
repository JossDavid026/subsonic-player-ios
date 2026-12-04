import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePlayerStore, useThemeStore } from '../store';
import { useSleepTimerStore } from '../store/sleepTimerStore';
import { AlbumArt } from './AlbumArt';
import { ThemeIcon } from './ThemeIcon';
import { Ionicons } from '@expo/vector-icons';
import { getThemeChrome } from '../theme/chrome';

interface MiniPlayerProps {
  onPress?: () => void;
}

export const MiniPlayer: React.FC<MiniPlayerProps> = ({ onPress }) => {
  const currentSong = usePlayerStore(state => state.player.currentSong);
  const isPlaying = usePlayerStore(state => state.player.isPlaying);
  const togglePlay = usePlayerStore(state => state.togglePlay);
  const playNext = usePlayerStore(state => state.playNext);
  const { currentTheme } = useThemeStore();
  const chrome = getThemeChrome(currentTheme);
  const sleepTimerActive = useSleepTimerStore((s) => s.isActive);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isCompact = width > height && height < 500;

  if (!currentSong) {
    return null;
  }

  return (
    <View style={{ backgroundColor: chrome.dock, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <View style={[styles.container, { backgroundColor: chrome.elevatedSurface, borderColor: chrome.border }]}>
        <View style={styles.content}>
          <TouchableOpacity
            style={[styles.songButton, isCompact && styles.compactSongButton]}
            onPress={onPress}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Abrir reproductor: ${currentSong.title}, ${currentSong.artist}`}
          >
            <AlbumArt
              coverArtId={currentSong.coverArt}
              size={isCompact ? 40 : 48}
              borderRadius={10}
              iconSize={20}
            />

            <View style={styles.info}>
              <View style={styles.titleRow}>
                <Text style={[styles.title, { color: currentTheme.colors.text, flex: 1 }]} numberOfLines={1} ellipsizeMode="tail">
                  {currentSong.title}
                </Text>
                {sleepTimerActive && (
                  <Ionicons name="moon" size={14} color={currentTheme.colors.primary} style={{ marginLeft: 6 }} />
                )}
              </View>
              <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1} ellipsizeMode="tail">
                {currentSong.artist}
              </Text>
            </View>
          </TouchableOpacity>

          <View style={styles.controls}>
            <TouchableOpacity
              style={[styles.controlButton, styles.playButton, { backgroundColor: currentTheme.colors.primary }]}
              onPress={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? 'Pausar' : 'Reproducir'}
            >
              <ThemeIcon
                name={isPlaying ? 'pause' : 'play'}
                size={24}
                color={chrome.onPrimary}
              />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.controlButton}
              onPress={(e) => {
                e.stopPropagation();
                playNext();
              }}
              accessibilityRole="button"
              accessibilityLabel="Siguiente canción"
            >
              <ThemeIcon name="play-skip-forward" size={24} color={currentTheme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Progress bar */}
        <MiniPlayerProgress primary={currentTheme.colors.primary} surface={chrome.mutedSurface} />
      </View>
    </View>
  );
};

const MiniPlayerProgress = React.memo(({ primary, surface }: { primary: string; surface: string }) => {
  const position = usePlayerStore(state => state.player.position);
  const duration = usePlayerStore(state => state.player.duration);
  return (
        <View style={[styles.progressBar, { backgroundColor: surface }]}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: primary,
                width: duration > 0
                  ? `${Math.min(100, Math.max(0, (position / duration) * 100))}%`
                  : '0%',
              },
            ]}
          />
        </View>
  );
});

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: 18,
    overflow: 'hidden',
    marginHorizontal: 12,
    marginTop: 4,
    marginBottom: 8,
  },
  songButton: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
  compactSongButton: { paddingVertical: 6 },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  info: {
    flex: 1,
    minWidth: 0,
    marginLeft: 12,
    marginRight: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
  },
  artist: {
    fontSize: 13,
    marginTop: 4,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  controlButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: { borderRadius: 24 },
  progressBar: {
    height: 3,
  },
  progressFill: {
    height: '100%',
  },
});

export default MiniPlayer;
