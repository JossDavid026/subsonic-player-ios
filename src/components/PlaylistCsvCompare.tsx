import React, { useRef, useState } from 'react';
import { Modal, Platform, SectionList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { readCsvFile, useCsvOperation } from '../hooks/useCsvOperation';
import { comparePlaylistCsvAsync, type CsvComparisonResult, type CsvComparisonTrack } from '../utils/playlistCsv';
import { useDialogStore } from '../store/dialogStore';
import { useThemeStore } from '../store/themeStore';
import type { Song } from '../types';

const maxBytes = 2 * 1024 * 1024;
const csvErrors: Record<string, string> = {
  csv_row_limit: 'El CSV supera el límite de 5,000 filas.',
  csv_empty_or_unreadable: 'El CSV está vacío o no se pudo leer.',
  csv_missing_title_column: 'El CSV necesita una columna con el nombre de la canción.',
  csv_no_usable_rows: 'El CSV no contiene nombres de canciones.',
  csv_body_limit: 'El CSV supera el límite de 2 MB.',
};

export function usePlaylistCsvCompare(songs: Song[]) {
  const colors = useThemeStore(state => state.currentTheme.colors);
  const showMessage = useDialogStore(state => state.showMessage);
  const { busy, run, cancel } = useCsvOperation();
  const [comparison, setComparison] = useState<{ filename: string; result: CsvComparisonResult } | null>(null);
  const close = () => setComparison(null);

  const webInput = useRef<HTMLInputElement | null>(null);

  async function compareFile(filename: string, size: number, source: string | File, signal: AbortSignal) {
    if (size > maxBytes) throw Object.assign(new Error(), { code: 'csv_body_limit' });
    const csv = await readCsvFile(source, signal);
    if (signal.aborted) return;
    if (csv.length > maxBytes) throw Object.assign(new Error(), { code: 'csv_body_limit' });
    const result = await comparePlaylistCsvAsync(csv, songs, signal);
    if (result && !signal.aborted) setComparison({ filename, result });
  }

  function reportError(error: unknown) {
    const code = (error as { code?: string })?.code;
    showMessage('No se pudo comparar el CSV', csvErrors[code ?? ''] ?? 'Vuelve a intentarlo o selecciona otro archivo.');
  }

  function pickCsv() {
    if (busy) return;
    if (Platform.OS === 'web') {
      webInput.current?.click();
      return;
    }
    return run(async signal => {
      try {
        const selection = await DocumentPicker.getDocumentAsync({
          type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', 'text/plain'],
          copyToCacheDirectory: true,
        });
        if (signal.aborted || selection.canceled || !selection.assets.length) return;
        const file = selection.assets[0];
        await compareFile(file.name, file.size ?? 0, file.uri, signal);
      } catch (error) {
        if (!signal.aborted) reportError(error);
      }
    });
  }

  function selectWebFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    return run(async signal => {
      try {
        await compareFile(file.name, file.size, file, signal);
      } catch (error) {
        if (!signal.aborted) reportError(error);
      }
    });
  }

  const result = comparison?.result;
  const sections = result ? [
    { title: 'Faltan en esta playlist', data: result.missing },
    { title: 'Coincidencias ambiguas', data: result.ambiguous },
  ].filter(section => section.data.length) : [];

  return {
    busy,
    pickCsv,
    cancel,
    report: (
      <>
        {Platform.OS === 'web' && React.createElement('input', {
          type: 'file', accept: '.csv,text/csv,text/plain', style: { display: 'none' },
          ref: webInput, onChange: selectWebFile,
        })}
        {comparison && result && (
        <Modal visible transparent animationType="fade" onRequestClose={close}>
          <View style={styles.backdrop}>
            <View style={[styles.panel, { backgroundColor: colors.surface }]}>
              <View style={styles.header}>
                <View style={styles.titleGroup}>
                  <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Comparación con CSV</Text>
                  <Text numberOfLines={2} style={{ color: colors.textSecondary }}>{comparison.filename}</Text>
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cerrar comparación" onPress={close} style={styles.close}>
                  <Ionicons name="close" size={24} color={colors.text} />
                </TouchableOpacity>
              </View>
              <Text style={[styles.summary, { color: colors.textSecondary }]}>
                {result.matched} {result.matched === 1 ? 'presente' : 'presentes'} · {result.missing.length} {result.missing.length === 1 ? 'faltante' : 'faltantes'} · {result.ambiguous.length} {result.ambiguous.length === 1 ? 'ambigua' : 'ambiguas'}
                {result.duplicates ? ` · ${result.duplicates} ${result.duplicates === 1 ? 'repetida' : 'repetidas'} en el CSV` : ''}
                {result.ignored ? ` · ${result.ignored} ${result.ignored === 1 ? 'fila' : 'filas'} sin título` : ''}
              </Text>
              <SectionList<CsvComparisonTrack>
                sections={sections}
                keyExtractor={(_, index) => String(index)}
                stickySectionHeadersEnabled={false}
                renderSectionHeader={({ section }) => (
                  <Text style={[styles.section, { color: colors.text }]}>{section.title} ({section.data.length})</Text>
                )}
                renderItem={({ item }) => (
                  <View style={styles.row}>
                    <Text style={{ color: colors.text }}>{item.title}</Text>
                    {!!(item.artist || item.album) && (
                      <Text style={{ color: colors.textSecondary }}>{[item.artist, item.album].filter(Boolean).join(' · ')}</Text>
                    )}
                  </View>
                )}
                ListEmptyComponent={<Text style={{ color: colors.text }}>Todas las canciones del CSV están en esta playlist.</Text>}
              />
            </View>
          </View>
        </Modal>
        )}
      </>
    ),
  };
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.6)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  panel: { width: '100%', maxWidth: 540, maxHeight: '85%', minHeight: 200, padding: 20, borderRadius: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  titleGroup: { flex: 1 },
  title: { fontSize: 19, fontWeight: '700' },
  close: { padding: 8 },
  summary: { marginVertical: 12 },
  section: { marginTop: 8, marginBottom: 4, fontWeight: '700' },
  row: { paddingVertical: 7 },
});
