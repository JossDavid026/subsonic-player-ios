import React, { forwardRef, useId } from 'react';
import Svg, { Circle, Defs, G, Image, Line, LinearGradient, Rect, Stop, Text } from 'react-native-svg';
import { RECAP_YEAR } from './availability';
import { cardFormats, cardTextLines, type CardFormat } from './cardLayout';
import { recapPaper, type RecapCard, type RecapRow } from './story';

const serif = 'serif';
const sans = 'sans-serif';
export const artworkKey = ({ source, cover }: { source: string; cover: string }) => JSON.stringify([source, cover]);

function PrintText({ value, x, y, size, width, lines = 1, anchor, color = recapPaper, display = false }: {
  value: string; x: number; y: number; size: number; width: number; lines?: number;
  anchor?: 'middle' | 'start'; color?: string; display?: boolean;
}) {
  return cardTextLines(value, size, width, lines).map((line, index) =>
    <Text key={index} x={x} y={y + index * (size * 1.13)} fill={color} fontSize={size}
      fontWeight={display ? '700' : '600'} fontFamily={display ? serif : sans} textAnchor={anchor}>{line}</Text>
  );
}

function Sleeve({ x, y, size, uri, color }: {
  x: number; y: number; size: number; uri?: string; color: string;
}) {
  return <G>
    <Rect x={x} y={y} width={size} height={size} fill="#171022" />
    <Circle cx={x + size / 2} cy={y + size / 2} r={size * 0.36} fill="none" stroke={color} strokeOpacity={0.65} />
    <Circle cx={x + size / 2} cy={y + size / 2} r={size * 0.24} fill="none" stroke={color} strokeOpacity={0.38} />
    <Circle cx={x + size / 2} cy={y + size / 2} r={size * 0.06} fill={color} />
    {uri && <Image x={x} y={y} width={size} height={size} href={uri} preserveAspectRatio="xMidYMid slice" />}
    <Rect x={x + 0.5} y={y + 0.5} width={size - 1} height={size - 1} fill="none" stroke={color} strokeOpacity={0.45} />
  </G>;
}

export function PressingLines({ x, y, radius, color }: { x: number; y: number; radius: number; color: string }) {
  return <G fill="none" stroke={color}>
    {Array.from({ length: 11 }, (_, index) => <Circle key={index} cx={x} cy={y}
      r={radius * (0.4 + index * 0.06)} strokeWidth={index % 4 === 0 ? 1 : 0.5}
      opacity={index % 4 === 0 ? 0.36 : 0.21} />)}
    <Circle cx={x} cy={y} r={radius * 0.27} strokeWidth={0.7} opacity={0.5} />
    <Circle cx={x} cy={y} r={radius * 0.04} fill={color} stroke="none" opacity={0.8} />
  </G>;
}

function PressedMonths({ values, y, height, color }: { values: number[]; y: number; height: number; color: string }) {
  const max = Math.max(1, ...values);
  return <G>
    <Line x1={25} x2={335} y1={y} y2={y} stroke={color} strokeOpacity={0.4} />
    {values.map((value, index) => {
      const bar = value ? Math.max(2, (value / max) * height) : 1;
      const x = 29 + index * 26;
      return <G key={index}>
        <Rect x={x} y={y - bar} width={15} height={bar} rx={1} fill={color} opacity={value > 0 ? 0.82 : 0.3} />
        <Text x={x + 7.5} y={y + 15} textAnchor="middle" fontFamily={sans} fontSize={8} fill={color}>{'EFMAMJJASOND'[index]}</Text>
      </G>;
    })}
  </G>;
}

function PrintRows({ card, square, covers }: { card: RecapCard; square: boolean; covers: ReadonlyMap<string, string> }) {
  const { rows = [], ranked, palette: { accent } } = card;
  const start = square ? 96 : 160;
  const spacing = square ? 44 : 77;
  const artworkSize = square ? 34 : 54;
  return rows.map((row: RecapRow, index) => {
    const y = start + index * spacing;
    const summary = card.id === 'summary';
    const hasSleeve = Boolean(row.artwork) && ranked;
    const titleX = ranked ? hasSleeve ? 56 + artworkSize : 49 : 26;
    const detailX = summary ? 99 : titleX;
    const titleSize = summary ? Math.min(square ? 19 : 31, 85 / Math.max(row.title.length, 1)) : square ? 14 : 19;
    const titleWidth = summary ? 67 : 330 - titleX;
    return <G key={row.key}>
      <Line x1={25} x2={335} y1={y} y2={y} stroke={accent} strokeOpacity={0.34} />
      {ranked && <Text x={26} y={y + (square ? 22 : 36)} fontSize={square ? 13 : 20} fontFamily={serif}
        fill={accent}>{index + 1}</Text>}
      {hasSleeve && row.artwork && <Sleeve x={50} y={y + (square ? 5 : 11)} size={artworkSize}
        uri={covers.get(artworkKey(row.artwork))} color={accent} />}
      <PrintText value={row.title} x={titleX} y={y + (square ? 18 : 30)} size={titleSize}
        width={titleWidth} color={summary ? accent : recapPaper} display />
      <PrintText value={row.detail} x={detailX} y={y + (summary ? square ? 19 : 31 : square ? 34 : 53)}
        size={square ? 10.5 : 14} width={331 - detailX} color={accent} lines={summary ? 2 : 1} />
    </G>;
  });
}

