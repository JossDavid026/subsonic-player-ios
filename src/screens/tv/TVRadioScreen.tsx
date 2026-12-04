import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { AlbumArt } from '../../components/AlbumArt';
import { momentLabels } from '../../features/radio/context';
import type { RadioPick } from '../../features/radio/engine';
import { radioSongKey } from '../../features/radio/identity';
import { useRadio } from '../../features/radio/runtime';
import { getRadioContext, type RadioPersonality, type RadioSimilarity } from '../../features/radio/settings';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import type { Song } from '../../types';
import { TVAction, TVFeedback, TVHeading, TVPage, tv, tvStyles } from './TVUI';

const personalities: Record<RadioPersonality, string> = {
    conservative: 'Conservadora', exploratory: 'Exploradora', nostalgic: 'Nostálgica', dynamic: 'Dinámica',
};
const similarities: Record<RadioSimilarity, string> = { close: 'Cercana', balanced: 'Equilibrada', open: 'Abierta' };
const dayparts = { auto: 'Automática', ...momentLabels } as const;

function RadioOptions<T extends string>({ title, namespace, options, selected, onSelect }: {
    title: string; namespace: string; options: Record<T, string>; selected: T; onSelect: (value: T) => void;
}) {
    return <View style={styles.optionGroup}>
        <Text accessibilityRole="header" style={tvStyles.sectionTitle}>{title}</Text>
        <View style={tvStyles.row}>
            {(Object.keys(options) as T[]).map(option => (
                <TVAction key={option} label={options[option]} focusKey={`${namespace}/${option}`}
                    selected={selected === option} onPress={() => onSelect(option)} />
            ))}
        </View>
    </View>;
}

function RadioTrack({ song }: { song: Song }) {
    return <View style={styles.track}>
        <AlbumArt coverArtId={song.coverArt} size={52} borderRadius={7} iconSize={24} />
        <View style={styles.trackMeta}>
            <Text numberOfLines={2} style={styles.trackTitle}>{song.title}</Text>
            <Text numberOfLines={1} style={tvStyles.body}>{song.artist}</Text>
        </View>
    </View>;
}

function RadioRecommendation({ pick, primary }: { pick: RadioPick; primary: boolean }) {
    return <View style={styles.recommendation}>
        <View style={styles.recommendationInfo}>
            <RadioTrack song={pick.song} />
            {pick.explanation.length > 0 && <Text style={tvStyles.body} numberOfLines={2}>
                {pick.explanation.slice(0, 2).join(' · ')}
            </Text>}
        </View>
        <TVAction label={primary ? 'Descartar sugerencia' : 'Usar a continuación'}
            icon={primary ? 'close-outline' : 'play-forward-outline'} focusKey={`radio/pick/${radioSongKey(pick.song)}`}
            onPress={() => void (primary ? useRadio.getState().reject() : useRadio.getState().choose(radioSongKey(pick.song)))} />
    </View>;
}

function RadioSource() {
    const { settings, playlists, configure, loadPlaylists } = useRadio();
    const [expanded, setExpanded] = useState(false);
    const [loading, setLoading] = useState(false);
    const { scope, playlistIds } = settings;

    const openPlaylists = async () => {
        setExpanded(!expanded);
        if (expanded) return;
        setLoading(true);
        try { await loadPlaylists(); }
        finally { setLoading(false); }
    };

    return <View style={styles.optionGroup}>
        <Text accessibilityRole="header" style={tvStyles.sectionTitle}>Origen de las canciones</Text>
        <View style={tvStyles.row}>
            <TVAction label="Toda la biblioteca" focusKey="radio/source/library" selected={scope === 'library'}
                onPress={() => { setExpanded(false); void configure({ scope: 'library' }); }} />
            <TVAction label={playlistIds.length && scope === 'playlists' ? `Playlists (${playlistIds.length})` : 'Elegir playlists'}
                icon={expanded ? 'chevron-up' : 'chevron-down'} focusKey="radio/source/playlists" selected={scope === 'playlists'}
                onPress={() => void openPlaylists()} />
        </View>
        {expanded && (loading ? <TVFeedback title="Buscando playlists…" busy /> : playlists.length ? (
            <View style={tvStyles.row}>
                {playlists.map(playlist => {
                    const selected = scope === 'playlists' && playlistIds.includes(playlist.id);
                    return <TVAction key={playlist.id} label={playlist.name} focusKey={`radio/playlist/${playlist.id}`} selected={selected}
                        onPress={() => {
                            const next = selected ? playlistIds.filter(id => id !== playlist.id)
                                : scope === 'playlists' ? [...playlistIds, playlist.id] : [playlist.id];
                            void configure({ playlistIds: next, scope: next.length ? 'playlists' : 'library' });
                        }} />;
                })}
            </View>
        ) : <TVFeedback title="No hay playlists disponibles." />)}
    </View>;
}

