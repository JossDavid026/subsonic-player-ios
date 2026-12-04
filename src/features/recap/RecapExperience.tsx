import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, Easing, PanResponder, Platform, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg from 'react-native-svg';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { PressingLines } from './CardArtwork';
import { RECAP_YEAR } from './availability';
import { RecapCards } from './RecapCards';
import { CountedMinutes, RecapButton, RecapCover, RecapMonths, recapMuted, recapText, type ArtworkResolver } from './RecapUI';
import { recapNumber, type RecapStats } from './recapData';
import { createRecapCards, recapInk, recapPaper, recapSteps, recapTitle, type RecapCard, type RecapStep } from './story';

const accent = '#FFD595';
const introPalette = { ground: '#372548', shadow: '#1B122B', accent };

function Intro({ ready, hasStats, wide, failed }: { ready: boolean; hasStats: boolean; wide: boolean; failed: boolean }) {
  return <View style={[styles.intro, wide && styles.introWide]}>
    <View style={styles.introCopy}>
      <Text style={styles.introYear}>{RECAP_YEAR}</Text>
      <Text accessibilityRole="header" style={[styles.introTitle, wide && styles.introTitleWide]}>{recapTitle}</Text>
      {(!failed || ready) && <Text style={recapText.body}>{hasStats
        ? 'Tu música dejó un rastro. Sigue los surcos para volver a escuchar el año en tus propios números.'
        : ready ? 'Todavía no hay escuchas de 2026 en este historial. Si escuchaste en otro dispositivo, abre esta experiencia con la misma cuenta y sincroniza.'
          : 'Preparando tu historial de escucha…'}</Text>}
      {!ready && !failed && <ActivityIndicator color={accent} style={{ alignSelf: 'flex-start' }} />}
    </View>
    <View style={styles.vinyl} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Svg width="100%" height="100%" viewBox="0 0 290 290">
        <PressingLines x={145} y={145} radius={138} color={accent} />
      </Svg>
      <View style={styles.vinylLabel}><Text style={styles.vinylMark}>S</Text></View>
    </View>
  </View>;
}

function RecapScene({ card, stats, wide, motion, progress, resolveArtwork }: {
  card: RecapCard; stats: RecapStats; wide: boolean; motion: boolean; progress: Animated.Value; resolveArtwork: ArtworkResolver;
}) {
  const { palette, rows, title, description, artwork, caption, headline, id } = card;
  const artist = id === 'artist';
  const time = id === 'time';
  const summary = id === 'summary';
  return <>
    <View style={styles.sceneHeading}>
      <Text accessibilityRole="header" style={[recapText.title, wide && styles.titleWide]}>{title}</Text>
      <Text style={[recapText.body, styles.description]}>{description}</Text>
    </View>
    {artist && <View style={[styles.artist, wide && styles.artistWide]}>
      <RecapCover artwork={artwork} resolve={resolveArtwork} size={wide ? 245 : 164} />
      <View style={styles.artistCopy}>
        <Text style={[styles.metricLabel, { color: palette.accent }]}>{caption}</Text>
        <Text style={[styles.artistName, wide && styles.titleWide]}>{headline}</Text>
      </View>
    </View>}
    {time && <View style={[styles.time, wide && styles.timeWide]}>
      <View style={styles.timeCopy}>
        {stats.totalSeconds >= 60 ? <CountedMinutes value={Math.floor(stats.totalSeconds / 60)} motion={motion}
          color={palette.accent} size={wide ? 100 : 74} /> :
          <Text style={[styles.smallTime, { color: palette.accent }]}>{headline}</Text>}
        <Text style={[styles.metricLabel, { color: recapPaper }]}>{caption}</Text>
        <Text style={recapText.body}>{rows?.[0].title} equivalentes</Text>
      </View>
      {card.months && <View style={styles.timeChart}><RecapMonths amounts={card.months} palette={palette} /></View>}
    </View>}
    {!time && !artist && rows && <View style={styles.rows}>
      {rows.map((row, index) => {
        const reveal = progress.interpolate({ inputRange: [index * 0.105, 0.58 + index * 0.105], outputRange: [0, 1], extrapolate: 'clamp' });
        return <Animated.View key={row.key} style={[styles.rankRow, { borderColor: `${palette.accent}56` },
          motion && { opacity: reveal, transform: [{ translateX: reveal.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }] }]}>
          {card.ranked && <Text style={[styles.rankNumber, { color: palette.accent }]}>{index + 1}</Text>}
          {card.ranked && row.artwork && <RecapCover artwork={row.artwork} resolve={resolveArtwork} size={wide ? 54 : 45} />}
          <View style={[styles.rowCopy, summary && styles.summaryRow]}>
            <Text style={[styles.rankName, summary && styles.summaryNumber, summary && { color: palette.accent }]}>{row.title}</Text>
            <Text style={[recapText.note, summary && styles.summaryLabel]}>{row.detail}</Text>
          </View>
        </Animated.View>;
      })}
    </View>}
    {summary && <View style={styles.method}>
      <Text style={recapText.note}>Una reproducción suma al alcanzar 30 segundos o la mitad de una canción corta. El historial conserva ese umbral, sin indicar si se oyó la canción completa.</Text>
      {stats.shortOnlyTracks > 0 && <Text style={recapText.note}>
        {stats.shortOnlyTracks === 1 ? '1 canción solo registró escuchas breves.' : `${recapNumber(stats.shortOnlyTracks)} canciones solo registraron escuchas breves.`} Su tiempo sí cuenta.
      </Text>}
      <Text style={recapText.note}>El resumen abarca las escuchas que Subsonic registró entre el 1 de enero y el 31 de diciembre de 2026.</Text>
    </View>}
  </>;
}

