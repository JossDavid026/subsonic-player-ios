import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { AlbumArt } from './AlbumArt';
import type { Artist } from '../types';
import { useThemeStore } from '../store';
import { getThemeChrome } from '../theme/chrome';

interface ArtistCardProps {
  artist: Artist;
  onPress?: (artist: Artist) => void;
  size?: number;
}

export const ArtistCard: React.FC<ArtistCardProps> = React.memo(({
  artist,
  onPress,
  size = 130,
}) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(currentTheme);
  const handlePress = () => {
    onPress?.(artist);
  };

  return (
    <TouchableOpacity
      style={[styles.container, { width: size }]}
      onPress={handlePress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={`Artista ${artist.name}`}
    >
      <View style={[styles.artShell, { backgroundColor: currentTheme.colors.surface, borderColor: chrome.border }]}>
        <AlbumArt
          coverArtId={artist.coverArt}
          size={size - 2}
          borderRadius={size / 2}
          iconSize={40}
          placeholderIcon="person"
        />
      </View>
      <View style={styles.info}>
        <Text style={[styles.name, { color: currentTheme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          {artist.name}
        </Text>
        {(artist.albumCount ?? 0) > 0 && (
          <Text style={[styles.albumCount, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
            {artist.albumCount} {artist.albumCount === 1 ? 'álbum' : 'álbumes'}
          </Text>
        )}
      </View>
    </TouchableOpacity>
  );
}, (prev, next) => prev.artist.id === next.artist.id && prev.size === next.size);

const styles = StyleSheet.create({
  container: {
    marginRight: 12,
  },
  artShell: {
    borderRadius: 999,
    borderWidth: 1,
    overflow: 'hidden',
    alignSelf: 'center',
  },
  info: {
    marginTop: 10,
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  albumCount: {
    fontSize: 13,
    marginTop: 4,
    fontWeight: '500',
  },
});

export default ArtistCard;
