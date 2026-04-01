import React, { useEffect } from 'react';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { View, StyleSheet, ImageBackground, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useThemeStore, useConfigStore, useStartupStore } from '../store';
import { AnimatedBackground } from '../components';
import { TVHomeScreen } from '../screens/tv/TVHomeScreen';
import { TVPlayerScreen } from '../screens/tv/TVPlayerScreen';
import { TVSearchScreen } from '../screens/tv/TVSearchScreen';
import { TVConnectScreen } from '../screens/tv/TVConnectScreen';
import { TVAlbumDetailScreen } from '../screens/tv/TVAlbumDetailScreen';
import { TVArtistDetailScreen } from '../screens/tv/TVArtistDetailScreen';
import { TVPlaylistDetailScreen } from '../screens/tv/TVPlaylistDetailScreen';
import { TVLibraryScreen } from '../screens/tv/TVLibraryScreen';
import { TVSettingsScreen } from '../screens/tv/TVSettingsScreen';

const Stack = createNativeStackNavigator();

export const TVNavigator: React.FC = () => {
    const { currentTheme } = useThemeStore();
    const { isConfigured } = useConfigStore();
    const startupReady = useStartupStore(state => state.isReady);
    const startupStatus = useStartupStore(state => state.status);

    const navTheme = {
        ...DefaultTheme,
        colors: {
            ...DefaultTheme.colors,
            background: 'transparent',
        },
    };

    const NavigatorContent = (
        <Stack.Navigator
            screenOptions={{
                headerShown: false,
                animation: 'fade',
            }}
        >
            {!startupReady ? (
                <Stack.Screen
                    name="TVBoot"
                    component={() => (
                        <View style={styles.loadingContainer}>
                            <Text style={[styles.loadingText, { color: currentTheme.colors.textSecondary }]}>
                                {startupStatus === 'hydrating_config' ? 'Cargando configuracion...' : 'Preparando la app...'}
                            </Text>
                        </View>
                    )}
                />
            ) : isConfigured ? (
                <>
                    <Stack.Screen name="TVHome" component={TVHomeScreen} />
                    <Stack.Screen name="TVSearch" component={TVSearchScreen} />
                    <Stack.Screen name="TVPlayer" component={TVPlayerScreen} />
                    <Stack.Screen name="TVLibrary" component={TVLibraryScreen} />
                    <Stack.Screen name="TVAlbumDetail" component={TVAlbumDetailScreen} />
                    <Stack.Screen name="TVArtistDetail" component={TVArtistDetailScreen} />
                    <Stack.Screen name="TVPlaylistDetail" component={TVPlaylistDetailScreen} />
                    <Stack.Screen name="TVSettings" component={TVSettingsScreen} />
                </>
            ) : (
                <Stack.Screen name="TVConnect" component={TVConnectScreen} />
            )}
        </Stack.Navigator>
    );

    return (
        <SafeAreaProvider>
            <NavigationContainer theme={navTheme}>
                {currentTheme.flags?.animatedBackground ? (
                    <View style={styles.container}>
                        <AnimatedBackground {...currentTheme.flags.animatedBackground} />
                        {NavigatorContent}
                    </View>
                ) : currentTheme.flags?.useBackgroundImage ? (
                    <ImageBackground
                        source={
                            currentTheme.flags.backgroundImageName === 'spicetify-cat'
                                ? require('../../assets/SpicetifyCat/assets/Purple/background.png')
                                : require('../../assets/fondo.jpg')
                        }
                        style={styles.container}
                        resizeMode="cover"
                    >
                        {NavigatorContent}
                    </ImageBackground>
                ) : (
                    <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
                        {NavigatorContent}
                    </View>
                )}
            </NavigationContainer>
        </SafeAreaProvider>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    loadingContainer: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    loadingText: {
        fontSize: 20,
        fontWeight: '600',
    },
});

export default TVNavigator;
