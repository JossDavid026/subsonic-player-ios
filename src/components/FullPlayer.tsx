import { FastDraggableList } from './fastScroll/FastLists';
import { SongQualityBadge } from './SongQualityBadge';
import { getThemeBackgroundImageSource } from '../utils/themeBackgroundSource';
import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ImageBackground,
  StatusBar,
  Animated as RNAnimated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  AccessibilityInfo,
} from 'react-native';
import { GestureHandlerRootView, Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { useSyncedLyrics } from '../hooks/useSyncedLyrics';
import {
  ScaleDecorator,
  RenderItemParams,
} from 'react-native-draggable-flatlist';
import { Ionicons } from '@expo/vector-icons';
import { CustomSlider } from './CustomSlider';
import { usePlayerStore, useThemeStore } from '../store';
import { useSleepTimerStore } from '../store/sleepTimerStore';
import { AlbumArt } from './AlbumArt';
import { VinylDisc } from './VinylDisc';
import { ThemeIcon } from './ThemeIcon';
import { AnimatedBackground } from './AnimatedBackground';
import { PlayerBackground } from './PlayerBackground';
import { SleepTimerModal } from './SleepTimerModal';
import { LyricsModal } from './LyricsModal';
import { EqualizerModal } from './EqualizerModal';
import { AutoMixPanel } from '../features/automix/AutoMixPanel';
import { SoundEnhancementPanel } from '../features/automix/SoundEnhancementPanel';
import { soundEnhancement } from '../features/automix/soundNative';
import { PlaybackPitchPanel } from '../features/player/PlaybackPitchPanel';
import { playbackPitch, playbackPitchKey } from '../features/player/playbackPitch';
import { useConfigStore } from '../store/configStore';
import { autoMix } from '../features/automix/native';
import { useRadio } from '../features/radio/runtime';
import { radioSongKey } from '../features/radio/identity';
import { useAudioFxStore } from '../store/audioFxStore';
import { useIsTablet } from '../hooks/useIsTablet';
import { useLandscape } from '../hooks/useLandscape';
import { subsonicApi } from '../api/subsonic';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Song } from '../types';
import { getOnPrimaryColor, getThemeChrome } from '../theme/chrome';
import { PlaybackOutputButton } from './PlaybackOutputButton';
import { useReducedMotion } from '../hooks/useReducedMotion';

interface FullPlayerProps {
  onClose?: () => void;
}

const RadioScreen = React.lazy(() => import('../features/radio/RadioScreen').then(module => ({ default: module.RadioScreen })));

