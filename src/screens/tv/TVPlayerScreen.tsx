import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import { AlbumArt } from '../../components/AlbumArt';
import { useSyncedLyrics } from '../../hooks/useSyncedLyrics';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import { useConfigStore } from '../../store/configStore';
import { MAX_PITCH, MIN_PITCH, pitchLabel, playbackPitch, playbackPitchKey } from '../../features/player/playbackPitch';
import { usePlaybackPitch } from '../../features/player/usePlaybackPitch';
import { useThemeStore } from '../../store/themeStore';
import { getOnPrimaryColor } from '../../theme/chrome';
import { radioSongKey } from '../../features/radio/identity';
import { useRadio } from '../../features/radio/runtime';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import type { Song } from '../../types';
import { TVAction, TVBack, TVFeedback, TVPage, tv, tvStyles, tvTime } from './TVUI';

const repeatLabel = { none: 'Repetir: no', all: 'Repetir cola', one: 'Repetir canción' } as const;

function TVPitch({ songKey }: { songKey: string }) {
    const { status, setPitch } = usePlaybackPitch(songKey);
    const semitones = status?.semitones ?? 0;
    return <View style={styles.pitch}>
        <View style={tvStyles.row}>
            <Text style={styles.pitchValue} accessibilityLiveRegion="polite">
                {status ? `${pitchLabel(semitones)} semitonos` : 'Cargando tono…'}
            </Text>
            <TVAction label="Bajar un semitono" icon="remove" focusKey="player/pitch-down"
                disabled={!status?.available || semitones <= MIN_PITCH} onPress={() => void setPitch(semitones - 1)} />
            <TVAction label="Subir un semitono" icon="add" focusKey="player/pitch-up"
                disabled={!status?.available || semitones >= MAX_PITCH} onPress={() => void setPitch(semitones + 1)} />
            <TVAction label="Tono original" focusKey="player/pitch-reset"
                disabled={!status?.available || semitones === 0} onPress={() => void setPitch(0)} />
        </View>
        {status?.error ? <Text accessibilityLiveRegion="polite" style={tvStyles.error}>{status.error}</Text>
            : status?.available === false ? <Text style={tvStyles.body}>El control de tono no está disponible.</Text> : null}
    </View>;
}

function TVLyrics({ song }: { song: Song }) {
    const focused = useIsFocused();
    const lyrics = useSyncedLyrics(song, focused);
    const isOffline = useNetworkStore(state => state.isOffline);
    const [page, setPage] = useState(0);
    const plain = lyrics.isSynced ? [] : lyrics.lyrics?.[0]?.text.split(/\r?\n/).filter(Boolean) ?? [];
    const windowStart = Math.max(0, lyrics.activeIndex - 2);
    const verse = lyrics.isSynced ? lyrics.lyrics?.slice(windowStart, windowStart + 5) ?? [] : [];
    const pageCount = Math.ceil(plain.length / 5);
    const currentPage = Math.min(page, Math.max(0, pageCount - 1));

    return <View style={styles.lyrics}>
        <View style={styles.lyricHeader}>
            <Text accessibilityRole="header" style={styles.lyricHeading}>Letra</Text>
            {!!lyrics.provider && <Text style={styles.lyricProvider} numberOfLines={1}>{lyrics.provider}</Text>}
        </View>
        {lyrics.isLoading ? <Text style={tvStyles.body}>Buscando la letra…</Text>
            : lyrics.instrumental ? <Text style={tvStyles.body}>Esta canción es instrumental.</Text>
            : !lyrics.lyrics?.length ? <>
                <Text style={tvStyles.body}>{lyrics.error || 'La letra no está disponible.'}</Text>
                {!isOffline && <TVAction label="Reintentar" icon="refresh" focusKey="lyrics/retry" onPress={lyrics.reload} />}
            </> : lyrics.isSynced ? verse.map((line, index) => (
                <Text key={windowStart + index} numberOfLines={2}
                    style={[styles.lyricLine, windowStart + index === lyrics.activeIndex && styles.activeLyric]}>{line.text}</Text>
            )) : <>
                {plain.slice(currentPage * 5, currentPage * 5 + 5).map((line, index) => (
                    <Text key={index} numberOfLines={2} style={styles.lyricLine}>{line}</Text>
                ))}
                {pageCount > 1 && <View style={tvStyles.row}>
                    <TVAction label="Anterior" icon="chevron-back" focusKey="lyrics/prev"
                        onPress={() => setPage(Math.max(0, currentPage - 1))} />
                    <TVAction label="Siguiente" icon="chevron-forward" focusKey="lyrics/next"
                        onPress={() => setPage(Math.min(pageCount - 1, currentPage + 1))} />
                </View>}
            </>}
        {!!lyrics.warning && <Text accessibilityLiveRegion="polite" style={styles.lyricProvider}>{lyrics.warning}</Text>}
        {!!lyrics.lyrics?.length && !isOffline && <TVAction
            label={lyrics.isRefreshing ? 'Actualizando letra…' : 'Actualizar letra'} icon="refresh"
            focusKey="lyrics/refresh" onPress={() => { if (!lyrics.isRefreshing) lyrics.forceRefresh(); }} />}
    </View>;
}