export function RecapExperience({ stats, onClose, resolveArtwork, canOpen, ready, syncing, error, refresh }: {
  stats: RecapStats;
  onClose: () => void;
  resolveArtwork: ArtworkResolver;
  canOpen: () => boolean;
  ready: boolean;
  syncing: boolean;
  error?: string | null;
  refresh?: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const viewport = width - insets.left - insets.right;
  const wide = viewport >= 760;
  const narrow = viewport < 385;
  const padding = narrow ? 15 : wide ? 34 : 22;
  const motion = !useReducedMotion();
  const cards = useMemo(() => createRecapCards(stats), [stats]);
  const steps = useMemo(() => recapSteps(cards), [cards]);
  const [requestedStep, setStep] = useState<RecapStep>('intro');
  const position = Math.max(0, steps.indexOf(requestedStep));
  const step = steps[position];
  const card = cards.find(item => item.id === step);
  const palette = card?.palette ?? introPalette;
  const scroll = useRef<ScrollView>(null);
  const progress = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [step]);

  useEffect(() => {
    if (!motion || step === 'cards') {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const reveal = Animated.timing(progress, { toValue: 1, duration: 570, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' });
    reveal.start();
    return () => reveal.stop();
  }, [step, motion, progress]);

  const move = (direction: -1 | 1) => {
    const current = steps[position + direction];
    if (current && canOpen()) setStep(current);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 22 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.8,
    onPanResponderRelease: (_, gesture) => {
      if (Math.abs(gesture.dx) > 58) moveRef.current(gesture.dx < 0 ? 1 : -1);
    },
  }), []);

  useEffect(() => {
    if (Platform.OS !== 'web' || step === 'cards') return;
    const keypress = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || !['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
      event.preventDefault();
      moveRef.current(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', keypress);
    return () => window.removeEventListener('keydown', keypress);
  }, [step]);

  return <LinearGradient colors={[palette.ground, palette.shadow, recapInk]} start={{ x: 0.95, y: 0 }} end={{ x: 0, y: 1 }}
    style={[styles.root, { paddingLeft: insets.left, paddingRight: insets.right }]}>
    <StatusBar barStyle="light-content" />
    <View style={[styles.header, { paddingTop: insets.top + 6, paddingHorizontal: padding }]}>
      <RecapButton label="Volver a Inicio" icon="close" iconOnly onPress={onClose} accent={palette.accent} />
      <View style={styles.headerCopy}>
        <Text style={styles.brand}>SUBSONIC PLAYER</Text>
        {steps.length > 1 && <View accessible accessibilityLabel={`Parte ${position + 1} de ${steps.length}`} style={styles.progress}>
          {steps.map((item, index) => <View key={item} style={[styles.segment, {
            backgroundColor: index <= position ? palette.accent : '#907E99',
          }]} />)}
        </View>}
      </View>
      {refresh && <RecapButton label={syncing ? 'Sincronizando escuchas' : 'Sincronizar escuchas'} icon="refresh" iconOnly
        disabled={syncing} onPress={refresh} />}
    </View>
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={{ paddingHorizontal: padding, paddingTop: 18, paddingBottom: 20 }}
      keyboardShouldPersistTaps="handled">
      <View style={styles.main} {...(step !== 'cards' && Platform.OS !== 'web' ? swipe.panHandlers : {})}>
        {error && <Text accessibilityLiveRegion="polite" style={[recapText.note, styles.notice]}>{error}</Text>}
        <Animated.View style={[styles.scene, motion && step !== 'cards' && {
          opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }),
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }],
        }]}>
          {step === 'intro' ? <Intro ready={ready && (!syncing || steps.length > 1)} failed={!!error} hasStats={steps.length > 1} wide={wide} /> :
            step === 'cards' ? <RecapCards cards={cards} previewWidth={Math.min(viewport - 2 * padding - 4, wide && height > 720 ? 345 : 300)}
              resolveArtwork={resolveArtwork} canExport={canOpen} /> :
            card && <RecapScene card={card} stats={stats} wide={wide} progress={progress} motion={motion}
              resolveArtwork={resolveArtwork} />}
        </Animated.View>
      </View>
    </ScrollView>
    {steps.length > 1 && <View style={[styles.footer, { paddingHorizontal: padding, paddingBottom: Math.max(9, insets.bottom) }]}>
      <View style={styles.footerNav}>
        {position > 0 && <RecapButton label="Anterior" icon="chevron-back" iconOnly={narrow} onPress={() => move(-1)} />}
        <View style={styles.spacer} />
        {position === steps.length - 1 ? <RecapButton label="Volver al comienzo" icon="refresh" onPress={() => { if (canOpen()) setStep('intro'); }} /> :
          <RecapButton label={position === 0 ? 'Empezar' : position === steps.length - 2 ? 'Ver tarjetas' : 'Siguiente'}
            primary icon={position === 0 ? 'play' : 'arrow-forward'} accent={palette.accent} onPress={() => move(1)} />}
      </View>
    </View>}
  </LinearGradient>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 8 },
  headerCopy: { flex: 1, minWidth: 0, gap: 7 },
  brand: { fontSize: 11, letterSpacing: 2.2, fontWeight: '800', color: recapPaper },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  segment: { flex: 1, height: 3, borderRadius: 2 },
  scroll: { flex: 1 },
  main: { width: '100%', maxWidth: 920, alignSelf: 'center', gap: 12, minWidth: 0 },
  scene: { gap: 18, minWidth: 0 },
  sceneHeading: { gap: 8 },
  description: { maxWidth: 560 },
  titleWide: { fontSize: 51 },
  intro: { paddingVertical: 16, gap: 18, alignItems: 'flex-start' },
  introWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 460, gap: 34 },
  introCopy: { flexShrink: 1, maxWidth: 490, gap: 9, minWidth: 0 },
  introYear: { color: accent, fontSize: 15, fontWeight: '800', letterSpacing: 4 },
  introTitle: { color: recapPaper, fontFamily: 'serif', fontSize: 56, fontWeight: '700', letterSpacing: -1.8 },
  introTitleWide: { fontSize: 77 },
  vinyl: { width: '88%', maxWidth: 370, alignSelf: 'center', aspectRatio: 1, flexShrink: 0,
    borderRadius: 999, justifyContent: 'center', alignItems: 'center', backgroundColor: '#1D1328', overflow: 'hidden',
    borderWidth: 1, borderColor: '#AB8D695F' },
  vinylLabel: { position: 'absolute', justifyContent: 'center', alignItems: 'center', width: '22%', height: '22%',
    borderRadius: 999, backgroundColor: accent, borderWidth: 3, borderColor: '#A8624D' },
  vinylMark: { color: recapInk, fontSize: 24, fontFamily: 'serif', fontWeight: '700' },
  notice: { backgroundColor: '#170E24', borderColor: '#A483A8', borderWidth: 1, padding: 10, borderRadius: 8 },
  artist: { gap: 16, alignItems: 'flex-start' },
  artistWide: { flexDirection: 'row', alignItems: 'center', gap: 24 },
  artistCopy: { gap: 5, flexShrink: 1, minWidth: 0 },
  artistName: { fontFamily: 'serif', fontSize: 39, fontWeight: '700', color: recapPaper },
  time: { gap: 16 },
  timeWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 24 },
  timeCopy: { minWidth: 0, flexShrink: 1 },
  timeChart: { flexGrow: 1, maxWidth: 510 },
  smallTime: { fontSize: 63, fontFamily: 'serif', fontWeight: '700' },
  metricLabel: { fontSize: 17, fontWeight: '700' },
  rows: { gap: 7 },
  rankRow: { minHeight: 60, padding: 9, backgroundColor: '#160E25A8', borderWidth: 1,
    borderRadius: 8, flexDirection: 'row', gap: 11, alignItems: 'center' },
  rankNumber: { fontSize: 24, fontFamily: 'serif', minWidth: 20, textAlign: 'center' },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  rankName: { fontSize: 17, lineHeight: 22, fontWeight: '800', color: recapPaper },
  summaryRow: { flexDirection: 'row', gap: 11, alignItems: 'baseline' },
  summaryNumber: { minWidth: 70, fontSize: 25, lineHeight: 28, fontFamily: 'serif', fontWeight: '700', flexShrink: 1 },
  summaryLabel: { flex: 1, color: recapMuted },
  method: { gap: 8 },
  footer: { backgroundColor: '#140D22E8', borderTopWidth: 1, borderColor: '#A283AD55', paddingTop: 9 },
  footerNav: { width: '100%', maxWidth: 920, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8 },
  spacer: { flex: 1 },
});
