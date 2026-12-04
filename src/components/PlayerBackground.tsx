import React from 'react';
import { ImageBackground, StyleSheet, View } from 'react-native';
import type { Theme } from '../store/themeStore';
import { getThemeBackgroundImageSource } from '../utils/themeBackgroundSource';
import { AnimatedBackground } from './AnimatedBackground';

export function PlayerBackground({ theme, wide }: { theme: Theme; wide: boolean }) {
  const { colors, flags } = theme;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
      {flags?.animatedBackground ? (
        <AnimatedBackground {...flags.animatedBackground} />
      ) : flags?.useBackgroundImage ? (
        <ImageBackground source={getThemeBackgroundImageSource(flags, wide)}
          style={StyleSheet.absoluteFill} resizeMode="cover">
          <View style={[StyleSheet.absoluteFill, { backgroundColor: flags.wallpaperOverlay ?? 'rgba(0,0,0,0.5)' }]} />
        </ImageBackground>
      ) : null}
    </View>
  );
}
