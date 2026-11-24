import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store/themeStore';
import { usePlayerStore } from '../store/playerStore';
import { useWidgetStore } from '../store/widgetStore';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';
import { getThemeChrome } from '../theme/chrome';
import { widgetDesigns } from '../widgets/designs';
import { WidgetPreview } from './WidgetPreview';

export function WidgetPicker() {
    const theme = useThemeStore(state => state.currentTheme);
    const song = usePlayerStore(state => state.player.currentSong);
    const { widgetStyle, setWidgetStyle } = useWidgetStore();
    const [width, setWidth] = useState(0);
    const chrome = getThemeChrome(theme);
    const columns = width >= 330 ? 2 : 1;
    const art = song?.coverArt;
    const artwork = art && /^(file:|content:|\/)/.test(art) ? art : song ? CacheManager.getCoverArtUri(art, subsonicApi.getCoverArtUrl(art, 400)) : null;

    return (
        <View style={[styles.section, { borderTopColor: chrome.border }]}>
            <View style={styles.heading}><Text style={[styles.title, { color: theme.colors.text }]}>Widgets</Text><Text style={{ color: theme.colors.textSecondary, fontSize: 13 }}>{widgetDesigns.length} diseños</Text></View>
            <Text style={[styles.explanation, { color: theme.colors.textSecondary }]}>
                {Platform.OS === 'ios' ? 'Los widgets de pantalla de inicio están disponibles en Android.' : 'El diseño se aplica a todos tus widgets. La portada y el color siguen tu música y tu tema.'}
            </Text>
            <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={styles.grid}>
                {widgetDesigns.map(design => {
                    const selected = widgetStyle === design.id;
                    return (
                        <Pressable key={design.id} accessibilityRole="radio" accessibilityLabel={`${design.name}. Tamaño recomendado ${design.size}. ${design.description}`}
                            accessibilityState={{ checked: selected, disabled: Platform.OS === 'ios' }} aria-checked={selected} disabled={Platform.OS === 'ios'}
                            onPress={() => setWidgetStyle(design.id)}
                            style={({ pressed }) => [styles.card, { width: columns === 2 ? (width - 12) / 2 : '100%', borderColor: selected ? theme.colors.primary : chrome.border, backgroundColor: theme.colors.surface, opacity: pressed ? 0.75 : 1 }]}>
                            <WidgetPreview design={design.id} primary={theme.colors.primary} artwork={artwork} title={song?.title} artist={song?.artist} />
                            <View style={styles.labelRow}><Text style={[styles.name, { color: theme.colors.text }]}>{design.name}</Text><Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={selected ? theme.colors.primary : theme.colors.textSecondary} /></View>
                            <Text style={[styles.size, { color: theme.colors.textSecondary }]}>{design.size} celdas</Text>
                            <Text style={[styles.description, { color: theme.colors.textSecondary }]}>{design.description}</Text>
                        </Pressable>
                    );
                })}
            </View>
            <View style={[styles.help, { backgroundColor: chrome.primarySoft }]}>
                <Ionicons name="grid-outline" size={20} color={theme.colors.text} />
                <Text style={[styles.helpText, { color: theme.colors.text }]}>Para añadirlo, mantén pulsado un espacio vacío de la pantalla de inicio → Widgets → Subsonic Player. Redimensiónalo para mostrar más controles.</Text>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    section: { marginTop: 24, paddingTop: 24, gap: 12, borderTopWidth: 1 },
    heading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
    title: { fontSize: 20, fontWeight: '700', letterSpacing: -0.3 },
    explanation: { fontSize: 14, lineHeight: 21, marginBottom: 4 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    card: { borderRadius: 20, borderWidth: 2, padding: 12, minWidth: 0 },
    labelRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    name: { flex: 1, fontSize: 14, fontWeight: '700', lineHeight: 20 },
    size: { fontSize: 12, marginTop: 4 },
    description: { fontSize: 12, lineHeight: 18, marginTop: 8 },
    help: { flexDirection: 'row', padding: 16, borderRadius: 16, gap: 12, alignItems: 'flex-start' },
    helpText: { flex: 1, fontSize: 13, lineHeight: 20 },
});
