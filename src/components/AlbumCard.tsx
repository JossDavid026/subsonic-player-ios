import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { AlbumArt } from './AlbumArt';
import type { Album } from '../types';
import { useThemeStore } from '../store';

interface AlbumCardProps {
  album: Album;
  onPress?: (album: Album) => void;
  size?: number;
}

export const AlbumCard: React.FC<AlbumCardProps> = React.memo(({
  album,
  onPress,
  size = 130,
}) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const handlePress = () => {
    onPress?.(album);
  };

  return (
    <TouchableOpacity
      style={[styles.container, { width: size }]}
      onPress={handlePress}
      activeOpacity={0.7}
    >
      <View style={[styles.artShell, { backgroundColor: currentTheme.colors.surface }]}>
        <AlbumArt
          coverArtId={album.coverArt}
          size={size}
          borderRadius={14}
        />
      </View>
      <View style={styles.info}>
        <Text style={[styles.name, { color: currentTheme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          {album.name}
        </Text>
        <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1} ellipsizeMode="tail">
          {album.artist}
        </Text>
      </View>
    </TouchableOpacity>
  );
}, (prev, next) => prev.album.id === next.album.id && prev.size === next.size);

const styles = StyleSheet.create({
  container: {
    marginRight: 12,
  },
  artShell: {
    borderRadius: 16,
    padding: 2,
  },
  info: {
    marginTop: 10,
    paddingHorizontal: 2,
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
  },
  artist: {
    fontSize: 11,
    marginTop: 4,
    fontWeight: '500',
  },
});

export default AlbumCard;