export function TVRadioScreen({ navigation }: TVScreenProps<'TVRadio'>) {
    const radio = useRadio();
    const currentSong = usePlayerStore(state => state.player.currentSong);
    const playing = usePlayerStore(state => state.player.isPlaying);
    const offline = useNetworkStore(state => !state.isConnected);
    const focused = useIsFocused();
    const [clock, setClock] = useState(() => new Date());
    const [ready, setReady] = useState(false);
    const [changing, setChanging] = useState(false);
    const [playbackError, setPlaybackError] = useState('');
    const { initialize } = radio;

    useEffect(() => {
        let mounted = true;
        void initialize().finally(() => { if (mounted) setReady(true); });
        return () => { mounted = false; };
    }, [initialize]);

    useEffect(() => {
        if (!focused) return;
        setClock(new Date());
        const timer = setInterval(() => setClock(new Date()), 30_000);
        return () => clearInterval(timer);
    }, [focused]);

    const context = getRadioContext(radio.settings, {
        hour: clock.getHours(), minute: clock.getMinutes(), manualMoment: radio.manualMoment,
    });
    const liked = Boolean(currentSong && radio.likedSongIds.includes(radioSongKey(currentSong)));
    const toggleLabel = changing ? 'Actualizando Radio…' : radio.active ? 'Detener Radio' : 'Iniciar Radio';
    const canStart = currentSong && !offline && (radio.settings.scope === 'library' || radio.settings.playlistIds.length > 0);
    const preferred = radio.active || canStart ? 'radio/toggle' : currentSong ? 'radio/moment/auto' : 'radio/search';
    const toggle = async () => {
        if (changing) return;
        setChanging(true);
        setPlaybackError('');
        try { await (radio.active ? radio.stop() : radio.start()); }
        finally { setChanging(false); }
    };
    const playback = async (action: () => Promise<void>) => {
        setPlaybackError('');
        try { await action(); }
        catch { setPlaybackError('No se pudo cambiar la reproducción.'); }
    };

    return <TVPage preferred={preferred}>
        <TVHeading title="Radio" detail="La escucha de Radio es privada y queda fuera del resumen." />
        {!ready ? <TVFeedback title="Cargando Radio…" busy /> : <>
            <View style={styles.station}>
                <View style={styles.stationHeader}>
                    <Text accessibilityRole="header" style={tvStyles.sectionTitle}>
                        {radio.active ? playing ? 'Radio en reproducción' : 'Radio en pausa'
                            : currentSong ? 'Lista para iniciar' : 'Elige una canción para iniciar'}
                    </Text>
                    <Text style={tvStyles.body}>{personalities[radio.settings.personality]} · {context.label}</Text>
                </View>
                {currentSong && <RadioTrack song={currentSong} />}
                <View style={tvStyles.row}>
                    {currentSong || radio.active ? <TVAction label={toggleLabel} focusKey="radio/toggle" filled
                        icon={radio.active ? 'stop' : 'play'} disabled={!radio.active && !canStart} onPress={() => void toggle()} />
                        : <TVAction label="Buscar una canción" focusKey="radio/search" icon="search-outline" filled
                            onPress={() => navigation.navigate('TVSearch')} />}
                    {radio.active && <>
                        <TVAction label={playing ? 'Pausar' : 'Reproducir'} focusKey="radio/pause" icon={playing ? 'pause' : 'play'}
                            onPress={() => void playback(usePlayerStore.getState().togglePlay)} />
                        <TVAction label="Saltar canción" focusKey="radio/next" icon="play-skip-forward"
                            onPress={() => void playback(usePlayerStore.getState().playNext)} />
                        <TVAction label={liked ? 'Quitar me gusta' : 'Me gusta en Radio'} focusKey="radio/like"
                            icon={liked ? 'heart' : 'heart-outline'} selected={liked} onPress={() => void radio.like(!liked)} />
                    </>}
                </View>
            </View>
            {Boolean(offline || playbackError || radio.message) && <Text accessibilityLiveRegion="polite" style={[tvStyles.body, styles.notice]}>
                {offline ? 'Radio necesita conexión al servidor.' : playbackError || radio.message}
            </Text>}
            {radio.active && <View style={styles.section}>
                <Text accessibilityRole="header" style={tvStyles.sectionTitle}>Siguiente en Radio</Text>
                {radio.busy ? <TVFeedback title="Buscando canciones…" busy /> : radio.recommendations.length ? (
                    radio.recommendations.map((pick, index) => <React.Fragment key={radioSongKey(pick.song)}>
                        {index === 1 && <Text accessibilityRole="header" style={tvStyles.sectionTitle}>Alternativas</Text>}
                        <RadioRecommendation pick={pick} primary={index === 0} />
                    </React.Fragment>)
                ) : <TVAction label="Buscar otra vez" focusKey="radio/retry" icon="refresh-outline" disabled={offline}
                    onPress={() => void radio.retry()} />}
            </View>}
            <View style={styles.section}>
                <RadioOptions title="Personalidad" namespace="radio/personality" options={personalities} selected={radio.settings.personality}
                    onSelect={personality => { if (personality !== radio.settings.personality) void radio.configure({ personality }); }} />
                <RadioOptions title="Franja horaria" namespace="radio/moment" options={dayparts} selected={radio.manualMoment ?? 'auto'}
                    onSelect={moment => { if (moment !== (radio.manualMoment ?? 'auto')) void radio.setMoment(moment === 'auto' ? null : moment); }} />
                <RadioOptions title="Similitud" namespace="radio/similarity" options={similarities} selected={radio.settings.similarity}
                    onSelect={similarity => { if (similarity !== radio.settings.similarity) void radio.configure({ similarity }); }} />
                <RadioSource />
            </View>
        </>}
    </TVPage>;
}

const styles = StyleSheet.create({
    station: { backgroundColor: tv.panel, borderColor: tv.line, borderWidth: 1, borderRadius: 14, padding: 15, gap: 10 },
    stationHeader: { gap: 4 },
    section: { marginTop: 19, gap: 12 },
    optionGroup: { gap: 8 },
    recommendation: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: tv.panel, borderRadius: 11, padding: 11 },
    recommendationInfo: { flex: 1, gap: 5 },
    track: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    trackMeta: { flex: 1, gap: 1 },
    trackTitle: { color: tv.text, fontSize: 18, fontWeight: '700' },
    notice: { marginTop: 8 },
});
