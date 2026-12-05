import { getThemeBackgroundImageSource } from '../utils/themeBackgroundSource';
import { useWindowDimensions as useWallpaperDimensions } from 'react-native';
import { ThemeIcon } from '../components/ThemeIcon';
import { useDeemixAccess } from '../hooks/useDeemixAccess';
import React, { useEffect, useState } from 'react';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { View, StyleSheet, Modal, ImageBackground, ActivityIndicator, Text, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Linking from 'expo-linking';

import {
  HomeScreen,
  LibraryScreen,
  SearchScreen,
  AlbumDetailScreen,
  ArtistDetailScreen,
  PlaylistDetailScreen,
  ServerConfigScreen,
  ThemesScreen,
  DevicesScreen,
  AuthScreen,
  JamScreen,
  DownloadsScreen,
  DeemixScreen,
} from '../screens';
import { MiniPlayer, FullPlayer, SongOptionsModal, PlaylistSelectModal, AnimatedBackground, AlarmRingingScreen, LocalMetadataEditModal, ThemedDialogs } from '../components';
import { usePlayerStore, useThemeStore, useModalStore, useAuthStore, useStartupStore, useConfigStore, useLibraryStore } from '../store';
import { getThemeChrome } from '../theme/chrome';
import { AnnualRecapScreen } from '../screens/AnnualRecapScreen';
import { AboutScreen } from '../screens/AboutScreen';
import { useRecapAvailability } from '../features/recap/RecapAvailability';
import { useReducedMotion } from '../hooks/useReducedMotion';

// Type definitions
export type RootStackParamList = {
  Startup: undefined;
  Welcome: undefined;
  Auth: undefined;
  MainTabs: undefined;
  AlbumDetail: { albumId: string; albumName: string };
  ArtistDetail: { artistId: string; artistName: string };
  PlaylistDetail: { playlistId: string; playlistName: string };
  ServerConfig: undefined;
  About: undefined;
  Themes: undefined;
  Player: undefined;
  Devices: undefined;
  Jam: { code?: string } | undefined;
  Downloads: undefined;
  Deemix: undefined;
  AnnualRecap: { year?: number } | undefined;
  ListeningRecap2026: undefined;
};

export type MainTabParamList = {
  Home: undefined;
  Search: undefined;
  Library: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const StartupLoadingScreen: React.FC = () => {
  const { currentTheme } = useThemeStore();
  const startupStatus = useStartupStore(state => state.status);
  const startupHealth = useStartupStore(state => state.health);

  const message =
    startupStatus === 'hydrating_config'
      ? 'Cargando configuracion...'
      : startupStatus === 'healthcheck_network'
        ? 'Verificando red...'
        : startupStatus === 'healthcheck_backend'
          ? 'Verificando servidor...'
          : startupStatus === 'healthcheck_finalizing'
            ? 'Ajustando arranque seguro...'
      : startupStatus === 'hydrating_scoped_data'
        ? 'Preparando tu biblioteca...'
        : 'Restaurando sesion...';

  return (
    <View style={styles.startupContainer}>
      <ActivityIndicator size="large" color={currentTheme.colors.primary} />
      <Text style={[styles.startupText, { color: currentTheme.colors.textSecondary }]}>
        {message}
      </Text>
      {startupHealth ? (
        <View style={[styles.startupHealthCard, { backgroundColor: currentTheme.colors.surface }]}>
          <Text style={[styles.startupHealthTitle, { color: currentTheme.colors.text }]}>
            Diagnóstico inicial
          </Text>
          <Text style={[styles.startupHealthLine, { color: currentTheme.colors.textSecondary }]}>
            Modo: {startupHealth.mode}
          </Text>
          <Text style={[styles.startupHealthLine, { color: currentTheme.colors.textSecondary }]}>
            Red: {startupHealth.isOffline ? 'sin conexión' : startupHealth.networkQuality}
          </Text>
          {startupHealth.backendReachable !== null ? (
            <Text style={[styles.startupHealthLine, { color: currentTheme.colors.textSecondary }]}>
              Servidor: {startupHealth.backendReachable ? 'ok' : 'no responde'}
            </Text>
          ) : null}
          <Text style={[styles.startupHealthLine, { color: currentTheme.colors.primary }]}>
            Arranque: {startupHealth.shouldUseLightStartup ? 'ligero/progresivo' : 'completo'}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

// Main Tab Navigator
const MainTabNavigator: React.FC = () => {
  const { currentTheme } = useThemeStore();
  const chrome = getThemeChrome(currentTheme);
  const hasCurrentSong = usePlayerStore(state => Boolean(state.player.currentSong));
  const insets = useSafeAreaInsets();
  const bottomPadding = hasCurrentSong ? 8 : Math.max(insets.bottom, 8);
  const { width, height, fontScale } = useWindowDimensions();
  const isCompact = width > height && height < 500;

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: chrome.dock,
          borderTopColor: chrome.border,
          borderTopWidth: 1,
          paddingBottom: bottomPadding,
          paddingTop: 8,
          height: (isCompact ? 48 : 60) + bottomPadding + Math.max(0, (fontScale - 1) * 16),
          position: 'relative',
          elevation: 0,
        },
        tabBarActiveTintColor: currentTheme.colors.text,
        tabBarInactiveTintColor: currentTheme.colors.textSecondary,
        tabBarLabelPosition: isCompact ? 'beside-icon' : 'below-icon',
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '700',
        },
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarIcon: ({ color, size, focused }) => (
            <View style={[styles.tabIcon, focused && { backgroundColor: chrome.primarySoft }]}>
              <ThemeIcon name={focused ? 'home' : 'home-outline'} size={size} color={color} />
            </View>
          ),
          tabBarLabel: 'Inicio',
        }}
      />
      <Tab.Screen
        name="Search"
        component={SearchScreen}
        options={{
          tabBarIcon: ({ color, size, focused }) => (
            <View style={[styles.tabIcon, focused && { backgroundColor: chrome.primarySoft }]}>
              <ThemeIcon name={focused ? 'search' : 'search-outline'} size={size} color={color} />
            </View>
          ),
          tabBarLabel: 'Buscar',
        }}
      />
      <Tab.Screen
        name="Library"
        component={LibraryScreen}
        options={{
          tabBarIcon: ({ color, size, focused }) => (
            <View style={[styles.tabIcon, focused && { backgroundColor: chrome.primarySoft }]}>
              <ThemeIcon name={focused ? 'library' : 'library-outline'} size={size} color={color} />
            </View>
          ),
          tabBarLabel: 'Biblioteca',
        }}
      />
    </Tab.Navigator>
  );
};

// Root Navigator with Stack
export const MobileNavigator: React.FC = () => {
  const { width: wallpaperWidth, height: wallpaperHeight } = useWallpaperDimensions();
  const recap = useRecapAvailability();
  const reducedMotion = useReducedMotion();
  useDeemixAccess();
  const linking = {
    prefixes: [Linking.createURL('/'), 'subsonic-player://'],
    config: {
      screens: {
        Jam: 'jam',
      },
    },
  };

  const [playerVisible, setPlayerVisible] = useState(false);
  const { isReady: isAuthReady, token, user, skippedLocalOnly } = useAuthStore();
  const startupReady = useStartupStore(state => state.isReady);
  const appMode = useConfigStore(state => state.appMode);
  const hasCurrentSong = usePlayerStore(state => Boolean(state.player.currentSong));
  const { currentTheme } = useThemeStore();
  const shouldUseAnimatedBackground = Boolean(currentTheme.flags?.animatedBackground);

  // Modal state from isolated store — no contamination of musicStore
  const optionsModalSong = useModalStore(state => state.optionsModalSong);
  const playlistModalSongs = useModalStore(state => state.playlistModalSongs);
  const editMetadataTarget = useModalStore(state => state.editMetadataTarget);
  const setOptionsModalSong = useModalStore(state => state.setOptionsModalSong);
  const setPlaylistModalSongs = useModalStore(state => state.setPlaylistModalSongs);
  const setEditMetadataTarget = useModalStore(state => state.setEditMetadataTarget);

  const NavigatorContent = (
    <>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
        }}
      >
        {!startupReady || !isAuthReady ? (
          <Stack.Screen name="Startup" component={StartupLoadingScreen} />
        ) : !token && !user && !skippedLocalOnly ? (
          <Stack.Screen name="Welcome" component={AuthScreen} />
        ) : null}
        <Stack.Screen name="MainTabs" component={MainTabNavigator} />
        {startupReady && isAuthReady && !token && (
          <Stack.Screen name="Auth" component={AuthScreen} options={{ presentation: 'modal' }} />
        )}
        <Stack.Screen name="AnnualRecap" component={AnnualRecapScreen} options={{ animation: 'slide_from_right' }} />
        {recap.available && startupReady && isAuthReady && (user || skippedLocalOnly) && (
          <Stack.Screen name="ListeningRecap2026" getComponent={() => require('../features/recap/RecapScreen').RecapScreen}
            options={{ animation: reducedMotion ? 'none' : 'fade', gestureEnabled: false }} />
        )}
        <Stack.Screen
          name="AlbumDetail"
          component={AlbumDetailScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="ArtistDetail"
          component={ArtistDetailScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="PlaylistDetail"
          component={PlaylistDetailScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="ServerConfig"
          component={ServerConfigScreen}
          options={{
            animation: 'slide_from_bottom',
            presentation: 'modal',
          }}
        />
        <Stack.Screen name="About" component={AboutScreen} options={{ animation: 'slide_from_right' }} />
        <Stack.Screen
          name="Themes"
          component={ThemesScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="Devices"
          component={DevicesScreen}
          options={{
            animation: 'slide_from_bottom',
            presentation: 'modal',
          }}
        />
        <Stack.Screen
          name="Jam"
          component={JamScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="Downloads"
          component={DownloadsScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
        <Stack.Screen
          name="Deemix"
          component={DeemixScreen}
          options={{
            animation: 'slide_from_right',
          }}
        />
      </Stack.Navigator>

      {/* Mini Player */}
      {hasCurrentSong && (
        <MiniPlayer onPress={() => setPlayerVisible(true)} />
      )}

      {/* Full Screen Player Modal */}
      <Modal
        visible={playerVisible}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setPlayerVisible(false)}
      >
        <FullPlayer onClose={() => setPlayerVisible(false)} />
      </Modal>

      {/* Global Modals */}
      <SongOptionsModal
        visible={!!optionsModalSong}
        song={optionsModalSong}
        onClose={() => setOptionsModalSong(null)}
        onAddToPlaylist={() => {
          setPlaylistModalSongs(optionsModalSong ? [optionsModalSong] : null);
          setOptionsModalSong(null);
        }}
      />

      <PlaylistSelectModal
        visible={!!playlistModalSongs}
        songs={playlistModalSongs}
        onClose={() => setPlaylistModalSongs(null)}
      />

      {/* Local Metadata Edit Modal */}
      <LocalMetadataEditModal
        visible={!!editMetadataTarget}
        target={editMetadataTarget}
        onClose={() => setEditMetadataTarget(null)}
        onSaved={() => {
          // Instantly re-apply overrides to in-memory library (no filesystem rescan needed)
          useLibraryStore.getState().applyLocalMetadataOverrides();
        }}
      />

      <ThemedDialogs />

      {/* Alarm Ringing Screen */}
      <AlarmRingingScreen />
    </>
  );

  const navTheme = {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      background: 'transparent',
    },
  };

  return (
    <SafeAreaProvider>
      <NavigationContainer theme={navTheme} linking={linking}>
        <View style={styles.container}>
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            {shouldUseAnimatedBackground ? (
              <AnimatedBackground {...currentTheme.flags!.animatedBackground!} />
            ) : currentTheme.flags?.useBackgroundImage ? (
              <ImageBackground source={getThemeBackgroundImageSource(currentTheme.flags, wallpaperWidth > wallpaperHeight)} style={StyleSheet.absoluteFill} resizeMode="cover" />
            ) : null}
            {currentTheme.flags?.wallpaperOverlay ? <View style={[StyleSheet.absoluteFill, { backgroundColor: currentTheme.flags.wallpaperOverlay }]} /> : null}
          </View>
          {NavigatorContent}
        </View>
      </NavigationContainer>
    </SafeAreaProvider>
  );
};

const styles = StyleSheet.create({
  tabIcon: { width: 56, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  container: {
    flex: 1,
  },
  startupContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  startupText: {
    marginTop: 14,
    fontSize: 15,
    fontWeight: '500',
  },
  startupHealthCard: {
    marginTop: 18,
    width: '100%',
    maxWidth: 340,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  startupHealthTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 6,
  },
  startupHealthLine: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
  },
});

export default MobileNavigator;
