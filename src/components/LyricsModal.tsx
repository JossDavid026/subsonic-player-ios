import React, { useEffect, useRef, useCallback, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore, usePlayerStore, useNetworkStore, useDownloadStore } from '../store';
import { EmptyStateCard } from './EmptyStateCard';
import { LyricsEditor, type LyricsEditorSeed } from './LyricsEditor';
import { LyricsService } from '../services/LyricsService';
import type { Song } from '../types';
import type { SyncedLyricsState } from '../hooks/useSyncedLyrics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface LyricsModalProps {
  visible: boolean;
  onClose: () => void;
  currentSong: Song | null;
  lyricsState: SyncedLyricsState;
}

/** Simula “desenfoque” por profundidad: RN no puede difuminar el glyph del texto; opacidad + escala + sombra suave según distancia al verso activo. */
function inactiveLyricDefocusStyle(distance: number, textSecondary: string): TextStyle {
  const d = Math.max(0, distance);
  const t = Math.min(d / 14, 1);
  const opacity = Math.max(0.2, 0.9 - t * 0.68);
  const scale = Math.max(0.85, 1 - t * 0.095);
  const shadowR = Math.min(0.6 + d * 0.65, 10);
  const weight: TextStyle['fontWeight'] = d <= 1 ? '500' : d <= 4 ? '400' : '300';
  return {
    color: textSecondary,
    fontWeight: weight,
    opacity,
    transform: [{ scale }],
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: shadowR,
  };
}

