import React, { useEffect, useState } from 'react';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { View, StyleSheet, Modal, ImageBackground, ActivityIndicator, Text } from 'react-native';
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

// Type definitions
export type RootStackParamList = {
  Auth: undefined;
  MainTabs: undefined;
  AlbumDetail: { albumId: string; albumName: string };
  ArtistDetail: { artistId: string; artistName: string };
  PlaylistDetail: { playlistId: string; playlistName: string };
  ServerConfig: undefined;
  Themes: undefined;
  Player: undefined;
  Devices: undefined;
  Jam: { code?: string } | undefined;
  Downloads: undefined;
  Deemix: undefined;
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
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(insets.bottom, 8);

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: currentTheme.colors.background,
          borderTopColor: currentTheme.flags?.useGlassmorphism ? 'rgba(255,255,255,0.1)' : currentTheme.colors.surface,
          borderTopWidth: 1,
          paddingBottom: bottomPadding,
          paddingTop: 8,
          height: 60 + bottomPadding,
          position: currentTheme.flags?.useGlassmorphism ? 'absolute' : 'relative',
          elevation: 0,
        },
        tabBarActiveTintColor: currentTheme.colors.primary,
        tabBarInactiveTintColor: currentTheme.colors.textSecondary,
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '500',
        },
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="home" size={size} color={color} />
          ),
          tabBarLabel: 'Inicio',
        }}
      />
      <Tab.Screen
        name="Search"
        component={SearchScreen}
        options={{
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="search" size={size} color={color} />
          ),
          tabBarLabel: 'Buscar',
        }}
      />
      <Tab.Screen
        name="Library"
        component={LibraryScreen}
        options={{
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="library" size={size} color={color} />
          ),
          tabBarLabel: 'Biblioteca',
        }}
      />
    </Tab.Navigator>
  );
};

// Root Navigator with Stack
export const MobileNavigator: React.FC = () => {
  const linking = {
    prefixes: [Linking.createURL('/'), 'subsonic-player://'],
    config: {
      screens: {
        Jam: 'jam',
      },
    },
  };

  const [playerVisible, setPlayerVisible] = useState(false);
  const { isReady: isAuthReady, user, skippedLocalOnly } = useAuthStore();
  const startupReady = useStartupStore(state => state.isReady);
  const appMode = useConfigStore(state => state.appMode);
  const player = usePlayerStore(state => state.player);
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
        {!startupReady ? (
          <Stack.Screen name="Auth" component={StartupLoadingScreen} />
        ) : !isAuthReady ? (
          <Stack.Screen name="Auth" component={StartupLoadingScreen} />
        ) : (!user && !skippedLocalOnly) ? (
          <Stack.Screen name="Auth" component={AuthScreen} />
        ) : null}
        <Stack.Screen name="MainTabs" component={MainTabNavigator} />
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
      {player.currentSong && (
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
        {shouldUseAnimatedBackground ? (
          <View style={styles.container}>
            <AnimatedBackground {...currentTheme.flags!.animatedBackground!} />
            {NavigatorContent}
          </View>
        ) : currentTheme.flags?.useBackgroundImage ? (
          <ImageBackground
            source={require('../../assets/fondo.jpg')}
            style={styles.container}
            resizeMode="cover"
          >
            {NavigatorContent}
          </ImageBackground>
        ) : (
          <View style={styles.container}>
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
