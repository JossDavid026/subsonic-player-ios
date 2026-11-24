import React, { memo, useId } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import { AlbumArt } from '../../components/AlbumArt';
import { withOpacity } from '../../theme/chrome';
import type { Song } from '../../types';
import type { Direction } from './engine';

// El campo conserva su contraste incluso con temas claros o transparentes.
export const arcade = {
  field: '#10191f',
  raised: '#1c2a32',
  line: '#354750',
  text: '#f4f7f8',
  muted: '#a2b4bd',
  food: '#ffd08a',
};

export const arcadeType = {
  display: Platform.select({ android: 'sans-serif-condensed', ios: 'System', default: 'system-ui' }),
  counter: Platform.select({ android: 'monospace', ios: 'Menlo', default: 'monospace' }),
};

const rotation: Record<Direction, string> = { right: '0deg', down: '90deg', left: '180deg', up: '-90deg' };

export const SnakeHead = memo(function SnakeHead({ size, color, direction = 'right' }: { size: number; color: string; direction?: Direction }) {
  return <LinearGradient
    colors={[withOpacity(arcade.text, 0.26), 'transparent']}
    style={{ width: size, height: size, backgroundColor: color, borderRadius: size * 0.34, overflow: 'hidden', transform: [{ rotate: rotation[direction] }] }}>
    <View style={{ position: 'absolute', left: size * 0.16, top: size * 0.14, width: size * 0.26, height: size * 0.12, borderRadius: size, backgroundColor: withOpacity(arcade.text, 0.22) }} />
    {[0.19, 0.58].map(top => <View key={top} style={{ position: 'absolute', right: size * 0.17, top: size * top, width: size * 0.25, height: size * 0.25, borderRadius: size, backgroundColor: arcade.text, alignItems: 'flex-end', justifyContent: 'center', paddingRight: size * 0.025 }}>
      <View style={{ width: size * 0.12, height: size * 0.15, borderRadius: size, backgroundColor: arcade.field }} />
    </View>)}
  </LinearGradient>;
});

export const SnakeGrid = memo(function SnakeGrid({ size, cells }: { size: number; cells: number }) {
  const patternId = `snake-grid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const cell = size / cells;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <LinearGradient colors={[arcade.raised, arcade.field]} style={StyleSheet.absoluteFill} />
    <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
      <Defs>
        <Pattern id={patternId} width={cell} height={cell} patternUnits="userSpaceOnUse">
          <Rect width={cell} height={cell} fill="none" stroke={arcade.line} strokeWidth={0.65} strokeOpacity={0.6} />
          <Circle cx={cell / 2} cy={cell / 2} r={0.85} fill={arcade.muted} opacity={0.3} />
        </Pattern>
      </Defs>
      <Rect width={size} height={size} fill={`url(#${patternId})`} />
    </Svg>
  </View>;
});

/** La misma cabeza y las mismas portadas del tablero, a escala de bienvenida. */
export const SnakeCoverTrail = memo(function SnakeCoverTrail({ songs, color, compact = false }: { songs: Song[]; color: string; compact?: boolean }) {
  const size = compact ? 32 : 42;
  const covers = songs.slice(0, 3);
  return <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size * 4.4, height: size * 1.8, alignSelf: 'center' }}>
    <View style={{ position: 'absolute', left: size * 0.4, top: size * 0.67, width: size * 3.1, height: size * 0.5, borderRadius: size, backgroundColor: withOpacity(color, 0.42), transform: [{ rotate: '-8deg' }] }} />
    {covers.map((song, index) => <View key={`${song.id}-${index}`} style={{ position: 'absolute', left: index * size * 0.86, top: size * (0.66 - index * 0.16), padding: 2, borderRadius: 11, borderWidth: 1, borderColor: withOpacity(arcade.text, 0.23), backgroundColor: arcade.raised, transform: [{ rotate: `${-16 + index * 9}deg` }] }}>
      <AlbumArt coverArtId={song.coverArt} size={size} borderRadius={7} iconSize={18} />
    </View>)}
    <View style={{ position: 'absolute', right: 0, top: 0, transform: [{ rotate: '-8deg' }] }}>
      <SnakeHead size={size * 1.4} color={color} />
    </View>
  </View>;
});