export function TVPlayerScreen({ navigation }: TVScreenProps<'TVPlayer'>) {
    const player = usePlayerStore(state => state.player);
    const saved = usePlayerStore(state => state.lastPlaybackSession);
    const theme = useThemeStore(state => state.currentTheme);
    const [showLyrics, setShowLyrics] = useState(false);
    const [showPitch, setShowPitch] = useState(false);
    const pitchServer = useConfigStore(state => state.getCloudFingerprint());
    const pitchKey = playbackPitch && player.currentSong && !player.radioPrivate
        ? playbackPitchKey(player.currentSong, pitchServer) : null;
    const { width } = useWindowDimensions();
    const song = player.currentSong ?? saved?.currentSong;
    const liked = useRadio(state => Boolean(player.radioPrivate && song && state.likedSongIds.includes(radioSongKey(song))));
    const duration = player.duration || saved?.duration || (song?.duration ?? 0) * 1000;
    const position = player.currentSong ? player.position : saved?.position ?? 0;
    const percent = duration ? Math.max(0, Math.min(100, position / duration * 100)) : 0;
    const coverSize = width < 840 ? 143 : width < 1130 ? 190 : 240;
    const hasWallpaper = theme.flags?.assetPack || theme.flags?.useBackgroundImage;
    const animatedBackground = hasWallpaper ? undefined : theme.flags?.animatedBackground;
    const lyricsBackground = hasWallpaper ? 'transparent' : theme.colors.background;
    const stageColors = showLyrics
        ? animatedBackground && [animatedBackground.topColor, animatedBackground.bottomColor] as const
        : ['#33232C', '#25232D', '#211C24'] as const;
    const shadeLyrics = showLyrics && !hasWallpaper && (animatedBackground || getOnPrimaryColor(lyricsBackground) === '#000000');

    const toggle = async () => {
        const playback = usePlayerStore.getState();
        if (!playback.player.currentSong) {
            await playback.initTrackPlayer();
            if (!usePlayerStore.getState().player.currentSong && !await playback.restorePlaybackSession()) return;
        }
        await playback.togglePlay();
    };

    const skip = (milliseconds: number) => {
        const playback = usePlayerStore.getState();
        const end = playback.player.duration || duration;
        void playback.seekTo(Math.max(0, Math.min(end, playback.player.position + milliseconds)));
    };

    if (!song) return <TVPage preferred="back">
        <View style={styles.top}><TVBack onPress={navigation.goBack} /></View>
        <TVFeedback title={player.lastError || 'El reproductor está vacío'}
            detail="Elige una canción, un álbum o una playlist para empezar a escuchar." />
    </TVPage>;

    return <TVPage preferred="player/toggle" sidebar={false}>
        <View style={styles.top}>
            <TVBack onPress={navigation.goBack} />
            <Text style={styles.playerLabel}>Reproductor</Text>
            <TVAction label="Radio" icon="radio-outline" focusKey="player/radio" selected={player.radioPrivate}
                onPress={() => navigation.navigate('TVRadio')} />
            <TVAction label="Cola" icon="list-outline" focusKey="player/queue" onPress={() => navigation.push('TVQueue')} />
            <TVAction label="Sonido" icon="options-outline" focusKey="player/sound" onPress={() => navigation.push('TVSound')} />
            {pitchKey && <TVAction label="Tono" icon="musical-note-outline" focusKey="player/pitch" selected={showPitch}
                onPress={() => setShowPitch(value => !value)} />}
        </View>
        <View style={[styles.stage, showLyrics && { backgroundColor: lyricsBackground }]}>
            {stageColors && <LinearGradient pointerEvents="none" colors={stageColors}
                start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.stageBackground} />}
            {shadeLyrics && <View pointerEvents="none" style={[styles.stageBackground,
                { backgroundColor: theme.colors.scrim ?? 'rgba(0, 0, 0, 0.58)' }]} />}
            {showLyrics ? <TVLyrics key={song.id} song={song} /> : (
                <View style={styles.sleeve}><AlbumArt coverArtId={song.coverArt} size={coverSize} borderRadius={10} iconSize={66} /></View>
            )}
            <View style={styles.player}>
                <Text style={styles.status}>{player.radioPrivate ? 'Radio · ' : ''}{player.isPlaying ? 'Reproduciendo' : 'En pausa'}</Text>
                <Text style={styles.songTitle} accessibilityRole="header" numberOfLines={2}>{song.title}</Text>
                <Text style={styles.artist} numberOfLines={2}>{[song.artist, song.album].filter(Boolean).join(' · ')}</Text>
                <View style={styles.progress} accessible accessibilityRole="progressbar" accessibilityLabel="Progreso"
                    accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}>
                    <View style={[styles.progressFill, { width: `${percent}%` }]} />
                </View>
                <View style={styles.times}><Text style={styles.time}>{tvTime(position)}</Text><Text style={styles.time}>{tvTime(duration)}</Text></View>
                <View style={tvStyles.row}>
                    <TVAction label="Anterior" icon="play-skip-back" focusKey="player/previous" onPress={() => void usePlayerStore.getState().playPrevious()} />
                    <TVAction label={player.isPlaying ? 'Pausar' : 'Reproducir'} icon={player.isPlaying ? 'pause' : 'play'}
                        filled focusKey="player/toggle" onPress={() => void toggle()} />
                    <TVAction label="Siguiente" icon="play-skip-forward" focusKey="player/next" onPress={() => void usePlayerStore.getState().playNext()} />
                </View>
                <View style={tvStyles.row}>
                    <TVAction label="−15 s" focusKey="player/rewind" onPress={() => skip(-15_000)} disabled={!player.currentSong} />
                    <TVAction label="+15 s" focusKey="player/forward" onPress={() => skip(15_000)} disabled={!player.currentSong} />
                    <TVAction label="Letras" icon="chatbox-ellipses-outline" selected={showLyrics} focusKey="player/lyrics" onPress={() => setShowLyrics(value => !value)} />
                    <TVAction label="Opciones" icon="ellipsis-vertical" focusKey="player/options" onPress={() => navigation.push('TVTrackOptions', { song })} />
                </View>
                {!!player.lastError && <Text accessibilityLiveRegion="polite" style={tvStyles.error}>{player.lastError}</Text>}
            </View>
        </View>
        {pitchKey && showPitch && <TVPitch key={pitchKey} songKey={pitchKey} />}
        <View style={[tvStyles.row, styles.bottom]}>
            {player.radioPrivate ? <TVAction label={liked ? 'Quitar me gusta de Radio' : 'Me gusta en Radio'}
                icon={liked ? 'heart' : 'heart-outline'} selected={liked} focusKey="player/radio-like"
                onPress={() => void useRadio.getState().like(!liked)} /> : <>
                <TVAction label="Aleatorio" icon="shuffle" selected={player.shuffleMode} focusKey="player/shuffle"
                onPress={() => usePlayerStore.getState().toggleShuffle()} />
                <TVAction label={repeatLabel[player.repeatMode]} icon="repeat" selected={player.repeatMode !== 'none'} focusKey="player/repeat"
                onPress={() => usePlayerStore.getState().setRepeatMode(player.repeatMode === 'none' ? 'all' : player.repeatMode === 'all' ? 'one' : 'none')} />
            </>}
        </View>
    </TVPage>;
}

