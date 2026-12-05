import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { AlbumArt } from '../../components/AlbumArt';
import { TVFocusContext, TVFocusable } from '../../components/TVFocusable';
import { TVSidebar } from '../../components/TVSidebar';
import type { TVNavigation } from '../../navigation/tvRoutes';
import { usePlayerStore } from '../../store/playerStore';
import type { Song } from '../../types';

import { tv } from '../../theme/tv';
export { tv } from '../../theme/tv';

export type TVIcon = React.ComponentProps<typeof Ionicons>['name'];

export function TVPage({ children, preferred, sidebar = true, scroll = true }: {
    children: React.ReactNode; preferred?: string; sidebar?: boolean; scroll?: boolean;
}) {
    const active = useIsFocused();
    const lastFocused = useRef<string | undefined>(undefined);
    const remembering = useRef(false);
    const [restoreFocus, setRestoreFocus] = useState(false);

    useEffect(() => {
        if (!active) {
            setRestoreFocus(false);
            return;
        }
        // The incoming native screen finishes attaching before taking D-pad focus.
        const timer = setTimeout(() => {
            remembering.current = true;
            setRestoreFocus(true);
        }, 110);
        return () => {
            remembering.current = false;
            clearTimeout(timer);
        };
    }, [active]);

    const remember = useCallback((key: string) => {
        if (remembering.current) lastFocused.current = key;
    }, []);
    const focus = useMemo(() => ({
        preferred: active && restoreFocus ? lastFocused.current ?? preferred : undefined,
        remember,
    }), [active, restoreFocus, preferred, remember]);
    return (
        <TVFocusContext.Provider value={focus}>
            <View style={styles.shell}>
                {sidebar && <TVSidebar />}
                {scroll ? (
                    <ScrollView style={styles.content} contentContainerStyle={styles.page}
                        showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                        removeClippedSubviews={false}>
                        {children}
                    </ScrollView>
                ) : <View style={[styles.content, styles.page]}>{children}</View>}
            </View>
        </TVFocusContext.Provider>
    );
}

export function TVHeading({ title, detail }: { title: string; detail?: string }) {
    return <View style={styles.heading}>
        <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{title}</Text>
        {detail ? <Text style={styles.body} numberOfLines={3}>{detail}</Text> : null}
    </View>;
}

export function TVAction({ label, icon, onPress, focusKey, filled = false, selected, disabled = false }: {
    label: string; icon?: TVIcon; onPress: () => void; focusKey?: string; filled?: boolean;
    selected?: boolean; disabled?: boolean;
}) {
    const strong = filled || selected;
    const color = strong ? tv.onAccent : tv.text;
    return <TVFocusable label={label} onPress={onPress} focusKey={focusKey} focusable={!disabled}
        selected={selected} primaryColor={strong ? tv.text : tv.accent}
        style={[styles.action, strong && styles.actionStrong, disabled && styles.disabled]}>
        {icon && <Ionicons name={icon} color={color} size={20} />}
        <Text style={[styles.actionText, { color }]}>{label}</Text>
    </TVFocusable>;
}

export function TVBack({ onPress }: { onPress: () => void }) {
    return <TVAction label="Volver" icon="arrow-back" focusKey="back" onPress={onPress} />;
}

export function TVFeedback({ title, detail, busy = false }: { title: string; detail?: string; busy?: boolean }) {
    return <View style={styles.feedback}>
        {busy && <ActivityIndicator color={tv.accent} />}
        <Text accessibilityLiveRegion="polite" style={styles.feedbackTitle}>{title}</Text>
        {detail && <Text style={styles.body}>{detail}</Text>}
    </View>;
}

export interface TVTileItem {
    id: string; title: string; subtitle?: string; cover?: string; uri?: string;
    icon?: 'person' | 'musical-notes' | 'disc'; onPress: () => void;
}

export function TVTiles({ items, title, namespace, rail = false }: {
    items: TVTileItem[]; title?: string; namespace: string; rail?: boolean;
}) {
    const { width } = useWindowDimensions();
    const size = width < 850 ? 112 : width < 1110 ? 133 : width < 1500 ? 158 : 185;
    if (!items.length) return null;
    const tiles = items.map(item => (
        <TVFocusable key={item.id} focusKey={`${namespace}/${item.id}`} onPress={item.onPress}
            label={[item.title, item.subtitle].filter(Boolean).join(', ')} primaryColor={tv.accent}
            style={[styles.tile, { width: size + 14 }]}>
            <AlbumArt coverArtId={item.cover} localUri={item.uri} size={size} borderRadius={8}
                placeholderIcon={item.icon} iconSize={36} />
            <View style={styles.tileMeta}>
                <Text numberOfLines={1} style={styles.tileTitle}>{item.title}</Text>
                {item.subtitle ? <Text numberOfLines={1} style={styles.tileSubtitle}>{item.subtitle}</Text> : null}
            </View>
        </TVFocusable>
    ));
    return <View style={styles.section}>
        {title && <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>}
        {rail ? <ScrollView horizontal showsHorizontalScrollIndicator={false}
            removeClippedSubviews={false} contentContainerStyle={styles.tiles}>{tiles}</ScrollView>
            : <View style={[styles.tiles, styles.grid]}>{tiles}</View>}
    </View>;
}

