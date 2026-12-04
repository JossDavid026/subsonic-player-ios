import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle } from 'react-native-svg';
import type { WidgetStyle } from '../widgets/designs';

interface WidgetPreviewProps {
    design: WidgetStyle;
    primary: string;
    artwork?: string | null;
    title?: string;
    artist?: string;
}

// Las mismas mezclas del renderer nativo: superficie oscura y acento legible.
function mix(hex: string, target: number, amount: number): string {
    const normalized = hex.replace('#', '');
    const expanded = normalized.length === 3 ? normalized.split('').map(c => c + c).join('') : normalized;
    const value = /^[0-9a-f]{6}$/i.test(expanded) ? expanded : '8de0bc';
    return '#' + [0, 2, 4].map(offset => Math.round(parseInt(value.slice(offset, offset + 2), 16) * (1 - amount) + target * amount).toString(16).padStart(2, '0')).join('');
}

/** Miniaturas del diseño; toda la tarjeta exterior es el único control táctil. */
export function WidgetPreview({ design, primary, artwork, title = 'Tu canción', artist = 'Tu artista' }: WidgetPreviewProps) {
    const [availableWidth, setAvailableWidth] = useState(140);
    const square = design === 'artwork_square' || design === 'album_stack';
    const pill = design === 'album_pill';
    const compact = pill || design === 'artwork_strip' || design === 'style_d';
    const canvasWidth = square ? 224 : pill ? 224 : 340;
    const canvasHeight = square ? 244 : compact ? 80 : 208;
    const scale = Math.min(availableWidth / canvasWidth, 156 / canvasHeight);
    const accent = mix(primary, 255, 0.25);
    const surface = mix(primary, 0, 0.86);
    const titleColor = design === 'lyrics' ? '#FFFFFF' : mix(accent, 255, 0.3);
    const photoBackground = ['lyrics', 'artwork_square', 'vinyl_wide', 'artwork_strip', 'style_a', 'style_b', 'style_c', 'style_d'].includes(design);

    const cover = (width: number, height: number, radius: number) => (
        <View style={{ width, height, borderRadius: radius, overflow: 'hidden', backgroundColor: mix(primary, 0, 0.65), alignItems: 'center', justifyContent: 'center' }}>
            {artwork ? <Image source={{ uri: artwork }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Ionicons name="musical-notes" size={Math.min(width, height) * 0.4} color={accent} />}
        </View>
    );
    const metadata = (center = false) => (
        <View style={{ flex: 1, justifyContent: 'center', minWidth: 0 }}>
            <Text numberOfLines={1} allowFontScaling={false} style={{ color: titleColor, fontSize: 16, fontWeight: '600', textAlign: center ? 'center' : 'left' }}>{title}</Text>
            <Text numberOfLines={1} allowFontScaling={false} style={{ color: '#DDE8E3', fontSize: 12, marginTop: 3, textAlign: center ? 'center' : 'left' }}>{artist}</Text>
        </View>
    );
    const button = (name: 'play' | 'play-skip-back' | 'play-skip-forward', large = false) => (
        <View style={{ width: large ? 52 : 42, height: large ? 52 : 42, borderRadius: 32, backgroundColor: accent, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={name} size={large ? 27 : 22} color={surface} />
        </View>
    );
    const controls = () => <View style={styles.controls}>{button('play-skip-back')}{button('play', true)}{button('play-skip-forward')}</View>;
    const modes = () => <View style={styles.modes}><Ionicons name="repeat" size={24} color={accent} /><Ionicons name="shuffle" size={24} color="#BBC9C4" /></View>;
    const progress = () => <View style={styles.progress}><View style={{ width: '58%', height: '100%', backgroundColor: accent, borderRadius: 4 }} /></View>;

    let content: React.ReactNode;
    switch (design) {
        case 'lyrics':
            content = <View style={{ flex: 1, paddingHorizontal: 12, paddingVertical: 8 }}>
                <View style={[styles.row, { gap: 8, height: 32 }]}>{artwork ? cover(32, 32, 8) : null}<View style={{ flex: 1 }}>
                    <Text numberOfLines={1} allowFontScaling={false} style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>{title}</Text>
                    <Text numberOfLines={1} allowFontScaling={false} style={{ color: '#DDE8E3', fontSize: 11, marginTop: 2 }}>{artist}</Text>
                </View></View>
                <View style={{ flex: 1, justifyContent: 'center', paddingVertical: 6 }}><Text allowFontScaling={false} numberOfLines={3} style={{ color: '#FFFFFF', fontSize: 28, fontWeight: '600' }}>Tu música, verso a verso</Text></View>
                <View style={[styles.row, { gap: 8 }]}><Text allowFontScaling={false} style={styles.lyricTime}>0:58</Text><View style={{ flex: 1 }}>{progress()}</View><Text allowFontScaling={false} style={styles.lyricTime}>3:37</Text></View>
                <View style={[styles.row, { height: 48, justifyContent: 'space-evenly' }]}>
                    <Ionicons name="shuffle" size={24} color="#DDE8E3" /><Ionicons name="play-skip-back" size={24} color="#FFFFFF" />
                    <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: accent, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="pause" size={24} color={surface} /></View>
                    <Ionicons name="play-skip-forward" size={24} color="#FFFFFF" /><Ionicons name="repeat" size={24} color="#DDE8E3" />
                </View>
            </View>;
            break;
        case 'album_pill':
            content = <><View style={{ position: 'absolute', right: 6, top: 6 }}>{cover(174, 68, 34)}</View><View style={{ position: 'absolute', left: 8, top: 14 }}>{button('play', true)}</View></>;
            break;
        case 'artwork_square':
            content = <View style={styles.square}><View style={{ width: '100%', height: 48 }}>{metadata(true)}</View><View style={{ flex: 1 }} />{controls()}{modes()}<View style={{ flex: 1 }} />{progress()}</View>;
            break;
        case 'album_stack':
            content = <View style={styles.square}>{cover(200, 112, 32)}<View style={{ height: 52, width: '100%' }}>{metadata(true)}</View>{controls()}</View>;
            break;
        case 'vinyl_wide':
            content = <View style={styles.padded}><View style={styles.topRow}>{metadata()}<View style={{ width: 112, height: 112, padding: 8 }}>{cover(96, 96, 48)}<Svg width={112} height={112} style={StyleSheet.absoluteFill}><Circle cx={56} cy={56} r={53} fill="none" stroke={accent} strokeOpacity={0.25} strokeWidth={5} /><Circle cx={56} cy={56} r={53} fill="none" stroke={accent} strokeWidth={5} strokeDasharray="193 333" rotation={-90} origin="56,56" /></Svg></View></View><View style={styles.bottomRow}>{button('play', true)}<View style={{ flex: 1 }} />{modes()}{button('play-skip-back')}{button('play-skip-forward')}</View></View>;
            break;
        case 'album_wide':
            content = <View style={[styles.padded, styles.row]}><View style={{ flex: 1, paddingRight: 12 }}><Ionicons name="musical-note" size={24} color={accent} />{metadata(true)}{controls()}</View>{cover(100, 176, 40)}</View>;
            break;
        case 'artwork_strip':
            content = <View style={{ flex: 1, padding: 12 }}><View style={[styles.row, { flex: 1, gap: 12 }]}>{metadata()}{controls()}</View>{progress()}</View>;
            break;
        case 'style_a':
            content = <View style={[styles.padded, styles.row, { gap: 14 }]}>{cover(92, 92, 46)}<View style={{ flex: 1 }}>{metadata()}{controls()}</View></View>;
            break;
        case 'style_b':
            content = <View style={[styles.padded, { justifyContent: 'flex-end' }]}><View style={[styles.row, { gap: 12 }]}>{metadata()}{controls()}</View></View>;
            break;
        case 'style_c':
            content = <View style={styles.padded}><View style={styles.topRow}>{metadata()}{cover(80, 80, 18)}</View><View style={{ alignItems: 'flex-end' }}>{controls()}</View></View>;
            break;
        default:
            content = <View style={[styles.row, { flex: 1, padding: 10, gap: 10 }]}>{cover(46, 46, 12)}{metadata()}{controls()}</View>;
    }

    return (
        <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden pointerEvents="none" onLayout={event => setAvailableWidth(event.nativeEvent.layout.width)} style={styles.stage}>
            <View style={{ position: 'absolute', width: canvasWidth, height: canvasHeight, left: (availableWidth - canvasWidth) / 2, top: (156 - canvasHeight) / 2, transform: [{ scale }], borderRadius: pill ? 40 : 28, backgroundColor: surface, overflow: 'hidden' }}>
                {photoBackground && artwork && <Image source={{ uri: artwork }} style={StyleSheet.absoluteFill} resizeMode="cover" blurRadius={design === 'vinyl_wide' ? 12 : design === 'lyrics' ? 2 : 0} />}
                {photoBackground && artwork && <View style={[StyleSheet.absoluteFill, { backgroundColor: design === 'lyrics' ? 'rgba(0,0,0,0.65)' : 'rgba(0,0,0,0.6)' }]} />}
                {design === 'lyrics' && artwork && <LinearGradient colors={['transparent', 'rgba(0,0,0,0.35)']} locations={[0.3, 1]} style={StyleSheet.absoluteFill} />}
                {content}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    stage: { width: '100%', height: 156, overflow: 'hidden' },
    lyricTime: { color: '#DDE8E3', fontSize: 10, fontWeight: '500' },
    padded: { flex: 1, padding: 16 },
    row: { flexDirection: 'row', alignItems: 'center' },
    square: { flex: 1, padding: 12, alignItems: 'center' },
    controls: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', height: 56 },
    modes: { flexDirection: 'row', gap: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, height: 48 },
    topRow: { flexDirection: 'row', flex: 1, alignItems: 'center', gap: 16 },
    bottomRow: { flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 8 },
    progress: { height: 4, width: '100%', backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 4, marginTop: 4 },
});
