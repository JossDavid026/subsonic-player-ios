import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useThemeStore } from '../store';

interface SkeletonBlockProps {
  width: number | string;
  height: number;
  borderRadius?: number;
  style?: any;
}

export const SkeletonBlock: React.FC<SkeletonBlockProps> = ({ width, height, borderRadius = 12, style }) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const opacity = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.9, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.45, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);

  return (
    <Animated.View
      style={[
        styles.block,
        {
          width,
          height,
          borderRadius,
          opacity,
          backgroundColor: currentTheme.colors.surface,
        },
        style,
      ]}
    />
  );
};

export const AlbumCardSkeleton: React.FC<{ size?: number }> = ({ size = 150 }) => (
  <View style={styles.card}>
    <SkeletonBlock width={size} height={size} borderRadius={16} />
    <SkeletonBlock width={size * 0.8} height={14} style={styles.metaSpacing} />
    <SkeletonBlock width={size * 0.55} height={11} />
  </View>
);

export const ArtistCardSkeleton: React.FC<{ size?: number }> = ({ size = 130 }) => (
  <View style={styles.card}>
    <SkeletonBlock width={size} height={size} borderRadius={size / 2} />
    <SkeletonBlock width={size * 0.68} height={14} style={styles.metaSpacing} />
    <SkeletonBlock width={size * 0.42} height={11} />
  </View>
);

export const SongItemSkeleton: React.FC = () => (
  <View style={styles.songRow}>
    <SkeletonBlock width={52} height={52} borderRadius={12} />
    <View style={styles.songCopy}>
      <SkeletonBlock width="72%" height={14} />
      <SkeletonBlock width="48%" height={11} style={styles.metaSpacing} />
    </View>
  </View>
);

const styles = StyleSheet.create({
  block: {},
  card: {
    marginRight: 12,
  },
  metaSpacing: {
    marginTop: 10,
    marginBottom: 6,
  },
  songRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  songCopy: {
    flex: 1,
    marginLeft: 12,
  },
});

export default SkeletonBlock;
