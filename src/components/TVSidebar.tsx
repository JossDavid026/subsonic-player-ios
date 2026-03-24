import React, { memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import { usePlayerStore, useThemeStore } from '../store';
import { AlbumArt } from './AlbumArt';
import { TVFocusable } from './TVFocusable';

// ── Sidebar menu button ──
const TVMenuButton = memo(({
    id, icon, label, onPress, colors, hasTVPreferredFocus, btnRef, nextFocusRight, isActive
}: any) => (
    <TVFocusable
        btnRef={btnRef}
        onPress={onPress}
        hasTVPreferredFocus={hasTVPreferredFocus}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={3}
        nextFocusRight={nextFocusRight}
        solidHighlight
        style={[
            styles.menuButton,
            isActive && { backgroundColor: colors.primary + '30', borderColor: colors.primary }
        ]}
    >
        <Ionicons name={icon as any} size={22} color={isActive ? colors.primary : colors.textSecondary} />
        <Text style={[styles.menuLabel, { color: isActive ? colors.text : colors.textSecondary }]}>{label}</Text>
    </TVFocusable>
));

export const TVSidebar = memo(({
    homeButtonRef,
    firstContentNodeHandle,
}: any) => {
    const navigation = useNavigation<any>();
    const route = useRoute();
    const { player } = usePlayerStore();
    const { currentTheme } = useThemeStore();
    const colors = currentTheme.colors;
    
    // Check if the route is exact to make it look 'active'
    const isHome = route.name === 'TVHome';
    const isLibrary = route.name === 'TVLibrary';
    const isSearch = route.name === 'TVSearch';
    const isSettings = route.name === 'TVSettings';

    return (
        <View style={[styles.sidebar, { backgroundColor: colors.surface + '90' }]}>
            {/* Top area: Now Playing card (with album art) or Logo */}
            {player.currentSong ? (
                <TVFocusable
                    onPress={() => navigation.navigate('TVPlayer')}
                    primaryColor={colors.primary}
                    borderRadius={16}
                    borderWidth={3}
                    nextFocusRight={firstContentNodeHandle}
                    solidHighlight
                    style={[styles.nowPlayingCard, { backgroundColor: colors.primary + '20' }]}
                >
                    <AlbumArt
                        coverArtId={player.currentSong.coverArt}
                        size={100}
                        borderRadius={12}
                        iconSize={40}
                    />
                    <Text style={[styles.nowPlayingTitle, { color: colors.text }]} numberOfLines={2}>
                        {player.currentSong.title}
                    </Text>
                    <Text style={[styles.nowPlayingArtist, { color: colors.textSecondary }]} numberOfLines={1}>
                        {player.currentSong.artist}
                    </Text>
                    <View style={styles.nowPlayingBadge}>
                        <Ionicons name={player.isPlaying ? 'pause' : 'play'} size={14} color={colors.primary} />
                        <Text style={[styles.nowPlayingBadgeText, { color: colors.primary }]}>
                            {player.isPlaying ? 'Reproduciendo' : 'En pausa'}
                        </Text>
                    </View>
                </TVFocusable>
            ) : (
                <View style={styles.logoContainer}>
                    <Ionicons name="musical-notes" size={60} color={colors.primary} />
                </View>
            )}

            <TVMenuButton id="home" icon="home" label="Inicio" 
                onPress={() => { if (!isHome) navigation.navigate('TVHome'); }}
                colors={colors} hasTVPreferredFocus={isHome} btnRef={homeButtonRef} 
                nextFocusRight={firstContentNodeHandle} isActive={isHome} />
            <TVMenuButton id="search" icon="search" label="Buscar" 
                onPress={() => { if (!isSearch) navigation.navigate('TVSearch'); }}
                colors={colors}
                nextFocusRight={firstContentNodeHandle} isActive={isSearch} />
            <TVMenuButton id="library" icon="library" label="Biblioteca" 
                onPress={() => { if (!isLibrary) navigation.navigate('TVLibrary'); }}
                colors={colors}
                nextFocusRight={firstContentNodeHandle} isActive={isLibrary} />
            <TVMenuButton id="settings" icon="color-palette" label="Temas" 
                onPress={() => { if (!isSettings) navigation.navigate('TVSettings'); }}
                colors={colors}
                nextFocusRight={firstContentNodeHandle} isActive={isSettings} />
        </View>
    );
});

const styles = StyleSheet.create({
    sidebar: { width: 230, paddingTop: 20, paddingHorizontal: 16, flexDirection: 'column' },
    logoContainer: { marginBottom: 30, alignItems: 'center', paddingVertical: 10 },
    // ── Now Playing card at the top of the sidebar ──
    nowPlayingCard: {
        alignItems: 'center',
        paddingVertical: 12,
        paddingHorizontal: 10,
        borderRadius: 14,
        marginBottom: 16,
    },
    nowPlayingTitle: { fontSize: 13, fontWeight: 'bold', textAlign: 'center', marginTop: 6 },
    nowPlayingArtist: { fontSize: 11, textAlign: 'center', marginTop: 2 },
    nowPlayingBadge: { flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 4 },
    nowPlayingBadgeText: { fontSize: 10, fontWeight: '600' },
    menuButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 12,
        marginBottom: 8,
    },
    menuLabel: { fontSize: 16, marginLeft: 12 },
});