export const CardArtwork = forwardRef<Svg, {
  card: RecapCard; format: CardFormat; width: number; covers: ReadonlyMap<string, string>;
}>(function CardArtwork({ card, format, width, covers }, ref) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradient = `ink${id}`;
  const square = format === 'square';
  const height = cardFormats[format].layoutHeight;
  const { palette: { ground, shadow, accent }, headline, caption, artwork, months } = card;
  const artist = card.id === 'artist';
  const time = card.id === 'time';
  const titleSize = square ? 21 : 24;
  const artistSize = square ? 22 : 32;

  return <Svg ref={ref} width={width} height={width * height / 360} viewBox={`0 0 360 ${height}`}>
    <Defs>
      <LinearGradient id={gradient} x1="0%" y1="0%" x2="100%" y2="100%">
        <Stop offset="0" stopColor={ground} /><Stop offset="1" stopColor={shadow} />
      </LinearGradient>
    </Defs>
    <Rect width={360} height={height} fill={`url(#${gradient})`} />
    <Rect x={12} y={12} width={336} height={height - 24} fill="none" stroke={accent} strokeOpacity={0.48} strokeWidth={0.8} />
    <PressingLines x={300} y={square ? 4 : 32} radius={square ? 85 : 129} color={accent} />
    <Text x={25} y={square ? 37 : 47} fontSize={10} fontFamily={sans} fontWeight="700" letterSpacing={2.6} fill={accent}>SUBSONIC PLAYER</Text>
    <Text x={335} y={square ? 37 : 47} fontSize={14} fontFamily={serif} textAnchor="end" fill={recapPaper}>{RECAP_YEAR}</Text>
    <PrintText value={card.title} x={25} y={square ? 77 : 118} size={titleSize} width={308} display />
    {artist && <>
      <Sleeve x={square ? 28 : 77} y={square ? 105 : 156} size={square ? 122 : 206}
        uri={artwork && covers.get(artworkKey(artwork))} color={accent} />
      <PrintText value={headline ?? ''} x={square ? 166 : 25} y={square ? 141 : 411} size={artistSize}
        width={square ? 167 : 310} lines={3} display />
      <PrintText value={caption ?? ''} x={square ? 166 : 25} y={square ? 231 : 540} size={square ? 12 : 17}
        width={square ? 167 : 310} lines={2} color={accent} />
    </>}
    {time && <>
      <PressingLines x={180} y={square ? 151 : 263} radius={square ? 67 : 122} color={accent} />
      <PrintText value={headline ?? ''} x={180} y={square ? 167 : 282} size={square ? 48 : 60}
        width={305} anchor="middle" display />
      <PrintText value={caption ?? ''} x={180} y={square ? 195 : 324} size={square ? 13 : 18}
        width={300} anchor="middle" color={accent} />
      <PrintText value={`${card.rows?.[0]?.title} equivalentes`} x={180} y={square ? 227 : 377} size={square ? 12 : 16}
        width={300} anchor="middle" />
    </>}
    {!time && !artist && <PrintRows card={card} square={square} covers={covers} />}
    {months && (time || !square) && <PressedMonths values={months} y={square ? 295 : 566}
      height={square ? 47 : time ? 106 : 67} color={accent} />}
    <Line x1={25} x2={335} y1={height - 33} y2={height - 33} stroke={accent} strokeOpacity={0.45} />
    <Text x={25} y={height - 20} fontSize={8.5} fontFamily={sans} letterSpacing={1.4} fill={accent}>ESCUCHAS REGISTRADAS</Text>
    <Text x={335} y={height - 20} fontSize={8.5} fontFamily={sans} textAnchor="end" letterSpacing={1.4} fill={accent}>
      {square ? '1:1' : '9:16'}
    </Text>
  </Svg>;
});
