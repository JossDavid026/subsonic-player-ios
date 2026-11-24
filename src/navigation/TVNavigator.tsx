import React, { useEffect } from 'react';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { Image, NativeModules, StyleSheet, Text, View } from 'react-native';
import { State, usePlaybackState, usePlayWhenReady } from 'react-native-track-player';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useConfigStore } from '../store/configStore';
import { useStartupStore } from '../store/startupStore';
import { useThemeStore } from '../store/themeStore';
import { getIdentityAssets } from '../utils/identityAssets';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { TVHomeScreen } from '../screens/tv/TVHomeScreen';
import { TVPlayerScreen } from '../screens/tv/TVPlayerScreen';
import { TVSearchScreen } from '../screens/tv/TVSearchScreen';
import { TVConnectScreen } from '../screens/tv/TVConnectScreen';
import { TVAlbumDetailScreen } from '../screens/tv/TVAlbumDetailScreen';
import { TVArtistDetailScreen } from '../screens/tv/TVArtistDetailScreen';
import { TVPlaylistDetailScreen } from '../screens/tv/TVPlaylistDetailScreen';
import { TVLibraryScreen } from '../screens/tv/TVLibraryScreen';
import { TVSettingsScreen } from '../screens/tv/TVSettingsScreen';
import { TVDownloadsScreen } from '../screens/tv/TVDownloadsScreen';
import { TVQueueScreen } from '../screens/tv/TVQueueScreen';
import { TVSoundScreen } from '../screens/tv/TVSoundScreen';
import { TVStemsScreen, TVPlaylistStemsScreen } from '../screens/tv/TVStemsScreens';
import { TVTrackOptionsScreen } from '../screens/tv/TVTrackOptionsScreen';
import { TVRecapScreen } from '../screens/tv/TVRecapScreen';
import { TVDeemixScreen } from '../screens/tv/TVDeemixScreen';
import { TVDialogs } from '../screens/tv/TVDialogs';
import { JamScreen } from '../screens/JamScreen';
import { tv } from '../theme/tv';
import type { TVRoutes, TVScreenProps } from './tvRoutes';

const Stack = createNativeStackNavigator<TVRoutes>();
const navTheme = {
    ...DarkTheme,
    colors: { ...DarkTheme.colors, background: 'transparent', primary: tv.accent, text: tv.text },
};

function TVBootScreen() {
    return <View style={styles.boot}>
        <Text accessibilityRole="header" style={styles.brand}>Subsonic Player</Text>
        <Text style={styles.message}>Preparando tu biblioteca…</Text>
    </View>;
}

function TVJamScreen({ navigation, route }: TVScreenProps<'TVJam'>) {
    return <JamScreen navigation={navigation} route={route} television
        onConfigure={() => navigation.push('TVConnect', { edit: true })} />;
}

function TVPlaybackKeepAwake() {
    const { state } = usePlaybackState();
    const playWhenReady = usePlayWhenReady();
    const playing = state === State.Playing && playWhenReady === true;

    useEffect(() => {
        if (!playing) return;
        const keepAwake = NativeModules.TVPlaybackKeepAwake;
        keepAwake?.setPlaying(true);
        return () => keepAwake?.setPlaying(false);
    }, [playing]);

    return null;
}

export function TVNavigator() {
    const configured = useConfigStore(state => state.isConfigured);
    const ready = useStartupStore(state => state.isReady);
    const theme = useThemeStore(state => state.currentTheme);
    const reducedMotion = useReducedMotion();
    const assets = getIdentityAssets(theme.flags?.assetPack);
    const photo = assets?.wallpaperWide ?? (theme.flags?.useBackgroundImage
        ? theme.flags.backgroundImageName === 'spicetify-cat'
            ? require('../../assets/SpicetifyCat/assets/Purple/background.png') : require('../../assets/fondo.jpg')
        : null);

    return <SafeAreaProvider>
        <TVPlaybackKeepAwake />
        <View style={styles.root}>
            {photo && <Image source={photo} resizeMode="cover" style={[StyleSheet.absoluteFill, styles.wallpaper]} accessibilityIgnoresInvertColors />}
            {theme.id !== 'default-red' && /^#[\da-f]{6}$/i.test(theme.colors.primary) && <LinearGradient pointerEvents="none"
                colors={[`${theme.colors.primary}26`, 'transparent']} style={StyleSheet.absoluteFill}
                start={{ x: 1, y: 0 }} end={{ x: 0, y: 1 }} />}
            <NavigationContainer theme={navTheme}>
                <Stack.Navigator screenOptions={{ headerShown: false, animation: reducedMotion ? 'none' : 'fade',
                    contentStyle: styles.transparent }}>
                    {!ready ? <Stack.Screen name="TVBoot" component={TVBootScreen} />
                        : configured ? <Stack.Group navigationKey="configured">
                            <Stack.Screen name="TVHome" component={TVHomeScreen} />
                            <Stack.Screen name="TVSearch" component={TVSearchScreen} />
                            <Stack.Screen name="TVLibrary" component={TVLibraryScreen} />
                            <Stack.Screen name="TVDownloads" component={TVDownloadsScreen} />
                            <Stack.Screen name="TVPlayer" component={TVPlayerScreen} />
                            <Stack.Screen name="TVQueue" component={TVQueueScreen} />
                            <Stack.Screen name="TVSound" component={TVSoundScreen} />
                            <Stack.Screen name="TVStems" component={TVStemsScreen} />
                            <Stack.Screen name="TVPlaylistStems" component={TVPlaylistStemsScreen} />
                            <Stack.Screen name="TVTrackOptions" component={TVTrackOptionsScreen} />
                            <Stack.Screen name="TVAlbumDetail" component={TVAlbumDetailScreen} />
                            <Stack.Screen name="TVArtistDetail" component={TVArtistDetailScreen} />
                            <Stack.Screen name="TVPlaylistDetail" component={TVPlaylistDetailScreen} />
                            <Stack.Screen name="TVSettings" component={TVSettingsScreen} />
                            <Stack.Screen name="TVRecap" component={TVRecapScreen} />
                            <Stack.Screen name="TVDeemix" component={TVDeemixScreen} />
                            <Stack.Screen name="TVJam" component={TVJamScreen} />
                            <Stack.Screen name="TVConnect" component={TVConnectScreen} />
                        </Stack.Group> : <Stack.Screen navigationKey="connect" name="TVConnect" component={TVConnectScreen} />}
                </Stack.Navigator>
            </NavigationContainer>
            <TVDialogs />
        </View>
    </SafeAreaProvider>;
}

const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: tv.background },
    transparent: { backgroundColor: 'transparent' },
    wallpaper: { width: '100%', height: '100%', opacity: 0.22 },
    boot: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 8 },
    brand: { color: tv.text, fontSize: 42, fontFamily: tv.display },
    message: { color: tv.muted, fontSize: 18 },
});

export default TVNavigator;
