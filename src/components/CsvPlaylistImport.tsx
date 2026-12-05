import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { randomUUID } from 'expo-crypto';
import { deemixApi, isImportActive, type CsvImportReport, type CsvReportTrack, type DeemixImport } from '../api/deemix';
import { readCsvFile, useCsvOperation } from '../hooks/useCsvOperation';
import { isTelevision } from '../services/television';
import { withOpacity } from '../theme/chrome';
import { useAuthStore } from '../store/authStore';
import { describeDeemixError, useDeemixStore } from '../store/deemixStore';
import { useDialogStore } from '../store/dialogStore';
import { useThemeStore } from '../store/themeStore';

const MAX_BYTES = 2 * 1024 * 1024;
const REPORT_PAGE_SIZE = 50;

function progress(item: DeemixImport) {
  switch (item.status) {
    case 'checking': return `Buscando en Navidrome · ${item.checked}/${item.total}`;
    case 'resolving': return `Buscando faltantes en Deezer · ${item.candidates} por revisar`;
    case 'downloading': return `Descargas terminadas · ${item.downloadsFinished}/${item.downloads}`;
    case 'scanning': return 'Esperando el escaneo de Navidrome';
    case 'verifying': return `Verificando pistas indexadas · ${item.awaitingIndex} pendientes`;
    case 'publishing': return 'Guardando la playlist en Navidrome';
    case 'failed': return item.error === 'import_canceled' ? 'Importación cancelada' : 'Importación interrumpida';
    case 'done': return item.playlistId ? `Playlist creada · ${item.found}/${item.total} pistas` : '0 pistas confirmadas';
  }
}

function trackMetadata(track: CsvReportTrack) {
  const seconds = Math.floor(track.duration || 0);
  const duration = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
  return [track.artist, track.album, duration, track.isrc].filter(Boolean).join(' · ');
}

