import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useLibraryStore, useThemeStore, useConfigStore, useDownloadStore, useNetworkStore, useLocalPlaylistStore, useFavoritesStore, useAuthStore, useDialogStore } from '../store';
import { AlbumArt, AlbumCard, AlbumCardSkeleton, ArtistCard, ArtistCardSkeleton, EmptyStateCard, SongItem, SongItemSkeleton } from '../components';
import type { Album, Artist, Song } from '../types';
import { useIsTablet } from '../hooks/useIsTablet';
import { CacheManager } from '../services/CacheManager';

type LibraryTab = 'albums' | 'artists' | 'songs' | 'playlists' | 'downloads' | 'favorites';

interface LibraryScreenProps {
  navigation?: any;
  route?: { params?: { tab?: LibraryTab } };
}

const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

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
    return { localUri: CacheManager.getPlaylistCoverUri(playlistId, remoteUri || null) || undefined };
  }
  return { coverArtId: remoteUri || playlistId };
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({ navigation, route }) => {
  const { isOffline } = useNetworkStore();
  const { isConfigured, appMode, localLibraryPath } = useConfigStore();
  const { isReady: isAuthReady, token: authToken } = useAuthStore();
  const isLocalMode = isOffline || appMode === 'local';
  const isPlaylistLocalMode = appMode === 'local';
  const [activeTab, setActiveTab] = useState<LibraryTab>(route?.params?.tab || (appMode === 'local' ? 'artists' : (isOffline ? 'downloads' : 'albums')));
  const {
    albums,
    artists,
    playlists,
    localSongs,
    isLoadingAlbums,
    isLoadingArtists,
    isLoadingPlaylists,
    fetchAlbums,
    fetchArtists,
    fetchPlaylists,
    fetchAlbumSongs,
    customPlaylistImages,
    scanLocalLibrary,
  } = useLibraryStore();
  const { playSong } = usePlayerStore();
  const { playlists: localPlaylists, loadPlaylists: loadLocalPlaylists, toPlaylist: localToPlaylist } = useLocalPlaylistStore();
  const { favoriteAlbums, followedArtists, isLoading: favoritesLoading, loadCloudFavorites } = useFavoritesStore();

  const {
    downloadedSongs,
    downloadedPlaylists,
    removeDownload,
    removeAllDownloads,
    getTotalSize,
    getDownloadedCountForPlaylist,
    isPlaylistFullyDownloaded,
    isPlaylistPartiallyDownloaded,
  } = useDownloadStore();
  const showConfirm = useDialogStore((state) => state.showConfirm);
  const [refreshing, setRefreshing] = useState(false);
  const [songs, setSongs] = useState<Song[]>([]);
  const [isLoadingSongs, setIsLoadingSongs] = useState(false);
  const { currentTheme } = useThemeStore();
  const { isTablet, screenWidth, getColumns, getSize } = useIsTablet();

  // Auto-switch tab based on connectivity/mode
  useEffect(() => {
    if (isOffline && appMode !== 'local' && activeTab !== 'downloads') {
      setActiveTab('downloads');
    }
  }, [isLocalMode, appMode]);

  useEffect(() => {
    if (activeTab === 'favorites' && appMode !== 'tidal') {
      setActiveTab(isOffline ? 'downloads' : 'albums');
    }
  }, [appMode, activeTab, isOffline]);

  // Read local directory when in local mode
  useEffect(() => {
    if (appMode === 'local' || (appMode === 'tidal' && isOffline)) {
      loadLocalPlaylists();
      if (appMode === 'local' && localLibraryPath) {
        scanLocalLibrary();
      }
    }
  }, [appMode, localLibraryPath, isOffline]);

  const numColumns = getColumns(2, 4);
  const cardSize = getSize(160, 180);

  useEffect(() => {
    const tidalReady = appMode !== 'tidal' || (isAuthReady && !!authToken);
    if (isConfigured && tidalReady && !isLocalMode && (appMode === 'cloud' || appMode === 'tidal')) {
      loadData();
    }
  }, [isConfigured, activeTab, isLocalMode, appMode, isAuthReady, authToken]);

  const loadData = async () => {
    if (appMode === 'local') {
      // In local mode, only playlists need explicit loading (others come from scanLocalLibrary)
      if (activeTab === 'playlists') {
        await loadLocalPlaylists();
      }
      return;
    }
    switch (activeTab) {
      case 'albums':
        await fetchAlbums();
        break;
      case 'artists':
        await fetchArtists();
        break;
      case 'playlists':
        await fetchPlaylists();
        break;
      case 'songs':
        await loadAllSongs();
        break;
      case 'downloads':
        // Downloads are already in the store, no fetch needed
        break;
      case 'favorites':
        await loadCloudFavorites();
        break;
    }
  };

  const loadAllSongs = async () => {
    setIsLoadingSongs(true);
    try {
      const cap = appMode === 'tidal' ? 6 : 10;
      const albumIds = albums.slice(0, cap).map((a) => a.id);
      const concurrency = 3;
      const chunks: string[][] = [];
      for (let i = 0; i < albumIds.length; i += concurrency) {
        chunks.push(albumIds.slice(i, i + concurrency));
      }

      const allSongs: Song[] = [];
      for (const chunk of chunks) {
        const batch = await Promise.all(chunk.map((albumId) => fetchAlbumSongs(albumId)));
        for (const albumSongs of batch) {
          allSongs.push(...albumSongs);
        }
      }

      setSongs(allSongs);
    } catch (error) {
      console.error('Error loading songs:', error);
    } finally {
      setIsLoadingSongs(false);
    }
  };

  const onRefresh = useCallback(async () => {
    if (isLocalMode) return;
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  }, [activeTab, isLocalMode]);

  const handleAlbumPress = (album: Album) => {
    navigation?.navigate('AlbumDetail', { albumId: album.id, albumName: album.name });
  };

  const handleArtistPress = (artist: Artist) => {
    navigation?.navigate('ArtistDetail', { artistId: artist.id, artistName: artist.name });
  };

  const handleSongPress = (song: Song) => {
    playSong(song, appMode === 'local' ? localSongs : songs);
  };

  const handleDownloadedSongPress = (song: Song) => {
    const downloadedList = Object.values(downloadedSongs).map((d) => d.song);
    playSong(song, downloadedList);
  };

  const handleRemoveDownload = (songId: string) => {
    const downloaded = downloadedSongs[songId];
    if (!downloaded) return;

    showConfirm({
      title: 'Eliminar descarga',
      message: `¿Eliminar "${downloaded.song.title}" de las descargas?`,
      actions: [
        { label: 'Cancelar', variant: 'cancel' },
        { label: 'Eliminar', variant: 'danger', onPress: () => removeDownload(songId) },
      ],
    });
  };

  const handleRemoveAllDownloads = () => {
    showConfirm({
      title: 'Eliminar todas las descargas',
      message: '¿Estas seguro de que deseas eliminar todas las canciones descargadas?',
      actions: [
        { label: 'Cancelar', variant: 'cancel' },
        { label: 'Eliminar todo', variant: 'danger', onPress: () => removeAllDownloads() },
      ],
    });
  };

  const renderTabButton = (tab: LibraryTab, label: string, icon: any) => (
    <TouchableOpacity
      style={[styles.tabButton, activeTab === tab && { backgroundColor: currentTheme.colors.primary }]}
      onPress={() => setActiveTab(tab)}
    >
      <Ionicons
        name={icon}
        size={18}
        color={activeTab === tab ? currentTheme.colors.black : currentTheme.colors.text}
      />
      <Text
        style={[
          styles.tabButtonText,
          { color: activeTab === tab ? currentTheme.colors.black : currentTheme.colors.text }
        ]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );

  const renderAlbums = () => (
    <FlatList<any>
      key={`albums-${numColumns}`}
      data={isLoadingAlbums ? [0, 1, 2, 3] : albums}
      keyExtractor={(item: any, index: number) => `${typeof item === 'number' ? `skeleton-${item}` : item.id}-${index}`}
      numColumns={numColumns}
      contentContainerStyle={styles.gridContent}
      columnWrapperStyle={styles.columnWrapper}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#B22222" />
      }
      renderItem={({ item }) => (
        <View style={[styles.gridItem, { width: `${Math.floor(100 / numColumns) - 2}%` }]}>
          {typeof item === 'number'
            ? <AlbumCardSkeleton size={cardSize} />
            : <AlbumCard album={item} onPress={handleAlbumPress} size={cardSize} />}
        </View>
      )}
      ListEmptyComponent={
        <EmptyStateCard
          icon="disc-outline"
          title="No hay álbumes por ahora"
          description="Cuando tu biblioteca cargue o sincronice más contenido, aparecerá aquí."
          actionLabel={isLocalMode ? undefined : 'Actualizar'}
          onAction={isLocalMode ? undefined : onRefresh}
          compact
        />
      }
    />
  );

  const renderArtists = () => (
    <FlatList<any>
      key={`artists-${numColumns}`}
      data={isLoadingArtists ? [0, 1, 2, 3] : artists}
      keyExtractor={(item: any, index: number) => `${typeof item === 'number' ? `skeleton-${item}` : item.id}-${index}`}
      numColumns={numColumns}
      contentContainerStyle={styles.gridContent}
      columnWrapperStyle={styles.columnWrapper}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#B22222" />
      }
      renderItem={({ item }) => (
        <View style={[styles.gridItem, { width: `${Math.floor(100 / numColumns) - 2}%` }]}>
          {typeof item === 'number'
            ? <ArtistCardSkeleton size={cardSize} />
            : <ArtistCard artist={item} onPress={handleArtistPress} size={cardSize} />}
        </View>
      )}
      ListEmptyComponent={
        <EmptyStateCard
          icon="people-outline"
          title="No hay artistas disponibles"
          description="Explora tu servidor o sincroniza más música para llenar esta vista."
          actionLabel={isLocalMode ? undefined : 'Actualizar'}
          onAction={isLocalMode ? undefined : onRefresh}
          compact
        />
      }
    />
  );

  const renderSongs = () => (
    <FlatList<any>
      data={isLoadingSongs ? [0, 1, 2, 3, 4] : (appMode === 'local' ? localSongs : songs)}
      keyExtractor={(item: any, index: number) => `${typeof item === 'number' ? `song-skeleton-${item}` : item.id}-${index}`}
      contentContainerStyle={styles.listContent}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={currentTheme.colors.primary} />
      }
      renderItem={({ item, index }) => (
        typeof item === 'number' ? (
          <SongItemSkeleton />
        ) : (
          <SongItem
            song={item}
            onPress={handleSongPress}
            showArt={true}
            index={index}
          />
        )
      )}
      initialNumToRender={15}
      maxToRenderPerBatch={10}
      windowSize={5}
      getItemLayout={(data, index) => ({
        length: 66,
        offset: 66 * index,
        index,
      })}
      ListEmptyComponent={
        <EmptyStateCard
          icon="musical-notes-outline"
          title="Todavía no hay canciones"
          description={appMode === 'local' ? 'Selecciona una carpeta con música en Configuración para poblar esta sección.' : 'Carga más álbumes o vuelve a sincronizar tu biblioteca para ver canciones aquí.'}
          actionLabel={appMode === 'local' ? 'Ir a configuración' : 'Actualizar'}
          onAction={appMode === 'local' ? () => navigation?.navigate('ServerConfig') : onRefresh}
          compact
        />
      }
    />
  );

  const renderFavorites = () => {
    if (isOffline && appMode === 'tidal') {
      return renderOfflineMessage();
    }
    return (
      <ScrollView
        contentContainerStyle={[styles.gridContent, { paddingBottom: 100 }]}
        refreshControl={
          <RefreshControl refreshing={refreshing || favoritesLoading} onRefresh={onRefresh} tintColor={currentTheme.colors.primary} />
        }
      >
        <Text style={[styles.favoritesSectionTitle, { color: currentTheme.colors.text }]}>Álbumes favoritos</Text>
        {favoriteAlbums.length === 0 ? (
          <EmptyStateCard
            icon="heart-outline"
            title="Aún no guardas álbumes"
            description="Pulsa el corazón en cualquier álbum para construir esta sección."
            compact
          />
        ) : (
          <View style={[styles.favoritesGridRow, { marginBottom: 24 }]}>
            {favoriteAlbums.map((item) => (
              <View key={item.id} style={[styles.gridItem, { width: `${Math.floor(100 / numColumns) - 2}%` }]}>
                <AlbumCard album={item} onPress={handleAlbumPress} size={cardSize} />
              </View>
            ))}
          </View>
        )}

        <Text style={[styles.favoritesSectionTitle, { color: currentTheme.colors.text }]}>Artistas seguidos</Text>
        {followedArtists.length === 0 ? (
          <EmptyStateCard
            icon="person-add-outline"
            title="Todavía no sigues artistas"
            description="Sigue artistas desde su ficha para personalizar mejor tu Home y tus recomendaciones."
            compact
          />
        ) : (
          <View style={styles.favoritesGridRow}>
            {followedArtists.map((item) => (
              <View key={item.id} style={[styles.gridItem, { width: `${Math.floor(100 / numColumns) - 2}%` }]}>
                <ArtistCard artist={item} onPress={handleArtistPress} size={cardSize} />
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    );
  };

  const renderPlaylists = () => (
    (() => {
      const playlistData = isPlaylistLocalMode
        ? localPlaylists.map(lp => localToPlaylist(lp))
        : (isOffline ? Object.values(downloadedPlaylists).map((d) => d.playlist) : playlists);
      const emptyMessage = isPlaylistLocalMode
        ? 'No hay playlists locales. Añade canciones a una playlist.'
        : (isOffline
          ? 'No hay playlists descargadas para modo offline.'
          : 'No hay playlists disponibles');
      return (
    <FlatList
      data={playlistData}
      keyExtractor={(item, index) => `${item.id}-${index}`}
      contentContainerStyle={styles.listContent}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={currentTheme.colors.primary} />
      }
      renderItem={({ item }) => {
        const cover = resolvePlaylistCoverUri(item.id, customPlaylistImages[item.id], item.coverArt);
        return (
        <TouchableOpacity
          style={[styles.playlistItem, { borderBottomColor: currentTheme.colors.surface, backgroundColor: 'transparent' }]}
          onPress={() => navigation?.navigate('PlaylistDetail', { playlistId: item.id, playlistName: item.name })}
        >
          <AlbumArt
            localUri={cover.localUri}
            coverArtId={cover.coverArtId}
            size={60}
            borderRadius={10}
            iconSize={26}
          />
          <View style={styles.playlistInfo}>
            <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>{item.name}</Text>
            {(() => {
              const playlistSongs = downloadedPlaylists[item.id]?.songs;
              const downloadedCount = getDownloadedCountForPlaylist(item.id, playlistSongs);
              const fullyDownloaded = isPlaylistFullyDownloaded(item.id, playlistSongs);
              const partiallyDownloaded = isPlaylistPartiallyDownloaded(item.id, playlistSongs);
              if (!fullyDownloaded && !partiallyDownloaded && !downloadedPlaylists[item.id]) return null;
              const totalSongs =
                playlistSongs?.length ||
                (typeof item.songCount === 'number' && item.songCount >= 0 ? item.songCount : 0);

              return (
                <View style={[styles.playlistStatusBadge, { backgroundColor: currentTheme.colors.surface }]}>
                  <Ionicons
                    name={fullyDownloaded ? 'download-outline' : partiallyDownloaded ? 'cloud-download-outline' : 'sync-outline'}
                    size={12}
                    color={currentTheme.colors.primary}
                  />
                  <Text style={[styles.playlistStatusText, { color: currentTheme.colors.textSecondary }]}>
                    {fullyDownloaded ? 'Offline' : partiallyDownloaded ? `${downloadedCount}/${totalSongs} descargadas` : 'Sincronizada'}
                  </Text>
                </View>
              );
            })()}
            <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>
              {item.songCount >= 0 ? `${item.songCount} canciones` : 'Canciones: —'} • {item.duration >= 0 ? `${Math.floor((item.duration || 0) / 60)} min` : 'Duración: —'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={24} color={currentTheme.colors.textSecondary} />
        </TouchableOpacity>
        );
      }}
      ListEmptyComponent={
        <EmptyStateCard
          icon={isPlaylistLocalMode ? 'list-outline' : isOffline ? 'cloud-offline-outline' : 'albums-outline'}
          title={isPlaylistLocalMode ? 'No hay playlists locales' : isOffline ? 'No hay playlists offline' : 'No hay playlists todavía'}
          description={emptyMessage}
          actionLabel={isPlaylistLocalMode ? undefined : isOffline ? 'Ir al centro' : 'Actualizar'}
          onAction={isPlaylistLocalMode ? undefined : isOffline ? (() => navigation?.navigate('Downloads')) : onRefresh}
          compact
        />
      }
    />
      );
    })()
  );

  const renderDownloads = () => {
    const downloadedList = Object.values(downloadedSongs);
    const totalSize = getTotalSize();

    return (
      <FlatList
        data={downloadedList}
        keyExtractor={(item, index) => `${item.song.id}-${index}`}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          downloadedList.length > 0 ? (
            <View style={dlStyles.downloadsHeader}>
              <View style={dlStyles.downloadsInfo}>
                <Ionicons name="folder-open" size={20} color={currentTheme.colors.textSecondary} />
                <Text style={[dlStyles.downloadsSizeText, { color: currentTheme.colors.textSecondary }]}>
                  {downloadedList.length} canciones • {formatFileSize(totalSize)}
                </Text>
              </View>
              <TouchableOpacity
                style={[dlStyles.removeAllButton, { borderColor: '#ff6b6b' }]}
                onPress={handleRemoveAllDownloads}
              >
                <Ionicons name="trash-outline" size={16} color="#ff6b6b" />
                <Text style={dlStyles.removeAllText}>Eliminar todo</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[dlStyles.removeAllButton, { borderColor: currentTheme.colors.primary }]}
                onPress={() => navigation?.navigate('Downloads')}
              >
                <Ionicons name="speedometer-outline" size={16} color={currentTheme.colors.primary} />
                <Text style={[dlStyles.removeAllText, { color: currentTheme.colors.primary }]}>Centro</Text>
              </TouchableOpacity>
            </View>
          ) : null
        }
        renderItem={({ item, index }) => (
          <View style={dlStyles.downloadItem}>
            <TouchableOpacity
              style={dlStyles.downloadItemContent}
              onPress={() => handleDownloadedSongPress(item.song)}
              activeOpacity={0.7}
            >
              <View style={dlStyles.downloadItemInfo}>
                <Text style={[dlStyles.downloadItemTitle, { color: currentTheme.colors.text }]} numberOfLines={1}>
                  {item.song.title}
                </Text>
                <Text style={[dlStyles.downloadItemArtist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                  {item.song.artist} • {item.song.album}
                </Text>
                <Text style={[dlStyles.downloadItemSize, { color: currentTheme.colors.textSecondary }]}>
                  {formatFileSize(item.fileSize)}
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={dlStyles.downloadItemDelete}
              onPress={() => handleRemoveDownload(item.song.id)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Ionicons name="close-circle" size={22} color={currentTheme.colors.textSecondary} />
            </TouchableOpacity>
          </View>
        )}
        initialNumToRender={15}
        maxToRenderPerBatch={10}
        windowSize={5}
        getItemLayout={(data, index) => ({
          length: 64, // Appx download item height
          offset: 64 * index,
          index,
        })}
        ListEmptyComponent={
          <EmptyStateCard
            icon="download-outline"
            title="No hay descargas"
            description="Descarga canciones o playlists para escucharlas sin conexión y verlas aquí."
            actionLabel="Abrir centro"
            onAction={() => navigation?.navigate('Downloads')}
          />
        }
      />
    );
  };

  if (!isConfigured) {
    if (appMode === null) {
      return (
        <View style={[styles.notConfiguredContainer, { backgroundColor: currentTheme.colors.background }]}>
          <EmptyStateCard
            icon="musical-notes-outline"
            title="Bienvenido"
            description="Elige cómo quieres usar la app: modo local para tus descargas o nube para tu servidor."
            actionLabel="Configurar nube"
            onAction={() => useConfigStore.getState().setAppMode('cloud')}
          />
          <TouchableOpacity
            style={[styles.secondaryConfigButton, { borderColor: currentTheme.colors.primary }]}
            onPress={() => useConfigStore.getState().setAppMode('local')}
          >
            <Text style={[styles.secondaryConfigButtonText, { color: currentTheme.colors.primary }]}>Usar modo local</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View style={[styles.notConfiguredContainer, { backgroundColor: currentTheme.colors.background }]}>
        <EmptyStateCard
          icon="library-outline"
          title="Tu biblioteca necesita conexión"
          description="Configura tu servidor o cambia de modo para empezar a ver álbumes, artistas y playlists."
          actionLabel="Abrir configuración"
          onAction={() => navigation?.navigate('ServerConfig')}
        />
      </View>
    );
  }

  const renderOfflineMessage = () => (
    <View style={offlineStyles.offlineContainer}>
      <EmptyStateCard
        icon={appMode === 'local' ? 'folder-outline' : 'cloud-offline-outline'}
        title={appMode === 'local' ? 'Modo local activo' : 'Sin conexión a internet'}
        description="Ve a Descargas para reproducir música disponible sin conexión o cambia de modo en Configuración."
        actionLabel="Ir a descargas"
        onAction={() => setActiveTab('downloads')}
      />
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={[styles.title, { color: currentTheme.colors.text }]}>Tu Biblioteca</Text>
      </View>

      {/* Offline Banner */}
      {isOffline && (
        <View style={offlineStyles.offlineBanner}>
          <Ionicons name="cloud-offline-outline" size={16} color="#fff" />
          <Text style={offlineStyles.offlineBannerText}>Sin conexión a internet</Text>
        </View>
      )}

      {/* Local Mode Banner */}
      {!isOffline && appMode === 'local' && (
        <View style={[offlineStyles.offlineBanner, { backgroundColor: currentTheme.colors.primary }]}>
          <Ionicons name="folder-outline" size={16} color={currentTheme.colors.text} />
          <Text style={[offlineStyles.offlineBannerText, { color: currentTheme.colors.text }]}>Modo Local Activo</Text>
        </View>
      )}

      {/* Tabs */}
      <View style={styles.tabsContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabsContent}
        >
          {renderTabButton('albums', 'Álbumes', 'disc')}
          {renderTabButton('artists', 'Artistas', 'people')}
          {renderTabButton('songs', 'Canciones', 'musical-notes')}
          {renderTabButton('playlists', 'Playlists', 'list')}
          {appMode === 'tidal' && !isOffline ? renderTabButton('favorites', 'Favoritos', 'heart') : null}
          {renderTabButton('downloads', 'Descargas', 'download')}
        </ScrollView>
      </View>

      {/* Content */}
      <View style={styles.content}>
        {activeTab === 'albums' && renderAlbums()}
        {activeTab === 'artists' && renderArtists()}
        {activeTab === 'songs' && ((isOffline && appMode !== 'local') ? renderOfflineMessage() : renderSongs())}
        {activeTab === 'playlists' && ((isOffline && appMode === 'cloud') ? renderOfflineMessage() : renderPlaylists())}
        {activeTab === 'favorites' && renderFavorites()}
        {activeTab === 'downloads' && renderDownloads()}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  notConfiguredContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  notConfiguredText: {
    fontSize: 16,
    textAlign: 'center',
    marginTop: 16,
    marginBottom: 8,
  },
  secondaryConfigButton: {
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderRadius: 24,
    marginTop: 16,
  },
  secondaryConfigButtonText: {
    fontSize: 16,
    fontWeight: 'bold',
    textAlign: 'center',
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
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: 'bold',
  },
  tabsContainer: {
    marginBottom: 16,
  },
  tabsContent: {
    paddingHorizontal: 16,
    gap: 8,
  },
  tabButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    gap: 6,
  },
  tabButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  activeTabButton: {
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  content: {
    flex: 1,
  },
  gridContent: {
    padding: 16,
    paddingBottom: 100,
  },
  favoritesSectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 12,
  },
  favoritesEmptyLine: {
    fontSize: 14,
    marginBottom: 16,
  },
  favoritesGridRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  columnWrapper: {
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  gridItem: {
    width: '48%',
  },
  listContent: {
    paddingBottom: 100,
  },
  emptyContainer: {
    padding: 32,
    alignItems: 'center',
  },
  emptyText: {
    color: '#b3b3b3',
    fontSize: 16,
  },
  playlistItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
  },
  playlistIcon: {
    width: 60,
    height: 60,
    borderRadius: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  playlistInfo: {
    flex: 1,
    marginLeft: 16,
  },
  playlistName: {
    fontSize: 16,
    fontWeight: '600',
  },
  playlistMeta: {
    fontSize: 14,
    marginTop: 4,
  },
  playlistStatusBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginTop: 6,
  },
  playlistStatusText: {
    fontSize: 11,
    fontWeight: '600',
  },
});

const dlStyles = StyleSheet.create({
  downloadsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#282828',
  },
  downloadsInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  downloadsSizeText: {
    fontSize: 14,
  },
  removeAllButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    gap: 4,
  },
  removeAllText: {
    color: '#ff6b6b',
    fontSize: 12,
    fontWeight: '600',
  },
  downloadItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  downloadItemContent: {
    flex: 1,
  },
  downloadItemInfo: {
    flex: 1,
  },
  downloadItemTitle: {
    fontSize: 16,
    fontWeight: '500',
  },
  downloadItemArtist: {
    fontSize: 14,
    marginTop: 2,
  },
  downloadItemSize: {
    fontSize: 12,
    marginTop: 2,
  },
  downloadItemDelete: {
    padding: 8,
    marginLeft: 8,
  },
  emptyDownloadsContainer: {
    padding: 48,
    alignItems: 'center',
  },
  emptyDownloadsTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginTop: 16,
  },
  emptyDownloadsSubtitle: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
  },
});

const offlineStyles = StyleSheet.create({
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#e74c3c',
    paddingVertical: 8,
    paddingHorizontal: 16,
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 10,
    gap: 8,
  },
  offlineBannerText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
  offlineContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  offlineTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginTop: 16,
    textAlign: 'center',
  },
  offlineSubtitle: {
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
  },
  goToDownloadsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 25,
    marginTop: 20,
    gap: 8,
  },
  goToDownloadsBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});

export default LibraryScreen;
