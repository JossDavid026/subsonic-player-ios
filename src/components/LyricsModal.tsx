import React, { useEffect, useState, useRef } from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useProgress } from 'react-native-track-player';
import { useThemeStore } from '../store';
import { LyricsService, LyricLine } from '../services/LyricsService';
import type { Song } from '../types';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface LyricsModalProps {
  visible: boolean;
  onClose: () => void;
  currentSong: Song | null;
}

export const LyricsModal: React.FC<LyricsModalProps> = ({ visible, onClose, currentSong }) => {
  const { currentTheme } = useThemeStore();
  const insets = useSafeAreaInsets();
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollViewRef = useRef<ScrollView>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const { position: currentSeconds } = useProgress(250); // Updates every 250ms for smooth sync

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
    setActiveIndex(-1);
    
    try {
      // Optimizamos la búsqueda pasando únicamente el título y artista, ya que duration y album 
      // pueden hacer fallar la coincidencia exacta si varían un poco en la playlist.
      const response = await LyricsService.fetchLyrics(
        currentSong.title,
        currentSong.artist
      );
      if (response?.syncedLyrics && response.syncedLyrics.length > 0) {
        setLyrics(response.syncedLyrics);
      } else if (response?.plainLyrics) {
        setLyrics([{ time: 0, text: response.plainLyrics }]);
      } else {
        setError('No se encontraron letras.');
      }
    } catch (e) {
      setError('Error al obtener las letras.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!lyrics || !visible || (lyrics.length === 1 && lyrics[0].time === 0)) return;
    
    let newIndex = -1;
    // We can optimize this by maintaining state or using a binary search,
    // but a linear scan is perfectly fine for < 200 lines running locally.
    for (let i = 0; i < lyrics.length; i++) {
        if (currentSeconds >= lyrics[i].time) {
            newIndex = i;
        } else {
            break;
        }
    }

    if (newIndex !== activeIndex) {
        setActiveIndex(newIndex);
        if (newIndex >= 0 && scrollViewRef.current) {
            // Give some padding at top so the active line is in view 
            // Better positioning using item layout could be done with measure() or FlatList,
            // but a steady 42 height works nicely for simple text sizes.
            scrollViewRef.current.scrollTo({
                y: Math.max(0, newIndex * 46 - 150),
                animated: true
            });
        }
    }
  }, [currentSeconds, lyrics, visible]);

  return (
      <View style={[styles.container]}>
        {isLoading ? (
          <View style={styles.center}>
            <Text style={{ color: currentTheme.colors.textSecondary, fontSize: 16 }}>Buscando letras sincronizadas...</Text>
          </View>
        ) : error ? (
           <View style={styles.center}>
             <Ionicons name="alert-circle-outline" size={48} color={currentTheme.colors.textSecondary} style={{ marginBottom: 12 }} />
             <Text style={{ color: currentTheme.colors.textSecondary, fontSize: 16 }}>{error}</Text>
           </View>
        ) : (
          <ScrollView 
            ref={scrollViewRef}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 100 }]}
            showsVerticalScrollIndicator={false}
          >
            {lyrics?.map((line, index) => {
              const isActive = index === activeIndex;
              if (lyrics.length === 1 && line.time === 0) {
                 return <Text key={index} style={[styles.plainText, { color: currentTheme.colors.textSecondary }]}>{line.text}</Text>;
              }
              // Skip totally empty lines
              if (!line.text) {
                return <View key={index} style={{ height: 20 }} />;
              }
              return (
                <View key={index} style={styles.line}>
                   <Text style={[
                      styles.lyricText,
                      isActive 
                        ? { color: currentTheme.colors.primary, fontSize: 32, fontWeight: 'bold' } 
                        : { color: currentTheme.colors.textSecondary, fontSize: 24, fontWeight: '500' }
                   ]}>
                     {line.text}
                   </Text>
                </View>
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
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    padding: 24,
    paddingTop: 40,
  },
  line: {
    minHeight: 46,
    justifyContent: 'center',
    marginBottom: 8,
  },
  lyricText: {
    lineHeight: 38,
  },
  plainText: {
    fontSize: 18,
    lineHeight: 28,
    textAlign: 'center',
  }
});
