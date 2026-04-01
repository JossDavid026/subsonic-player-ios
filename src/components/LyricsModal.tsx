import React, { useEffect, useState, useRef, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useProgress } from 'react-native-track-player';
import { useThemeStore, usePlayerStore, useNetworkStore, useDownloadStore } from '../store';
import { EmptyStateCard } from './EmptyStateCard';
import { LyricsService, LyricLine } from '../services/LyricsService';
import type { Song } from '../types';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface LyricsModalProps {
  visible: boolean;
  onClose: () => void;
  currentSong: Song | null;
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

export const LyricsModal: React.FC<LyricsModalProps> = ({ visible, onClose, currentSong }) => {
  const LYRIC_VISUAL_ADVANCE_SECONDS = 1;
  const { currentTheme } = useThemeStore();
  const { seekTo } = usePlayerStore();
  const isOffline = useNetworkStore((state) => state.isOffline);
  const markOfflineLyrics = useDownloadStore((state) => state.markOfflineLyrics);
  const hasOfflineLyrics = useDownloadStore((state) => currentSong ? state.hasOfflineLyrics(currentSong.id) : false);
  const insets = useSafeAreaInsets();
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);
  const [lyricsSource, setLyricsSource] = useState<'cache' | 'network' | null>(null);
  const [lyricsFormat, setLyricsFormat] = useState<'synced' | 'plain' | 'none'>('none');
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRefreshingCache, setIsRefreshingCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollViewRef = useRef<ScrollView>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const activeIndexRef = useRef(-1);
  const lineMetricsRef = useRef<Record<number, { y: number; h: number }>>({});
  const viewportHeightRef = useRef(0);
  const { position: currentSeconds } = useProgress(250); // Updates every 250ms for smooth sync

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

  useEffect(() => {
    if (visible && currentSong) {
      loadLyrics();
    }
  }, [visible, currentSong?.id]);

  const loadLyrics = async () => {
    if (!currentSong) return;
    setIsLoading(true);
    setError(null);
    setLyrics(null);
    setLyricsSource(null);
    setLyricsFormat('none');
    setCachedAt(null);
    setActiveIndex(-1);
    
    try {
      const response = await LyricsService.fetchLyricsForSong(currentSong, {
        allowNetwork: !isOffline,
        preferCache: true,
      });
      if (response?.syncedLyrics && response.syncedLyrics.length > 0) {
        lineMetricsRef.current = {};
        setLyricsSource(response.source || null);
        setLyricsFormat('synced');
        setCachedAt(response.cachedAt || null);
        setLyrics(response.syncedLyrics);
        markOfflineLyrics(currentSong.id, response.source === 'cache' || hasOfflineLyrics);
      } else if (response?.plainLyrics) {
        lineMetricsRef.current = {};
        setLyricsSource(response.source || null);
        setLyricsFormat('plain');
        setCachedAt(response.cachedAt || null);
        setLyrics([{ time: 0, text: response.plainLyrics }]);
        markOfflineLyrics(currentSong.id, response.source === 'cache' || hasOfflineLyrics);
      } else {
        setError(isOffline ? 'No hay letras guardadas sin conexión para esta canción.' : 'No se encontraron letras.');
      }
    } catch (e) {
      setError(isOffline ? 'No se pudieron leer las letras guardadas.' : 'Error al obtener las letras.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleForceRefresh = async () => {
    if (!currentSong || isOffline) return;
    setIsRefreshingCache(true);
    setError(null);
    try {
      const response = await LyricsService.forceRefreshLyricsForSong(currentSong);
      if (response?.syncedLyrics?.length) {
        setLyrics(response.syncedLyrics);
        setLyricsSource('network');
        setLyricsFormat('synced');
        setCachedAt(response.cachedAt || Date.now());
        markOfflineLyrics(currentSong.id, true);
      } else if (response?.plainLyrics) {
        setLyrics([{ time: 0, text: response.plainLyrics }]);
        setLyricsSource('network');
        setLyricsFormat('plain');
        setCachedAt(response.cachedAt || Date.now());
        markOfflineLyrics(currentSong.id, true);
      } else {
        setError('No se encontró una versión nueva de la letra.');
      }
    } catch {
      setError('No se pudo refrescar la letra.');
    } finally {
      setIsRefreshingCache(false);
    }
  };

  const statusPills = [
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
    if (!lyrics || !visible || (lyrics.length === 1 && lyrics[0].time === 0)) return;

    let newIndex = -1;
    const visualPosition = Math.max(0, currentSeconds + LYRIC_VISUAL_ADVANCE_SECONDS);
    for (let i = 0; i < lyrics.length; i++) {
      if (visualPosition >= lyrics[i].time) {
        newIndex = i;
      } else {
        break;
      }
    }

    setActiveIndex((prev) => (prev === newIndex ? prev : newIndex));
  }, [currentSeconds, lyrics, visible]);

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
          <Text style={{ color: currentTheme.colors.textSecondary, fontSize: 16 }}>Buscando letras sincronizadas...</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <EmptyStateCard
            icon={isOffline ? 'download-outline' : 'alert-circle-outline'}
            title={isOffline ? 'No hay letras offline' : 'No se pudieron mostrar las letras'}
            description={error}
            actionLabel={!isOffline ? 'Reintentar' : undefined}
            onAction={!isOffline ? loadLyrics : undefined}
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
                    {isRefreshingCache ? 'Actualizando...' : 'Forzar recache'}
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
            const isPlain = lyrics!.length === 1 && line.time === 0;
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
