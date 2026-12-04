import React from 'react';
import { ImageBackground, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { Theme } from '../store/themeStore';
import { getThemeBackgroundImageSource } from '../utils/themeBackgroundSource';
import { AnimatedBackground } from './AnimatedBackground';

export function AlarmSurface({ theme, children }: React.PropsWithChildren<{ theme: Theme }>) {
    const { width, height } = useWindowDimensions();
    const { colors, flags } = theme;

    return (
        <SafeAreaProvider style={{ backgroundColor: colors.black }}>
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
                {flags?.animatedBackground ? (
                    <AnimatedBackground {...flags.animatedBackground} />
                ) : flags?.useBackgroundImage ? (
                    <ImageBackground source={getThemeBackgroundImageSource(flags, width > height)}
                        style={StyleSheet.absoluteFill} resizeMode="cover" />
                ) : null}
                {flags?.wallpaperOverlay && (
                    <View style={[StyleSheet.absoluteFill, { backgroundColor: flags.wallpaperOverlay }]} />
                )}
            </View>
            <SafeAreaView style={styles.content}>{children}</SafeAreaView>
        </SafeAreaProvider>
    );
}

const styles = StyleSheet.create({ content: { flex: 1 } });