const styles = StyleSheet.create({
    top: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
    playerLabel: { flex: 1, color: tv.muted, fontWeight: '600', fontSize: 17 },
    stage: { flexDirection: 'row', alignItems: 'center', gap: 22, backgroundColor: tv.panel, borderWidth: 1,
        borderColor: tv.line, padding: 20, borderRadius: 16 },
    stageBackground: { ...StyleSheet.absoluteFillObject, borderRadius: 15, overflow: 'hidden' },
    sleeve: { borderWidth: 1, borderColor: tv.line, borderRadius: 12, padding: 2, backgroundColor: tv.lifted },
    player: { flex: 1, gap: 9 },
    status: { color: tv.accent, fontSize: 15, fontWeight: '800' },
    songTitle: { color: tv.text, fontFamily: tv.display, fontSize: 39, lineHeight: 44 },
    artist: { color: tv.muted, fontSize: 17, marginBottom: 6 },
    progress: { height: 5, borderRadius: 4, backgroundColor: tv.line, overflow: 'hidden' },
    progressFill: { height: 5, backgroundColor: tv.accent },
    times: { flexDirection: 'row', justifyContent: 'space-between' },
    time: { color: tv.muted, fontSize: 14, fontVariant: ['tabular-nums'] },
    lyrics: { flex: 1, minWidth: 200, gap: 8, alignSelf: 'stretch', justifyContent: 'center',
        paddingRight: 15, borderRightWidth: 1, borderRightColor: tv.line },
    lyricHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
    lyricHeading: { color: tv.accent, fontWeight: '700', fontSize: 15 },
    lyricProvider: { color: tv.muted, flexShrink: 1, fontSize: 14 },
    lyricLine: { color: tv.muted, fontSize: 17, lineHeight: 23 },
    activeLyric: { color: tv.text, fontSize: 23, lineHeight: 28, fontWeight: '700' },
    bottom: { marginTop: 12 },
    pitch: { marginTop: 12, gap: 6 },
    pitchValue: { minWidth: 103, color: tv.accent, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
});
