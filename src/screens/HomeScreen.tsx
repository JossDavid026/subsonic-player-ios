import React, { useEffect, useCallback, useState, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  RefreshControl,
  TouchableOpacity,
  InteractionManager,
} from 'react-native';

import { useIsTablet } from '../hooks/useIsTablet';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useLibraryStore, useConfigStore, useThemeStore, useDownloadStore, useNetworkStore, useFavoritesStore, useListeningStatsStore, useAuthStore, useStartupStore } from '../store';
import { AlbumArt, AlbumCard, AlbumCardSkeleton, ArtistCard, AlarmModal, EmptyStateCard, SongItem, SongItemSkeleton } from '../components';
import type { Album, Artist, Playlist, Song } from '../types';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';

/** Baraja y toma hasta `n` ítems (sin repetir). */
function pickRandomSubset<T>(arr: T[], n: number): T[] {
  if (!arr.length || n <= 0) return [];
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, Math.min(n, a.length));
}

function isDirectImageUri(value?: string | null): boolean {
  if (!value) return false;
  return value.startsWith('http://') || value.startsWith('https://') || value.startsWith('file://') || value.startsWith('content://') || value.startsWith('/') || value.startsWith('data:');
}

function resolvePlaylistCoverUri(
  playlistId: string,
  customUri?: string | null,
  remoteUri?: string | null
): { localUri?: string; coverArtId?: string } {
  if (isDirectImageUri(customUri)) {
    return { localUri: customUri || undefined };
  }
  if (isDirectImageUri(remoteUri)) {
    return {
      localUri: CacheManager.getPlaylistCoverUri(playlistId, remoteUri || null) || undefined,
    };
  }
  return { coverArtId: remoteUri || playlistId };
}

