import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, StyleSheet, ScrollView, ImageBackground, Dimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { usePlayerStore, useThemeStore } from '../../store';
import { VinylDisc, AnimatedBackground, AlbumArt, TVFocusable } from '../../components';

// ── Standalone focusable control button for TV ──
const TVFocusButton = React.memo(({
    id,
    icon,
    onPress,
    size = 36,
    isPrimary = false,
    onFocusChange,
    primaryColor,
    hasTVPreferredFocus,
    isActive = true,
}: {
    id: string;
    icon: string;
    onPress: () => void;
    size?: number;
    isPrimary?: boolean;
    onFocusChange?: (id: string) => void;
    primaryColor: string;
    hasTVPreferredFocus?: boolean;
    isActive?: boolean;
}) => (
    <TVFocusable
        onPress={onPress}
        onFocus={() => onFocusChange?.(id)}
        hasTVPreferredFocus={hasTVPreferredFocus}
        primaryColor={primaryColor}
        focusScale={1.15}
        borderRadius={isPrimary ? 30 : 20}
        borderWidth={3}
        style={[
            styles.iconBtn,
            isPrimary ? {
                backgroundColor: primaryColor,
                width: 60,
                height: 60,
                borderRadius: 30,
            } : undefined,
        ].filter(Boolean) as any}
    >
        <Ionicons
            name={icon as any}
            size={size}
            color={isPrimary ? '#fff' : 'rgba(255,255,255,0.85)'}
            style={!isActive ? { opacity: 0.4 } : undefined}
        />
    </TVFocusable>
));

// ── Standalone queue item for TV ──
const TVQueueItem = React.memo(({
    song,
    index,
    onFocusChange,
    onPress,
    primaryColor,
    formatDuration,
}: {
    song: any;
    index: number;
    onFocusChange: (id: string) => void;
    onPress: () => void;
    primaryColor: string;
    formatDuration: (s: number) => string;
}) => (
    <TVFocusable
        onFocus={() => onFocusChange(`queue-${index}`)}
        onPress={onPress}
        primaryColor={primaryColor}
        focusScale={1.05}
        borderRadius={12}
        borderWidth={3}
        solidHighlight
        style={styles.queueItem}
    >
        <AlbumArt coverArtId={song.coverArt} size={32} borderRadius={6} iconSize={16} />
        <View style={styles.queueItemInfo}>
            <Text style={styles.queueItemTitle} numberOfLines={1}>{song.title}</Text>
            <Text style={styles.queueItemArtist} numberOfLines={1}>{song.artist}</Text>
        </View>
        <Text style={styles.queueItemDuration}>{formatDuration(song.duration)}</Text>
    </TVFocusable>
));