export function tvTime(milliseconds: number) {
    const seconds = Math.max(0, Math.floor((milliseconds || 0) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function TVSongs({ songs, onPlay, onOptions, namespace = 'song' }: {
    songs: Song[]; onPlay: (song: Song, index: number) => void; onOptions?: (song: Song, index: number) => void; namespace?: string;
}) {
    const navigation = useNavigation<TVNavigation>();
    const playingId = usePlayerStore(state => state.player.currentSong?.id);
    return <View style={styles.songList}>
        {songs.map((song, index) => (
            <View key={`${song.id}/${index}`} style={styles.songRow}>
                <View style={styles.songMain}>
                    <TVFocusable focusKey={`${namespace}/${index}`}
                        label={`${song.title}, ${song.artist}`} onPress={() => onPlay(song, index)} primaryColor={tv.accent}
                        selected={playingId === song.id}
                        style={[styles.song, playingId === song.id && styles.songActive]}>
                        <Text style={styles.songIndex}>{index + 1}</Text>
                        <AlbumArt coverArtId={song.coverArt} size={36} borderRadius={5} iconSize={16} />
                        <View style={styles.songMeta}>
                            <Text numberOfLines={1} style={styles.tileTitle}>{song.title}</Text>
                            <Text numberOfLines={1} style={styles.tileSubtitle}>{song.artist}</Text>
                        </View>
                        {playingId === song.id && <Ionicons name="musical-notes" color={tv.accent} size={17} />}
                        <Text style={styles.songTime}>{tvTime(song.duration * 1000)}</Text>
                    </TVFocusable>
                </View>
                <TVFocusable focusKey={`${namespace}/${index}/options`} label={`Opciones de ${song.title}`}
                    onPress={() => {
                        if (onOptions) onOptions(song, index);
                        else navigation.push('TVTrackOptions', { song });
                    }} style={styles.songOptions}>
                    <Ionicons name="ellipsis-vertical" size={22} color={tv.muted} />
                </TVFocusable>
            </View>
        ))}
    </View>;
}

export const tvStyles = StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
    input: { backgroundColor: tv.panel, borderColor: tv.line, borderWidth: 2, borderRadius: 12, color: tv.text,
        fontSize: 18, minHeight: 52, paddingHorizontal: 14 },
    fieldLabel: { color: tv.muted, fontSize: 15, fontWeight: '600', marginBottom: 5 },
    body: { color: tv.muted, fontSize: 17, lineHeight: 23 },
    error: { color: tv.error, fontSize: 16, lineHeight: 22 },
    section: { gap: 10, marginTop: 18 },
    sectionTitle: { color: tv.text, fontSize: 23, fontWeight: '700' },
});

const styles = StyleSheet.create({
    shell: { flex: 1, flexDirection: 'row' },
    content: { flex: 1 },
    page: { paddingLeft: 23, paddingRight: 29, paddingTop: 23, paddingBottom: 28 },
    heading: { marginBottom: 20, gap: 5 },
    title: { color: tv.text, fontFamily: tv.display, fontSize: 41, lineHeight: 48 },
    body: tvStyles.body,
    action: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 46, paddingHorizontal: 11,
        paddingVertical: 5, backgroundColor: tv.lifted },
    actionStrong: { backgroundColor: tv.accent },
    actionText: { fontSize: 15, fontWeight: '700' },
    disabled: { opacity: 0.54 },
    feedback: { gap: 9, padding: 18, borderRadius: 13, backgroundColor: tv.panel, alignItems: 'flex-start', marginTop: 10 },
    feedbackTitle: { color: tv.text, fontWeight: '700', fontSize: 19 },
    section: tvStyles.section,
    sectionTitle: tvStyles.sectionTitle,
    tiles: { flexDirection: 'row', gap: 9, paddingVertical: 2 },
    grid: { flexWrap: 'wrap', rowGap: 13 },
    tile: { padding: 4, backgroundColor: tv.panel },
    tileMeta: { paddingHorizontal: 3, paddingTop: 6, paddingBottom: 5, gap: 2 },
    tileTitle: { fontSize: 16, color: tv.text, fontWeight: '700' },
    tileSubtitle: { fontSize: 13, color: tv.muted },
    songList: { gap: 4 },
    songRow: { flexDirection: 'row', gap: 5, alignItems: 'stretch' },
    songMain: { flex: 1 },
    songOptions: { minHeight: 49, minWidth: 49, alignItems: 'center', justifyContent: 'center', backgroundColor: tv.panel },
    song: { minHeight: 49, paddingHorizontal: 8, flexDirection: 'row', gap: 11, alignItems: 'center',
        backgroundColor: tv.panel },
    songActive: { backgroundColor: tv.lifted },
    songIndex: { color: tv.muted, width: 25, textAlign: 'center', fontSize: 14, fontVariant: ['tabular-nums'] },
    songMeta: { flex: 1, gap: 1 },
    songTime: { color: tv.muted, fontSize: 14, marginHorizontal: 7, fontVariant: ['tabular-nums'] },
});
