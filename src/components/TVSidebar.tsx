import React, { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import { usePlayerStore } from '../store/playerStore';
import { AlbumArt } from './AlbumArt';
import { TVFocusable } from './TVFocusable';
import { tv } from '../theme/tv';
import type { TVNavigation } from '../navigation/tvRoutes';

const menu = [
    { route: 'TVHome', label: 'Inicio', icon: 'home-outline' },
    { route: 'TVSearch', label: 'Buscar', icon: 'search-outline' },
    { route: 'TVLibrary', label: 'Biblioteca', icon: 'library-outline' },
    { route: 'TVDownloads', label: 'Descargas', icon: 'download-outline' },
    { route: 'TVSettings', label: 'Ajustes', icon: 'settings-outline' },
] as const;

export const TVSidebar = memo(function TVSidebar() {
    const navigation = useNavigation<TVNavigation>();
    const { name } = useRoute();
    const song = usePlayerStore(state => state.player.currentSong);
    const playing = usePlayerStore(state => state.player.isPlaying);
    return (
        <View style={styles.rail}>
            <View style={styles.brand}>
                <View style={styles.brandMark}><Ionicons name="disc-outline" size={26} color={tv.onAccent} /></View>
                <Text style={styles.brandText}>Subsonic</Text>
            </View>
            <View style={styles.menu}>
                {menu.map(item => {
                    const selected = name === item.route;
                    return <TVFocusable key={item.route} focusKey={`nav/${item.route}`} label={item.label}
                        selected={selected} primaryColor={tv.accent} borderRadius={10}
                        onPress={() => { if (!selected) navigation.navigate(item.route, undefined, { pop: true }); }}
                        style={[styles.link, selected && styles.selected]}>
                        <Ionicons name={item.icon} size={20} color={selected ? tv.accent : tv.muted} />
                        <Text style={[styles.linkLabel, selected && styles.selectedLabel]}>{item.label}</Text>
                    </TVFocusable>;
                })}
            </View>
            {song ? (
                <TVFocusable label={`En reproducción, ${song.title}`} focusKey="nav/player" borderRadius={12}
                    primaryColor={tv.accent} onPress={() => navigation.navigate('TVPlayer')} style={styles.playing}>
                    <Text style={styles.status}>{playing ? 'Reproduciendo' : 'En pausa'}</Text>
                    <View style={styles.playingRow}>
                        <AlbumArt coverArtId={song.coverArt} size={34} borderRadius={5} iconSize={16} />
                        <View style={styles.track}>
                            <Text numberOfLines={1} style={styles.trackTitle}>{song.title}</Text>
                            <Text numberOfLines={1} style={styles.trackArtist}>{song.artist}</Text>
                        </View>
                    </View>
                </TVFocusable>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    rail: { width: 167, backgroundColor: tv.rail, paddingTop: 23, paddingHorizontal: 12, paddingBottom: 17,
        borderRightWidth: 1, borderRightColor: tv.line },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 4, marginBottom: 24 },
    brandMark: { backgroundColor: tv.accent, width: 33, height: 33, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    brandText: { color: tv.text, fontFamily: tv.display, fontSize: 22 },
    menu: { flex: 1, gap: 5 },
    link: { flexDirection: 'row', gap: 9, alignItems: 'center', minHeight: 44, paddingHorizontal: 9 },
    selected: { backgroundColor: tv.lifted },
    linkLabel: { color: tv.muted, fontSize: 16, fontWeight: '600' },
    selectedLabel: { color: tv.text, fontWeight: '800' },
    playing: { backgroundColor: tv.panel, gap: 6, padding: 6 },
    status: { color: tv.accent, fontSize: 12, fontWeight: '700' },
    playingRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    track: { flex: 1 },
    trackTitle: { color: tv.text, fontSize: 13, fontWeight: '700' },
    trackArtist: { color: tv.muted, fontSize: 12 },
});
