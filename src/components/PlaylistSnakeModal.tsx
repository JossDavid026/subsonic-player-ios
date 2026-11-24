import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Polyline } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../store/themeStore';
import { AlbumArt } from './AlbumArt';
import { getThemeChrome, withOpacity } from '../theme/chrome';
import { createGame, stepInterval, stepSnake, turnSnake, type Direction } from '../features/playlistSnake/engine';
import type { Song } from '../types';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { SnakeSwipe } from '../features/playlistSnake/gestures';
import { useSnakeAudio } from '../features/playlistSnake/useSnakeAudio';
import { songPreviewPosition } from '../features/playlistSnake/preload';
import { arcade, arcadeType, SnakeCoverTrail, SnakeGrid, SnakeHead } from '../features/playlistSnake/visuals';

interface Props { visible: boolean; songs: Song[]; playlistName: string; onClose: () => void }

export function PlaylistSnakeModal({ visible, ...props }: Props) {
  const reducedMotion = useReducedMotion();
  return visible ? <Modal visible animationType={reducedMotion ? 'none' : 'slide'} presentationStyle="fullScreen" onRequestClose={props.onClose}>
    <PlaylistSnakeGame {...props} />
  </Modal> : null;
}

export function PlaylistSnakeGame({ songs: inputSongs, playlistName, onClose }: Omit<Props, 'visible'>) {
  // Una edición de la biblioteca no cambia la partida a mitad del recorrido.
  const [songs] = useState(() => [...inputSongs]);
  const [game, setGame] = useState(() => createGame(songs.length));
  const gameRef = useRef(game);
  const [relaxed, setRelaxed] = useState(false);
  const [showButtons, setShowButtons] = useState(false);
  const [touchingBoard, setTouchingBoard] = useState(false);
  const swipe = useRef(new SnakeSwipe());
  const { preload, audioError, clearPending, playEatenSong } = useSnakeAudio(songs, game.eaten);
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const reducedMotion = useReducedMotion();
  const foodPulse = useRef(new Animated.Value(0)).current;
  const scorePulse = useRef(new Animated.Value(1)).current;
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const availableWidth = width - insets.left - insets.right;
  const landscape = width > height && availableWidth >= 560;
  // Mostrar las flechas no desplaza ni reduce el campo durante una partida.
  const boardSize = Math.floor(Math.max(168, Math.min(420, availableWidth - 56,
    landscape ? Math.min(height - insets.top - insets.bottom - 124, availableWidth - 340)
      : Math.max(252, height - insets.top - insets.bottom - 358))));
  const cell = boardSize / game.size;
  const smallBoard = boardSize < 240 || (boardSize < 280 && fontScale > 1.05) || fontScale > 1.25 || landscape;
  const compact = boardSize < 320;
  const empty = songs.length === 0;
  const foodSong = songs[game.eaten];
  const lastSong = game.eaten > 0 ? songs[game.eaten - 1] : null;
  const targetSong = foodSong || lastSong;
  const progress = songs.length ? game.eaten / songs.length : 0;
  const readySongs = Object.values(preload).filter(status => status === 'ready').length;
  const loadingSongs = Object.values(preload).filter(status => status === 'loading').length;
  const previewAt = songPreviewPosition((lastSong || foodSong)?.duration || 0);
  const previewTime = `${Math.floor(previewAt / 60)}:${String(previewAt % 60).padStart(2, '0')}`;

  useEffect(() => {
    foodPulse.setValue(0);
    if (reducedMotion || game.status !== 'playing') return;
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(foodPulse, { toValue: 1, duration: 850, useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
      Animated.timing(foodPulse, { toValue: 0, duration: 850, useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [foodPulse, reducedMotion, game.status]);

  useEffect(() => {
    scorePulse.setValue(1);
    if (reducedMotion || !game.eaten) return;
    const animation = Animated.sequence([
      Animated.timing(scorePulse, { toValue: 1.16, duration: 120, useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
      Animated.spring(scorePulse, { toValue: 1, friction: 5, useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [game.eaten, reducedMotion, scorePulse]);

  const update = useCallback((next: typeof game) => { gameRef.current = next; setGame(next); }, []);
  const turn = useCallback((direction: Direction) => update(turnSnake(gameRef.current, direction)), [update]);
  const pause = useCallback(() => {
    swipe.current.reset();
    setTouchingBoard(false);
    if (gameRef.current.status === 'playing') update({ ...gameRef.current, status: 'paused', queuedDirections: [] });
  }, [update]);

  const start = useCallback(() => {
    if (!songs.length) return;
    clearPending();
    swipe.current.reset();
    setTouchingBoard(false);
    const current = gameRef.current;
    const next = current.status === 'lost' || current.status === 'won' ? createGame(songs.length) : current;
    update({ ...next, status: 'playing' });
  }, [clearPending, songs.length, update]);

  useEffect(() => {
    const app = AppState.addEventListener('change', state => { if (state !== 'active') pause(); });
    return () => app.remove();
  }, [pause]);

  useEffect(() => {
    if (game.status !== 'playing') return;
    const timer = setInterval(() => {
      const previous = gameRef.current;
      const next = stepSnake(previous);
      update(next);
      if (next.eaten > previous.eaten) void playEatenSong(songs[previous.eaten]);
    }, stepInterval(game.eaten, relaxed));
    return () => clearInterval(timer);
  }, [game.status, game.eaten, relaxed, songs, update, playEatenSong]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const keys: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const keydown = (event: KeyboardEvent) => {
      if (keys[event.key]) { event.preventDefault(); turn(keys[event.key]); }
      // Espacio conserva la activación nativa de los botones enfocados.
      if (event.code === 'Space' && !(event.target instanceof HTMLElement && event.target.closest('[role="button"], [role="switch"]'))) {
        event.preventDefault();
        if (!event.repeat) gameRef.current.status === 'playing' ? pause() : start();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [turn, pause, start]);

  const gestures = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => gameRef.current.status === 'playing',
    onStartShouldSetPanResponderCapture: () => gameRef.current.status === 'playing',
    onMoveShouldSetPanResponder: () => gameRef.current.status === 'playing',
    onPanResponderGrant: () => { swipe.current.reset(); setTouchingBoard(true); },
    onPanResponderMove: (_, { dx, dy, numberActiveTouches }) => {
      if (numberActiveTouches !== 1) { swipe.current.reset(dx, dy); return; }
      const direction = swipe.current.move(dx, dy);
      if (direction) turn(direction);
    },
    onPanResponderRelease: () => { swipe.current.reset(); setTouchingBoard(false); },
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderTerminate: pause,
  }), [turn, pause]);

  const directionButton = (direction: Direction, icon: keyof typeof Ionicons.glyphMap, label: string) => <Pressable
    accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: game.status !== 'playing' }}
    disabled={game.status !== 'playing'} onPress={() => turn(direction)}
    style={({ pressed }) => [styles.direction, { backgroundColor: pressed ? chrome.pressedSurface : chrome.sheetSurface, borderColor: chrome.border, opacity: game.status === 'playing' ? 1 : 0.4, transform: [{ translateY: pressed ? 2 : 0 }] }]}>
    <Ionicons name={icon} size={24} color={theme.colors.text} />
  </Pressable>;

  const restart = () => { clearPending(); swipe.current.reset(); setTouchingBoard(false); update(createGame(songs.length)); };
  const overlayTitle = empty ? 'Aquí falta música' : game.status === 'ready' ? 'Cómete la\nplaylist.' : game.status === 'paused' ? 'A tu ritmo.' : game.status === 'won' ? '¡Te la comiste!' : '¿Otra vuelta?';
  const statusLabel = empty ? 'Sin canciones' : game.status === 'playing' ? 'En juego' : game.status === 'paused' ? 'En pausa' : game.status === 'won' ? 'Completada' : game.status === 'lost' ? 'Fin de partida' : 'Todo listo';
  const stateCard = <View style={[styles.stateCard, smallBoard && styles.standaloneCard, compact && styles.compactCard, boardSize < 280 && { padding: 12, gap: 8 }]}>
    {game.status === 'ready' && !empty ? <SnakeCoverTrail songs={songs} color={theme.colors.primary} compact={compact} />
      : !empty && compact && (game.status === 'won' || game.status === 'lost') ? null : <View style={[styles.stateIcon, { borderColor: withOpacity(game.status === 'won' && !empty ? arcade.food : arcade.text, 0.22) }]}>
        <Ionicons name={empty ? 'musical-notes-outline' : game.status === 'paused' ? 'pause' : game.status === 'won' ? 'trophy-outline' : 'refresh'} size={28} color={game.status === 'won' && !empty ? arcade.food : arcade.text} />
      </View>}
    <Text accessibilityRole="header" style={[styles.overlayTitle, game.status === 'ready' && styles.welcomeTitle, compact && game.status === 'ready' && { fontSize: boardSize < 280 ? 26 : 30, lineHeight: boardSize < 280 ? 28 : 32 }]}>{overlayTitle}</Text>
    {!empty && (game.status === 'lost' || game.status === 'won') && <Text style={styles.resultScore}>{game.eaten}<Text style={styles.resultTotal}> / {songs.length}</Text></Text>}
    <Text style={styles.overlayCopy}>{empty ? 'Añade canciones a esta playlist para empezar.' : game.status === 'ready' ? 'Desliza para girar. Cada portada\ntiene su canción.' : game.status === 'paused' ? 'Toma aire. La siguiente portada te espera.' : game.status === 'won' ? 'Todas las canciones, bocado a bocado.' : 'Evita las paredes y tu propia cola.\nVuelve a intentarlo a tu ritmo.'}</Text>
    <Pressable accessibilityRole="button" onPress={empty ? onClose : start}
      style={({ pressed }) => [styles.start, { backgroundColor: theme.colors.primary, opacity: pressed ? 0.82 : 1, transform: [{ scale: pressed && !reducedMotion ? 0.98 : 1 }] }]}>
      <Ionicons name={empty ? 'arrow-back' : game.status === 'lost' || game.status === 'won' ? 'refresh' : 'play'} size={18} color={chrome.onPrimary} />
      <Text style={[styles.startText, { color: chrome.onPrimary }]}>{empty ? 'Volver a la playlist' : game.status === 'ready' ? 'Jugar' : game.status === 'paused' ? 'Continuar' : 'Jugar otra vez'}</Text>
      {!empty && game.status === 'ready' && <Text style={[styles.startCount, { color: chrome.onPrimary }]}>{songs.length} {songs.length === 1 ? 'tema' : 'temas'}</Text>}
    </Pressable>
  </View>;

  const header = <View style={styles.header}>
        <View style={[styles.gameBadge, { backgroundColor: chrome.primarySoft, borderColor: withOpacity(theme.colors.primary, 0.25) }]}>
          <Ionicons name="game-controller-outline" size={24} color={theme.colors.text} />
        </View>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.colors.text }]}>Gusanito</Text>
          <Text numberOfLines={1} style={[styles.playlistName, { color: theme.colors.textSecondary }]}>{playlistName}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Cerrar juego" onPress={onClose}
          style={({ pressed }) => [styles.close, { backgroundColor: pressed ? chrome.pressedSurface : chrome.mutedSurface }]}>
          <Ionicons name="close" size={23} color={theme.colors.text} />
        </Pressable>
      </View>;

  return <ScrollView scrollEnabled={!touchingBoard} showsVerticalScrollIndicator={false}
    style={{ flex: 1, backgroundColor: theme.flags?.useGlassmorphism ? theme.colors.black : theme.colors.background }}
    contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 20, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }}>
    <LinearGradient pointerEvents="none" colors={[withOpacity(theme.colors.primary, 0.1), 'transparent']} style={[StyleSheet.absoluteFill, { height: 340 }]} />
    <View style={[styles.content, { maxWidth: landscape ? 880 : 476 }]}>
      {!landscape && header}
      <View style={[styles.gameArea, landscape && styles.landscapeArea]}>
        <View style={[styles.console, { width: boardSize + 24 }]}>
          <View style={styles.consoleHeader}>
            <View accessible accessibilityLabel={`${game.eaten} de ${songs.length} canciones comidas`} accessibilityLiveRegion="polite" style={styles.scoreRow}>
              <Ionicons name="musical-notes" size={17} color={arcade.food} />
              <Animated.Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65} style={[styles.score, { transform: [{ scale: scorePulse }] }]}>{String(game.eaten).padStart(2, '0')}</Animated.Text>
              <Text numberOfLines={1} style={styles.scoreTotal}>/ {songs.length}</Text>
            </View>
            <View style={styles.rhythmBadge}>
              <Ionicons name={relaxed ? 'leaf-outline' : 'flash-outline'} size={12} color={arcade.muted} />
              <Text style={styles.consoleLabel}>{relaxed ? 'TRANQUILO' : 'CLÁSICO'}</Text>
            </View>
          </View>
          <View accessibilityRole="progressbar" accessibilityLabel="Playlist comida" accessibilityValue={{ min: 0, max: songs.length || 1, now: game.eaten }} style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress * 100}%`, backgroundColor: theme.colors.primary }]} />
          </View>
          <View {...gestures.panHandlers} testID="snake-board" accessible={game.status === 'playing'}
            accessibilityHint="Desliza para girar sin levantar el dedo. También puedes mostrar los botones de dirección."
            accessibilityLabel={`Tablero. Cabeza en columna ${game.body[0].x + 1}, fila ${game.body[0].y + 1}.${game.food ? ` Portada en columna ${game.food.x + 1}, fila ${game.food.y + 1}.` : ''}`}
            style={[styles.board, { width: boardSize, height: boardSize, ...(Platform.OS === 'web' ? { touchAction: 'none' } : {}) }]}>
            <SnakeGrid size={boardSize} cells={game.size} />
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Svg width={boardSize} height={boardSize}>
                <Polyline points={game.body.map(segment => `${(segment.x + 0.5) * cell},${(segment.y + 0.5) * cell}`).join(' ')} fill="none" stroke={theme.colors.primary} strokeWidth={cell - 7} strokeOpacity={0.7} strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
            </View>
            {game.body.map((segment, index) => <View key={index} testID={`snake-segment-${index}`} pointerEvents="none"
              style={{ position: 'absolute', left: segment.x * cell + 1.5, top: segment.y * cell + 1.5, width: cell - 3, height: cell - 3, borderRadius: index === 0 ? cell * 0.3 : 6, backgroundColor: theme.colors.primary, opacity: index === 0 || game.eaten >= index ? 1 : 0.85 - (index - game.eaten) * 0.15, overflow: 'hidden' }}>
              {index === 0 ? <SnakeHead size={cell - 3} color={theme.colors.primary} direction={game.direction} />
                : game.eaten >= index ? <AlbumArt coverArtId={songs[game.eaten - index]?.coverArt} size={cell - 3} borderRadius={6} iconSize={12} />
                  : <View style={[styles.segmentShine, { backgroundColor: withOpacity(arcade.text, 0.2) }]} />}
            </View>)}
            {game.food && foodSong && <View pointerEvents="none" testID="snake-food" style={{ position: 'absolute', left: game.food.x * cell, top: game.food.y * cell, width: cell, height: cell, alignItems: 'center', justifyContent: 'center' }}>
              <Animated.View style={[styles.foodHalo, { width: cell + 8, height: cell + 8, opacity: foodPulse.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.55] }), transform: [{ scale: foodPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] }) }] }]} />
              <View style={styles.foodCover}><AlbumArt coverArtId={foodSong.coverArt} size={cell - 6} borderRadius={4} iconSize={12} /></View>
            </View>}
            {game.status !== 'playing' && !smallBoard && <View style={[StyleSheet.absoluteFill, styles.overlay]}>{stateCard}</View>}
          </View>
          <View style={styles.consoleFooter}>
            <View style={styles.statusRow}><View style={[styles.statusDot, { backgroundColor: game.status === 'playing' ? arcade.food : arcade.muted }]} /><Text style={styles.consoleFootnote}>{statusLabel}</Text></View>
            <Ionicons name="headset-outline" size={14} color={arcade.muted} />
          </View>
        </View>
        <View style={[styles.sidebar, { maxWidth: landscape ? 340 : boardSize + 24 }, landscape && styles.landscapeSidebar]}>
          {landscape && header}
          {game.status !== 'playing' && smallBoard && stateCard}
          {!empty && <View style={styles.toolbar}>
              <Pressable accessibilityRole="switch" accessibilityLabel="Mostrar botones de dirección" accessibilityState={{ checked: showButtons }} onPress={() => setShowButtons(value => !value)}
                style={({ pressed }) => [styles.toolButton, styles.flex, { backgroundColor: showButtons ? chrome.primarySoft : chrome.mutedSurface, borderColor: showButtons ? withOpacity(theme.colors.primary, 0.5) : 'transparent', opacity: pressed ? 0.7 : 1 }]}>
                <Ionicons name="game-controller-outline" size={19} color={theme.colors.text} /><Text style={[styles.toolLabel, { color: theme.colors.text }]}>Flechas</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={game.status === 'paused' ? 'Continuar partida' : 'Pausar partida'} accessibilityState={{ disabled: game.status !== 'playing' && game.status !== 'paused' }} disabled={game.status !== 'playing' && game.status !== 'paused'} onPress={game.status === 'paused' ? start : pause}
                style={({ pressed }) => [styles.toolButton, styles.flex, { backgroundColor: pressed ? chrome.pressedSurface : chrome.mutedSurface, opacity: game.status === 'playing' || game.status === 'paused' ? 1 : 0.4 }]}>
                <Ionicons name={game.status === 'paused' ? 'play' : 'pause'} size={17} color={theme.colors.text} /><Text style={[styles.toolLabel, { color: theme.colors.text }]}>{game.status === 'paused' ? 'Seguir' : 'Pausa'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Reiniciar partida" onPress={restart} style={({ pressed }) => [styles.toolButton, { width: 46, backgroundColor: pressed ? chrome.pressedSurface : chrome.mutedSurface }]}>
                <Ionicons name="refresh-outline" size={21} color={theme.colors.text} />
              </Pressable>
            </View>}
            {!empty && showButtons && <View style={[styles.pad, { backgroundColor: chrome.mutedSurface, borderColor: chrome.border }]}>
              {directionButton('up', 'chevron-up', 'Girar arriba')}
              <View style={styles.padRow}>{directionButton('left', 'chevron-back', 'Girar a la izquierda')}<View style={styles.padCenter}><Ionicons name="musical-note" size={17} color={theme.colors.textSecondary} /></View>{directionButton('right', 'chevron-forward', 'Girar a la derecha')}</View>
              {directionButton('down', 'chevron-down', 'Girar abajo')}
            </View>}
          {targetSong && <View style={[styles.songCard, { backgroundColor: chrome.sheetSurface, borderColor: chrome.border }]}>
            <View style={styles.songRow}>
              <View style={[styles.targetCover, { borderColor: withOpacity(arcade.food, 0.5) }]}><AlbumArt coverArtId={targetSong.coverArt} size={52} borderRadius={10} iconSize={24} /></View>
              <View style={styles.flex}>
                <Text style={[styles.eyebrow, { color: theme.colors.textSecondary }]}>{foodSong ? 'SIGUIENTE BOCADO' : 'PLAYLIST COMPLETADA'}</Text>
                <Text numberOfLines={1} style={[styles.songTitle, { color: theme.colors.text }]}>{targetSong.title}</Text>
                <Text numberOfLines={1} style={[styles.artist, { color: theme.colors.textSecondary }]}>{targetSong.artist || 'Artista desconocido'}</Text>
              </View>
              <Ionicons name={foodSong ? 'scan-outline' : 'checkmark-circle-outline'} size={22} color={theme.colors.textSecondary} />
            </View>
            <View style={[styles.songFooter, { borderTopColor: chrome.border }]}>
              <Ionicons name={lastSong ? 'volume-medium-outline' : loadingSongs ? 'cloud-download-outline' : readySongs ? 'checkmark-circle-outline' : 'headset-outline'} size={14} color={theme.colors.textSecondary} />
              <Text numberOfLines={2} style={[styles.songFootnote, { color: theme.colors.textSecondary }]}>{lastSong ? `Último: ${lastSong.title} · ${previewTime}` : loadingSongs ? `Preparando música · ${readySongs} listas` : `Desde ${previewTime} (mitad) · ${readySongs} listas`}</Text>
            </View>
          </View>}
          {!empty && <>
            {!showButtons && <View style={styles.gestureHint}><Ionicons name="hand-left-outline" size={15} color={theme.colors.textSecondary} /><Text style={[styles.hintText, { color: theme.colors.textSecondary }]}>Desliza sin levantar el dedo</Text></View>}
            {game.status !== 'playing' && <View style={[styles.speedRow, { borderTopColor: chrome.border }]}>
              <Text style={[styles.speedLabel, { color: theme.colors.textSecondary }]}>Ritmo</Text>
              <View style={[styles.speedOptions, { backgroundColor: chrome.mutedSurface }]}>
                {([false, true] as const).map(calm => <Pressable key={String(calm)} accessibilityRole="button" accessibilityLabel={calm ? 'Velocidad tranquila' : 'Velocidad clásica'} accessibilityState={{ selected: relaxed === calm }} onPress={() => setRelaxed(calm)}
                  style={({ pressed }) => [styles.speedOption, { backgroundColor: relaxed === calm ? chrome.sheetSurface : 'transparent', borderColor: relaxed === calm ? chrome.border : 'transparent', opacity: pressed ? 0.7 : 1 }]}>
                  <Ionicons name={calm ? 'leaf-outline' : 'flash-outline'} size={14} color={relaxed === calm ? theme.colors.text : theme.colors.textSecondary} />
                  <Text style={[styles.speedText, { color: relaxed === calm ? theme.colors.text : theme.colors.textSecondary }]}>{calm ? 'Tranquilo' : 'Clásico'}</Text>
                </Pressable>)}
              </View>
            </View>}
          </>}
          {audioError && <View style={[styles.audioError, { backgroundColor: withOpacity(chrome.warning, 0.1) }]}><Ionicons name="volume-mute-outline" size={18} color={chrome.warning} /><Text accessibilityRole="alert" style={[styles.errorText, { color: chrome.warning }]}>{audioError}</Text></View>}
        </View>
      </View>
    </View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  content: { width: '100%', alignSelf: 'center' },
  flex: { flex: 1, minWidth: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 20 },
  gameBadge: { width: 46, height: 46, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: arcadeType.display, fontSize: 25, fontWeight: '800', letterSpacing: -0.6 },
  playlistName: { fontSize: 12, marginTop: 2 },
  gameArea: { alignItems: 'center', gap: 16 },
  landscapeArea: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center', gap: 20 },
  console: { padding: 11, paddingBottom: 0, borderRadius: 24, borderWidth: 1, borderColor: arcade.line, backgroundColor: arcade.field, shadowColor: '#000000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.24, shadowRadius: 20, elevation: 5 },
  consoleHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 5, paddingTop: 1, paddingBottom: 10 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  score: { color: arcade.text, fontFamily: arcadeType.counter, fontSize: 25, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 1 },
  scoreTotal: { color: arcade.muted, fontFamily: arcadeType.counter, fontSize: 13, flexShrink: 1 },
  rhythmBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  consoleLabel: { fontFamily: arcadeType.counter, color: arcade.muted, fontSize: 9, letterSpacing: 0.6 },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: arcade.line, marginBottom: 10, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 2 },
  board: { backgroundColor: arcade.field, borderRadius: 13, overflow: 'hidden' },
  segmentShine: { position: 'absolute', left: '20%', right: '20%', top: '16%', height: 3, borderRadius: 3 },
  foodHalo: { position: 'absolute', backgroundColor: arcade.food, borderRadius: 11 },
  foodCover: { borderWidth: 2, borderColor: arcade.food, borderRadius: 7, padding: 1, backgroundColor: arcade.field },
  consoleFooter: { minHeight: 33, paddingHorizontal: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  statusDot: { width: 5, height: 5, borderRadius: 3 },
  consoleFootnote: { fontSize: 10, color: arcade.muted, flexShrink: 1 },
  sidebar: { width: '100%', gap: 12 },
  landscapeSidebar: { flex: 1, minWidth: 0 },
  overlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(16, 25, 31, 0.91)' },
  stateCard: { alignSelf: 'center', width: '100%', maxWidth: 360, padding: 22, gap: 12, alignItems: 'center' },
  standaloneCard: { backgroundColor: arcade.raised, borderRadius: 22, borderWidth: 1, borderColor: arcade.line },
  compactCard: { padding: 16, gap: 10 },
  stateIcon: { width: 56, height: 56, borderRadius: 28, borderWidth: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: arcade.raised },
  overlayTitle: { color: arcade.text, fontFamily: arcadeType.display, fontSize: 28, fontWeight: '800', letterSpacing: -0.8, textAlign: 'center' },
  welcomeTitle: { fontSize: 38, lineHeight: 39, letterSpacing: -1.5 },
  overlayCopy: { color: arcade.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  resultScore: { color: arcade.food, fontFamily: arcadeType.counter, fontSize: 36, fontWeight: '700', fontVariant: ['tabular-nums'] },
  resultTotal: { color: arcade.muted, fontSize: 18 },
  start: { width: '100%', minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 15, gap: 8, marginTop: 2 },
  startText: { fontSize: 15, fontWeight: '800', flexShrink: 1 },
  startCount: { fontSize: 11, opacity: 0.8, marginLeft: 'auto', flexShrink: 1 },
  songCard: { borderWidth: 1, borderRadius: 19, padding: 12, paddingBottom: 10 },
  songRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  targetCover: { padding: 2, borderWidth: 1, borderRadius: 13 },
  eyebrow: { fontSize: 9, fontWeight: '700', letterSpacing: 1, marginBottom: 4 },
  songTitle: { fontSize: 15, fontWeight: '700', letterSpacing: -0.2 },
  artist: { fontSize: 12, marginTop: 3 },
  songFooter: { flexDirection: 'row', alignItems: 'center', gap: 6, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 9, marginTop: 10 },
  songFootnote: { fontSize: 11, lineHeight: 15, flex: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolButton: { minHeight: 46, paddingHorizontal: 8, paddingVertical: 10, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: 'transparent', borderRadius: 14 },
  toolLabel: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  gestureHint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 2 },
  hintText: { fontSize: 11, flexShrink: 1 },
  pad: { alignItems: 'center', gap: 5, borderRadius: 20, borderWidth: 1, padding: 12 },
  padRow: { flexDirection: 'row', gap: 5 },
  padCenter: { width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
  direction: { width: 50, height: 50, borderRadius: 14, borderWidth: 1, borderBottomWidth: 3, alignItems: 'center', justifyContent: 'center' },
  speedRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  speedLabel: { fontSize: 12 },
  speedOptions: { flexDirection: 'row', flexWrap: 'wrap', borderRadius: 14, padding: 3, gap: 2, flexShrink: 1 },
  speedOption: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 11, borderWidth: 1 },
  speedText: { fontSize: 11, fontWeight: '600' },
  audioError: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 12 },
  errorText: { fontSize: 12, lineHeight: 18, flex: 1 },
});
