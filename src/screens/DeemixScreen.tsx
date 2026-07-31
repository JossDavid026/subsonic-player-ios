import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  Keyboard,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore, useDialogStore, useDeemixStore } from '../store';
import { isJobActive, type DeemixJob, type DeemixResult } from '../api/deemix';

interface DeemixScreenProps {
  navigation?: any;
}

const STATUS_LABELS: Record<string, string> = {
  queued: 'En cola',
  downloading: 'Descargando',
  moving: 'Ordenando archivos',
  scanning: 'Actualizando biblioteca',
  completed: 'Listo',
  failed: 'Falló',
  canceled: 'Cancelado',
};

function formatDuration(seconds: number): string {
  if (!seconds) return '';
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest.toString().padStart(2, '0')}`;
}

function describeAccessDenial(reason: string | null | undefined): string {
  if (reason === 'not_admin') return 'Esta sección es sólo para administradores de Navidrome.';
  if (reason === 'navidrome_credentials_missing') {
    return 'Guarda primero tus credenciales de Navidrome en Configuración del servidor.';
  }
  if (reason?.startsWith('navidrome_unreachable')) {
    return 'No se pudo verificar tu cuenta contra Navidrome. Revisa la conexión con el servidor.';
  }
  return 'No tienes acceso a esta sección.';
}

export const DeemixScreen: React.FC<DeemixScreenProps> = ({ navigation }) => {
  const { currentTheme } = useThemeStore();
  const colors = currentTheme.colors;
  const insets = useSafeAreaInsets();
  const showMessage = useDialogStore(state => state.showMessage);
  const showConfirm = useDialogStore(state => state.showConfirm);

  const {
    status,
    isCheckingStatus,
    statusError,
    searchTerm,
    searchType,
    results,
    isSearching,
    searchError,
    jobs,
    pendingLinks,
    libraryId,
    bitrate,
    loadPrefs,
    setLibraryId,
    setBitrate,
    checkStatus,
    saveArl,
    setSearchType,
    search,
    enqueue,
    cancelJob,
    clearFinished,
    loadJobs,
    startPolling,
    stopPolling,
  } = useDeemixStore();

  const [query, setQuery] = useState(searchTerm);
  const [arlInput, setArlInput] = useState('');
  const [savingArl, setSavingArl] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    loadPrefs().then(() => checkStatus());
  }, [loadPrefs, checkStatus]);

  useEffect(() => {
    if (!status?.allowed) return;
    startPolling();
    return () => stopPolling();
  }, [status?.allowed, startPolling, stopPolling]);

  const activeJobs = useMemo(() => jobs.filter(isJobActive), [jobs]);
  const finishedJobs = useMemo(() => jobs.filter(job => !isJobActive(job)).slice(0, 20), [jobs]);
  const queuedLinks = useMemo(() => new Set(activeJobs.map(job => job.url)), [activeJobs]);

  const handleSearch = useCallback(() => {
    Keyboard.dismiss();
    search(query);
  }, [query, search]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([checkStatus(), loadJobs()]);
    setRefreshing(false);
  }, [checkStatus, loadJobs]);

  const handleSaveArl = useCallback(async () => {
    const value = arlInput.trim();
    if (!value) return;
    Keyboard.dismiss();
    setSavingArl(true);
    try {
      const outcome = await saveArl(value);
      if (!outcome.ok) {
        showMessage('No se pudo guardar', outcome.error);
        return;
      }
      setArlInput('');
      showMessage('ARL guardado', outcome.deezerUser ? `Sesión de Deezer: ${outcome.deezerUser}` : undefined);
    } finally {
      setSavingArl(false);
    }
  }, [arlInput, saveArl, showMessage]);

  const handleDownload = useCallback(async (result: DeemixResult) => {
    const outcome = await enqueue(result);
    if (!outcome.ok) showMessage('No se pudo encolar', outcome.error);
  }, [enqueue, showMessage]);

  const handleCancel = useCallback((job: DeemixJob) => {
    showConfirm({
      title: 'Cancelar descarga',
      message: `¿Cancelar "${job.title || job.url}"?`,
      actions: [
        { label: 'No', variant: 'cancel' },
        { label: 'Cancelar descarga', variant: 'danger', onPress: () => cancelJob(job.id) },
      ],
    });
  }, [cancelJob, showConfirm]);

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
      <TouchableOpacity onPress={() => navigation?.goBack()} style={styles.backButton} hitSlop={12}>
        <Ionicons name="arrow-back" size={24} color={colors.text} />
      </TouchableOpacity>
      <View style={styles.headerCopy}>
        <Text style={[styles.headerTitle, { color: colors.text }]}>Descargar de Deezer</Text>
        <Text style={[styles.headerSubtitle, { color: colors.textSecondary }]} numberOfLines={1}>
          {status?.deezerUser ? `Cuenta: ${status.deezerUser}` : 'Añade música a la biblioteca del servidor'}
        </Text>
      </View>
      {status?.deemixOnline === false && (
        <View style={styles.offlinePill}>
          <Ionicons name="cloud-offline-outline" size={13} color="#fff" />
          <Text style={styles.offlinePillText}>caído</Text>
        </View>
      )}
    </View>
  );

  if (isCheckingStatus && !status) {
    return (
      <View style={[styles.container, styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (status && !status.allowed) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        {header}
        <View style={[styles.centered, styles.deniedBody]}>
          <Ionicons name="lock-closed-outline" size={48} color={colors.textSecondary} />
          <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
            {describeAccessDenial(status.reason || statusError)}
          </Text>
        </View>
      </View>
    );
  }

  const listHeader = (
    <View>
      {!status?.hasArl && (
        <View style={[styles.card, { backgroundColor: colors.surface }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>Conecta tu cuenta de Deezer</Text>
          <Text style={[styles.cardHint, { color: colors.textSecondary }]}>
            Pega el valor de la cookie <Text style={styles.bold}>arl</Text> de deezer.com. Se guarda cifrado en
            el servidor y nunca vuelve al teléfono.
          </Text>
          <TextInput
            style={[styles.arlInput, { color: colors.text, backgroundColor: colors.background }]}
            value={arlInput}
            onChangeText={setArlInput}
            placeholder="ARL"
            placeholderTextColor={colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <TouchableOpacity
            style={[styles.primaryButton, { backgroundColor: colors.primary }, (!arlInput.trim() || savingArl) && styles.disabled]}
            onPress={handleSaveArl}
            disabled={!arlInput.trim() || savingArl}
          >
            {savingArl
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={styles.primaryButtonText}>Guardar ARL</Text>}
          </TouchableOpacity>
        </View>
      )}

      <Text style={[styles.optionLabel, { color: colors.textSecondary }]}>Guardar en</Text>
      <View style={styles.chipRow}>
        {(status?.libraries || []).map(library => {
          const selected = library.id === libraryId;
          return (
            <TouchableOpacity
              key={library.id}
              style={[styles.chip, { backgroundColor: selected ? colors.primary : colors.surface, borderColor: selected ? colors.primary : colors.surface }]}
              onPress={() => setLibraryId(library.id)}
            >
              <Text style={[styles.chipText, { color: selected ? '#fff' : colors.text }]}>{library.name}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <Text style={[styles.optionLabel, { color: colors.textSecondary, marginTop: 16 }]}>Calidad</Text>
      <View style={styles.chipRow}>
        {(status?.bitrates || []).map(option => {
          const selected = option.value === bitrate;
          return (
            <TouchableOpacity
              key={option.value}
              style={[styles.chip, { backgroundColor: selected ? colors.primary : colors.surface, borderColor: selected ? colors.primary : colors.surface }]}
              onPress={() => setBitrate(option.value)}
            >
              <Text style={[styles.chipText, { color: selected ? '#fff' : colors.text }]}>{option.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {status?.bitrates?.length === 1 && (
        <Text style={[styles.qualityNote, { color: colors.textSecondary }]}>
          Tu plan de Deezer sólo permite {status.bitrates[0].label}.
        </Text>
      )}

      <View style={styles.searchRow}>
        <View style={[styles.searchBar, { backgroundColor: colors.surface }]}>
          <Ionicons name="search" size={20} color={colors.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            value={query}
            onChangeText={setQuery}
            placeholder="Artista, canción o álbum"
            placeholderTextColor={colors.textSecondary}
            returnKeyType="search"
            onSubmitEditing={handleSearch}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {query.length > 0 && (
            <TouchableOpacity onPress={() => setQuery('')} hitSlop={10}>
              <Ionicons name="close-circle" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
        <TouchableOpacity
          style={[styles.searchButton, { backgroundColor: colors.primary }, (!query.trim() || isSearching) && styles.disabled]}
          onPress={handleSearch}
          disabled={!query.trim() || isSearching}
        >
          <Ionicons name="arrow-forward" size={22} color="#fff" />
        </TouchableOpacity>
      </View>

      <View style={styles.chipRow}>
        {([['track', 'Canciones'], ['album', 'Álbumes']] as const).map(([value, label]) => {
          const selected = searchType === value;
          return (
            <TouchableOpacity
              key={value}
              style={[styles.chip, { backgroundColor: selected ? colors.primary : colors.surface, borderColor: selected ? colors.primary : colors.surface }]}
              onPress={() => setSearchType(value)}
            >
              <Text style={[styles.chipText, { color: selected ? '#fff' : colors.text }]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {isSearching && <ActivityIndicator style={styles.searchSpinner} color={colors.primary} />}
      {!!searchError && <Text style={styles.errorText}>{searchError}</Text>}
    </View>
  );

  const listFooter = (
    <View>
      {!isSearching && !results.length && !!searchTerm.trim() && !searchError && (
        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>Sin resultados en Deezer.</Text>
      )}

      {(activeJobs.length > 0 || finishedJobs.length > 0) && (
        <View style={styles.jobsSection}>
          <View style={styles.jobsHeader}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Descargas {activeJobs.length ? `(${activeJobs.length} activas)` : ''}
            </Text>
            {finishedJobs.length > 0 && (
              <TouchableOpacity onPress={() => clearFinished()} hitSlop={10}>
                <Text style={[styles.linkText, { color: colors.primary }]}>Limpiar</Text>
              </TouchableOpacity>
            )}
          </View>

          {[...activeJobs, ...finishedJobs].map(job => (
            <View key={job.id} style={[styles.jobRow, { backgroundColor: colors.surface }]}>
              <View style={styles.jobCopy}>
                <Text style={[styles.jobTitle, { color: colors.text }]} numberOfLines={1}>
                  {job.title || job.url}
                </Text>
                <Text style={[styles.jobMeta, { color: colors.textSecondary }]} numberOfLines={1}>
                  {[job.artist, job.libraryName, STATUS_LABELS[job.status] || job.status].filter(Boolean).join(' · ')}
                  {job.status === 'downloading' ? ` ${job.progress}%` : ''}
                </Text>
                {isJobActive(job) && (
                  <View style={[styles.progressTrack, { backgroundColor: colors.background }]}>
                    <View style={[styles.progressFill, { backgroundColor: colors.primary, width: `${Math.max(2, job.progress)}%` }]} />
                  </View>
                )}
                {!!job.error && <Text style={styles.jobError} numberOfLines={2}>{job.error}</Text>}
              </View>
              {isJobActive(job) ? (
                <TouchableOpacity onPress={() => handleCancel(job)} style={styles.jobAction} hitSlop={10}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </TouchableOpacity>
              ) : (
                <Ionicons
                  name={job.status === 'completed' ? 'checkmark-circle' : 'alert-circle-outline'}
                  size={22}
                  color={job.status === 'completed' ? colors.primary : colors.textSecondary}
                  style={styles.jobAction}
                />
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );

  const renderResult = ({ item }: { item: DeemixResult }) => {
    const busy = pendingLinks.includes(item.link);
    const alreadyQueued = queuedLinks.has(item.link);
    const meta = searchType === 'album'
      ? (item.trackCount ? `${item.trackCount} pistas` : '')
      : formatDuration(item.duration);
    return (
      <View style={[styles.resultRow, { borderBottomColor: colors.surface }]}>
        {item.cover
          ? <Image source={{ uri: item.cover }} style={styles.cover} />
          : <View style={[styles.cover, { backgroundColor: colors.surface }]} />}
        <View style={styles.resultInfo}>
          <Text style={[styles.resultTitle, { color: colors.text }]} numberOfLines={1}>
            {item.title}{item.explicit ? ' 🅴' : ''}
          </Text>
          <Text style={[styles.resultSubtitle, { color: colors.textSecondary }]} numberOfLines={1}>
            {[item.artist, meta].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.downloadButton, (busy || alreadyQueued) && styles.disabled]}
          onPress={() => handleDownload(item)}
          disabled={busy || alreadyQueued}
          hitSlop={8}
        >
          {busy
            ? <ActivityIndicator size="small" color={colors.primary} />
            : <Ionicons
                name={alreadyQueued ? 'checkmark-circle' : 'cloud-download-outline'}
                size={26}
                color={alreadyQueued ? colors.primary : colors.text}
              />}
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {header}
      <FlatList
        data={results}
        renderItem={renderResult}
        keyExtractor={item => `${item.id}-${item.link}`}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.primary} />
        }
      />
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { justifyContent: 'center', alignItems: 'center' },
  deniedBody: { flex: 1, paddingHorizontal: 32 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 14,
    gap: 12,
  },
  backButton: { padding: 4 },
  headerCopy: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 20, fontWeight: 'bold' },
  headerSubtitle: { fontSize: 12, marginTop: 2 },
  offlinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#c0392b',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 12,
  },
  offlinePillText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  listContent: { paddingHorizontal: 16, paddingBottom: 140 },
  card: { borderRadius: 12, padding: 16, marginBottom: 20 },
  cardTitle: { fontSize: 16, fontWeight: '700', marginBottom: 6 },
  cardHint: { fontSize: 13, lineHeight: 19, marginBottom: 12 },
  bold: { fontWeight: '700' },
  arlInput: {
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 46,
    fontSize: 14,
    marginBottom: 12,
  },
  primaryButton: {
    height: 46,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  primaryButtonText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  optionLabel: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', marginBottom: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    minHeight: 40,
    justifyContent: 'center',
    borderRadius: 20,
    borderWidth: 1,
  },
  chipText: { fontSize: 13, fontWeight: '600' },
  qualityNote: { fontSize: 11, marginTop: 8, lineHeight: 16 },
  searchRow: { flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 20, marginBottom: 12 },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 48,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 16 },
  searchButton: {
    justifyContent: 'center',
    alignItems: 'center',
    width: 48,
    height: 48,
    borderRadius: 8,
  },
  searchSpinner: { marginTop: 24 },
  errorText: { fontSize: 13, marginTop: 16, textAlign: 'center', color: '#e74c3c' },
  emptyText: { fontSize: 14, marginTop: 24, textAlign: 'center', lineHeight: 20 },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 12,
    borderBottomWidth: 1,
  },
  cover: { width: 48, height: 48, borderRadius: 4 },
  resultInfo: { flex: 1, minWidth: 0 },
  resultTitle: { fontSize: 15, fontWeight: '600' },
  resultSubtitle: { fontSize: 12, marginTop: 2 },
  downloadButton: { padding: 8 },
  jobsSection: { marginTop: 28 },
  jobsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionTitle: { fontSize: 17, fontWeight: '700' },
  linkText: { fontSize: 13, fontWeight: '600' },
  jobRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    gap: 10,
  },
  jobCopy: { flex: 1, minWidth: 0 },
  jobTitle: { fontSize: 14, fontWeight: '600' },
  jobMeta: { fontSize: 12, marginTop: 2 },
  jobError: { fontSize: 11, marginTop: 4, color: '#e74c3c' },
  jobAction: { padding: 4 },
  progressTrack: { height: 4, borderRadius: 2, marginTop: 8, overflow: 'hidden' },
  progressFill: { height: 4, borderRadius: 2 },
});

export default DeemixScreen;
