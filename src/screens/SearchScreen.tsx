import { FastScrollView } from '../components/fastScroll/FastLists';
import { usePersonalLibraryStore } from '../store/personalLibraryStore';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  Keyboard,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { usePlayerStore, useLibraryStore, useConfigStore, useThemeStore, useNetworkStore } from '../store';
import { AlbumArt, AlbumCard, ArtistCard, EmptyStateCard, SongItem, SongItemSkeleton } from '../components';
import type { Album, Artist, Song, GlobalSearchSnapshot, Playlist } from '../types';
import { ScreenHeader } from '../components/ScreenHeader';
import { getThemeChrome } from '../theme/chrome';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const SEARCH_HISTORY_KEY = 'search_history_v1';
const MAX_SEARCH_HISTORY = 12;

type SearchSection =
  | { type: 'history'; title: string; items: string[] }
  | { type: 'songs'; title: string; sourceLabel: string; items: Song[] }
  | { type: 'albums'; title: string; sourceLabel: string; items: Album[] }
  | { type: 'artists'; title: string; sourceLabel: string; items: Artist[] }
  | { type: 'playlists'; title: string; sourceLabel: string; items: Array<{ playlist: Playlist; source: 'local' | 'navidrome' }> };

interface SearchScreenProps {
  navigation?: any;
}

