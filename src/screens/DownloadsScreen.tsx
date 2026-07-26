import React from 'react';
import { FlatList, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useDialogStore, useDownloadStore, useThemeStore } from '../store';

interface DownloadsScreenProps {
  navigation?: any;
}

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, exp)).toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
};

export const DownloadsScreen: React.FC<DownloadsScreenProps> = ({ navigation }) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const {
    downloadedSongs,
    downloadedPlaylists,
    offlineLyricsSongIds,
    currentDownload,
    playlistDownloadProgress,
    failures,
    getTotalSize,
    getDownloadedCountForPlaylist,
    isPlaylistFullyDownloaded,
    isPlaylistPartiallyDownloaded,
    removePlaylistDownload,
    retryFailure,
    clearFailure,
    clearFailures,
    cancelPlaylistDownload,
  } = useDownloadStore();
  const showConfirm = useDialogStore(state => state.showConfirm);

  const playlistEntries = Object.values(downloadedPlaylists);
  const failureEntries = failures;
  const downloadedSongCount = Object.keys(downloadedSongs).length;
  const offlineLyricsCount = Object.keys(offlineLyricsSongIds).length;
  const totalSize = getTotalSize();
  const offlineLyricsEntries = Object.values(downloadedSongs).filter((entry) => offlineLyricsSongIds[entry.song.id]);

  return (
    <ScrollView style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation?.goBack()}>
          <Ionicons name="arrow-back" size={26} color={currentTheme.colors.text} />
        </TouchableOpacity>
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: currentTheme.colors.text }]}>Centro de descargas</Text>
          <Text style={[styles.subtitle, { color: currentTheme.colors.textSecondary }]}>
            Todo tu contenido offline, letras guardadas y diagnostico de descargas.
          </Text>
        </View>
      </View>

      <View style={styles.statsGrid}>
        {[
          { label: 'Canciones', value: String(downloadedSongCount), icon: 'download-outline' as const },
          { label: 'Playlists', value: String(playlistEntries.length), icon: 'albums-outline' as const },
          { label: 'Letras offline', value: String(offlineLyricsCount), icon: 'document-text-outline' as const },
          { label: 'Espacio', value: formatBytes(totalSize), icon: 'server-outline' as const },
        ].map((item) => (
          <View key={item.label} style={[styles.statCard, { backgroundColor: currentTheme.colors.surface }]}>
            <Ionicons name={item.icon} size={20} color={currentTheme.colors.primary} />
            <Text style={[styles.statValue, { color: currentTheme.colors.text }]}>{item.value}</Text>
            <Text style={[styles.statLabel, { color: currentTheme.colors.textSecondary }]}>{item.label}</Text>
          </View>
        ))}
      </View>

      {(currentDownload || playlistDownloadProgress) ? (
        <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>En progreso</Text>
          {currentDownload ? (
            <View style={styles.progressRow}>
              <Ionicons name="musical-notes-outline" size={18} color={currentTheme.colors.primary} />
              <Text style={[styles.progressText, { color: currentTheme.colors.textSecondary }]}>
                Descargando canción: {currentDownload.songTitle}
              </Text>
            </View>
          ) : null}
          {playlistDownloadProgress ? (
            <View>
              <View style={styles.progressRow}>
                <Ionicons name="albums-outline" size={18} color={currentTheme.colors.primary} />
                <Text style={[styles.progressText, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                  {playlistDownloadProgress.completed}/{playlistDownloadProgress.total} · {playlistDownloadProgress.currentSongTitle}
                </Text>
                <TouchableOpacity
                  onPress={cancelPlaylistDownload}
                  accessibilityRole="button"
                  accessibilityLabel="Cancelar descarga de playlist"
                >
                  <Ionicons name="close-circle" size={24} color="#ff6b6b" />
                </TouchableOpacity>
              </View>
              <View style={[styles.progressTrack, { backgroundColor: currentTheme.colors.background }]}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      backgroundColor: currentTheme.colors.primary,
                      width: `${Math.round((playlistDownloadProgress.completed / Math.max(1, playlistDownloadProgress.total)) * 100)}%`,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Playlists offline</Text>
        </View>
        {playlistEntries.length === 0 ? (
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>
            Aun no hay playlists descargadas o sincronizadas para uso offline.
          </Text>
        ) : (
          playlistEntries.map(({ playlist, songs }) => {
            const downloadedCount = getDownloadedCountForPlaylist(playlist.id, songs);
            const fullyDownloaded = isPlaylistFullyDownloaded(playlist.id, songs);
            const partiallyDownloaded = isPlaylistPartiallyDownloaded(playlist.id, songs);
            return (
              <View key={playlist.id} style={[styles.playlistRow, { borderBottomColor: currentTheme.colors.textSecondary + '22' }]}>
                <TouchableOpacity
                  style={styles.playlistInfo}
                  onPress={() => navigation?.navigate('PlaylistDetail', { playlistId: playlist.id, playlistName: playlist.name })}
                >
                  <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>{playlist.name}</Text>
                  <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>
                    {fullyDownloaded ? 'Disponible sin conexión' : partiallyDownloaded ? `${downloadedCount}/${songs.length} canciones descargadas` : 'Snapshot sincronizado'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() =>
                    showConfirm({
                      title: 'Quitar playlist offline',
                      message: `¿Quitar "${playlist.name}" del centro de descargas?`,
                      actions: [
                        { label: 'Cancelar', variant: 'cancel' },
                        { label: 'Quitar', variant: 'danger', onPress: () => removePlaylistDownload(playlist.id) },
                      ],
                    })
                  }
                >
                  <Ionicons name="trash-outline" size={20} color="#ff6b6b" />
                </TouchableOpacity>
              </View>
            );
          })
        )}
      </View>

      <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Letras offline</Text>
        </View>
        {offlineLyricsEntries.length === 0 ? (
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>
            Aún no hay letras guardadas para uso sin conexión.
          </Text>
        ) : (
          offlineLyricsEntries.slice(0, 12).map(({ song }) => (
            <View key={song.id} style={[styles.playlistRow, { borderBottomColor: currentTheme.colors.textSecondary + '22' }]}>
              <View style={styles.playlistInfo}>
                <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>{song.title}</Text>
                <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>
                  {song.artist} · letra disponible offline
                </Text>
              </View>
              <View style={[styles.lyricsPill, { backgroundColor: currentTheme.colors.background }]}>
                <Ionicons name="document-text-outline" size={14} color={currentTheme.colors.primary} />
                <Text style={[styles.lyricsPillText, { color: currentTheme.colors.textSecondary }]}>Cache</Text>
              </View>
            </View>
          ))
        )}
      </View>

      <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Diagnostico</Text>
          {failureEntries.length > 0 ? (
            <TouchableOpacity onPress={() => clearFailures()}>
              <Text style={[styles.clearText, { color: currentTheme.colors.primary }]}>Limpiar</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {failureEntries.length === 0 ? (
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>
            No hay errores recientes de descarga.
          </Text>
        ) : (
          <FlatList
            data={failureEntries}
            keyExtractor={(item) => item.id}
            scrollEnabled={false}
            renderItem={({ item }) => (
              <View style={[styles.failureRow, { borderBottomColor: currentTheme.colors.textSecondary + '22' }]}>
                <View style={styles.failureInfo}>
                  <Text style={[styles.failureTitle, { color: currentTheme.colors.text }]}>{item.title}</Text>
                  <Text style={[styles.failureReason, { color: currentTheme.colors.textSecondary }]}>{item.reason}</Text>
                </View>
                <View style={styles.failureActions}>
                  <TouchableOpacity onPress={() => retryFailure(item.id)}>
                    <Ionicons name="refresh-outline" size={20} color={currentTheme.colors.primary} />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => clearFailure(item.id)}>
                    <Ionicons name="close-outline" size={22} color={currentTheme.colors.textSecondary} />
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingTop: 56,
    paddingHorizontal: 20,
    paddingBottom: 20,
  },
  backButton: {
    padding: 8,
    marginRight: 6,
  },
  headerText: {
    flex: 1,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
  },
  subtitle: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    paddingHorizontal: 20,
  },
  statCard: {
    width: '47%',
    borderRadius: 18,
    padding: 16,
    gap: 8,
  },
  statValue: {
    fontSize: 20,
    fontWeight: '700',
  },
  statLabel: {
    fontSize: 13,
  },
  sectionCard: {
    marginTop: 18,
    marginHorizontal: 20,
    borderRadius: 18,
    padding: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  clearText: {
    fontSize: 14,
    fontWeight: '600',
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
  },
  progressText: {
    flex: 1,
    fontSize: 14,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    marginTop: 12,
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  playlistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  playlistInfo: {
    flex: 1,
    paddingRight: 12,
  },
  playlistName: {
    fontSize: 15,
    fontWeight: '600',
  },
  playlistMeta: {
    marginTop: 4,
    fontSize: 13,
  },
  lyricsPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  lyricsPillText: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  failureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  failureInfo: {
    flex: 1,
    paddingRight: 12,
  },
  failureTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  failureReason: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 18,
  },
  failureActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
  },
});

export default DownloadsScreen;
