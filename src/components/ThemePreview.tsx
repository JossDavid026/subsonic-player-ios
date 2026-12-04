import { getIdentityAssets } from '../utils/identityAssets';
import { getThemeBackgroundImageSource } from '../utils/themeBackgroundSource';
import React from 'react';
import { Image, ImageBackground, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import type { Theme } from '../store/themeStore';
import { getThemeChrome, withOpacity } from '../theme/chrome';

/** Static previews keep the theme picker light, even with animated themes. */
export const ThemePreview: React.FC<{ theme: Theme }> = ({ theme }) => {
  const chrome = getThemeChrome(theme);
  const identityAssets = getIdentityAssets(theme.flags?.assetPack);
  const background = theme.flags?.animatedBackground;
  const content = (
    <>
      {background && <>
        <View style={[styles.star, { top: 10, left: 14, backgroundColor: background.starColor }]} />
        <View style={[styles.star, { top: 18, right: 12, backgroundColor: background.starColor }]} />
        <View style={[styles.star, { bottom: 20, left: 8, backgroundColor: background.starColor }]} />
      </>}
      <View style={[styles.disc, { borderColor: withOpacity(theme.colors.text, 0.3), backgroundColor: chrome.elevatedSurface }]}>
        {identityAssets ? <Image source={identityAssets.mark} style={{ width: 35, height: 35 }} resizeMode="contain" /> : <Ionicons name={theme.flags?.useSpicetifyIcons ? 'paw' : 'musical-note'} size={21} color={theme.colors.primary} />}
      </View>
      <View style={[styles.track, { backgroundColor: withOpacity(theme.colors.text, 0.2) }]}>
        <View style={[styles.progress, { backgroundColor: theme.colors.primary }]} />
      </View>
    </>
  );

  if (theme.flags?.useBackgroundImage) {
    return <ImageBackground accessible={false} source={getThemeBackgroundImageSource(theme.flags, false)} style={styles.preview} imageStyle={styles.image} resizeMode="cover">{content}</ImageBackground>;
  }

  return (
    <LinearGradient
      accessible={false}
      colors={background ? [background.topColor, background.bottomColor] : [theme.colors.background, theme.colors.background]}
      style={styles.preview}
    >
      {content}
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  preview: { width: 80, height: 80, borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', gap: 9 },
  image: { borderRadius: 16 },
  disc: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  track: { height: 3, width: 48, borderRadius: 2, overflow: 'hidden' },
  progress: { width: '60%', height: '100%', borderRadius: 2 },
  star: { position: 'absolute', width: 2, height: 2, borderRadius: 1 },
});
