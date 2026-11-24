import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AlbumArt } from './AlbumArt';
import { InlineNotice } from './InlineNotice';
import { usePlayerStore } from '../store/playerStore';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';
import type { Song } from '../types';

function elapsedTime(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Playback progress stays here so the album lists do not render on every tick. */
export function ContinueListeningCard({ song }: { song: Song }) {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 390 || fontScale > 1.25;
  const isCurrent = usePlayerStore(state => state.player.currentSong?.id === song.id);
  const playing = usePlayerStore(state => state.player.isPlaying) && isCurrent;
  const position = usePlayerStore(state => state.player.currentSong?.id === song.id
    ? state.player.position : state.lastPlaybackSession?.position ?? 0);
  const duration = usePlayerStore(state => state.player.currentSong?.id === song.id
    ? state.player.duration : state.lastPlaybackSession?.duration ?? 0) || song.duration * 1000;
  const progress = duration > 0 ? Math.max(0, Math.min(100, position / duration * 100)) : 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function resume() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const player = usePlayerStore.getState();
      player.clearError();
      if (!player.player.currentSong) {
        const restored = await player.restorePlaybackSession();
        if (!restored) throw new Error('No se pudo recuperar esta escucha. Elige la canción en tu biblioteca.');
      }
      await usePlayerStore.getState().togglePlay();
      const playbackError = usePlayerStore.getState().player.lastError;
      if (playbackError) throw new Error(playbackError);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo reproducir. Inténtalo de nuevo.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <View>
      <View style={styles.heading}>
        <View style={[styles.dot, { backgroundColor: playing ? chrome.success : theme.colors.textSecondary }]} />
        <Text style={[styles.eyebrow, { color: theme.colors.textSecondary }]}>{playing ? 'Ahora suena' : 'Tu última escucha'}</Text>
      </View>
      <View style={[styles.layout, stacked && styles.stacked]}>
        <View style={[styles.sleeve, { borderColor: chrome.border, backgroundColor: chrome.mutedSurface }]}>
          <AlbumArt coverArtId={song.coverArt} size={stacked ? 144 : 128} borderRadius={12} iconSize={40} />
        </View>
        <View style={styles.copy}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.colors.text }]} numberOfLines={fontScale > 1.25 ? undefined : 3}>{song.title}</Text>
          <Text style={[styles.artist, { color: theme.colors.textSecondary }]} numberOfLines={2}>{song.artist}</Text>
          {!!song.album && <Text style={[styles.album, { color: theme.colors.textSecondary }]} numberOfLines={2}>{song.album}</Text>}
        </View>
      </View>
      <View style={styles.footer}>
        <View style={styles.timeline}>
          <View style={[styles.track, { backgroundColor: chrome.mutedSurface }]}>
            <View style={[styles.fill, { backgroundColor: theme.colors.textSecondary, width: `${progress}%` }]} />
          </View>
          <Text style={[styles.time, { color: theme.colors.textSecondary }]}>{elapsedTime(position)} / {elapsedTime(duration)}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${playing ? 'Pausar' : 'Continuar'} ${song.title}`}
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={() => void resume()}
          style={({ pressed }) => [styles.play, { backgroundColor: theme.colors.primary, opacity: pressed || busy ? 0.7 : 1 }]}
        >
          {busy ? <ActivityIndicator color={chrome.onPrimary} /> : <Ionicons name={playing ? 'pause' : 'play'} size={20} color={chrome.onPrimary} />}
          <Text style={[styles.playLabel, { color: chrome.onPrimary }]}>{playing ? 'Pausar' : 'Continuar'}</Text>
        </Pressable>
      </View>
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 20 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  eyebrow: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
  layout: { flexDirection: 'row', gap: 20, alignItems: 'center' },
  stacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 16 },
  sleeve: { padding: 6, borderWidth: 1, borderRadius: 18 },
  copy: { flex: 1, minWidth: 0, width: '100%' },
  title: { fontSize: 25, lineHeight: 30, fontWeight: '800', letterSpacing: -0.6 },
  artist: { fontSize: 16, lineHeight: 23, marginTop: 8 },
  album: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 20, marginTop: 24 },
  timeline: { flexGrow: 1, flexBasis: 100 },
  track: { height: 3, borderRadius: 2, overflow: 'hidden' },
  fill: { height: '100%' },
  time: { fontSize: 12, fontVariant: ['tabular-nums'], marginTop: 8 },
  play: { minHeight: 48, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  playLabel: { fontSize: 14, fontWeight: '700' },
});