const formatTime = (milliseconds: number): string => {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

// Quick-seek steps (podcast style): back 10s, forward 30s.
const SEEK_BACK_MS = 10_000;
const SEEK_FORWARD_MS = 30_000;

// ─── Immersive Fullscreen View ───────────────────────────────────────────────

interface ImmersiveViewProps {
  currentSong: Song;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose?: () => void;
  onToggleStar: () => void;
  isStarred: boolean;
  starLabel: string;
  onToggleShuffle: () => void;
  onSetRepeatMode: () => void;
  shuffleMode: boolean;
  repeatMode: 'none' | 'all' | 'one';
  position: number;
  duration: number;
  onSeek: (value: number) => void;
  screenWidth: number;
  screenHeight: number;
  currentTheme: any;
}

const ImmersiveView: React.FC<ImmersiveViewProps> = ({
  currentSong,
  isPlaying,
  onTogglePlay,
  onNext,
  onPrevious,
  onClose,
  onToggleStar,
  isStarred,
  starLabel,
  onToggleShuffle,
  onSetRepeatMode,
  shuffleMode,
  repeatMode,
  position,
  duration,
  onSeek,
  screenWidth,
  screenHeight,
  currentTheme,
}) => {
  const [showControls, setShowControls] = useState(false);
  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false);
  const fadeAnim = useRef(new RNAnimated.Value(0)).current;
  const heartScaleAnim = useRef(new RNAnimated.Value(0)).current;
  const heartOpacityAnim = useRef(new RNAnimated.Value(0)).current;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPos, setSeekPos] = useState(0);

  const isLandscapeMode = screenWidth > screenHeight;
  const artSize = isLandscapeMode ? screenHeight - 10 : Math.min(screenWidth, screenHeight) * 0.55;
  const primaryColor = currentTheme.colors.primary;
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const safeBottom = Math.max(insets.bottom, 16);

  useEffect(() => {
    let active = true;
    const update = (enabled: boolean) => { if (active) setScreenReaderEnabled(enabled); };
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', update);
    void AccessibilityInfo.isScreenReaderEnabled().then(update).catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, []);

  const scheduleHide = useCallback(() => {
    if (isLandscapeMode || screenReaderEnabled) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      RNAnimated.timing(fadeAnim, {
        toValue: 0,
        duration: reducedMotion ? 0 : 400,
        useNativeDriver: true,
      }).start(() => setShowControls(false));
    }, 4000);
  }, [fadeAnim, isLandscapeMode, reducedMotion, screenReaderEnabled]);

  const toggleControls = useCallback(() => {
    if (isLandscapeMode || screenReaderEnabled) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);

    if (showControls) {
      RNAnimated.timing(fadeAnim, {
        toValue: 0,
        duration: reducedMotion ? 0 : 250,
        useNativeDriver: true,
      }).start(() => setShowControls(false));
    } else {
      setShowControls(true);
      RNAnimated.timing(fadeAnim, {
        toValue: 1,
        duration: reducedMotion ? 0 : 250,
        useNativeDriver: true,
      }).start();
      scheduleHide();
    }
  }, [showControls, fadeAnim, scheduleHide, isLandscapeMode, reducedMotion, screenReaderEnabled]);

  const handleToggleStar = useCallback(() => {
    if (!isLandscapeMode && !reducedMotion) {
      // Giant heart animation only in portrait
      heartScaleAnim.setValue(0);
      heartOpacityAnim.setValue(1);
      RNAnimated.sequence([
        RNAnimated.spring(heartScaleAnim, {
          toValue: 1,
          friction: 3,
          tension: 100,
          useNativeDriver: true,
        }),
        RNAnimated.timing(heartOpacityAnim, {
          toValue: 0,
          duration: 600,
          useNativeDriver: true,
        }),
      ]).start();
      scheduleHide();
    }
    onToggleStar();
  }, [onToggleStar, heartScaleAnim, heartOpacityAnim, scheduleHide, isLandscapeMode, reducedMotion]);

  const handleSeekStart = useCallback((value: number) => {
    setIsSeeking(true);
    setSeekPos(value);
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  const handleSeekComplete = useCallback((value: number) => {
    onSeek(value);
    setIsSeeking(false);
    scheduleHide();
  }, [onSeek, scheduleHide]);

  const handleSeekChange = useCallback((value: number) => {
    setSeekPos(value);
  }, []);

  useEffect(() => {
    if (isLandscapeMode || screenReaderEnabled) {
      setShowControls(true);
      fadeAnim.setValue(1);
    }
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [isLandscapeMode, fadeAnim, screenReaderEnabled]);

  const displayPosition = isSeeking ? seekPos : position;
  const displayDuration = duration || currentSong.duration * 1000;

  // Theme background rendering
  const renderBackground = () => {
    if (currentTheme.flags?.animatedBackground) {
      return <AnimatedBackground {...currentTheme.flags.animatedBackground} />;
    }
    if (currentTheme.flags?.useBackgroundImage) {
      return (
        <ImageBackground
          source={getThemeBackgroundImageSource(currentTheme.flags, isLandscapeMode)}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        >
          <View style={[StyleSheet.absoluteFill, { backgroundColor: currentTheme.flags?.wallpaperOverlay ?? 'rgba(0,0,0,0.55)' }]} />
        </ImageBackground>
      );
    }
    const bg = currentTheme.colors.background === 'transparent' ? '#121212' : currentTheme.colors.background;
    return <View style={[StyleSheet.absoluteFill, { backgroundColor: bg }]} />;
  };

  const renderPlaybackControls = () => (
    <>
      {/* Song info */}
      <View style={isLandscapeMode ? { alignItems: 'center', marginBottom: 24 } : immersiveStyles.songInfoOverlay}>
        <Text style={immersiveStyles.songTitleOverlay} numberOfLines={2}>{currentSong.title}</Text>
        <Text style={immersiveStyles.songArtistOverlay} numberOfLines={1}>{currentSong.artist} • {currentSong.album}</Text>
      </View>

      {/* Progress bar */}
      <View style={immersiveStyles.progressSection}>
        <CustomSlider
          style={immersiveStyles.slider}
          minimumValue={0}
          maximumValue={displayDuration}
          value={displayPosition}
          onSlidingStart={handleSeekStart}
          onSlidingComplete={handleSeekComplete}
          onValueChange={handleSeekChange}
          minimumTrackTintColor={primaryColor}
          maximumTrackTintColor="rgba(255,255,255,0.25)"
          thumbTintColor="#fff"
        />
        <View style={immersiveStyles.timeRow}>
          <Text style={immersiveStyles.timeText}>{formatTime(displayPosition)}</Text>
          <Text style={immersiveStyles.timeText}>{formatTime(displayDuration)}</Text>
        </View>
      </View>

      {/* Playback controls */}
      <View style={immersiveStyles.playbackRow}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={shuffleMode ? 'Desactivar reproducción aleatoria' : 'Activar reproducción aleatoria'}
          onPress={() => { onToggleShuffle(); scheduleHide(); }}
          style={immersiveStyles.secondaryBtn}
        >
          <ThemeIcon
            name="shuffle"
            size={22}
            color={shuffleMode ? primaryColor : 'rgba(255,255,255,0.6)'}
          />
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Canción anterior"
          onPress={() => { onPrevious(); scheduleHide(); }}
          style={immersiveStyles.controlBtn}
        >
          <ThemeIcon name="play-skip-back" size={32} color="#fff" />
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? 'Pausar' : 'Reproducir'}
          onPress={() => { onTogglePlay(); scheduleHide(); }}
          style={[immersiveStyles.playBtn, { backgroundColor: primaryColor, width: isLandscapeMode ? 72 : 64, height: isLandscapeMode ? 72 : 64, borderRadius: 36 }]}
        >
          <ThemeIcon
            name={isPlaying ? 'pause' : 'play'}
            size={36}
            color="#fff"
            style={isPlaying ? {} : { marginLeft: 3 }}
          />
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Canción siguiente"
          onPress={() => { onNext(); scheduleHide(); }}
          style={immersiveStyles.controlBtn}
        >
          <ThemeIcon name="play-skip-forward" size={32} color="#fff" />
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Modo de repetición: ${repeatMode === 'none' ? 'desactivado' : repeatMode === 'all' ? 'toda la cola' : 'una canción'}`}
          onPress={() => { onSetRepeatMode(); scheduleHide(); }}
          style={immersiveStyles.secondaryBtn}
        >
          <ThemeIcon
            name="repeat"
            size={22}
            color={repeatMode !== 'none' ? primaryColor : 'rgba(255,255,255,0.6)'}
          />
          {repeatMode === 'one' && (
            <View style={[immersiveStyles.repeatBadge, { backgroundColor: primaryColor }]}>
              <Text style={immersiveStyles.repeatBadgeText}>1</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>
    </>
  );

  return (
    <TouchableOpacity
      accessible={!showControls && !isLandscapeMode}
      accessibilityRole={!showControls && !isLandscapeMode ? 'button' : undefined}
      accessibilityLabel={!showControls && !isLandscapeMode ? 'Mostrar controles de reproducción' : undefined}
      activeOpacity={1}
      style={immersiveStyles.container}
      onPress={toggleControls}
    >
      <StatusBar hidden />

      <View style={StyleSheet.absoluteFill}>
        {renderBackground()}
      </View>

      {/* Landscape Split Mode */}
      {isLandscapeMode ? (
        <View style={{ flex: 1, flexDirection: 'row', width: '100%' }}>
          {/* Left panel: Vinyl */}
          <View style={{ width: screenWidth * 0.38, justifyContent: 'center', alignItems: 'center', padding: 8 }}>
            <View style={immersiveStyles.artWrapper}>
              <VinylDisc
                coverArtId={currentSong.coverArt}
                size={Math.min(artSize, screenWidth * 0.38 - 16)}
                isPlaying={isPlaying}
                primaryColor={primaryColor}
              />
            </View>
          </View>

          {/* Right panel: Controls */}
          <View style={{ flex: 1, paddingHorizontal: 16, paddingRight: Math.max(insets.right, 16), backgroundColor: 'rgba(0,0,0,0.3)' }}>
            <View style={immersiveStyles.topBar}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Cerrar pantalla completa"
                style={immersiveStyles.closeBtn}
                onPress={onClose}
                hitSlop={{ top: 16, bottom: 16, left: 16, right: 16 }}
              >
                <Ionicons name="chevron-down" size={30} color="#fff" />
              </TouchableOpacity>
              <View style={{ flex: 1 }} />
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={starLabel}
                onPress={handleToggleStar}
                style={immersiveStyles.closeBtn}
              >
                <Ionicons
                  name={isStarred ? 'heart' : 'heart-outline'}
                  size={30}
                  color={isStarred ? primaryColor : '#fff'}
                />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingBottom: safeBottom }}>
              {renderPlaybackControls()}
            </ScrollView>
          </View>
        </View>
      ) : (
        /* Portrait Mode */
        <>
          <View style={immersiveStyles.artWrapper}>
            <VinylDisc
              coverArtId={currentSong.coverArt}
              size={artSize}
              isPlaying={isPlaying}
              primaryColor={primaryColor}
            />
          </View>

          <View style={[immersiveStyles.songInfoMinimal, { bottom: safeBottom + 8 }]}>
            <Text style={immersiveStyles.songTitleMinimal} numberOfLines={2}>{currentSong.title}</Text>
            <Text style={immersiveStyles.songArtistMinimal} numberOfLines={1}>{currentSong.artist}</Text>
          </View>

          <RNAnimated.View
            pointerEvents="none"
            style={[
              immersiveStyles.giantHeartOverlay,
              {
                opacity: heartOpacityAnim,
                transform: [{ scale: heartScaleAnim }],
              },
            ]}
          >
            <Ionicons
              name={isStarred ? 'heart-outline' : 'heart'}
              size={120}
              color={primaryColor}
            />
          </RNAnimated.View>

          {showControls && (
            <RNAnimated.View style={[immersiveStyles.controlsOverlay, { opacity: fadeAnim }]}>
              <View style={immersiveStyles.topBar}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Cerrar pantalla completa"
                  style={immersiveStyles.closeBtn}
                  onPress={onClose}
                  hitSlop={{ top: 16, bottom: 16, left: 16, right: 16 }}
                >
                  <Ionicons name="chevron-down" size={30} color="#fff" />
                </TouchableOpacity>
              </View>

              <View style={immersiveStyles.heartSection}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={starLabel}
                  onPress={handleToggleStar}
                  activeOpacity={0.7}
                  style={immersiveStyles.heartButton}
                >
                  <Ionicons
                    name={isStarred ? 'heart' : 'heart-outline'}
                    size={80}
                    color={isStarred ? primaryColor : 'rgba(255,255,255,0.8)'}
                  />
                </TouchableOpacity>
              </View>

              <View style={[immersiveStyles.bottomSection, { paddingBottom: safeBottom + 16 }]}>
                {renderPlaybackControls()}
              </View>
            </RNAnimated.View>
          )}
        </>
      )}
    </TouchableOpacity>
  );
};

const immersiveStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  artWrapper: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.6,
    shadowRadius: 24,
    elevation: 20,
  },
  coverArt: {
    borderRadius: 16,
  },
  placeholder: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  songInfoMinimal: {
    position: 'absolute',
    bottom: 32,
    left: 32,
    right: 32,
    alignItems: 'center',
  },
  songTitleMinimal: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 2,
  },
  songArtistMinimal: {
    color: 'rgba(255,255,255,0.35)',
    fontSize: 12,
  },
  giantHeartOverlay: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'center',
  },
  controlsOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 16,
    paddingHorizontal: 16,
  },
  closeBtn: {
    padding: 8,
  },
  heartSection: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  heartButton: {
    padding: 20,
  },
  bottomSection: {
    paddingHorizontal: 24,
  },
  songInfoOverlay: {
    alignItems: 'center',
    marginBottom: 16,
  },
  songTitleOverlay: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 4,
    textAlign: 'center',
  },
  songArtistOverlay: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 13,
    textAlign: 'center',
  },
  progressSection: {
    marginBottom: 12,
  },
  slider: {
    width: '100%',
    height: 32,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginTop: -4,
  },
  timeText: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 11,
  },
  playbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
    marginHorizontal: 0,
  },
  repeatBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    borderRadius: 6,
    width: 12,
    height: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  repeatBadgeText: {
    fontSize: 7,
    fontWeight: 'bold',
    color: '#fff',
  },
});

// ─── Queue Item for Drag & Drop ─────────────────────────────────────────────

interface QueueItemProps {
  item: Song;
  index: number;
  currentIndex: number;
  currentTheme: any;
  onPress: (song: Song) => void;
  drag: () => void;
  isActive: boolean;
}

const QueueItem: React.FC<QueueItemProps> = React.memo(({
  item,
  index,
  currentIndex,
  currentTheme,
  onPress,
  drag,
  isActive,
}) => {
  return (
    <ScaleDecorator>
      <TouchableOpacity
        activeOpacity={0.7}
        style={[
          styles.queueItem,
          index === currentIndex && { backgroundColor: `${currentTheme.colors.primary}1A` },
          isActive && {
            backgroundColor: `${currentTheme.colors.primary}33`,
            shadowColor: currentTheme.colors.primary,
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 0.3,
            shadowRadius: 8,
            elevation: 8,
          },
        ]}
        onPress={() => onPress(item)}
        onLongPress={drag}
        delayLongPress={150}
      >
        {/* Drag handle */}
        <View style={styles.dragHandle}>
          <Ionicons
            name="reorder-three"
            size={20}
            color={isActive ? currentTheme.colors.primary : currentTheme.colors.textSecondary}
          />
        </View>

        <AlbumArt coverArtId={item.coverArt} size={48} borderRadius={4} iconSize={24} />
        <View style={styles.queueItemInfo}>
          <View style={styles.queueTitleRow}>
            <Text
              style={[
                styles.queueItemTitle,
                { color: currentTheme.colors.text },
                index === currentIndex && { color: currentTheme.colors.primary },
              ]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            <SongQualityBadge song={item} />
          </View>
          <Text
            style={[
              styles.queueItemArtist,
              { color: currentTheme.colors.textSecondary },
              index === currentIndex && { color: currentTheme.colors.primary },
            ]}
            numberOfLines={1}
          >
            {item.artist}
          </Text>
        </View>
        {index === currentIndex && (
          <Ionicons name="volume-medium" size={20} color={currentTheme.colors.primary} />
        )}
      </TouchableOpacity>
    </ScaleDecorator>
  );
});

// ─── Main FullPlayer Component ──────────────────────────────────────────────

export const FullPlayer: React.FC<FullPlayerProps> = ({ onClose }) => {
  const [showQueue, setShowQueue] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showRadio, setShowRadio] = useState(false);
  const currentSong = usePlayerStore(state => state.player.currentSong);
  const privateRadio = usePlayerStore(state => state.player.radioPrivate);
  const pitchServer = useConfigStore(state => state.getCloudFingerprint());
  const pitchKey = playbackPitch && currentSong && !privateRadio ? playbackPitchKey(currentSong, pitchServer) : null;
  const songKey = currentSong && radioSongKey(currentSong);
  const radioLiked = useRadio(state => Boolean(privateRadio && songKey && state.likedSongIds.includes(songKey)));
  const isStarred = privateRadio ? radioLiked : !!currentSong?.starred;
  const starLabel = privateRadio ? (isStarred ? 'Quitar me gusta de Radio' : 'Me gusta en Radio')
    : (isStarred ? 'Quitar de favoritos' : 'Añadir a favoritos');
  const toggleCurrentStar = () => {
    if (privateRadio) void useRadio.getState().like(!radioLiked);
    else if (currentSong) void usePlayerStore.getState().toggleStar(currentSong.id, 'song', !!currentSong.starred);
  };
  const isPlaying = usePlayerStore(state => state.player.isPlaying);
  const position = usePlayerStore(state => showQueue || showLyrics || showRadio ? 0 : state.player.position);
  const duration = usePlayerStore(state => state.player.duration);
  const repeatMode = usePlayerStore(state => state.player.repeatMode);
  const shuffleMode = usePlayerStore(state => state.player.shuffleMode);
  const queue = usePlayerStore(state => state.player.queue);
  const currentIndex = usePlayerStore(state => state.player.currentIndex);
  const togglePlay = usePlayerStore(state => state.togglePlay);
  const playNext = usePlayerStore(state => state.playNext);
  const playPrevious = usePlayerStore(state => state.playPrevious);
  const setRepeatMode = usePlayerStore(state => state.setRepeatMode);
  const toggleShuffle = usePlayerStore(state => state.toggleShuffle);
  const seekTo = usePlayerStore(state => state.seekTo);
  const playSong = usePlayerStore(state => state.playSong);
  const reorderQueue = usePlayerStore(state => state.reorderQueue);

  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPosition, setSeekPosition] = useState(0);
  const [isImmersive, setIsImmersive] = useState(false);
  const [showSleepTimer, setShowSleepTimer] = useState(false);
  const [showEqualizer, setShowEqualizer] = useState(false);
  const [showAutoMix, setShowAutoMix] = useState(false);
  const [showSoundEnhancement, setShowSoundEnhancement] = useState(false);
  const [showPitch, setShowPitch] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const closeMenu = () => { setShowPitch(false); setShowMenu(false); };
  const eqActive = useAudioFxStore((s) => s.eqMode !== 'off');
  const { currentTheme } = useThemeStore();
  const chrome = getThemeChrome(currentTheme);
  const playControlColor = getOnPrimaryColor(currentTheme.colors.text);
  const sleepTimerActive = useSleepTimerStore((s) => s.isActive);
  const { isTablet, screenWidth } = useIsTablet();
  const { isLandscape, screenWidth: lsWidth, screenHeight: lsHeight } = useLandscape();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(insets.bottom, 16);
  const artSize = isTablet ? screenWidth * 0.35 : screenWidth * 0.66;

  const handleSeek = useCallback(async (value: number) => {
    await seekTo(value);
    setIsSeeking(false);
  }, [seekTo]);

  const handleSeekBy = useCallback((deltaMs: number) => {
    const max = duration || 0;
    const target = Math.max(0, Math.min(max, position + deltaMs));
    seekTo(target);
  }, [seekTo, position, duration]);

  // Letras compartidas: se obtienen una sola vez aquí y se pasan tanto a la
  // tarjeta que asoma abajo (línea actual) como a la pantalla completa.
  const lyricsState = useSyncedLyrics(currentSong, !!currentSong && !showQueue && !isImmersive);
  const openLyrics = useCallback(() => { setShowLyrics(true); setShowQueue(false); }, []);
  // Tarjeta de letras: se abre a pantalla completa al tocarla o al deslizar hacia arriba.
  const lyricsCardGesture = React.useMemo(() => {
    const tap = Gesture.Tap().onEnd(() => { runOnJS(openLyrics)(); });
    const pan = Gesture.Pan().onEnd((e) => {
      'worklet';
      if (e.translationY < -24) runOnJS(openLyrics)();
    });
    return Gesture.Race(pan, tap);
  }, [openLyrics]);
  const currentLyricLine = lyricsState.isSynced && lyricsState.activeIndex >= 0
    ? lyricsState.lyrics?.[lyricsState.activeIndex]?.text ?? null
    : null;

  const handleSlidingStart = useCallback((value: number) => {
    setIsSeeking(true);
    setSeekPosition(value);
  }, []);

  const handleSlidingComplete = useCallback((value: number) => {
    handleSeek(value);
  }, [handleSeek]);

  const handleValueChange = useCallback((value: number) => {
    setSeekPosition(value);
  }, []);

  const handleQueueItemPress = useCallback((song: Song) => {
    playSong(song, queue);
    setShowQueue(false);
  }, [playSong, queue]);

  const handleDragEnd = useCallback(({ from, to }: { from: number; to: number }) => {
    if (from !== to) {
      reorderQueue(from, to);
    }
  }, [reorderQueue]);

  const renderQueueItem = useCallback(({ item, getIndex, drag, isActive }: RenderItemParams<Song>) => {
    const index = getIndex() ?? 0;
    return (
      <QueueItem
        item={item}
        index={index}
        currentIndex={currentIndex}
        currentTheme={currentTheme}
        onPress={handleQueueItemPress}
        drag={drag}
        isActive={isActive}
      />
    );
  }, [currentIndex, currentTheme, handleQueueItemPress]);

  if (!currentSong) {
    return null;
  }

  // ── Immersive Mode: Landscape on phones OR manually triggered ──
  if ((isLandscape && !isTablet) || isImmersive) {
    return (
      <ImmersiveView
        currentSong={currentSong}
        isPlaying={isPlaying}
        onTogglePlay={togglePlay}
        onNext={playNext}
        onPrevious={playPrevious}
        onClose={() => {
          if (isImmersive) {
            setIsImmersive(false);
          } else if (onClose) {
            onClose();
          }
        }}
        onToggleStar={toggleCurrentStar}
        isStarred={isStarred}
        starLabel={starLabel}
        onToggleShuffle={toggleShuffle}
        onSetRepeatMode={() => setRepeatMode(repeatMode === 'none' ? 'all' : repeatMode === 'all' ? 'one' : 'none')}
        shuffleMode={shuffleMode}
        repeatMode={repeatMode}
        position={position}
        duration={duration || currentSong.duration * 1000}
        onSeek={seekTo}
        screenWidth={lsWidth}
        screenHeight={lsHeight}
        currentTheme={currentTheme}
      />
    );
  }

  const displayPosition = isSeeking ? seekPosition : position;
  const displayDuration = duration || currentSong.duration * 1000;

  return (
    <GestureHandlerRootView style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      <PlayerBackground theme={currentTheme} wide={isLandscape} />

      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cerrar reproductor" onPress={onClose} style={styles.closeButton}>
          <Ionicons name="chevron-down" size={32} color={currentTheme.colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: currentTheme.colors.text }]} numberOfLines={1}>{showLyrics ? 'LETRAS' : (showQueue ? 'COLA' : 'REPRODUCIENDO')}</Text>
        {/* Header derecha: X para cerrar letras/cola, o menú ⋮ (Spotify style). */}
        {showLyrics || showQueue ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cerrar panel" style={styles.closeButton} onPress={() => { setShowLyrics(false); setShowQueue(false); }}>
            <Ionicons name="close" size={28} color={currentTheme.colors.text} />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Más opciones" style={styles.closeButton} onPress={() => setShowMenu(true)}>
            <Ionicons name="ellipsis-vertical" size={24} color={currentTheme.colors.text} />
            {(eqActive || sleepTimerActive) && (
              <View style={[styles.menuIndicatorDot, { backgroundColor: currentTheme.colors.primary }]} />
            )}
          </TouchableOpacity>
        )}
      </View>

      {showLyrics ? (
        <LyricsModal
          visible={showLyrics}
          onClose={() => setShowLyrics(false)}
          currentSong={currentSong}
          lyricsState={lyricsState}
        />
      ) : showQueue ? (
        <View style={styles.queueContainer}>
          <FastDraggableList
            data={queue}
            keyExtractor={(item, index) => `${item.id}-${index}`}
            renderItem={renderQueueItem}
            onDragEnd={handleDragEnd}
            showsVerticalScrollIndicator={false}
            containerStyle={styles.dragListContainer}
            contentContainerStyle={{ paddingBottom: bottomPadding + 16 }}
            activationDistance={10}
          />
        </View>
      ) : isTablet ? (
        /* Tablet: side-by-side layout */
        <View style={styles.tabletContent}>
          <View style={styles.tabletArtSide}>
            <AlbumArt coverArtId={currentSong.coverArt} size={artSize} borderRadius={12} iconSize={80} />
            <View style={[styles.infoContainer, { marginTop: 16 }]}>
              <View style={styles.titleRow}>
                <View style={styles.titleInfo}>
                  <Text style={[styles.title, { color: currentTheme.colors.text }]} numberOfLines={2}>{currentSong.title}</Text>
                  <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>{currentSong.artist} • {currentSong.album}</Text>
                  <PlaybackOutputButton />
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={starLabel} style={styles.starButton} onPress={toggleCurrentStar} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                  <Ionicons name={isStarred ? "heart" : "heart-outline"} size={28} color={currentSong.starred ? currentTheme.colors.primary : currentTheme.colors.text} />
                </TouchableOpacity>
              </View>
            </View>
          </View>
          <View style={styles.tabletControlsSide}>
            <View style={styles.progressContainer}>
              <CustomSlider style={styles.slider} minimumValue={0} maximumValue={displayDuration} value={displayPosition} onSlidingStart={handleSlidingStart} onSlidingComplete={handleSlidingComplete} onValueChange={handleValueChange} minimumTrackTintColor={currentTheme.colors.primary} maximumTrackTintColor={currentTheme.colors.surface} thumbTintColor={currentTheme.colors.text} />
              <View style={styles.timeContainer}>
                <Text style={[styles.timeText, { color: currentTheme.colors.textSecondary }]}>{formatTime(displayPosition)}</Text>
                <Text style={[styles.timeText, { color: currentTheme.colors.textSecondary }]}>{formatTime(displayDuration)}</Text>
              </View>
            </View>
            <View style={styles.controlsContainer}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={shuffleMode ? 'Desactivar reproducción aleatoria' : 'Activar reproducción aleatoria'} style={styles.secondaryControl} onPress={toggleShuffle}>
                <ThemeIcon name="shuffle" size={24} color={shuffleMode ? currentTheme.colors.primary : currentTheme.colors.textSecondary} />
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Canción anterior" style={styles.mainControl} onPress={playPrevious}>
                <ThemeIcon name="play-skip-back" size={35} color={currentTheme.colors.text} />
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={isPlaying ? 'Pausar' : 'Reproducir'} style={styles.playButton} onPress={togglePlay}>
                <View style={[styles.playButtonBackground, { backgroundColor: currentTheme.colors.text }]}>
                  <ThemeIcon name={isPlaying ? 'pause' : 'play'} size={40} color={playControlColor} style={isPlaying ? {} : { marginLeft: 4 }} />
                </View>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Canción siguiente" style={styles.mainControl} onPress={playNext}>
                <ThemeIcon name="play-skip-forward" size={35} color={currentTheme.colors.text} />
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cambiar modo de repetición" style={styles.secondaryControl} onPress={() => setRepeatMode(repeatMode === 'none' ? 'all' : repeatMode === 'all' ? 'one' : 'none')}>
                <ThemeIcon name="repeat" size={24} color={repeatMode !== 'none' ? currentTheme.colors.primary : currentTheme.colors.textSecondary} />
                {repeatMode === 'one' && (
                  <View style={[styles.repeatOneBadge, { backgroundColor: currentTheme.colors.primary }]}>
                    <Text style={[styles.repeatOneText, { color: currentTheme.colors.background }]}>1</Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
            <View style={[styles.bottomBar, { justifyContent: 'flex-end' }]}>
              <TouchableOpacity style={styles.bottomBarBtn} onPress={() => { setShowQueue(true); setShowLyrics(false); }} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Ionicons name="list" size={22} color={currentTheme.colors.text} />
                <Text style={[styles.bottomBarLabel, { color: currentTheme.colors.text }]}>Cola</Text>
              </TouchableOpacity>
            </View>
            <GestureDetector gesture={lyricsCardGesture}>
              <View style={[styles.lyricsCard, { backgroundColor: currentTheme.colors.surface, paddingBottom: bottomPadding + 10 }]}>
                <View style={styles.lyricsCardHeader}>
                  <Text style={[styles.lyricsCardTitle, { color: currentTheme.colors.text }]}>Letras</Text>
                  <Ionicons name="chevron-up" size={18} color={currentTheme.colors.textSecondary} />
                </View>
                <Text style={[styles.lyricsCardLine, { color: currentLyricLine ? currentTheme.colors.text : currentTheme.colors.textSecondary }]} numberOfLines={1}>
                  {currentLyricLine ?? (lyricsState.isLoading ? 'Cargando letra…' : 'Toca para ver la letra')}
                </Text>
              </View>
            </GestureDetector>
          </View>
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingBottom: bottomPadding }} showsVerticalScrollIndicator={false}>
          {/* Phone: vertical layout */}
          <View style={[styles.artContainer, { minHeight: artSize + 24 }]}>
            <VinylDisc
              coverArtId={currentSong.coverArt}
              size={artSize}
              isPlaying={isPlaying}
              primaryColor={currentTheme.colors.primary}
            />
          </View>

          <View style={styles.infoContainer}>
            <View style={styles.titleRow}>
              <View style={styles.titleInfo}>
                <Text style={[styles.title, { color: currentTheme.colors.text }]} numberOfLines={2} ellipsizeMode="tail">{currentSong.title}</Text>
                <Text style={[styles.artist, { color: currentTheme.colors.textSecondary }]} numberOfLines={1} ellipsizeMode="tail">{currentSong.artist} • {currentSong.album}</Text>
                <PlaybackOutputButton />
              </View>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={starLabel} style={styles.starButton} onPress={toggleCurrentStar} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name={isStarred ? "heart" : "heart-outline"} size={28} color={currentSong.starred ? currentTheme.colors.primary : currentTheme.colors.text} />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.progressContainer}>
            <CustomSlider style={styles.slider} minimumValue={0} maximumValue={displayDuration} value={displayPosition} onSlidingStart={handleSlidingStart} onSlidingComplete={handleSlidingComplete} onValueChange={handleValueChange} minimumTrackTintColor={currentTheme.colors.primary} maximumTrackTintColor={currentTheme.colors.surface} thumbTintColor={currentTheme.colors.text} />
            <View style={styles.timeContainer}>
              <Text style={[styles.timeText, { color: currentTheme.colors.textSecondary }]}>{formatTime(displayPosition)}</Text>
              <Text style={[styles.timeText, { color: currentTheme.colors.textSecondary }]}>{formatTime(displayDuration)}</Text>
            </View>
          </View>

          <View style={styles.controlsContainer}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={shuffleMode ? 'Desactivar reproducción aleatoria' : 'Activar reproducción aleatoria'} style={styles.secondaryControl} onPress={toggleShuffle}>
              <ThemeIcon name="shuffle" size={24} color={shuffleMode ? currentTheme.colors.primary : currentTheme.colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Canción anterior" style={styles.mainControl} onPress={playPrevious}>
              <ThemeIcon name="play-skip-back" size={35} color={currentTheme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={isPlaying ? 'Pausar' : 'Reproducir'} style={styles.playButton} onPress={togglePlay}>
              <View style={[styles.playButtonBackground, { backgroundColor: currentTheme.colors.text }]}>
                <ThemeIcon name={isPlaying ? 'pause' : 'play'} size={40} color={playControlColor} style={isPlaying ? {} : { marginLeft: 4 }} />
              </View>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Canción siguiente" style={styles.mainControl} onPress={playNext}>
              <ThemeIcon name="play-skip-forward" size={35} color={currentTheme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cambiar modo de repetición" style={styles.secondaryControl} onPress={() => setRepeatMode(repeatMode === 'none' ? 'all' : repeatMode === 'all' ? 'one' : 'none')}>
              <ThemeIcon name="repeat" size={24} color={repeatMode !== 'none' ? currentTheme.colors.primary : currentTheme.colors.textSecondary} />
              {repeatMode === 'one' && (
                <View style={[styles.repeatOneBadge, { backgroundColor: currentTheme.colors.primary }]}>
                  <Text style={[styles.repeatOneText, { color: currentTheme.colors.background }]}>1</Text>
                </View>
              )}
            </TouchableOpacity>
          </View>

          {/* Barra inferior estilo Spotify: cola de reproducción a la derecha. */}
          <View style={[styles.bottomBar, { justifyContent: 'flex-end' }]}>
            <TouchableOpacity style={styles.bottomBarBtn} onPress={() => { setShowQueue(true); setShowLyrics(false); }} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="list" size={22} color={currentTheme.colors.text} />
              <Text style={[styles.bottomBarLabel, { color: currentTheme.colors.text }]}>Cola</Text>
            </TouchableOpacity>
          </View>

          {/* Tarjeta de letras que asoma abajo (línea actual). Toca o desliza
              hacia arriba para ver la letra completa (estilo Spotify). */}
          <GestureDetector gesture={lyricsCardGesture}>
            <View style={[styles.lyricsCard, { backgroundColor: currentTheme.colors.surface, paddingBottom: bottomPadding + 10 }]}>
              <View style={styles.lyricsCardHeader}>
                <Text style={[styles.lyricsCardTitle, { color: currentTheme.colors.text }]}>Letras</Text>
                <Ionicons name="chevron-up" size={18} color={currentTheme.colors.textSecondary} />
              </View>
              <Text style={[styles.lyricsCardLine, { color: currentLyricLine ? currentTheme.colors.text : currentTheme.colors.textSecondary }]} numberOfLines={1}>
                {currentLyricLine ?? (lyricsState.isLoading ? 'Cargando letra…' : 'Toca para ver la letra')}
              </Text>
            </View>
          </GestureDetector>
        </ScrollView>
      )}

      {/* Sleep Timer Modal */}
      <SleepTimerModal
        visible={showSleepTimer}
        onClose={() => setShowSleepTimer(false)}
      />

      {/* Equalizer Modal */}
      <EqualizerModal
        visible={showEqualizer}
        onClose={() => setShowEqualizer(false)}
      />

      {/* Menú ⋮ estilo Spotify: ecualizador, pantalla completa y temporizador. */}
      {autoMix && <AutoMixPanel visible={showAutoMix} onClose={() => setShowAutoMix(false)} songId={currentSong.id} song={currentSong} />}
      {soundEnhancement && <SoundEnhancementPanel visible={showSoundEnhancement} onClose={() => setShowSoundEnhancement(false)} song={currentSong} />}
      {showRadio && (
        <React.Suspense fallback={null}>
          <RadioScreen onClose={() => setShowRadio(false)} />
        </React.Suspense>
      )}

      <Modal visible={showMenu} transparent animationType="fade" onRequestClose={closeMenu}>
        <Pressable style={[styles.menuBackdrop, showPitch && pitchKey ? styles.pitchBackdrop : undefined,
          { backgroundColor: chrome.scrim }]} onPress={closeMenu} accessible={false}>
          {showPitch && pitchKey ? <PlaybackPitchPanel key={pitchKey} songKey={pitchKey} onClose={() => setShowPitch(false)} /> :
          <ScrollView style={[styles.menuSheet, { backgroundColor: chrome.sheetSurface, maxHeight: '85%' }]} contentContainerStyle={{ paddingBottom: bottomPadding + 8 }}>
            <View style={styles.menuHandle} />
            <MenuRow
              icon="radio-outline"
              iconColor={currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label="Radio"
              onPress={() => { setShowMenu(false); setShowRadio(true); }}
            />
            {autoMix && (
              <MenuRow
                icon="shuffle"
                iconColor={currentTheme.colors.text}
                textColor={currentTheme.colors.text}
                label="AutoMix"
                onPress={() => { setShowMenu(false); setShowAutoMix(true); }}
              />
            )}
            {soundEnhancement && (
              <MenuRow
                icon="headset-outline"
                iconColor={currentTheme.colors.text}
                textColor={currentTheme.colors.text}
                label="Mejora de sonido"
                onPress={() => { setShowMenu(false); setShowSoundEnhancement(true); }}
              />
            )}
            {pitchKey && <MenuRow icon="musical-note-outline" iconColor={currentTheme.colors.text}
              textColor={currentTheme.colors.text} label="Tono" onPress={() => setShowPitch(true)} />}
            <MenuRow
              icon={eqActive ? 'options' : 'options-outline'}
              iconColor={eqActive ? currentTheme.colors.primary : currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label="Ecualizador"
              onPress={() => { setShowMenu(false); setShowEqualizer(true); }}
            />
            <MenuRow
              icon="expand"
              iconColor={currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label="Pantalla completa"
              onPress={() => { setShowMenu(false); setIsImmersive(true); }}
            />
            <MenuRow
              icon={sleepTimerActive ? 'moon' : 'moon-outline'}
              iconColor={sleepTimerActive ? currentTheme.colors.primary : currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label={sleepTimerActive ? 'Temporizador (activo)' : 'Temporizador de apagado'}
              onPress={() => { setShowMenu(false); setShowSleepTimer(true); }}
            />
            <MenuRow
              icon="play-back-outline"
              iconColor={currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label="Retroceder 10 segundos"
              onPress={() => { setShowMenu(false); handleSeekBy(-SEEK_BACK_MS); }}
            />
            <MenuRow
              icon="play-forward-outline"
              iconColor={currentTheme.colors.text}
              textColor={currentTheme.colors.text}
              label="Avanzar 30 segundos"
              onPress={() => { setShowMenu(false); handleSeekBy(SEEK_FORWARD_MS); }}
            />
          </ScrollView>}
        </Pressable>
      </Modal>
    </GestureHandlerRootView>
  );
};

// Fila del menú ⋮ (icono + etiqueta). Componente pequeño y reutilizable (SRP).
const MenuRow: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  textColor: string;
  label: string;
  onPress: () => void;
}> = ({ icon, iconColor, textColor, label, onPress }) => (
  <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} style={styles.menuRow} onPress={onPress}>
    <Ionicons name={icon} size={24} color={iconColor} style={styles.menuRowIcon} />
    <Text style={[styles.menuRowLabel, { color: textColor }]}>{label}</Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 16,
  },
  closeButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 2,
  },
  menuIndicatorDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  moreButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  artContainer: {
    // flex:1 lets the artwork absorb whatever vertical space is left over so the
    // transport controls below always fit on screen and keep
    // even spacing, instead of the fixed column overflowing under the gesture bar.
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  infoContainer: {
    paddingHorizontal: 32,
    marginBottom: 24,
  },
  titleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  titleInfo: {
    flex: 1,
    marginRight: 16,
  },
  title: {
    fontSize: 20,
    lineHeight: 25,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  starButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  artist: {
    fontSize: 14,
  },
  progressContainer: {
    paddingHorizontal: 24,
    marginBottom: 16,
  },
  slider: {
    width: '100%',
    height: 40,
  },
  timeContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
  },
  timeText: {
    fontSize: 12,
  },
  controlsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    gap: 4,
    marginBottom: 16,
  },
  secondaryControl: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainControl: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    width: 80,
    height: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButtonBackground: {
    width: 64,
    height: 64,
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // Barra inferior (Cola / Letras) estilo Spotify.
  bottomBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 32,
    paddingTop: 12,
  },
  bottomBarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    minHeight: 48,
  },
  bottomBarLabel: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  // Tarjeta de letras (asoma abajo, estilo Spotify).
  lyricsCard: {
    marginHorizontal: 16,
    marginTop: 6,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 12,
    paddingHorizontal: 16,
  },
  lyricsCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  lyricsCardTitle: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  lyricsCardLine: {
    fontSize: 15,
    fontWeight: '600',
  },
  // Menú ⋮ (bottom sheet).
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  pitchBackdrop: { alignItems: 'center', justifyContent: 'center', padding: 20 },
  menuSheet: {
    flexGrow: 0,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 8,
    paddingHorizontal: 8,
  },
  menuHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.3)',
    marginBottom: 12,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 16,
  },
  menuRowIcon: {
    width: 32,
  },
  menuRowLabel: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
  },
  repeatOneBadge: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    borderRadius: 6,
    width: 12,
    height: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  repeatOneText: {
    fontSize: 8,
    fontWeight: 'bold',
  },
  // Queue with Drag & Drop
  queueContainer: {
    flex: 1,
    paddingBottom: 16,
  },
  dragListContainer: {
    paddingHorizontal: 16,
  },
  queueItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 8,
    marginBottom: 4,
  },
  dragHandle: {
    paddingRight: 8,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  queueItemInfo: {
    flex: 1,
    marginLeft: 12,
  },
  queueTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  queueItemTitle: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '500',
  },
  queueItemArtist: {
    fontSize: 14,
  },
  // Tablet styles
  tabletContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 32,
    gap: 32,
  },
  tabletArtSide: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletControlsSide: {
    flex: 1,
    justifyContent: 'center',
    paddingVertical: 24,
  },
});

export default FullPlayer;