export const SearchScreen: React.FC<SearchScreenProps> = ({ navigation }) => {
  const [query, setQuery] = useState('');
  const [searchSnapshot, setSearchSnapshot] = useState<GlobalSearchSnapshot | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const activeSearchIdRef = useRef(0);
  const connectionKey = usePersonalLibraryStore(state => state.connectionKey);
  useEffect(() => {
    activeSearchIdRef.current += 1;
    setQuery('');
    setSearchSnapshot(null);
    setIsSearching(false);
    setHasSearched(false);
  }, [connectionKey]);

  const { searchGlobal } = useLibraryStore();
  const { playSong } = usePlayerStore();
  const playbackHistory = usePlayerStore(state => state.playbackHistory);
  const { isConfigured, appMode } = useConfigStore();
  const { currentTheme } = useThemeStore();
  const chrome = getThemeChrome(currentTheme);
  const insets = useSafeAreaInsets();
  const [searchFocused, setSearchFocused] = useState(false);
  const { isOffline, isPoorConnection } = useNetworkStore();
  
  // If we are offline but in cloud mode, then we truly cannot search Subsonic
  const isCloudOffline = isOffline && appMode === 'cloud';

  useEffect(() => {
    AsyncStorage.getItem(SEARCH_HISTORY_KEY)
      .then((raw) => setSearchHistory(raw ? JSON.parse(raw) : []))
      .catch(() => setSearchHistory([]));
  }, []);

  const persistSearchHistory = useCallback(async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const next = [trimmed, ...searchHistory.filter((item) => item.toLowerCase() !== trimmed.toLowerCase())].slice(0, MAX_SEARCH_HISTORY);
    setSearchHistory(next);
    await AsyncStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  }, [searchHistory]);

  const recentSongs = useMemo(
    () => playbackHistory.map((entry) => entry.song).filter((song, index, arr) => arr.findIndex((s) => s.id === song.id) === index).slice(0, 8),
    [playbackHistory]
  );

  const runSearch = useCallback(async (rawValue: string, shouldPersist: boolean = false) => {
    const trimmed = rawValue.trim();
    const searchId = activeSearchIdRef.current + 1;
    activeSearchIdRef.current = searchId;

    if (!trimmed) {
      setSearchSnapshot(null);
      setHasSearched(false);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    setHasSearched(true);

    try {
      if (shouldPersist) {
        await persistSearchHistory(trimmed);
      }
      const finalSnapshot = await searchGlobal(trimmed, {
        onUpdate: (partial) => {
          if (activeSearchIdRef.current !== searchId) return;
          setSearchSnapshot(partial);
        },
      });
      if (activeSearchIdRef.current !== searchId) return;
      setSearchSnapshot(finalSnapshot);
    } catch (error) {
      if (activeSearchIdRef.current !== searchId) return;
      console.error('Search error:', error);
    } finally {
      if (activeSearchIdRef.current !== searchId) return;
      setIsSearching(false);
    }
  }, [persistSearchHistory, searchGlobal]);

  const handleSearch = useCallback(async () => {
    Keyboard.dismiss();
    await runSearch(query, true);
  }, [query, runSearch]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchSnapshot(null);
      setHasSearched(false);
      setIsSearching(false);
      return;
    }

    const timer = setTimeout(() => {
      runSearch(trimmed, false);
    }, 220);

    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const handleClear = () => {
    activeSearchIdRef.current += 1;
    setQuery('');
    setSearchSnapshot(null);
    setHasSearched(false);
    setIsSearching(false);
  };

  const handlePickHistory = (value: string) => {
    setQuery(value);
  };

  const handlePlaylistPress = (playlist: Playlist) => {
    navigation?.navigate('PlaylistDetail', { playlistId: playlist.id, playlistName: playlist.name });
  };

  const handleAlbumPress = (album: Album) => {
    navigation?.navigate('AlbumDetail', { albumId: album.id, albumName: album.name });
  };

  const handleArtistPress = (artist: Artist) => {
    navigation?.navigate('ArtistDetail', { artistId: artist.id, artistName: artist.name });
  };

  const handleSongPress = (song: Song) => {
    const queue =
      appMode === 'local'
        ? (searchSnapshot?.results.localSongs || [])
        : (searchSnapshot?.results.remoteSongs || []);
    playSong(song, queue.length > 0 ? queue : [song]);
  };

  const searchSections = useMemo<SearchSection[]>(() => {
    if (!hasSearched) {
      const sections: SearchSection[] = [];
      if (searchHistory.length > 0) sections.push({ type: 'history', title: 'Recientes', items: searchHistory.slice(0, 8) });
      if (recentSongs.length > 0) sections.push({ type: 'songs', title: 'Recientes', sourceLabel: 'Tu historial', items: recentSongs });
      return sections;
    }

    const results = searchSnapshot?.results;
    if (!results) return [];
    const sections: SearchSection[] = [];
    if (results.recentSongs.length > 0) sections.push({ type: 'songs', title: 'Recientes', sourceLabel: 'Tu historial', items: results.recentSongs });
    if (results.localSongs.length > 0) sections.push({ type: 'songs', title: 'Canciones', sourceLabel: 'Local', items: results.localSongs });
    if (results.remoteSongs.length > 0) sections.push({ type: 'songs', title: 'Canciones', sourceLabel: 'Navidrome', items: results.remoteSongs });
    if (results.localAlbums.length > 0) sections.push({ type: 'albums', title: 'Álbumes', sourceLabel: 'Local', items: results.localAlbums });
    if (results.remoteAlbums.length > 0) sections.push({ type: 'albums', title: 'Álbumes', sourceLabel: 'Navidrome', items: results.remoteAlbums });
    if (results.localArtists.length > 0) sections.push({ type: 'artists', title: 'Artistas', sourceLabel: 'Local', items: results.localArtists });
    if (results.remoteArtists.length > 0) sections.push({ type: 'artists', title: 'Artistas', sourceLabel: 'Navidrome', items: results.remoteArtists });
    if (results.localPlaylists.length > 0) sections.push({
      type: 'playlists',
      title: 'Playlists',
      sourceLabel: 'Local',
      items: results.localPlaylists.map((playlist) => ({ playlist, source: 'local' })),
    });
    if (results.remotePlaylists.length > 0) sections.push({
      type: 'playlists',
      title: 'Playlists',
      sourceLabel: 'Navidrome',
      items: results.remotePlaylists,
    });
    return sections;
  }, [appMode, hasSearched, recentSongs, searchHistory, searchSnapshot]);

  const renderResults = () => {
    if (!hasSearched) {
      return (
        <ScrollView contentContainerStyle={styles.resultsContent} showsVerticalScrollIndicator={false}>
          <EmptyStateCard
            icon="search-outline"
            title="¿Qué quieres escuchar?"
            description={`Busca tus favoritos en ${appMode === 'local' ? 'la música de tu dispositivo' : 'tu biblioteca de Navidrome'}.`}
          />
          {searchSections.map((section, index) => {
            if (section.type === 'history') {
              return (
                <View key={`history-${index}`} style={styles.blockSection}>
                  <Text style={[styles.blockTitle, { color: currentTheme.colors.text }]}>Búsquedas recientes</Text>
                  <View style={styles.historyWrap}>
                    {section.items.map((item) => (
                      <TouchableOpacity
                        key={item}
                        style={[styles.historyChip, { backgroundColor: currentTheme.colors.surface }]}
                        onPress={() => handlePickHistory(item)}
                      >
                        <Ionicons name="time-outline" size={14} color={currentTheme.colors.textSecondary} />
                        <Text style={[styles.historyChipText, { color: currentTheme.colors.text }]}>{item}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              );
            }
            return null;
          })}
        </ScrollView>
      );
    }

    if (isSearching && !searchSnapshot) {
      return (
        <View style={styles.emptyContainer}>
          <SongItemSkeleton />
          <SongItemSkeleton />
          <SongItemSkeleton />
        </View>
      );
    }

    const hasResults = searchSections.length > 0;

    if (!hasResults) {
      return (
        <EmptyStateCard
          icon="sad-outline"
          title="No se encontraron resultados"
          description="Prueba otro término, revisa tu conexión o cambia de modo para ampliar la búsqueda."
        />
      );
    }

    return (
      <FastScrollView contentContainerStyle={styles.resultsContent}>
        {searchSections.map((section, index) => {
          if (section.type === 'songs') {
            return (
              <View key={`${section.title}-${index}`} style={styles.blockSection}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>{section.title}</Text>
                  <View style={[styles.sourcePill, { backgroundColor: currentTheme.colors.surface }]}>
                    <Text style={[styles.sourcePillText, { color: currentTheme.colors.textSecondary }]}>{section.sourceLabel}</Text>
                  </View>
                  <Text style={[styles.sectionCount, { color: currentTheme.colors.textSecondary }]}>{section.items.length}</Text>
                </View>
                {section.items.map((song, songIndex) => (
                  <SongItem key={`${song.id}-${songIndex}`} song={song} onPress={handleSongPress} showArt />
                ))}
              </View>
            );
          }

          if (section.type === 'albums') {
            return (
              <View key={`${section.title}-${index}`} style={styles.blockSection}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>{section.title}</Text>
                  <View style={[styles.sourcePill, { backgroundColor: currentTheme.colors.surface }]}>
                    <Text style={[styles.sourcePillText, { color: currentTheme.colors.textSecondary }]}>{section.sourceLabel}</Text>
                  </View>
                  <Text style={[styles.sectionCount, { color: currentTheme.colors.textSecondary }]}>{section.items.length}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalScroller}>
                  {section.items.map((album, albumIndex) => (
                    <AlbumCard key={`${album.id}-${albumIndex}`} album={album} onPress={handleAlbumPress} size={120} />
                  ))}
                </ScrollView>
              </View>
            );
          }

          if (section.type === 'artists') {
            return (
              <View key={`${section.title}-${index}`} style={styles.blockSection}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>{section.title}</Text>
                  <View style={[styles.sourcePill, { backgroundColor: currentTheme.colors.surface }]}>
                    <Text style={[styles.sourcePillText, { color: currentTheme.colors.textSecondary }]}>{section.sourceLabel}</Text>
                  </View>
                  <Text style={[styles.sectionCount, { color: currentTheme.colors.textSecondary }]}>{section.items.length}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalScroller}>
                  {section.items.map((artist, artistIndex) => (
                    <ArtistCard key={`${artist.id}-${artistIndex}`} artist={artist} onPress={handleArtistPress} size={120} />
                  ))}
                </ScrollView>
              </View>
            );
          }

          if (section.type === 'playlists') {
            return (
              <View key={`${section.title}-${index}`} style={styles.blockSection}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>{section.title}</Text>
                  <View style={[styles.sourcePill, { backgroundColor: currentTheme.colors.surface }]}>
                    <Text style={[styles.sourcePillText, { color: currentTheme.colors.textSecondary }]}>{section.sourceLabel}</Text>
                  </View>
                  <Text style={[styles.sectionCount, { color: currentTheme.colors.textSecondary }]}>{section.items.length}</Text>
                </View>
                {section.items.map(({ playlist, source }, playlistIndex) => (
                  <TouchableOpacity
                    key={`${playlist.id}-${playlistIndex}`}
                    style={[styles.playlistRow, { backgroundColor: currentTheme.colors.surface }]}
                    onPress={() => handlePlaylistPress(playlist)}
                    activeOpacity={0.8}
                  >
                    <AlbumArt
                      coverArtId={source === 'local' ? undefined : playlist.coverArt}
                      localUri={source === 'local' ? playlist.coverArt : undefined}
                      size={54}
                      borderRadius={14}
                      iconSize={20}
                    />
                    <View style={styles.playlistCopy}>
                      <Text style={[styles.playlistTitle, { color: currentTheme.colors.text }]} numberOfLines={1}>
                        {playlist.name}
                      </Text>
                      <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                        {playlist.songCount} canciones
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={currentTheme.colors.textSecondary} />
                  </TouchableOpacity>
                ))}
              </View>
            );
          }

          return null;
        })}
      </FastScrollView>
    );
  };

  if (!isConfigured) {
    if (appMode === null) {
      return (
        <View style={[styles.notConfiguredContainer, { backgroundColor: currentTheme.colors.background }]}>
          <Ionicons name="musical-notes-outline" size={80} color={currentTheme.colors.primary} />
          <Text style={[styles.title, { color: currentTheme.colors.text, fontSize: 26, marginTop: 16, textAlign: 'center' }]}>Bienvenido</Text>
          <Text style={[styles.notConfiguredText, { color: currentTheme.colors.textSecondary, marginBottom: 40 }]}>¿Cómo te gustaría usar la aplicación?</Text>
          
          <View style={{ gap: 16, width: '100%', maxWidth: 320 }}>
            <TouchableOpacity
              style={[styles.configButton, { backgroundColor: currentTheme.colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
              onPress={() => useConfigStore.getState().setAppMode('local')}
            >
              <Ionicons name="folder-outline" size={24} color={chrome.onPrimary} style={{ marginRight: 12 }} />
              <Text style={[styles.configButtonText, { color: chrome.onPrimary }]}>Modo Local (Descargas)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.configButton, { backgroundColor: 'transparent', borderWidth: 2, borderColor: currentTheme.colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}
              onPress={() => useConfigStore.getState().setAppMode('cloud')}
            >
              <Ionicons name="cloud-outline" size={24} color={currentTheme.colors.primary} style={{ marginRight: 12 }} />
              <Text style={[styles.configButtonText, { color: currentTheme.colors.primary }]}>Servidor Nube (Subsonic)</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }

    return (
      <View style={[styles.notConfiguredContainer, { backgroundColor: currentTheme.colors.background }]}>
        <Ionicons name="search" size={64} color={currentTheme.colors.textSecondary} />
        <Text style={[styles.notConfiguredText, { color: currentTheme.colors.textSecondary }]}>
          Configura tu servidor para buscar música
        </Text>
        <TouchableOpacity
          style={[styles.configButton, { backgroundColor: currentTheme.colors.primary }]}
          onPress={() => navigation?.navigate('ServerConfig')}
        >
          <Text style={[styles.configButtonText, { color: chrome.onPrimary }]}>Configurar Servidor</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: currentTheme.colors.background, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {/* Header */}
      <ScreenHeader title="Buscar" subtitle="Encuentra esa canción, álbum o artista." />

      {/* Offline/Local Mode Banner */}
      {isCloudOffline && (
        <View style={styles.offlineBanner}>
          <Ionicons name="cloud-offline-outline" size={16} color="#fff" />
          <Text style={styles.offlineBannerText}>
             Sin conexión: se prioriza tu contenido local
          </Text>
        </View>
      )}
      {!isCloudOffline && isPoorConnection && appMode !== 'local' && (
        <View style={[styles.offlineBanner, { backgroundColor: '#b9770e' }]}>
          <Ionicons name="speedometer-outline" size={16} color="#fff" />
          <Text style={styles.offlineBannerText}>
            Red inestable: primero verás resultados locales y recientes
          </Text>
        </View>
      )}

      {/* Search Bar */}
      <View style={styles.searchContainer}>
        <View style={[styles.searchBar, { backgroundColor: currentTheme.colors.surface, borderColor: searchFocused ? currentTheme.colors.primary : chrome.border }, isCloudOffline && { opacity: 0.5 }]}>
          <Ionicons name="search" size={20} color={currentTheme.colors.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: currentTheme.colors.text }]}
            value={query}
            onChangeText={setQuery}
            placeholder="Canciones, álbumes, artistas"
            placeholderTextColor={currentTheme.colors.textSecondary}
            accessibilityLabel="Buscar en tu música"
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            returnKeyType="search"
            onSubmitEditing={isCloudOffline ? undefined : handleSearch}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!isCloudOffline}
          />
          {query.length > 0 && (
            <TouchableOpacity style={styles.clearButton} onPress={handleClear} accessibilityRole="button" accessibilityLabel="Borrar búsqueda">
              <Ionicons name="close-circle" size={20} color={currentTheme.colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
        <TouchableOpacity
          style={[
            styles.searchButton,
            { backgroundColor: currentTheme.colors.primary },
            (!query.trim() || isSearching || isCloudOffline) && { opacity: 0.5 }
          ]}
          onPress={handleSearch}
          disabled={!query.trim() || isSearching || isCloudOffline}
          accessibilityRole="button"
          accessibilityLabel="Buscar"
          accessibilityState={{ disabled: !query.trim() || isSearching || isCloudOffline, busy: isSearching }}
        >
          <Ionicons name="arrow-forward" size={22} color={chrome.onPrimary} />
        </TouchableOpacity>
      </View>

      {/* Results */}
      <View style={styles.resultsContainer}>
        {isCloudOffline && !hasSearched ? (
          <EmptyStateCard
            icon="cloud-offline-outline"
            title="Sin conexión"
            description="La búsqueda del servidor no está disponible ahora. Tus canciones descargadas siguen visibles en Biblioteca."
          />
        ) : (
          <>
            {isSearching && searchSnapshot ? (
              <View style={[styles.searchingInlineBanner, { backgroundColor: currentTheme.colors.surface }]}>
                <Ionicons name="sync-outline" size={14} color={currentTheme.colors.textSecondary} />
                <Text style={[styles.searchingInlineText, { color: currentTheme.colors.textSecondary }]}>
                  Buscando mas resultados...
                </Text>
              </View>
            ) : null}
            {renderResults()}
          </>
        )}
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
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: 'bold',
  },
  subtitle: {
    fontSize: 14,
    marginTop: 8,
    lineHeight: 20,
  },
  searchContainer: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    marginBottom: 16,
    gap: 8,
  },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    minHeight: 54,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    paddingVertical: 12,
  },
  clearButton: { minWidth: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
  searchButton: {
    justifyContent: 'center',
    alignItems: 'center',
    width: 54,
    minHeight: 54,
    borderRadius: 16,
  },
  searchButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  resultsContainer: {
    flex: 1,
  },
  resultsContent: {
    paddingBottom: 100,
  },
  blockSection: {
    marginBottom: 22,
  },
  blockTitle: {
    fontSize: 18,
    fontWeight: '700',
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  historyWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingHorizontal: 16,
  },
  historyChip: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  historyChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    marginTop: 16,
    marginBottom: 8,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginTop: 8,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  sectionCount: {
    fontSize: 14,
    marginLeft: 8,
  },
  sourcePill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginLeft: 10,
  },
  sourcePillText: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  horizontalItem: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  horizontalScroller: {
    paddingHorizontal: 16,
  },
  playlistRow: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 20,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  playlistCopy: {
    flex: 1,
    marginLeft: 12,
    marginRight: 12,
  },
  playlistTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  playlistMeta: {
    fontSize: 12,
    marginTop: 4,
  },
  searchingInlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  searchingInlineText: {
    fontSize: 12,
    fontWeight: '600',
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#e74c3c',
    paddingVertical: 8,
    paddingHorizontal: 16,
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 10,
    gap: 8,
  },
  offlineBannerText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
});

export default SearchScreen;