function ReportSection({ heading, tracks, total = tracks.length }: { heading: string; tracks: CsvReportTrack[]; total?: number }) {
  const colors = useThemeStore(state => state.currentTheme.colors);
  const [limit, setLimit] = useState(REPORT_PAGE_SIZE);
  if (!tracks.length) return null;

  return (
    <View style={styles.report}>
      <Text style={[styles.label, { color: colors.text }]}>{heading} ({total})</Text>
      {tracks.slice(0, limit).map((track, index) => {
        const metadata = trackMetadata(track);
        return (
          <Text key={index} style={{ color: colors.textSecondary }}>
            <Text style={{ color: colors.text }}>{track.title}</Text>
            {metadata ? `\n${metadata}` : ''}
            {`\n${describeDeemixError(track.reason)}`}
          </Text>
        );
      })}
      {limit < tracks.length && (
        <TouchableOpacity accessibilityRole="button" onPress={() => setLimit(value => value + REPORT_PAGE_SIZE)}>
          <Text style={{ color: colors.primary }}>Ver más ({tracks.length - limit})</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

function ImportSummary({ item, onOpenPlaylist }: { item: DeemixImport; onOpenPlaylist?: (id: string, name: string) => void }) {
  const colors = useThemeStore(state => state.currentTheme.colors);
  const token = useAuthStore(state => state.token);
  const retryImport = useDeemixStore(state => state.retryImport);
  const showMessage = useDialogStore(state => state.showMessage);
  const [report, setReport] = useState<CsvImportReport | null>(null);
  const [busy, setBusy] = useState(false);

  const active = isImportActive(item);
  const hasReport = Boolean(item.missing || item.ambiguous || item.serviceErrors);
  const missingTracks = report?.missing ?? item.missingPreview ?? [];

  useEffect(() => {
    setReport(null);
  }, [item.status, token]);

  async function toggleReport() {
    if (!token || busy) return;
    if (report) {
      setReport(null);
      return;
    }
    setBusy(true);
    try {
      const detail = await deemixApi.getImport(token, item.id);
      if (useAuthStore.getState().token === token) setReport(detail.report);
    } catch {
      showMessage('No se pudo cargar el reporte');
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await retryImport(item.id);
      if (!result.ok) showMessage('No se pudo reintentar', result.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.summary, { borderColor: colors.background }]}>
      <Text style={[styles.label, { color: colors.text }]}>{item.name}</Text>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>{progress(item)}</Text>
      <Text style={{ color: colors.textSecondary }}>
        {item.found} confirmadas{item.duplicates ? ` · ${item.duplicates} repetidas omitidas` : ''}{item.discarded ? ` · ${item.discarded} filas descartadas` : ''}
      </Text>
      {!!item.missing && !missingTracks.length && <Text style={{ color: colors.text }}>Faltan ficheros ({item.missing})</Text>}
      {!active && <ReportSection heading="Faltan ficheros" tracks={missingTracks} total={item.missing} />}
      {!!item.ambiguous && <Text style={{ color: colors.textSecondary }}>Coincidencias ambiguas ({item.ambiguous})</Text>}
      {!!item.serviceErrors && <Text style={{ color: colors.textSecondary }}>Errores de servicio ({item.serviceErrors})</Text>}
      {!!item.error && item.error !== 'import_canceled' && <Text style={{ color: colors.textSecondary }}>{describeDeemixError(item.error)}</Text>}
      {active ? <ActivityIndicator size="small" color={colors.primary} style={styles.activity} /> : (
        <View style={styles.actions}>
          {hasReport && (
            <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={toggleReport}>
              <Text style={{ color: colors.primary }}>{report ? 'Ocultar reporte' : 'Ver reporte'}</Text>
            </TouchableOpacity>
          )}
          {item.playlistId && item.status === 'done' && onOpenPlaylist && (
            <TouchableOpacity accessibilityRole="button" onPress={() => onOpenPlaylist(item.playlistId!, item.name)}>
              <Text style={{ color: colors.primary }}>Abrir playlist</Text>
            </TouchableOpacity>
          )}
          {item.error !== 'import_canceled' && (item.status === 'failed' || hasReport) && (
            <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={retry}>
              <Text style={{ color: colors.primary }}>Reintentar</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
      {!active && report && (
        <View style={[styles.report, { backgroundColor: colors.background }]}>
          <ReportSection heading="Coincidencias ambiguas" tracks={report.ambiguous} />
          <ReportSection heading="Errores de servicio" tracks={report.serviceErrors} />
        </View>
      )}
    </View>
  );
}

export function CsvPlaylistImport({ onOpenPlaylist }: { onOpenPlaylist?: (id: string, name: string) => void }) {
  const colors = useThemeStore(state => state.currentTheme.colors);
  const showMessage = useDialogStore(state => state.showMessage);
  const imports = useDeemixStore(state => state.imports);
  const importsError = useDeemixStore(state => state.importsError);
  const importCsv = useDeemixStore(state => state.importCsv);
  const cancelImport = useDeemixStore(state => state.cancelImport);
  const downloadAllowed = useDeemixStore(state => state.status?.allowed);
  const { busy, run, cancel } = useCsvOperation();
  const [canceling, setCanceling] = useState(false);
  const upload = useRef<{ id: string; token: string | null } | null>(null);
  const phone = !isTelevision && (Platform.OS === 'android' || Platform.OS === 'ios');
  const activeImport = imports.find(isImportActive);
  const pickerDisabled = Boolean(activeImport || busy || canceling);

  function pickCsv() {
    if (pickerDisabled) return;
    return run(async signal => {
      try {
        const picked = await DocumentPicker.getDocumentAsync({
          type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', 'text/plain', '*/*'],
          copyToCacheDirectory: true,
        });
        if (signal.aborted || picked.canceled || !picked.assets?.length) return;
        const asset = picked.assets[0];
        if (asset.size && asset.size > MAX_BYTES) {
          showMessage('El CSV supera el límite de 2 MB');
          return;
        }
        const csv = await readCsvFile(asset.file ?? asset.uri, signal);
        if (signal.aborted) return;
        const pending = phone ? { id: randomUUID(), token: useAuthStore.getState().token } : null;
        upload.current = pending;
        try {
          const result = await importCsv((asset.name || 'Importación').replace(/\.csv$/i, ''), csv, signal, pending?.id);
          if (!signal.aborted && !result.ok) showMessage('No se pudo importar', result.error);
        } finally {
          if (upload.current === pending) upload.current = null;
        }
      } catch {
        if (!signal.aborted) showMessage('No se pudo leer el CSV', 'Vuelve a intentarlo o prueba con otro archivo.');
      }
    });
  }

  async function cancelCsv() {
    if (canceling) return;
    const pending = busy ? upload.current : null;
    const id = busy ? pending?.id : activeImport?.id;
    if (busy) cancel();
    if (!id || (pending && pending.token !== useAuthStore.getState().token)) return;
    setCanceling(true);
    try {
      const result = await cancelImport(id, Boolean(pending));
      if (!result.ok) showMessage('No se pudo cancelar la importación', result.error);
    } finally {
      setCanceling(false);
    }
  }

  return (
    <View style={[styles.card, { backgroundColor: colors.surface }]}>
      <Text style={[styles.title, { color: colors.text }]}>Importar playlist por CSV</Text>
      <Text style={{ color: colors.textSecondary }}>
        {downloadAllowed
          ? 'Busca en Navidrome, descarga los faltantes y guarda la playlist en segundo plano.'
          : 'Busca en tu biblioteca y guarda la playlist en Navidrome.'}
      </Text>
      <View style={styles.pickerActions}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Seleccionar CSV"
          accessibilityState={{ busy, disabled: pickerDisabled }}
          style={[styles.button, styles.pickerButton, { backgroundColor: colors.primary, opacity: pickerDisabled ? 0.55 : 1 }]}
          onPress={pickCsv}
          disabled={pickerDisabled}
        >
          {busy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.buttonLabel}>Seleccionar CSV</Text>}
        </TouchableOpacity>
        {(phone ? busy || activeImport || canceling : busy && Platform.OS !== 'web') && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Cancelar importación CSV"
            accessibilityState={{ busy: canceling, disabled: canceling }}
            style={[styles.button, styles.secondaryButton, {
              backgroundColor: colors.surfaceElevated ?? colors.surface,
              borderColor: withOpacity(colors.text, 0.28),
            }]}
            disabled={canceling}
            onPress={phone ? cancelCsv : cancel}
          >
            <Text style={[styles.buttonLabel, { color: colors.text }]}>{canceling ? 'Cancelando…' : 'Cancelar'}</Text>
          </TouchableOpacity>
        )}
      </View>
      {!!importsError && <Text style={{ color: colors.textSecondary }}>{importsError}</Text>}
      {imports.map(item => <ImportSummary key={item.id} item={item} onOpenPlaylist={onOpenPlaylist} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, marginTop: 12, marginBottom: 12, padding: 16, gap: 8 },
  title: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 14, fontWeight: '600' },
  button: { borderRadius: 10, padding: 12, alignItems: 'center' },
  buttonLabel: { color: '#fff', fontWeight: '700' },
  pickerActions: { flexDirection: 'row', gap: 8 },
  pickerButton: { flex: 1, justifyContent: 'center' },
  secondaryButton: { borderWidth: StyleSheet.hairlineWidth },
  summary: { borderTopWidth: 1, paddingTop: 10, gap: 5 },
  activity: { alignSelf: 'flex-start' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingVertical: 6 },
  report: { borderRadius: 8, padding: 10, gap: 8 },
});
