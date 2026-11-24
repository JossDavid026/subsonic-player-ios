import { FastScrollView } from '../components/fastScroll/FastLists';
import { SongQualityBadge } from '../components/SongQualityBadge';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useConfigStore, useDialogStore, useDownloadStore, useThemeStore } from '../store';
import type { DownloadPauseReason, DownloadStorageBreakdown } from '../store/downloadStore';

interface DownloadsScreenProps {
  navigation?: any;
}

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, exp)).toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
};

const GB = 1024 * 1024 * 1024;
/** Opciones de cuota para la caché automática; 0 = sin límite. */
const CACHE_LIMIT_OPTIONS: { label: string; bytes: number }[] = [
  { label: '500 MB', bytes: 500 * 1024 * 1024 },
  { label: '1 GB', bytes: GB },
  { label: '2 GB', bytes: 2 * GB },
  { label: '5 GB', bytes: 5 * GB },
  { label: 'Sin límite', bytes: 0 },
];

const PAUSE_MESSAGE: Record<DownloadPauseReason, string> = {
  wifi: 'En pausa: esperando Wi-Fi.',
  offline: 'En pausa: sin conexión.',
  mobile: 'En pausa: esperando una red sin límite de datos.',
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
    pendingPlaylistIds,
    pausedReason,
    resumePendingDownloads,
    getStorageBreakdown,
    clearAutoCache,
    clearCoverArtCache,
    clearOfflineLyrics,
  } = useDownloadStore();
  const showConfirm = useDialogStore(state => state.showConfirm);
  const downloadWifiOnly = useConfigStore(state => state.downloadWifiOnly);
  const setDownloadWifiOnly = useConfigStore(state => state.setDownloadWifiOnly);
  const autoCacheLimitBytes = useConfigStore(state => state.autoCacheLimitBytes);
  const setAutoCacheLimitBytes = useConfigStore(state => state.setAutoCacheLimitBytes);
  const [storage, setStorage] = useState<DownloadStorageBreakdown | null>(null);

  const playlistEntries = Object.values(downloadedPlaylists);
  const failureEntries = failures;
  const downloadedSongCount = Object.keys(downloadedSongs).length;
  const offlineLyricsCount = Object.keys(offlineLyricsSongIds).length;
  const totalSize = getTotalSize();
  const offlineLyricsEntries = Object.values(downloadedSongs).filter((entry) => offlineLyricsSongIds[entry.song.id]);
  const downloadActive = Boolean(currentDownload || playlistDownloadProgress);
  const pendingCount = pendingPlaylistIds.length;

  const refreshStorage = useCallback(() => {
    getStorageBreakdown().then(setStorage).catch(() => { });
  }, [getStorageBreakdown]);

  // Se vuelve a medir al entrar, al cambiar lo descargado o la cuota, y al terminar una descarga.
  useEffect(() => {
    refreshStorage();
  }, [refreshStorage, downloadedSongCount, totalSize, autoCacheLimitBytes, downloadActive]);

  const confirmClear = (title: string, message: string, action: () => Promise<unknown>) =>
    showConfirm({
      title,
      message,
      actions: [
        { label: 'Cancelar', variant: 'cancel' },
        { label: 'Limpiar', variant: 'danger', onPress: async () => { await action(); refreshStorage(); } },
      ],
    });

  const storageRows = storage ? [
    {
      key: 'downloads',
      icon: 'download-outline' as const,
      label: 'Descargas',
      detail: `${storage.downloadsCount} canciones · no se borran solas`,
      value: formatBytes(storage.downloadsBytes),
    },
    {
      key: 'auto',
      icon: 'time-outline' as const,
      label: 'Caché automática',
      detail: `${storage.autoCacheCount} canciones guardadas al reproducir · límite ${storage.autoCacheLimitBytes > 0 ? formatBytes(storage.autoCacheLimitBytes) : 'sin límite'}`,
      value: formatBytes(storage.autoCacheBytes),
      onClear: storage.autoCacheCount > 0
        ? () => confirmClear('Limpiar caché automática', 'Se borra lo guardado al reproducir. Tus descargas no se tocan.', clearAutoCache)
        : undefined,
    },
    {
      key: 'covers',
      icon: 'image-outline' as const,
      label: 'Carátulas',
      detail: `${storage.coverArtCount} imágenes`,
      value: formatBytes(storage.coverArtBytes),
      onClear: storage.coverArtCount > 0
        ? () => confirmClear('Limpiar carátulas', 'Se vuelven a bajar cuando haya conexión.', clearCoverArtCache)
        : undefined,
    },
    {
      key: 'lyrics',
      icon: 'document-text-outline' as const,
      label: 'Letras guardadas',
      detail: 'Disponibles sin conexión',
      value: String(storage.lyricsCount),
      onClear: storage.lyricsCount > 0
        ? () => confirmClear('Limpiar letras', 'Se borran las letras guardadas para leer sin conexión.', clearOfflineLyrics)
        : undefined,
    },
  ] : [];

  return (
    <FastScrollView style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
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
                {currentDownload.bytesWritten
                  ? currentDownload.bytesTotal
                    ? ` · ${formatBytes(currentDownload.bytesWritten)} de ${formatBytes(currentDownload.bytesTotal)}`
                    : ` · ${formatBytes(currentDownload.bytesWritten)}`
                  : ''}
              </Text>
            </View>
          ) : null}
          {playlistDownloadProgress ? (
            <View>
              <View style={styles.progressRow}>
                <Ionicons name="albums-outline" size={18} color={currentTheme.colors.primary} />
                <Text style={[styles.progressText, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                  {playlistDownloadProgress.completed}/{playlistDownloadProgress.total} · {playlistDownloadProgress.currentSongTitle}
                  {playlistDownloadProgress.bytesWritten && playlistDownloadProgress.bytesTotal
                    ? ` · ${Math.min(100, Math.round((playlistDownloadProgress.bytesWritten / playlistDownloadProgress.bytesTotal) * 100))} %`
                    : ''}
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
              <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>
                {playlistDownloadProgress.playlistName}
                {playlistDownloadProgress.queued ? ` · ${playlistDownloadProgress.queued} en cola` : ''}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {pendingCount > 0 && !playlistDownloadProgress ? (
        <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Descargas pendientes</Text>
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>
            {pausedReason ? PAUSE_MESSAGE[pausedReason] : 'Quedaron a medias.'}{' '}
            {pendingCount === 1 ? 'Falta 1 playlist por terminar.' : `Faltan ${pendingCount} playlists por terminar.`}
          </Text>
          <TouchableOpacity
            style={[styles.resumeButton, { backgroundColor: currentTheme.colors.primary }]}
            onPress={() => resumePendingDownloads({ manual: true })}
            accessibilityRole="button"
            accessibilityLabel="Reanudar descargas pendientes"
          >
            <Ionicons name="play" size={16} color={currentTheme.colors.background} />
            <Text style={[styles.resumeButtonText, { color: currentTheme.colors.background }]}>Reanudar ahora</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Almacenamiento</Text>
        </View>
        {storageRows.length === 0 ? (
          <Text style={[styles.emptyText, { color: currentTheme.colors.textSecondary }]}>Calculando…</Text>
        ) : (
          storageRows.map((row) => (
            <View key={row.key} style={[styles.playlistRow, { borderBottomColor: currentTheme.colors.textSecondary + '22' }]}>
              <Ionicons name={row.icon} size={20} color={currentTheme.colors.primary} style={styles.storageIcon} />
              <View style={styles.playlistInfo}>
                <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>{row.label} · {row.value}</Text>
                <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>{row.detail}</Text>
              </View>
              {row.onClear ? (
                <TouchableOpacity onPress={row.onClear} accessibilityRole="button" accessibilityLabel={`Limpiar ${row.label}`}>
                  <Text style={[styles.clearText, { color: currentTheme.colors.primary }]}>Limpiar</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))
        )}

        <Text style={[styles.settingLabel, { color: currentTheme.colors.text }]}>Límite de la caché automática</Text>
        <View style={styles.chipRow}>
          {CACHE_LIMIT_OPTIONS.map((option) => {
            const selected = option.bytes === autoCacheLimitBytes;
            return (
              <TouchableOpacity
                key={option.label}
                onPress={() => setAutoCacheLimitBytes(option.bytes)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[
                  styles.chip,
                  { borderColor: currentTheme.colors.primary },
                  selected ? { backgroundColor: currentTheme.colors.primary } : null,
                ]}
              >
                <Text style={[styles.chipText, { color: selected ? currentTheme.colors.background : currentTheme.colors.text }]}>
                  {option.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.settingRow}>
          <View style={styles.playlistInfo}>
            <Text style={[styles.playlistName, { color: currentTheme.colors.text }]}>Descargar solo con Wi-Fi</Text>
            <Text style={[styles.playlistMeta, { color: currentTheme.colors.textSecondary }]}>
              Con datos móviles las descargas esperan y se retoman solas al volver el Wi-Fi.
            </Text>
          </View>
          <Switch
            value={downloadWifiOnly}
            onValueChange={(value) => { setDownloadWifiOnly(value); }}
            trackColor={{ true: currentTheme.colors.primary, false: currentTheme.colors.textSecondary + '55' }}
          />
        </View>
      </View>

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
                      message: `¿Quitar "${playlist.name}" del centro de descargas? Puedes conservar sus canciones o liberar el espacio. No se borran las que descargaste aparte ni las que usa otra playlist.`,
                      actions: [
                        { label: 'Cancelar', variant: 'cancel' },
                        { label: 'Quitar y conservar canciones', onPress: () => removePlaylistDownload(playlist.id) },
                        {
                          label: 'Quitar y liberar espacio',
                          variant: 'danger',
                          onPress: async () => {
                            await removePlaylistDownload(playlist.id, { removeSongs: true });
                            refreshStorage();
                          },
                        },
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
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text numberOfLines={1} style={[styles.playlistName, { color: currentTheme.colors.text, flexShrink: 1 }]}>{song.title}</Text>
                  <SongQualityBadge song={song} />
                </View>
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
    </FastScrollView>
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
  storageIcon: {
    marginRight: 12,
  },
  settingLabel: {
    marginTop: 16,
    fontSize: 15,
    fontWeight: '600',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 18,
  },
  resumeButton: {
    marginTop: 12,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  resumeButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
});

export default DownloadsScreen;