export const LyricsModal: React.FC<LyricsModalProps> = ({ visible, onClose, currentSong, lyricsState }) => {
  const { currentTheme } = useThemeStore();
  const { seekTo } = usePlayerStore();
  const radioPrivate = usePlayerStore(state => state.player.radioPrivate);
  const isOffline = useNetworkStore((state) => state.isOffline);
  const hasOfflineLyrics = useDownloadStore((state) => currentSong ? state.hasOfflineLyrics(currentSong.id) : false);
  const insets = useSafeAreaInsets();

  // La obtención de letras y el seguimiento de la línea activa viven en el hook
  // useSyncedLyrics (SRP); aquí solo presentamos y hacemos scroll a la línea.
  const {
    lyrics,
    source: lyricsSource,
    format: lyricsFormat,
    cachedAt,
    isLoading,
    isRefreshing: isRefreshingCache,
    error,
    activeIndex,
    reload,
    forceRefresh: handleForceRefresh,
    warning,
    instrumental,
    provider,
    savedLyric,
  } = lyricsState;
  const [editor, setEditor] = useState<LyricsEditorSeed | null>(null);
  const canEdit = currentSong && !radioPrivate && !isLoading && (savedLyric || lyricsFormat !== 'synced');
  const openEditor = () => {
    if (!currentSong) return;
    setEditor({
      song: currentSong,
      songKey: LyricsService.songKey(currentSong),
      content: savedLyric?.content ?? lyrics?.[0]?.text ?? '',
      revision: savedLyric?.revision ?? 0,
      origin: savedLyric?.origin ?? 'manual',
    });
  };

  const scrollViewRef = useRef<ScrollView>(null);
  const activeIndexRef = useRef(-1);
  const lineMetricsRef = useRef<Record<number, { y: number; h: number }>>({});
  const viewportHeightRef = useRef(0);

  activeIndexRef.current = activeIndex;

  const activeLyricColor = currentTheme.colors.lyricsActive ?? currentTheme.colors.primary;
  const lyricsActiveExtraContrast = Boolean(currentTheme.colors.lyricsActive);

  const scrollActiveLineIntoView = useCallback((animated: boolean) => {
    const idx = activeIndexRef.current;
    if (idx < 0 || !scrollViewRef.current) return;
    const m = lineMetricsRef.current[idx];
    const vh = viewportHeightRef.current;
    if (!m || vh <= 0) return;
    const centerY = m.y + m.h / 2;
    const targetY = Math.max(0, centerY - vh / 2);
    scrollViewRef.current.scrollTo({ y: targetY, animated });
  }, []);

  // Al cambiar las líneas (nueva canción / refresco), descartamos las métricas
  // de posición cacheadas para que el autoscroll se recalcule.
  useEffect(() => {
    lineMetricsRef.current = {};
  }, [lyrics]);

  const statusPills = [
    provider ? { icon: 'musical-notes-outline' as const, text: provider } : null,
    lyricsFormat === 'synced'
      ? { icon: 'pulse-outline' as const, text: 'Sincronizada' }
      : lyricsFormat === 'plain'
        ? { icon: 'document-text-outline' as const, text: 'Letra plana' }
        : null,
    lyricsSource === 'cache'
      ? { icon: 'download-outline' as const, text: 'Desde caché' }
      : lyricsSource === 'network'
        ? { icon: 'cloud-outline' as const, text: 'Desde red' }
        : null,
    hasOfflineLyrics ? { icon: 'cloud-done-outline' as const, text: 'Offline lista' } : null,
  ].filter(Boolean) as Array<{ icon: keyof typeof Ionicons.glyphMap; text: string }>;

  useEffect(() => {
    if (!visible || activeIndex < 0) return;
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => scrollActiveLineIntoView(true));
    });
    return () => cancelAnimationFrame(id);
  }, [activeIndex, visible, scrollActiveLineIntoView]);

  const onScrollViewLayout = useCallback(
    (e: LayoutChangeEvent) => {
      viewportHeightRef.current = e.nativeEvent.layout.height;
      requestAnimationFrame(() => scrollActiveLineIntoView(false));
    },
    [scrollActiveLineIntoView]
  );

  const onLineLayout = useCallback(
    (index: number, e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      lineMetricsRef.current[index] = { y, h: height };
      if (index === activeIndexRef.current) {
        requestAnimationFrame(() => scrollActiveLineIntoView(false));
      }
    },
    [scrollActiveLineIntoView]
  );

  return (
    <View style={styles.container}>
      {isLoading ? (
        <View style={styles.center}>
          <Text style={{ color: currentTheme.colors.textSecondary, fontSize: 16 }}>Buscando letras...</Text>
        </View>
      ) : instrumental ? (
        <View style={styles.center}>
          <EmptyStateCard icon="musical-notes-outline" title="Pista instrumental" description="El proveedor identifica esta grabación como instrumental." actionLabel={!isOffline ? 'Buscar de nuevo' : undefined} onAction={!isOffline ? handleForceRefresh : undefined} />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <EmptyStateCard
            icon={isOffline ? 'download-outline' : 'alert-circle-outline'}
            title={isOffline ? 'No hay letras offline' : 'No se pudieron mostrar las letras'}
            description={error}
            actionLabel={!isOffline ? 'Reintentar' : undefined}
            onAction={!isOffline ? reload : undefined}
          />
        </View>
      ) : (
        <ScrollView
          ref={scrollViewRef}
          onLayout={onScrollViewLayout}
          style={styles.scrollFill}
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingTop: Math.max(insets.top + 24, 120),
              paddingBottom: Math.max(insets.bottom + 120, 200),
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.topStatusArea}>
            {warning ? <Text accessibilityRole="alert" style={[styles.helperText, { color: currentTheme.colors.textSecondary }]}>{warning}</Text> : null}
            <View style={styles.pillsWrap}>
              {statusPills.map((pill) => (
                <View key={pill.text} style={[styles.sourceBadge, { backgroundColor: currentTheme.colors.surface }]}>
                  <Ionicons name={pill.icon} size={14} color={currentTheme.colors.primary} />
                  <Text style={[styles.sourceBadgeText, { color: currentTheme.colors.textSecondary }]}>
                    {pill.text}
                  </Text>
                </View>
              ))}
            </View>
            <View style={styles.actionsRow}>
              {!isOffline ? (
                <TouchableOpacity
                  style={[styles.refreshButton, { backgroundColor: currentTheme.colors.surface }]}
                  onPress={handleForceRefresh}
                  disabled={isRefreshingCache}
                >
                  <Ionicons name="refresh-outline" size={14} color={currentTheme.colors.text} />
                  <Text style={[styles.refreshButtonText, { color: currentTheme.colors.text }]}>
                    {isRefreshingCache ? 'Actualizando...' : 'Actualizar letra'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <Text style={[styles.helperText, { color: currentTheme.colors.textSecondary }]}>
              {isOffline
                ? hasOfflineLyrics
                  ? 'Estás viendo la letra guardada para uso sin conexión.'
                  : 'Sin red: solo se pueden mostrar letras ya guardadas.'
                : lyricsSource === 'cache'
                  ? 'Se cargó la copia guardada para abrir más rápido.'
                  : lyricsFormat === 'synced'
                    ? 'La letra sigue la reproducción y puedes tocar una línea para saltar.'
                    : 'La letra no está sincronizada, pero quedó guardada si vuelves a necesitarla.'}
            </Text>
            {cachedAt ? (
              <Text style={[styles.cachedAtText, { color: currentTheme.colors.textSecondary }]}>
                Caché actualizada: {new Date(cachedAt).toLocaleString()}
              </Text>
            ) : null}
          </View>
          {lyrics?.map((line, index) => {
            const isPlain = lyricsFormat !== 'synced';
            const isSynced = !isPlain;
            const isActive = isSynced && activeIndex >= 0 && index === activeIndex;
            const distance =
              isSynced && activeIndex >= 0 ? Math.abs(index - activeIndex) : isSynced ? 0 : 0;

            if (isPlain) {
              return (
                <Text key={index} style={[styles.plainText, { color: currentTheme.colors.textSecondary }]}>
                  {line.text}
                </Text>
              );
            }
            if (!line.text) {
              return <View key={index} onLayout={(e) => onLineLayout(index, e)} style={styles.emptyLineSpacer} />;
            }

            let textStyle: TextStyle[];
            if (isActive) {
              textStyle = [
                styles.lyricText,
                {
                  color: activeLyricColor,
                  fontWeight: '700' as const,
                  opacity: 1,
                  transform: [{ scale: 1 }],
                  ...(lyricsActiveExtraContrast ? styles.lyricActiveStarry : {}),
                },
              ];
            } else if (isSynced && activeIndex >= 0) {
              textStyle = [styles.lyricText, inactiveLyricDefocusStyle(distance, currentTheme.colors.textSecondary)];
            } else {
              textStyle = [
                styles.lyricText,
                { color: currentTheme.colors.textSecondary, fontWeight: '500', opacity: 0.82 },
              ];
            }

            return (
              <TouchableOpacity
                key={index}
                style={styles.line}
                onLayout={(e) => onLineLayout(index, e)}
                onPress={() => seekTo(line.time * 1000)}
                activeOpacity={0.7}
              >
                <Text style={textStyle}>{line.text}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}
      {canEdit ? (
        <View style={[styles.editBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <TouchableOpacity accessibilityRole="button" onPress={openEditor}
            style={[styles.editButton, { backgroundColor: currentTheme.colors.surface }]}>
            <Ionicons name={lyrics?.length ? 'create-outline' : 'add'} size={20} color={currentTheme.colors.primary} />
            <Text style={[styles.editLabel, { color: currentTheme.colors.text }]}>
              {savedLyric ? 'Editar letra' : lyrics?.length ? 'Añadir tiempos' : 'Agregar letra'}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {editor ? <LyricsEditor seed={editor} onClose={() => setEditor(null)} /> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: 10,
  },
  scrollFill: {
    flex: 1,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    paddingHorizontal: 24,
  },
  topStatusArea: {
    marginBottom: 18,
  },
  pillsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    justifyContent: 'center',
  },
  sourceBadge: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 18,
  },
  sourceBadgeText: {
    fontSize: 13,
    fontWeight: '600',
  },
  actionsRow: {
    alignItems: 'center',
    marginTop: 12,
  },
  editBar: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 8 },
  editButton: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 18, borderRadius: 12 },
  editLabel: { fontSize: 14, fontWeight: '700' },
  refreshButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  refreshButtonText: {
    fontSize: 12,
    fontWeight: '700',
  },
  helperText: {
    marginTop: 12,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },
  cachedAtText: {
    marginTop: 8,
    fontSize: 11,
    textAlign: 'center',
  },
  line: {
    marginBottom: 14,
    alignSelf: 'stretch',
  },
  lyricText: {
    fontSize: 26,
    lineHeight: 36,
  },
  emptyLineSpacer: {
    height: 16,
    marginBottom: 4,
  },
  plainText: {
    fontSize: 18,
    lineHeight: 28,
    textAlign: 'center',
  },
  /** Legible sobre fondos Starry claros / animados */
  lyricActiveStarry: {
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 12,
  },
});