interface HomeScreenProps {
  navigation?: any;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({ navigation }) => {
  const tidalLoadInFlightRef = React.useRef(false);
  const tidalBootstrapScheduledRef = React.useRef(false);
  const tidalBootstrappedRef = React.useRef(false);
  const pendingForcedRefreshRef = React.useRef(false);
  const {
    albums,
    playlists,
    isLoadingAlbums,
    fetchAlbums,
    fetchPlaylists,
    customPlaylistImages,
    localSongs,
    scanLocalLibrary,
  } = useLibraryStore();
  const { playSong } = usePlayerStore();
  const lastPlaybackSession = usePlayerStore(state => state.lastPlaybackSession);
  const currentPlayerSong = usePlayerStore(state => state.player.currentSong);
  const isPlayerPlaying = usePlayerStore(state => state.player.isPlaying);
  const togglePlay = usePlayerStore(state => state.togglePlay);

  const { isConfigured, appMode, setAppMode, localLibraryPath, hasTidalCloudCredentials } = useConfigStore();
  const { isReady: isAuthReady, token: authToken } = useAuthStore();
  const startupHealth = useStartupStore(state => state.health);
  const [refreshing, setRefreshing] = React.useState(false);
  const [frequentAlbums, setFrequentAlbums] = useState<Album[]>([]);
  const [artistSpotlightAlbums, setArtistSpotlightAlbums] = useState<Album[]>([]);
  const { currentTheme } = useThemeStore();
  const { getSize } = useIsTablet();

  const [showAlarm, setShowAlarm] = useState(false);
  const [currentHour, setCurrentHour] = useState(new Date().getHours());
  const [tidalPhase, setTidalPhase] = useState<'idle' | 'playlists' | 'favorites' | 'albums' | 'spotlight' | 'done'>('idle');

  const { isOffline, isCellular, isPoorConnection, networkQuality } = useNetworkStore();
  const {
    downloadedSongs,
    downloadedPlaylists,
    getDownloadedCountForPlaylist,
    isPlaylistFullyDownloaded,
    isPlaylistPartiallyDownloaded,
  } = useDownloadStore();

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentHour(new Date().getHours());
    }, 60000); // Update every minute
    return () => clearInterval(interval);
  }, []);

  const greeting = useMemo(() => {
    if (currentHour >= 5 && currentHour < 12) return 'Buenos días';
    if (currentHour >= 12 && currentHour < 19) return 'Buenas tardes';
    return 'Buenas noches';
  }, [currentHour]);

  const homeSubtitle = useMemo(() => {
    if (isOffline) return 'Tu música disponible sin conexión está lista para seguir sonando.';
    if (networkQuality !== 'good') return 'Red variable detectada: priorizando contenido local y carga progresiva.';
    if (appMode === 'local') return 'Tu colección local, descargas y accesos rápidos en un mismo lugar.';
    if (appMode === 'tidal') return 'Favoritos, artistas seguidos y escucha reciente con una portada más personal.';
    return 'Retoma rápido tu biblioteca, mezcla sesiones y mantén tu música bien ordenada.';
  }, [appMode, isOffline, networkQuality]);

  const albumCardSize = getSize(150, 200);
  const artistCardSize = getSize(130, 160);
  const continueSong = currentPlayerSong || lastPlaybackSession?.currentSong || null;
  const continuePosition = lastPlaybackSession?.position || 0;
  const continueDuration = lastPlaybackSession?.duration || ((lastPlaybackSession?.currentSong?.duration || 0) * 1000);

  // Derived offline data
  const offlineSongs = useMemo(() => {
    if (appMode === 'local') return localSongs;
    return Object.values(downloadedSongs).map(d => d.song);
  }, [downloadedSongs, appMode, localSongs]);

  const followedArtists = useFavoritesStore((s) => s.followedArtists);
  const songPlayCounts = useListeningStatsStore((s) => s.songPlayCounts);

  const topSongsForHome = useMemo(
    () => useListeningStatsStore.getState().getTopSongs(12),
    [songPlayCounts]
  );

  const topSongsOffline = useMemo(() => {
    const ids = new Set(offlineSongs.map((s) => s.id));
    return topSongsForHome.filter((s) => ids.has(s.id)).slice(0, 12);
  }, [topSongsForHome, offlineSongs]);
  const isConservativeBackgroundLoad =
    isCellular ||
    isPoorConnection ||
    networkQuality !== 'good' ||
    Boolean(startupHealth?.shouldUseLightStartup);

  const loadArtistSpotlightAlbums = useCallback(async () => {
    if (appMode !== 'tidal' || !hasTidalCloudCredentials) {
      setArtistSpotlightAlbums([]);
      return;
    }
    const followed = useFavoritesStore.getState().followedArtists.slice(0, 4);
    if (followed.length === 0) {
      setArtistSpotlightAlbums([]);
      return;
    }
    const acc: Album[] = [];
    const seen = new Set<string>();
    for (const artist of followed) {
      try {
        const { albums } = await subsonicApi.getArtist(artist.id);
        for (const al of pickRandomSubset(albums || [], 1)) {
          if (al?.id && !seen.has(al.id)) {
            seen.add(al.id);
            acc.push(al);
          }
        }
      } catch {
        /* ignore */
      }
    }
    const shuffled = [...acc];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setArtistSpotlightAlbums(shuffled.slice(0, 6));
  }, [appMode, hasTidalCloudCredentials]);

  const offlinePlaylistsWithSongs = useMemo(() => {
    if (!downloadedPlaylists) return [];

    return Object.values(downloadedPlaylists)
      .map(dp => {
        // Filter songs in this playlist to only those that are downloaded
        const availableSongs = dp.songs.filter(s => !!downloadedSongs[s.id]);
        return {
          playlist: dp.playlist,
          songs: availableSongs,
          downloadedAt: dp.downloadedAt,
        };
      })
      .filter(dp => dp.songs.length > 0); // Only show playlists that have at least 1 downloaded song
  }, [downloadedPlaylists, downloadedSongs]);

  const heroTitle = useMemo(() => {
    if (isOffline) return 'Modo offline listo';
    if (appMode === 'local') return 'Tu biblioteca vive aquí';
    if (appMode === 'tidal') {
      if (topSongsForHome.length > 0) return 'Tu mezcla del momento';
      if (followedArtists.length > 0) return 'Basado en tus artistas';
      return 'Empieza a personalizar Tidal';
    }
    return frequentAlbums.length > 0 ? 'Vuelve a lo que más suena' : 'Tu nube está conectada';
  }, [appMode, isOffline, followedArtists.length, frequentAlbums.length, topSongsForHome.length]);

  const heroDescription = useMemo(() => {
    if (isOffline) return `${offlineSongs.length} canciones disponibles ahora mismo, incluso sin internet.`;
    if (appMode === 'local') return `${offlineSongs.length} canciones listas desde tu dispositivo y accesos directos a descargas y carpeta local.`;
    if (appMode === 'tidal') {
      if (topSongsForHome.length > 0) {
        return `Arranca con lo que más reproduces y con artistas que ya forman parte de tu escucha habitual.`;
      }
      if (followedArtists.length > 0) {
        return `${followedArtists.length} artistas seguidos listos para servirte una mezcla más cercana a tus gustos.`;
      }
      return 'Sigue artistas y marca álbumes para que tu portada deje de ser genérica y se adapte a tus gustos.';
    }
    return playlists.length > 0
      ? `${playlists.length} playlists, tu biblioteca y Jam en una portada más clara.`
      : 'Conecta tu servidor y organiza mejor tu biblioteca, playlists y sesiones.';
  }, [appMode, isOffline, offlineSongs.length, followedArtists.length, playlists.length, topSongsForHome.length]);

  const yieldToUI = useCallback(async () => {
    await new Promise<void>((resolve) => {
      InteractionManager.runAfterInteractions(() => {
        setTimeout(() => resolve(), 0);
      });
    });
  }, []);

  const runWithTimeout = useCallback(async <T,>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<T>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(`${label}_timeout`)), timeoutMs);
    });
    try {
      return await Promise.race([task, timeoutPromise]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }, []);

  useEffect(() => {
    if (appMode === 'local' && localLibraryPath) {
      scanLocalLibrary();
    }
  }, [appMode, localLibraryPath]);

  const loadTidalInPhases = useCallback(async (force = false) => {
    if (appMode !== 'tidal' || isOffline) return;
    if (tidalLoadInFlightRef.current) {
      if (force) pendingForcedRefreshRef.current = true;
      return;
    }
    if (!force && tidalBootstrappedRef.current) return;

    tidalLoadInFlightRef.current = true;
    setRefreshing(force);
    try {
      setTidalPhase('playlists');
      await runWithTimeout(fetchPlaylists(), 8000, 'home_tidal_playlists');
      await yieldToUI();

      if (hasTidalCloudCredentials) {
        setTidalPhase('favorites');
        await runWithTimeout(useFavoritesStore.getState().loadCloudFavorites(), 7000, 'home_tidal_favorites');
        await yieldToUI();
      }

      setTidalPhase('albums');
      if (isConservativeBackgroundLoad && !force) {
        await runWithTimeout(fetchAlbums(), 10000, 'home_tidal_albums_lite');
      } else {
        await runWithTimeout(
          Promise.allSettled([fetchAlbums(), loadFrequentAlbums()]),
          10000,
          'home_tidal_albums'
        );
      }
      await yieldToUI();

      if (hasTidalCloudCredentials && (!isConservativeBackgroundLoad || force)) {
        setTidalPhase('spotlight');
        await runWithTimeout(loadArtistSpotlightAlbums(), 9000, 'home_tidal_spotlight');
      }

      setTidalPhase('done');
      tidalBootstrappedRef.current = true;
    } catch (error) {
      console.warn('[Home] Tidal phased load warning:', error);
      setTidalPhase('done');
    } finally {
      tidalLoadInFlightRef.current = false;
      setRefreshing(false);
      if (pendingForcedRefreshRef.current) {
        pendingForcedRefreshRef.current = false;
        setTimeout(() => {
          loadTidalInPhases(true).catch(() => { });
        }, 120);
      }
    }
  }, [appMode, isOffline, hasTidalCloudCredentials, isConservativeBackgroundLoad, fetchPlaylists, fetchAlbums, loadFrequentAlbums, loadArtistSpotlightAlbums, yieldToUI, runWithTimeout]);

  useEffect(() => {
    const tidalReady = appMode === 'tidal' && isConfigured && !isOffline && isAuthReady && (!!authToken || hasTidalCloudCredentials);
    if (!tidalReady) return;
    if (tidalBootstrapScheduledRef.current || tidalBootstrappedRef.current) return;
    tidalBootstrapScheduledRef.current = true;
    InteractionManager.runAfterInteractions(() => {
      setTimeout(() => {
        loadTidalInPhases(false).finally(() => {
          tidalBootstrapScheduledRef.current = false;
        });
      }, 900);
    });
  }, [appMode, isConfigured, isOffline, isAuthReady, authToken, hasTidalCloudCredentials, loadTidalInPhases]);

  const loadData = useCallback(async (force = false) => {
    await runWithTimeout(fetchPlaylists(), 7000, 'home_cloud_playlists');
    await yieldToUI();
    await runWithTimeout(fetchAlbums(), 9000, 'home_cloud_albums');
    if (!isConservativeBackgroundLoad || force) {
      await yieldToUI();
      await runWithTimeout(loadFrequentAlbums(), 8000, 'home_cloud_frequent');
    } else {
      InteractionManager.runAfterInteractions(() => {
        setTimeout(() => {
          loadFrequentAlbums().catch(() => { });
        }, 1200);
      });
    }
  }, [fetchPlaylists, fetchAlbums, isConservativeBackgroundLoad, loadFrequentAlbums, runWithTimeout, yieldToUI]);

  useEffect(() => {
    const tidalReady = appMode !== 'tidal' || (isAuthReady && (!!authToken || hasTidalCloudCredentials));
    if (!isConfigured || !tidalReady || isOffline) return;

    if (appMode === 'cloud') {
      loadData(false).catch(() => { });
    }
  }, [isConfigured, isOffline, appMode, isAuthReady, authToken, hasTidalCloudCredentials, loadData]);

  async function loadFrequentAlbums() {
    try {
      if (appMode === 'cloud') {
        const frequent = await subsonicApi.getAlbums('frequent', 10);
        setFrequentAlbums(frequent);
        return;
      }
      setFrequentAlbums(useListeningStatsStore.getState().getTopAlbums(10));
    } catch (error) {
      console.error('Error loading frequent albums:', error);
      setFrequentAlbums(useListeningStatsStore.getState().getTopAlbums(10));
    }
  }

  const onRefresh = useCallback(async () => {
    if (isOffline) return;
    if (appMode === 'tidal') {
      await loadTidalInPhases(true);
      return;
    }
    setRefreshing(true);
    await loadData(true);
    setRefreshing(false);
  }, [isOffline, appMode, loadTidalInPhases, loadData]);

  const handleAlbumPress = (album: Album) => {
    navigation?.navigate('AlbumDetail', { albumId: album.id, albumName: album.name });
  };

  const handleArtistPress = (artist: Artist) => {
    navigation?.navigate('ArtistDetail', { artistId: artist.id, artistName: artist.name });
  };

  const handlePlaylistPress = (playlist: Playlist) => {
    navigation?.navigate('PlaylistDetail', { playlistId: playlist.id, playlistName: playlist.name });
  };

  const handleQuickPlay = async () => {
    const shouldPreferLocal = isOffline || isCellular || isPoorConnection;
    if (shouldPreferLocal && offlineSongs.length > 0) {
      const shuffled = [...offlineSongs].sort(() => Math.random() - 0.5);
      playSong(shuffled[0], shuffled);
      return;
    }
    if (appMode === 'tidal') {
      if (topSongsForHome.length > 0) {
        playSong(topSongsForHome[0], topSongsForHome);
        return;
      }
      if (artistSpotlightAlbums.length > 0) {
        try {
          const album = artistSpotlightAlbums[Math.floor(Math.random() * artistSpotlightAlbums.length)];
          const details = await subsonicApi.getAlbum(album.id);
          if (details.songs.length > 0) {
            playSong(details.songs[0], details.songs);
            return;
          }
        } catch {
          // fall through to generic mix
        }
      }
    }
    const songs = await subsonicApi.getRandomSongs(20);
    if (songs.length > 0) {
      playSong(songs[0], songs);
    }
  };

  const handleOfflineSongPress = (song: Song) => {
    playSong(song, offlineSongs);
  };

  const handleTopSongPress = (song: Song) => {
    playSong(song, topSongsForHome.length > 0 ? topSongsForHome : [song]);
  };

  const handleOfflineTopSongPress = (song: Song) => {
    playSong(song, topSongsOffline.length > 0 ? topSongsOffline : [song]);
  };

  const handleOfflinePlaylistPress = (playlistData: { playlist: Playlist; songs: Song[] }) => {
    // Navigate to playlist detail — the PlaylistDetailScreen will also handle offline mode
    navigation?.navigate('PlaylistDetail', { playlistId: playlistData.playlist.id, playlistName: playlistData.playlist.name });
  };

  const renderPlaylistStatusBadge = (playlist: Playlist, songs?: Song[]) => {
    const downloadedCount = getDownloadedCountForPlaylist(playlist.id, songs);
    const fullyDownloaded = isPlaylistFullyDownloaded(playlist.id, songs);
    const partiallyDownloaded = isPlaylistPartiallyDownloaded(playlist.id, songs);

    if (!fullyDownloaded && !partiallyDownloaded && !downloadedPlaylists[playlist.id]) {
      return null;
    }

    const label = fullyDownloaded
      ? 'Offline'
      : partiallyDownloaded
        ? `${downloadedCount}/${songs?.length || playlist.songCount} descargadas`
        : 'Sincronizada';

    return (
      <View style={[styles.playlistStatusBadge, { backgroundColor: currentTheme.colors.background }]}>
        <Ionicons
          name={fullyDownloaded ? 'download-outline' : partiallyDownloaded ? 'cloud-download-outline' : 'sync-outline'}
          size={12}
          color={currentTheme.colors.primary}
        />
        <Text style={[styles.playlistStatusText, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  };

  const formatProgressTime = (ms: number) => {
    const totalSeconds = Math.floor(ms / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  if (!isConfigured) {
    if (appMode === null) {
      return (
        <View style={[styles.emptyContainer, { backgroundColor: currentTheme.colors.surface }]}>
          <Ionicons name="musical-notes-outline" size={80} color={currentTheme.colors.primary} />
          <Text style={[styles.emptyTitle, { color: currentTheme.colors.text, fontSize: 26, marginTop: 16 }]}>Bienvenido</Text>
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary, marginBottom: 40 }]}>¿Cómo te gustaría usar la aplicación?</Text>

          <View style={{ gap: 16, width: '100%', maxWidth: 320 }}>
            <TouchableOpacity
              style={[styles.configButton, { backgroundColor: currentTheme.colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
              onPress={() => setAppMode('local')}
            >
              <Ionicons name="folder-outline" size={24} color={currentTheme.colors.text} style={{ marginRight: 12 }} />
              <Text style={[styles.configButtonText, { color: currentTheme.colors.text }]}>Modo Local (Descargas)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.configButton, { backgroundColor: 'transparent', borderWidth: 2, borderColor: currentTheme.colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
              onPress={() => setAppMode('cloud')}
            >
              <Ionicons name="cloud-outline" size={24} color={currentTheme.colors.primary} style={{ marginRight: 12 }} />
              <Text style={[styles.configButtonText, { color: currentTheme.colors.primary }]}>Servidor Nube (Subsonic)</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }

    return (
      <View style={[styles.emptyContainer, { backgroundColor: currentTheme.colors.surface }]}>
        <TouchableOpacity
          style={{ position: 'absolute', top: 60, left: 20, zIndex: 10, padding: 10 }}
          onPress={() => setAppMode(null)}
        >
          <Ionicons name="arrow-back" size={28} color={currentTheme.colors.text} />
        </TouchableOpacity>

        <Ionicons name="albums" size={64} color={currentTheme.colors.textSecondary} />
        <Text style={[styles.emptyTitle, { color: currentTheme.colors.text }]}>Configuración de Nube</Text>
        <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>
          Conecta tu servidor Subsonic o Navidrome para acceder a tu música
        </Text>
        <TouchableOpacity
          style={[styles.configButton, { backgroundColor: currentTheme.colors.primary }]}
          onPress={() => navigation?.navigate('ServerConfig')}
        >
          <Text style={[styles.configButtonText, { color: currentTheme.colors.text }]}>Configurar Servidor</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ---- OFFLINE / LOCAL MODE ----
  if (isOffline || appMode === 'local') {
    return (
      <ScrollView
        style={[styles.container, { backgroundColor: currentTheme.colors.background }]}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={[styles.headerEyebrow, { color: currentTheme.colors.textSecondary }]}>Inicio</Text>
            <Text style={[styles.greeting, { color: currentTheme.colors.text }]}>{greeting}</Text>
            <Text style={[styles.headerSubtitle, { color: currentTheme.colors.textSecondary }]}>{homeSubtitle}</Text>
          </View>
          <View style={styles.headerButtons}>
            <TouchableOpacity
              style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
              onPress={() => setShowAlarm(true)}
            >
              <Ionicons name="alarm-outline" size={24} color={currentTheme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
              onPress={() => navigation?.navigate('Themes')}
            >
              <Ionicons name="color-palette-outline" size={24} color={currentTheme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
              onPress={() => navigation?.navigate('ServerConfig')}
            >
              <Ionicons name="settings-outline" size={24} color={currentTheme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={[styles.heroCard, { backgroundColor: currentTheme.colors.surface }]}>
          <View style={styles.heroTopRow}>
            <View style={[styles.heroBadge, { backgroundColor: currentTheme.colors.background }]}>
              <Ionicons name={isOffline ? 'cloud-offline-outline' : appMode === 'local' ? 'folder-outline' : 'sparkles-outline'} size={14} color={currentTheme.colors.primary} />
              <Text style={[styles.heroBadgeText, { color: currentTheme.colors.textSecondary }]}>
                {isOffline ? 'Sin conexión' : appMode === 'local' ? 'Colección local' : 'Escucha offline'}
              </Text>
            </View>
          </View>
          <Text style={[styles.heroTitle, { color: currentTheme.colors.text }]}>{heroTitle}</Text>
          <Text style={[styles.heroDescription, { color: currentTheme.colors.textSecondary }]}>{heroDescription}</Text>
          <View style={styles.heroActions}>
            <TouchableOpacity style={[styles.heroPrimaryButton, { backgroundColor: currentTheme.colors.primary }]} onPress={handleQuickPlay}>
              <Ionicons name="play" size={16} color={currentTheme.colors.black} />
              <Text style={[styles.heroPrimaryButtonText, { color: currentTheme.colors.black }]}>Reproducir algo</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.heroSecondaryButton, { borderColor: currentTheme.colors.textSecondary + '33', backgroundColor: currentTheme.colors.background }]}
              onPress={() => navigation?.navigate(appMode === 'local' ? 'Library' : 'Downloads')}
            >
              <Ionicons name={appMode === 'local' ? 'library-outline' : 'download-outline'} size={16} color={currentTheme.colors.text} />
              <Text style={[styles.heroSecondaryButtonText, { color: currentTheme.colors.text }]}>
                {appMode === 'local' ? 'Ver biblioteca' : 'Ver descargas'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {continueSong && lastPlaybackSession ? (
          <TouchableOpacity
            style={[styles.continueCard, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => togglePlay()}
            activeOpacity={0.8}
          >
            <AlbumArt
              localUri={continueSong.id.startsWith('local-') ? continueSong.path : undefined}
              coverArtId={continueSong.id.startsWith('local-') ? undefined : continueSong.coverArt}
              size={72}
              borderRadius={18}
              iconSize={26}
            />
            <View style={styles.continueCopy}>
              <Text style={[styles.continueEyebrow, { color: currentTheme.colors.textSecondary }]}>Continuar donde te quedaste</Text>
              <Text style={[styles.continueTitle, { color: currentTheme.colors.text }]} numberOfLines={1}>{continueSong.title}</Text>
              <Text style={[styles.continueMeta, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                {continueSong.artist} · {formatProgressTime(continuePosition)} / {formatProgressTime(continueDuration)}
              </Text>
            </View>
            <View style={[styles.continueButton, { backgroundColor: currentTheme.colors.primary }]}>
              <Ionicons name={isPlayerPlaying ? 'pause' : 'play'} size={18} color={currentTheme.colors.black} />
            </View>
          </TouchableOpacity>
        ) : null}

        {/* Offline Banner - Only show if actually offline, not just in local mode */}
        {isOffline && (
          <View style={styles.offlineBanner}>
            <Ionicons name="cloud-offline-outline" size={18} color="#fff" />
            <Text style={styles.offlineBannerText}>Sin conexión a internet</Text>
          </View>
        )}

        {/* Local Mode Banner */}
        {!isOffline && appMode === 'local' && (
          <View style={[styles.offlineBanner, { backgroundColor: currentTheme.colors.primary }]}>
            <Ionicons name="folder-outline" size={18} color={currentTheme.colors.text} />
            <Text style={[styles.offlineBannerText, { color: currentTheme.colors.text }]}>Modo Local Activo</Text>
          </View>
        )}

        {/* Quick Actions — only shuffle available offline */}
        {offlineSongs.length > 0 && (
          <View style={styles.quickActionsContainer}>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Acción inmediata</Text>
                <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Sigue escuchando</Text>
              </View>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickActionsScroll}>
              <TouchableOpacity style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]} onPress={handleQuickPlay}>
                <View style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}>
                  <Ionicons name="shuffle" size={24} color={currentTheme.colors.text} />
                </View>
                <View style={styles.quickActionCopy}>
                  <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>Aleatorio</Text>
                  <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>Mezcla lo disponible</Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]}
                onPress={() => navigation?.navigate('Library', { tab: 'downloads' })}
              >
                <View style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}>
                  <Ionicons name="download" size={24} color={currentTheme.colors.text} />
                </View>
                <View style={styles.quickActionCopy}>
                  <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>Descargas</Text>
                  <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>Tu contenido guardado</Text>
                </View>
              </TouchableOpacity>
            </ScrollView>
          </View>
        )}

        {topSongsOffline.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu actividad</Text>
                <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Lo que más escuchas</Text>
              </View>
              <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>
                {topSongsOffline.length} temas
              </Text>
            </View>
            {topSongsOffline.map((song, index) => (
              <SongItem
                key={`top-off-${song.id}-${index}`}
                song={song}
                onPress={handleOfflineTopSongPress}
                showArt
                index={index}
              />
            ))}
          </View>
        )}

        {/* Downloaded Playlists */}
        {offlinePlaylistsWithSongs.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu colección</Text>
                <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Playlists disponibles</Text>
              </View>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalList}
            >
              {offlinePlaylistsWithSongs.map((dp, index) => (
                (() => {
                  const cover = resolvePlaylistCoverUri(
                    dp.playlist.id,
                    customPlaylistImages[dp.playlist.id],
                    dp.playlist.coverArt
                  );
                  return (
                    <TouchableOpacity
                      key={`offline-pl-${dp.playlist.id}-${index}`}
                      style={[styles.playlistCard, { backgroundColor: currentTheme.colors.surface }]}
                      onPress={() => handleOfflinePlaylistPress(dp)}
                      activeOpacity={0.7}
                    >
                      <AlbumArt
                        localUri={cover.localUri}
                        coverArtId={cover.coverArtId}
                        size={140}
                        borderRadius={16}
                        iconSize={28}
                      />
                      <Text style={[styles.playlistCardName, { color: currentTheme.colors.text }]} numberOfLines={1}>
                        {dp.playlist.name}
                      </Text>
                      {renderPlaylistStatusBadge(dp.playlist, dp.songs)}
                      <Text style={[styles.playlistCardMeta, { color: currentTheme.colors.textSecondary }]}>
                        {dp.songs.length} canciones
                      </Text>
                    </TouchableOpacity>
                  );
                })()
              ))}
            </ScrollView>
          </View>
        )}

        {/* Downloaded / Local Songs */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu colección</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>
                {appMode === 'local' ? 'Tus canciones locales' : 'Canciones descargadas'}
              </Text>
            </View>
            <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>
              {offlineSongs.length} canciones
            </Text>
          </View>

          {offlineSongs.length > 0 ? (
            offlineSongs.slice(0, 30).map((song, index) => (
              <SongItem
                key={`offline-song-${song.id}-${index}`}
                song={song}
                onPress={handleOfflineSongPress}
                showArt={true}
                index={index}
              />
            ))
          ) : (
            <EmptyStateCard
              icon={appMode === 'local' ? 'folder-open-outline' : 'download-outline'}
              title={appMode === 'local' ? 'No se encontraron canciones' : 'No hay canciones descargadas'}
              description={appMode === 'local' ? 'Ve a Configuración y selecciona tu carpeta de música.' : 'Descarga canciones cuando tengas conexión para escucharlas sin internet.'}
              actionLabel={appMode === 'local' ? 'Abrir configuración' : 'Ver descargas'}
              onAction={() => navigation?.navigate(appMode === 'local' ? 'ServerConfig' : 'Downloads')}
              compact
            />
          )}
        </View>

        <View style={styles.bottomPadding} />

        {isConfigured && <AlarmModal visible={showAlarm} onClose={() => setShowAlarm(false)} />}
      </ScrollView>
    );
  }

  // ---- ONLINE MODE (original) ----
  return (
    <ScrollView
      style={[styles.container, { backgroundColor: currentTheme.colors.background }]}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={currentTheme.colors.primary} />
      }
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <Text style={[styles.headerEyebrow, { color: currentTheme.colors.textSecondary }]}>Inicio</Text>
          <Text style={[styles.greeting, { color: currentTheme.colors.text }]}>{greeting}</Text>
          <Text style={[styles.headerSubtitle, { color: currentTheme.colors.textSecondary }]}>{homeSubtitle}</Text>
        </View>
        <View style={styles.headerButtons}>
          <TouchableOpacity
            style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => setShowAlarm(true)}
          >
            <Ionicons name="alarm-outline" size={24} color={currentTheme.colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => navigation?.navigate('Themes')}
          >
            <Ionicons name="color-palette-outline" size={24} color={currentTheme.colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.headerButton, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => navigation?.navigate('ServerConfig')}
          >
            <Ionicons name="settings-outline" size={24} color={currentTheme.colors.text} />
          </TouchableOpacity>
        </View>
      </View>

      <View style={[styles.heroCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.heroTopRow}>
          <View style={[styles.heroBadge, { backgroundColor: currentTheme.colors.background }]}>
            <Ionicons name={appMode === 'tidal' ? 'sparkles-outline' : 'cloud-done-outline'} size={14} color={currentTheme.colors.primary} />
            <Text style={[styles.heroBadgeText, { color: currentTheme.colors.textSecondary }]}>
              {appMode === 'tidal' ? 'Basado en tu escucha' : 'Servidor activo'}
            </Text>
          </View>
        </View>
        <Text style={[styles.heroTitle, { color: currentTheme.colors.text }]}>{heroTitle}</Text>
        <Text style={[styles.heroDescription, { color: currentTheme.colors.textSecondary }]}>{heroDescription}</Text>
        <View style={styles.heroStatsRow}>
          <View style={[styles.heroStatChip, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>{playlists.length}</Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>playlists</Text>
          </View>
          <View style={[styles.heroStatChip, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>{topSongsForHome.length}</Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>tu historial</Text>
          </View>
          <View style={[styles.heroStatChip, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>{appMode === 'tidal' ? followedArtists.length : frequentAlbums.length}</Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>
              {appMode === 'tidal' ? 'siguiendo' : 'destacados'}
            </Text>
          </View>
        </View>
        <View style={styles.heroActions}>
          <TouchableOpacity style={[styles.heroPrimaryButton, { backgroundColor: currentTheme.colors.primary }]} onPress={handleQuickPlay}>
            <Ionicons name="play" size={16} color={currentTheme.colors.black} />
            <Text style={[styles.heroPrimaryButtonText, { color: currentTheme.colors.black }]}>
              {appMode === 'tidal' ? 'Tu mezcla' : 'Reproducir'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.heroSecondaryButton, { borderColor: currentTheme.colors.textSecondary + '33', backgroundColor: currentTheme.colors.background }]}
            onPress={() => navigation?.navigate('Library')}
          >
            <Ionicons name="library-outline" size={16} color={currentTheme.colors.text} />
            <Text style={[styles.heroSecondaryButtonText, { color: currentTheme.colors.text }]}>Ir a biblioteca</Text>
          </TouchableOpacity>
          {appMode === 'tidal' && albums.length === 0 && playlists.length === 0 && !refreshing ? (
            <TouchableOpacity
              style={[styles.heroSecondaryButton, { borderColor: currentTheme.colors.primary + '66', backgroundColor: currentTheme.colors.background }]}
              onPress={onRefresh}
            >
              <Ionicons name="cloud-download-outline" size={16} color={currentTheme.colors.primary} />
              <Text style={[styles.heroSecondaryButtonText, { color: currentTheme.colors.primary }]}>Cargar contenido</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {appMode === 'tidal' && tidalPhase !== 'idle' && tidalPhase !== 'done' ? (
          <View style={[styles.tidalPhasePill, { backgroundColor: currentTheme.colors.background }]}>
            <Ionicons name="sync-outline" size={14} color={currentTheme.colors.primary} />
            <Text style={[styles.tidalPhaseText, { color: currentTheme.colors.textSecondary }]}>
              {tidalPhase === 'playlists'
                ? 'Cargando playlists...'
                : tidalPhase === 'favorites'
                  ? 'Cargando artistas seguidos...'
                  : tidalPhase === 'albums'
                    ? 'Cargando álbumes...'
                    : 'Afinando portada...'}
            </Text>
          </View>
        ) : null}
      </View>

      {(networkQuality !== 'good' || isCellular) && (
        <View style={[styles.networkHintCard, { backgroundColor: currentTheme.colors.surface }]}>
          <Ionicons name="speedometer-outline" size={16} color={currentTheme.colors.primary} />
          <Text style={[styles.networkHintText, { color: currentTheme.colors.textSecondary }]}>
            Red {networkQuality === 'poor' ? 'lenta' : 'inestable'}: mostrando primero contenido local ({offlineSongs.length} disponibles) y cargando nube en segundo plano.
          </Text>
        </View>
      )}

      {continueSong && lastPlaybackSession ? (
        <TouchableOpacity
          style={[styles.continueCard, { backgroundColor: currentTheme.colors.surface }]}
          onPress={() => togglePlay()}
          activeOpacity={0.8}
        >
          <AlbumArt
            localUri={continueSong.id.startsWith('local-') ? continueSong.path : undefined}
            coverArtId={continueSong.id.startsWith('local-') ? undefined : continueSong.coverArt}
            size={72}
            borderRadius={18}
            iconSize={26}
          />
          <View style={styles.continueCopy}>
            <Text style={[styles.continueEyebrow, { color: currentTheme.colors.textSecondary }]}>Continuar donde te quedaste</Text>
            <Text style={[styles.continueTitle, { color: currentTheme.colors.text }]} numberOfLines={1}>{continueSong.title}</Text>
            <Text style={[styles.continueMeta, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
              {continueSong.artist} · {formatProgressTime(continuePosition)} / {formatProgressTime(continueDuration)}
            </Text>
          </View>
          <View style={[styles.continueButton, { backgroundColor: currentTheme.colors.primary }]}>
            <Ionicons name={isPlayerPlaying ? 'pause' : 'play'} size={18} color={currentTheme.colors.black} />
          </View>
        </TouchableOpacity>
      ) : null}

      {/* Quick Actions */}
      <View style={styles.quickActionsContainer}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Acción inmediata</Text>
            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Accesos rápidos</Text>
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickActionsScroll}>
          <TouchableOpacity style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]} onPress={handleQuickPlay}>
            <View style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}>
              <Ionicons name="shuffle" size={24} color={currentTheme.colors.text} />
            </View>
            <View style={styles.quickActionCopy}>
              <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>
                {appMode === 'tidal' ? 'Tu mezcla' : 'Aleatorio'}
              </Text>
              <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>
                {appMode === 'tidal' ? 'Prioriza lo que sí escuchas' : 'Inicia sin pensar'}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => navigation?.navigate('Library')}
          >
            <View
              style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}
            >
              <Ionicons name="library" size={24} color={currentTheme.colors.text} />
            </View>
            <View style={styles.quickActionCopy}>
              <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>Mi biblioteca</Text>
              <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>Álbumes y playlists</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]}
            onPress={() => navigation?.navigate('Search')}
          >
            <View
              style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}
            >
              <Ionicons name="search" size={24} color={currentTheme.colors.text} />
            </View>
            <View style={styles.quickActionCopy}>
              <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>Buscar</Text>
              <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>Encuentra algo nuevo</Text>
            </View>
          </TouchableOpacity>

          {appMode === 'cloud' && (
            <TouchableOpacity
              style={[styles.quickAction, { backgroundColor: currentTheme.colors.surface }]}
              onPress={() => navigation?.navigate('Jam')}
            >
              <View
                style={[styles.quickActionIcon, { backgroundColor: currentTheme.colors.background }]}
              >
                <Ionicons name="people" size={24} color={currentTheme.colors.text} />
              </View>
              <View style={styles.quickActionCopy}>
                <Text style={[styles.quickActionText, { color: currentTheme.colors.text }]}>Jam</Text>
                <Text style={[styles.quickActionMeta, { color: currentTheme.colors.textSecondary }]}>Escucha compartida</Text>
              </View>
            </TouchableOpacity>
          )}
        </ScrollView>
      </View>

      {playlists.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu colección</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Tus playlists</Text>
            </View>
            <TouchableOpacity onPress={() => navigation?.navigate('Library', { tab: 'playlists' })}>
              <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>Ver todo</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.horizontalList}
          >
            {playlists.slice(0, appMode === 'tidal' ? 6 : 8).map((playlist, index) => (
              (() => {
                const cover = resolvePlaylistCoverUri(
                  playlist.id,
                  customPlaylistImages[playlist.id],
                  playlist.coverArt
                );
                return (
                  <TouchableOpacity
                    key={`pl-${playlist.id}-${index}`}
                    style={[styles.playlistCard, { backgroundColor: currentTheme.colors.surface }]}
                    onPress={() => handlePlaylistPress(playlist)}
                    activeOpacity={0.7}
                  >
                    <AlbumArt
                      localUri={cover.localUri}
                      coverArtId={cover.coverArtId}
                      size={140}
                      borderRadius={16}
                      iconSize={28}
                    />
                    <Text style={[styles.playlistCardName, { color: currentTheme.colors.text }]} numberOfLines={1}>
                      {playlist.name}
                    </Text>
                    {renderPlaylistStatusBadge(playlist)}
                    <Text style={[styles.playlistCardMeta, { color: currentTheme.colors.textSecondary }]}>
                      {playlist.songCount >= 0 ? `${playlist.songCount} canciones` : 'Conteo cargando...'}
                    </Text>
                  </TouchableOpacity>
                );
              })()
            ))}
          </ScrollView>
        </View>
      )}

      {appMode === 'tidal' && followedArtists.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu actividad</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Artistas que sigues</Text>
            </View>
            <TouchableOpacity onPress={() => navigation?.navigate('Library', { tab: 'favorites' })}>
              <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>Ver favoritos</Text>
            </TouchableOpacity>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.horizontalList}
          >
            {followedArtists.slice(0, 8).map((artist, index) => (
              <ArtistCard
                key={`home-follow-${artist.id}-${index}`}
                artist={artist}
                onPress={handleArtistPress}
                size={artistCardSize}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {topSongsForHome.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu actividad</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Lo que más escuchas</Text>
            </View>
            <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>
              {topSongsForHome.length} en tu histórico
            </Text>
          </View>
          {topSongsForHome.slice(0, appMode === 'tidal' ? 6 : 8).map((song, index) => (
            <SongItem
              key={`home-top-${song.id}-${index}`}
              song={song}
              onPress={handleTopSongPress}
              showArt
              index={index}
            />
          ))}
        </View>
      )}

      {topSongsForHome.length === 0 && refreshing && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Tu actividad</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Preparando tu actividad</Text>
            </View>
          </View>
          <SongItemSkeleton />
          <SongItemSkeleton />
          <SongItemSkeleton />
        </View>
      )}

      {appMode === 'tidal' && artistSpotlightAlbums.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Descubrimiento</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Álbumes de tus artistas</Text>
            </View>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.horizontalList}
          >
            {artistSpotlightAlbums.slice(0, 6).map((album, index) => (
              <AlbumCard
                key={`home-spotlight-${album.id}-${index}`}
                album={album}
                onPress={handleAlbumPress}
                size={albumCardSize}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {/* Recent Albums */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Descubrimiento</Text>
            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Álbumes recientes</Text>
          </View>
          <TouchableOpacity onPress={() => navigation?.navigate('Library', { tab: 'albums' })}>
            <Text style={[styles.seeAll, { color: currentTheme.colors.textSecondary }]}>Ver todo</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.horizontalList}
        >
          {isLoadingAlbums ? (
            <>
              {[0, 1, 2].map((item) => (
                <AlbumCardSkeleton key={`album-skeleton-${item}`} size={albumCardSize} />
              ))}
            </>
          ) : albums.length > 0 ? (
            albums.slice(0, appMode === 'tidal' ? 6 : 10).map((album, index) => (
              <AlbumCard
                key={`${album.id}-${index}`}
                album={album}
                onPress={handleAlbumPress}
                size={albumCardSize}
              />
            ))
          ) : (
            <EmptyStateCard
              icon="disc-outline"
              title="Aún no hay álbumes"
              description="Tu portada seguirá creciendo cuando se carguen más álbumes desde tu biblioteca."
              actionLabel="Ir a biblioteca"
              onAction={() => navigation?.navigate('Library', { tab: 'albums' })}
              compact
            />
          )}
        </ScrollView>
      </View>

      {/* Most Played Albums (servidor en cloud; histórico local en Tidal) */}
      {
        frequentAlbums.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View>
                <Text style={[styles.sectionEyebrow, { color: currentTheme.colors.textSecondary }]}>Descubrimiento</Text>
                <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>
                  {appMode === 'cloud' ? 'Más reproducidos' : 'Álbumes que más escuchas'}
                </Text>
              </View>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalList}
            >
              {frequentAlbums.slice(0, appMode === 'tidal' ? 6 : 10).map((album, index) => (
                <AlbumCard
                  key={`freq-${album.id}-${index}`}
                  album={album}
                  onPress={handleAlbumPress}
                  size={albumCardSize}
                />
              ))}
            </ScrollView>
          </View>
        )
      }

      <View style={styles.bottomPadding} />

      {isConfigured && <AlarmModal visible={showAlarm} onClose={() => setShowAlarm(false)} />}
    </ScrollView >
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  emptyTitle: {
    fontSize: 24,
    fontWeight: 'bold',
    marginTop: 24,
    marginBottom: 12,
    textAlign: 'center',
  },
  emptyText: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 32,
  },
  configButton: {
    paddingHorizontal: 32,
    paddingVertical: 16,
    borderRadius: 25,
  },
  configButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingHorizontal: 20,
    paddingTop: 60,
    paddingBottom: 8,
  },
  headerCopy: {
    flex: 1,
    paddingRight: 12,
  },
  headerEyebrow: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  greeting: {
    fontSize: 31,
    fontWeight: '800',
  },
  headerSubtitle: {
    fontSize: 14,
    lineHeight: 21,
    marginTop: 8,
  },
  headerButtons: {
    flexDirection: 'row',
    gap: 8,
  },
  headerButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroCard: {
    marginHorizontal: 20,
    marginTop: 10,
    marginBottom: 24,
    borderRadius: 28,
    padding: 20,
  },
  heroTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  heroBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  heroTitle: {
    fontSize: 28,
    fontWeight: '800',
    marginTop: 18,
  },
  heroDescription: {
    marginTop: 10,
    fontSize: 14,
    lineHeight: 21,
  },
  heroStatsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
  },
  heroStatChip: {
    flex: 1,
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 10,
  },
  heroStatValue: {
    fontSize: 18,
    fontWeight: '800',
  },
  heroStatLabel: {
    fontSize: 12,
    marginTop: 2,
  },
  heroActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 18,
  },
  heroPrimaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  heroPrimaryButtonText: {
    fontSize: 14,
    fontWeight: '800',
  },
  heroSecondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  heroSecondaryButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  tidalPhasePill: {
    marginTop: 14,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  tidalPhaseText: {
    fontSize: 12,
    fontWeight: '600',
  },
  continueCard: {
    marginHorizontal: 20,
    marginBottom: 22,
    borderRadius: 24,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  continueCopy: {
    flex: 1,
    marginLeft: 12,
    marginRight: 12,
  },
  continueEyebrow: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.7,
    marginBottom: 4,
  },
  continueTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  continueMeta: {
    fontSize: 12,
    marginTop: 4,
  },
  continueButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  networkHintCard: {
    marginHorizontal: 20,
    marginTop: -8,
    marginBottom: 18,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  networkHintText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
  },
  quickActionsContainer: {
    marginBottom: 24,
  },
  quickActionsScroll: {
    paddingHorizontal: 20,
    gap: 12,
  },
  quickAction: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 22,
    minWidth: 180,
    paddingVertical: 14,
    paddingRight: 16,
    overflow: 'hidden',
  },
  quickActionIcon: {
    padding: 12,
    marginRight: 12,
    marginLeft: 12,
    borderRadius: 16,
  },
  quickActionCopy: {
    flex: 1,
  },
  quickActionText: {
    fontSize: 14,
    fontWeight: '700',
  },
  quickActionMeta: {
    fontSize: 12,
    marginTop: 3,
  },
  section: {
    marginBottom: 32,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  sectionEyebrow: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 24,
    fontWeight: '800',
  },
  seeAll: {
    fontSize: 14,
    fontWeight: '600',
  },
  horizontalList: {
    paddingHorizontal: 20,
  },
  loadingContainer: {
    padding: 20,
  },
  loadingText: {
  },
  emptyListText: {
    padding: 20,
  },
  bottomPadding: {
    height: 100,
  },
  playlistCard: {
    width: 156,
    marginRight: 12,
    borderRadius: 20,
    padding: 8,
  },
  playlistCardName: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 10,
    paddingHorizontal: 4,
  },
  playlistCardMeta: {
    fontSize: 11,
    marginTop: 4,
    paddingHorizontal: 4,
    paddingBottom: 4,
  },
  playlistStatusBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginTop: 8,
    marginLeft: 4,
  },
  playlistStatusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  // Offline styles
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#e74c3c',
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 10,
    gap: 8,
  },
  offlineBannerText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  offlineEmpty: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 32,
  },
  offlineEmptyTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginTop: 16,
    textAlign: 'center',
  },
  offlineEmptySubtitle: {
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
  },
});

export default HomeScreen;