// ── Main TV Player Screen ──
export const TVPlayerScreen = ({ navigation }: any) => {
    const {
        player,
        togglePlay,
        playNext,
        playPrevious,
        setRepeatMode,
        toggleShuffle,
        playSong,
    } = usePlayerStore();

    const { currentSong, isPlaying, position, duration, repeatMode, shuffleMode, queue, currentIndex } = player;
    const { currentTheme } = useThemeStore();
    const primaryColor = currentTheme.colors.primary;

    // Return to home if nothing is playing
    useEffect(() => {
        if (!currentSong) navigation.goBack();
    }, [currentSong]);

    if (!currentSong) return null;

    const displayDuration = duration || currentSong.duration * 1000;

    const formatTime = (milliseconds: number): string => {
        const totalSeconds = Math.floor(milliseconds / 1000);
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const formatSongDuration = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const upcomingSongs = queue.slice(currentIndex + 1, currentIndex + 11);

    const handleQueueSongPress = (song: any) => playSong(song, queue);
    const handleRepeatPress = () => setRepeatMode(repeatMode === 'none' ? 'all' : repeatMode === 'all' ? 'one' : 'none');

    const renderBackground = () => {
        if (currentTheme.flags?.animatedBackground) {
            return <AnimatedBackground {...currentTheme.flags.animatedBackground} />;
        }
        if (currentTheme.flags?.useBackgroundImage) {
            return (
                <ImageBackground
                    source={
                        currentTheme.flags.backgroundImageName === 'spicetify-cat'
                            ? require('../../../assets/SpicetifyCat/assets/Purple/background.png')
                            : require('../../../assets/fondo.jpg')
                    }
                    style={StyleSheet.absoluteFill}
                    resizeMode="cover"
                >
                    <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.55)' }]} />
                </ImageBackground>
            );
        }
        const bg = currentTheme.colors.background === 'transparent' ? '#121212' : currentTheme.colors.background;
        return <View style={[StyleSheet.absoluteFill, { backgroundColor: bg }]} />;
    };

    return (
        <View style={styles.container}>
            {/* Background */}
            <View style={StyleSheet.absoluteFill}>{renderBackground()}</View>

            {/* Full layout: Left = Vinyl | Right = Controls + Queue */}
            <View style={styles.mainLayout}>
                {/* Back button */}
                <TVFocusable
                    onPress={() => navigation.goBack()}
                    primaryColor={primaryColor}
                    focusScale={1.15}
                    borderRadius={24}
                    borderWidth={3}
                    style={styles.backButton}
                >
                    <Ionicons name="chevron-down" size={30} color="#fff" />
                </TVFocusable>

                {/* Left panel: Vinyl disc */}
                <View style={styles.leftPanel}>
                    <View style={styles.artWrapper}>
                        <VinylDisc
                            coverArtId={currentSong.coverArt}
                            size={280}
                            isPlaying={isPlaying}
                            primaryColor={primaryColor}
                        />
                    </View>
                </View>

                {/* Right panel: Controls + Queue */}
                <BlurView 
                    intensity={currentTheme.flags?.useGlassmorphism ? 60 : 0} 
                    tint="dark" 
                    style={styles.rightPanel}
                >
                    <View style={[currentTheme.flags?.useGlassmorphism ? null : styles.solidBgFallback, { flex: 1 }]}>
                        {/* Song info */}
                        <View style={styles.songInfo}>
                            <Text style={styles.songTitle} numberOfLines={2}>{currentSong.title}</Text>
                            <Text style={styles.songArtist} numberOfLines={1}>
                                {currentSong.artist} • {currentSong.album}
                            </Text>
                        </View>

                        {/* Progress Bar */}
                        <View style={styles.progressSection}>
                            <View style={styles.progressBarBg}>
                                <View style={[styles.progressBarFill, {
                                    width: `${(position / displayDuration) * 100}%`,
                                    backgroundColor: primaryColor,
                                }]} />
                            </View>
                            <View style={styles.timeRow}>
                                <Text style={styles.timeText}>{formatTime(position)}</Text>
                                <Text style={styles.timeText}>{formatTime(displayDuration)}</Text>
                            </View>
                        </View>

                        {/* Controls Row */}
                        <View style={styles.playbackRow}>
                            <TVFocusButton id="shuffle" icon="shuffle" size={18} onPress={toggleShuffle}
                                primaryColor={primaryColor} isActive={shuffleMode} />
                            <TVFocusButton id="prev" icon="play-skip-back" size={24} onPress={playPrevious}
                                primaryColor={primaryColor} />
                            <TVFocusButton id="play" icon={isPlaying ? 'pause' : 'play'} size={32}
                                isPrimary onPress={togglePlay} primaryColor={primaryColor} hasTVPreferredFocus />
                            <TVFocusButton id="next" icon="play-skip-forward" size={24} onPress={playNext}
                                primaryColor={primaryColor} />
                            <TVFocusButton id="repeat" icon="repeat" size={18} onPress={handleRepeatPress}
                                primaryColor={primaryColor} isActive={repeatMode !== 'none'} />
                        </View>

                        {/* Queue Section */}
                        {upcomingSongs.length > 0 && (
                            <View style={styles.queueSection}>
                                <View style={styles.queueHeader}>
                                    <Ionicons name="list" size={20} color="rgba(255,255,255,0.7)" />
                                    <Text style={styles.queueTitle}>Siguiente en la cola</Text>
                                </View>
                                <ScrollView style={styles.queueList} showsVerticalScrollIndicator={false} nestedScrollEnabled>
                                    {upcomingSongs.map((song, idx) => (
                                        <TVQueueItem
                                            key={`${song.id}-${idx}`}
                                            song={song}
                                            index={idx}
                                            onFocusChange={() => { }}
                                            onPress={() => handleQueueSongPress(song)}
                                            primaryColor={primaryColor}
                                            formatDuration={formatSongDuration}
                                        />
                                    ))}
                                </ScrollView>
                            </View>
                        )}
                    </View>
                </BlurView>
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: '#000', padding: 27, overflow: 'hidden' },
    mainLayout: { flex: 1, flexDirection: 'row', width: '100%', height: '100%' },
    backButton: {
        position: 'absolute', top: 16, left: 16, zIndex: 10,
        width: 36, height: 36, borderRadius: 18,
        backgroundColor: 'rgba(255,255,255,0.12)',
        justifyContent: 'center', alignItems: 'center',
    },
    leftPanel: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 10 },
    artWrapper: {
        shadowColor: '#000', shadowOffset: { width: 0, height: 20 },
        shadowOpacity: 0.8, shadowRadius: 30, elevation: 20,
    },
    rightPanel: {
        flex: 1, justifyContent: 'center',
        paddingHorizontal: 30, paddingVertical: 20,
        borderRadius: 30, overflow: 'hidden', marginLeft: 20,
    },
    solidBgFallback: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 30, paddingTop: 10, paddingBottom: 10 },
    songInfo: { marginBottom: 20, alignItems: 'center' },
    songTitle: { color: '#fff', fontSize: 26, fontWeight: 'bold', marginBottom: 8, textAlign: 'center' },
    songArtist: { color: 'rgba(255,255,255,0.8)', fontSize: 14, textAlign: 'center' },
    progressSection: { marginBottom: 15 },
    progressBarBg: { height: 6, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 3, overflow: 'hidden' },
    progressBarFill: { height: '100%', borderRadius: 3 },
    timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
    timeText: { color: 'rgba(255,255,255,0.6)', fontSize: 12 },
    playbackRow: {
        flexDirection: 'row', alignItems: 'center',
        justifyContent: 'center', gap: 16, marginBottom: 15,
    },
    iconBtn: {
        width: 40, height: 40, borderRadius: 20,
        justifyContent: 'center', alignItems: 'center',
        backgroundColor: 'transparent',
    },
    queueSection: {
        flex: 1, maxHeight: 300,
        borderTopWidth: 2, borderTopColor: 'rgba(255,255,255,0.15)', paddingTop: 10,
    },
    queueHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
    queueTitle: {
        color: 'rgba(255,255,255,0.7)', fontSize: 12,
        fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: 1,
    },
    queueList: { flex: 1 },
    queueItem: {
        flexDirection: 'row', alignItems: 'center',
        paddingVertical: 6, paddingHorizontal: 8, marginBottom: 2, borderRadius: 8,
    },
    queueItemInfo: { flex: 1, marginLeft: 10 },
    queueItemTitle: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '500', marginBottom: 2 },
    queueItemArtist: { color: 'rgba(255,255,255,0.4)', fontSize: 10 },
    queueItemDuration: { color: 'rgba(255,255,255,0.35)', fontSize: 10, marginLeft: 8 },
});

export default TVPlayerScreen;
