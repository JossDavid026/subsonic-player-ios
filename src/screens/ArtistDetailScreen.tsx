import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  Dimensions,
  Animated,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePlayerStore, useThemeStore, useModalStore, useLibraryStore, useConfigStore, useFavoritesStore, useDialogStore } from '../store';
import { AlbumArt, AlbumCard, AlbumCardSkeleton, SkeletonBlock } from '../components';
import type { Album, Artist, Song } from '../types';
import { subsonicApi } from '../api/subsonic';
import { useIsTablet } from '../hooks/useIsTablet';
import { useLocalMetadataStore } from '../store/localMetadataStore';

const { width: screenWidth } = Dimensions.get('window');

interface ArtistDetailScreenProps {
  navigation?: any;
  route?: { params?: { artistId: string; artistName: string } };
}

export const ArtistDetailScreen: React.FC<ArtistDetailScreenProps> = ({ navigation, route }) => {
  const artistId = route?.params?.artistId;
  const artistName = route?.params?.artistName;

  const [artist, setArtist] = useState<Artist | null>(null);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showOptionsMenu, setShowOptionsMenu] = useState(false);
  const [isLoadingAllSongs, setIsLoadingAllSongs] = useState(false);

  const { playSong, addToQueue } = usePlayerStore();
  const { artists: globalArtists, albums: globalAlbums, localSongs } = useLibraryStore();
  const setPlaylistModalSongs = useModalStore(state => state.setPlaylistModalSongs);
  const setEditMetadataTarget = useModalStore(state => state.setEditMetadataTarget);
  const { currentTheme } = useThemeStore();
  const artistCoverArtUri = useLocalMetadataStore(state => artistId ? state.getArtistCoverArtUri(artistId) : undefined);
  const { isTablet, getColumns, getSize } = useIsTablet();
  const numColumns = getColumns(2, 3);
  const cardSize = getSize(160, 200);

  const appMode = useConfigStore((s) => s.appMode);
  const hasTidalCloudCredentials = useConfigStore((s) => s.hasTidalCloudCredentials);
  const loadCloudFavorites = useFavoritesStore((s) => s.loadCloudFavorites);
  const toggleFollowArtist = useFavoritesStore((s) => s.toggleFollowArtist);
  const isArtistFollowPending = useFavoritesStore((s) => artistId ? s.isArtistPending(artistId) : false);
  const artistIsFollowed = useFavoritesStore((s) =>
    artist ? s.followedArtists.some((a) => a.id === artist.id) : false
  );
  const showMessage = useDialogStore((s) => s.showMessage);
  const followScale = useRef(new Animated.Value(1)).current;

  const showCloudFollow =
    appMode === 'tidal' && hasTidalCloudCredentials && artistId && !artistId.startsWith('local-');

  useEffect(() => {
    loadArtistDetails();
  }, [artistId, globalArtists, globalAlbums]);

  useEffect(() => {
    if (showCloudFollow && artistId) {
      loadCloudFavorites();
    }
  }, [showCloudFollow, artistId, loadCloudFavorites]);

  const loadArtistDetails = async () => {
    if (!artistId) return;

    setIsLoading(true);
    try {
      if (artistId.startsWith('local-')) {
        const foundArtist = globalArtists.find(a => a.id === artistId);
        const relatedAlbums = globalAlbums.filter(a => a.artistId === artistId);
        setArtist(foundArtist || null);
        setAlbums(relatedAlbums);
        setIsLoading(false);
        return;
      }

      const { artist: artistData, albums: artistAlbums } = await subsonicApi.getArtist(artistId);

      // If artistName was passed (from split multi-artist), also search for 
      // additional albums where this artist participates
      let allAlbums = [...artistAlbums];

      if (artistName) {
        try {
          const searchResults = await subsonicApi.search(artistName);
          if (searchResults.album) {
            const existingIds = new Set(allAlbums.map(a => a.id));
            for (const album of searchResults.album) {
              // Only add if the album artist contains our artist name and isn't already in the list
              if (!existingIds.has(album.id) && album.artist?.toLowerCase().includes(artistName.toLowerCase())) {
                allAlbums.push(album);
                existingIds.add(album.id);
              }
            }
          }
        } catch (searchError) {
          // Search failed, continue with original albums
          console.log('Search for additional albums failed:', searchError);
        }
      }

      setArtist(artistName ? { ...artistData, name: artistName } : artistData);
      setAlbums(allAlbums);
    } catch (error) {
      console.error('Error loading artist:', error);
    } finally {
      setIsLoading(false);
    }
  };

  // Gather all songs from all albums of this artist
  const getAllArtistSongs = async (): Promise<Song[]> => {
    if (artistId?.startsWith('local-')) {
      return localSongs.filter(s => s.artistId === artistId);
    }

    const allSongs: Song[] = [];
    for (const album of albums) {
      try {
        const { songs } = await subsonicApi.getAlbum(album.id);
        allSongs.push(...songs);
      } catch (error) {
        console.error('Error loading album songs:', error);
      }
    }
    return allSongs;
  };

  const handlePlayAll = async () => {
    const allSongs = await getAllArtistSongs();

    if (allSongs.length > 0) {
      playSong(allSongs[0], allSongs);
    }
  };

  const handleShufflePlay = async () => {
    const allSongs = await getAllArtistSongs();

    if (allSongs.length > 0) {
      const shuffled = [...allSongs].sort(() => Math.random() - 0.5);
      playSong(shuffled[0], shuffled);
    }
  };

  const handleAlbumPress = (album: Album) => {
    navigation?.navigate('AlbumDetail', { albumId: album.id, albumName: album.name });
  };

  const handleAddArtistToQueue = async () => {
    setShowOptionsMenu(false);
    setIsLoadingAllSongs(true);
    const allSongs = await getAllArtistSongs();
    allSongs.forEach(song => addToQueue(song));
    setIsLoadingAllSongs(false);
  };

  const handleAddArtistToPlaylist = async () => {
    setShowOptionsMenu(false);
    setIsLoadingAllSongs(true);
    const allSongs = await getAllArtistSongs();
    setIsLoadingAllSongs(false);
    if (allSongs.length > 0) {
      setPlaylistModalSongs(allSongs);
    } else {
      showMessage('Sin canciones', 'No se encontraron canciones de este artista.');
    }
  };

  const handleEditArtistMetadata = () => {
    setShowOptionsMenu(false);
    if (artist) {
      setEditMetadataTarget({ type: 'artist', item: artist });
    }
  };

  const handleToggleCloudFollow = async () => {
    if (!artist) return;
    const ok = await toggleFollowArtist(artist);
    if (!ok) {
      showMessage('Error', 'No se pudo actualizar artistas seguidos. Comprueba la conexión y el API en ajustes Tidal.');
    }
  };

  useEffect(() => {
    Animated.sequence([
      Animated.spring(followScale, { toValue: 1.12, useNativeDriver: true, speed: 20, bounciness: 10 }),
      Animated.spring(followScale, { toValue: 1, useNativeDriver: true, speed: 20, bounciness: 8 }),
    ]).start();
  }, [artistIsFollowed, followScale]);

  if (isLoading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: currentTheme.colors.background }]}>
        <SkeletonBlock width={screenWidth - 80} height={screenWidth - 80} borderRadius={(screenWidth - 80) / 2} />
        <SkeletonBlock width={220} height={20} style={{ marginTop: 24 }} />
        <View style={{ flexDirection: 'row', marginTop: 28 }}>
          <AlbumCardSkeleton size={cardSize} />
          <AlbumCardSkeleton size={cardSize} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      <FlatList
        key={`artist-albums-${numColumns}`}
        data={albums}
        keyExtractor={(item, index) => `${item.id}-${index}`}
        numColumns={numColumns}
        contentContainerStyle={styles.listContent}
        columnWrapperStyle={styles.columnWrapper}
        ListHeaderComponent={
          <View style={styles.header}>
            {/* Back Button */}
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => navigation?.goBack()}
            >
              <Ionicons name="arrow-back" size={28} color={currentTheme.colors.text} />
            </TouchableOpacity>

            {showCloudFollow && artist && (
              <TouchableOpacity
                style={styles.followHeaderButton}
                onPress={handleToggleCloudFollow}
                disabled={isArtistFollowPending}
                accessibilityLabel={artistIsFollowed ? 'Dejar de seguir' : 'Seguir artista'}
              >
                <Animated.View style={{ transform: [{ scale: followScale }], opacity: isArtistFollowPending ? 0.65 : 1 }}>
                  {isArtistFollowPending ? (
                    <ActivityIndicator size="small" color={currentTheme.colors.primary} />
                  ) : (
                    <Ionicons
                      name={artistIsFollowed ? 'checkmark-circle' : 'person-add-outline'}
                      size={26}
                      color={artistIsFollowed ? currentTheme.colors.primary : currentTheme.colors.text}
                    />
                  )}
                </Animated.View>
              </TouchableOpacity>
            )}

            {/* Options Button */}
            <TouchableOpacity
              style={styles.optionsButton}
              onPress={() => setShowOptionsMenu(!showOptionsMenu)}
            >
              <Ionicons name="ellipsis-vertical" size={28} color={currentTheme.colors.text} />
            </TouchableOpacity>

            {showOptionsMenu && (
              <View style={[styles.optionsMenu, { backgroundColor: currentTheme.colors.surface }]}>
                <TouchableOpacity style={styles.menuItem} onPress={handleAddArtistToQueue}>
                  <Ionicons name="list" size={20} color={currentTheme.colors.text} />
                  <Text style={[styles.menuItemText, { color: currentTheme.colors.text }]}>Añadir a la cola</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.menuItem} onPress={handleAddArtistToPlaylist}>
                  <Ionicons name="add-circle-outline" size={20} color={currentTheme.colors.text} />
                  <Text style={[styles.menuItemText, { color: currentTheme.colors.text }]}>Añadir a playlist</Text>
                </TouchableOpacity>
                {artistId?.startsWith('local-') && (
                  <TouchableOpacity style={styles.menuItem} onPress={handleEditArtistMetadata}>
                    <Ionicons name="pencil-outline" size={20} color={currentTheme.colors.text} />
                    <Text style={[styles.menuItemText, { color: currentTheme.colors.text }]}>Editar metadatos</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {isLoadingAllSongs && (
              <View style={styles.loadingOverlay}>
                <ActivityIndicator size="small" color={currentTheme.colors.primary} />
              </View>
            )}

            {/* Artist Art */}
            <View style={styles.artContainer}>
              <AlbumArt
                coverArtId={artist?.coverArt}
                localUri={artistCoverArtUri}
                size={200}
                borderRadius={100}
                iconSize={80}
                placeholderIcon="person"
              />
            </View>

            {/* Artist Info */}
            <View style={styles.infoContainer}>
              <Text style={[styles.artistName, { color: currentTheme.colors.text }]} numberOfLines={2}>
                {artist?.name || artistName}
              </Text>
              <Text style={[styles.metaInfo, { color: currentTheme.colors.textSecondary }]}>
                {albums.length} álbumes • {artist?.albumCount || albums.length} en total
              </Text>
            </View>

            {/* Action Buttons */}
            <View style={styles.actionButtons}>
              <TouchableOpacity
                style={[styles.playButton, { backgroundColor: currentTheme.colors.primary }]}
                onPress={handlePlayAll}
              >
                <Ionicons name="play" size={24} color={currentTheme.colors.black} />
                <Text style={[styles.playButtonText, { color: currentTheme.colors.black }]}>Reproducir</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.shuffleButton, { backgroundColor: currentTheme.colors.surface }]}
                onPress={handleShufflePlay}
              >
                <Ionicons name="shuffle" size={24} color={currentTheme.colors.text} />
                <Text style={[styles.shuffleButtonText, { color: currentTheme.colors.text }]}>Aleatorio</Text>
              </TouchableOpacity>
            </View>

            {/* Section Title */}
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Álbumes</Text>
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <View style={[styles.albumItem, { width: `${Math.floor(100 / numColumns) - 2}%` }]}>
            <AlbumCard album={item} onPress={handleAlbumPress} size={cardSize} />
          </View>
        )}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>No hay álbumes disponibles</Text>
          </View>
        }
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    fontSize: 16,
  },
  listContent: {
    paddingBottom: 100,
  },
  columnWrapper: {
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  header: {
    paddingTop: 60,
    paddingBottom: 16,
  },
  backButton: {
    position: 'absolute',
    top: 60,
    left: 16,
    zIndex: 10,
    padding: 8,
  },
  optionsButton: {
    position: 'absolute',
    top: 60,
    right: 16,
    zIndex: 10,
    padding: 8,
  },
  followHeaderButton: {
    position: 'absolute',
    top: 60,
    right: 56,
    zIndex: 10,
    padding: 8,
  },
  optionsMenu: {
    position: 'absolute',
    top: 100,
    right: 16,
    zIndex: 20,
    borderRadius: 8,
    padding: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3.84,
    elevation: 5,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 12,
  },
  menuItemText: {
    fontSize: 16,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 60,
    right: 56,
    zIndex: 10,
    padding: 8,
  },
  artContainer: {
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 24,
  },
  infoContainer: {
    paddingHorizontal: 24,
    marginBottom: 24,
    alignItems: 'center',
  },
  artistName: {
    fontSize: 28,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
  },
  metaInfo: {
    fontSize: 14,
  },
  actionButtons: {
    flexDirection: 'row',
    paddingHorizontal: 24,
    marginBottom: 32,
    gap: 12,
  },
  playButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 25,
    gap: 8,
  },
  playButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  shuffleButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 25,
    gap: 8,
  },
  shuffleButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  sectionHeader: {
    paddingHorizontal: 16,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: 'bold',
  },
  albumItem: {
    width: '48%',
    marginBottom: 16,
  },
  emptyContainer: {
    padding: 32,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 16,
  },
});

export default ArtistDetailScreen;
