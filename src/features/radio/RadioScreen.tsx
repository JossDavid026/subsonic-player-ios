import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlbumArt } from '../../components/AlbumArt';
import { InlineNotice } from '../../components/InlineNotice';
import { PlayerBackground } from '../../components/PlayerBackground';
import { usePlayerStore } from '../../store/playerStore';
import { useThemeStore } from '../../store/themeStore';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import type { Song } from '../../types';
import { momentLabels } from './context';
import type { MissingEvidence } from './compatibility';
import type { RadioPick } from './engine';
import { radioSongKey } from './identity';
import { EnergyChart, RadioButton, RadioCaption, RadioCard, RadioHeading, RadioOptions, radioLayout, useRadioTheme } from './RadioControls';
import { RadioPreferences, radioPersonalityLabels, radioSimilarityLabels } from './RadioPreferences';
import { useRadio } from './runtime';
import { getRadioContext } from './settings';

type Page = 'radio' | 'settings' | 'history';
const historyLabels: Record<string, string> = {
    like: 'Me gusta', repeat: 'Repetición', skip: 'Salto', played: 'Reproducción', completed: 'Escucha completa',
    partial: 'Escucha parcial', rejected: 'Descartada', offered: 'Sugerencia',
};
const missingLabels: Record<MissingEvidence, string> = {
    bpm: 'BPM', key: 'tonalidad', energy: 'energía', voice: 'presencia vocal', structure: 'estructura', genre: 'género',
};

export function RadioScreen({ onClose, closeLabel = 'Volver al reproductor' }: { onClose: () => void; closeLabel?: string }) {
    const { colors, chrome } = useRadioTheme();
    const theme = useThemeStore(state => state.currentTheme);
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const [page, setPage] = useState<Page>('radio');
    const [ready, setReady] = useState(false);
    const reducedMotion = useReducedMotion();
    const radio = useRadio();
    const currentSong = usePlayerStore(state => state.player.currentSong);
    const nextSong = usePlayerStore(state => state.playNext);
    const isPlaying = usePlayerStore(state => state.player.isPlaying);
    const togglePlay = usePlayerStore(state => state.togglePlay);
    const currentKey = currentSong ? radioSongKey(currentSong) : null;
    const primary = radio.recommendations[0];
    const next = primary && radioSongKey(primary.song) !== currentKey ? primary : undefined;
    const liked = currentKey !== null && radio.likedSongIds.includes(currentKey);
    const { scope, playlistIds, downloadedOnly, personality, similarity } = radio.settings;
    const source = scope === 'library' ? 'Toda la biblioteca' : playlistIds.length === 1 ? '1 playlist' : `${playlistIds.length} playlists`;
    const { initialize } = radio;
    const [clock, setClock] = useState(() => new Date());

    useEffect(() => {
        let mounted = true;
        void initialize().finally(() => { if (mounted) setReady(true); });
        const timer = setInterval(() => setClock(new Date()), 30_000);
        return () => { mounted = false; clearInterval(timer); };
    }, [initialize]);

    const context = getRadioContext(radio.settings, {
        hour: clock.getHours(), minute: clock.getMinutes(), manualMoment: radio.manualMoment,
    });

    const back = () => {
        if (page === 'radio') onClose();
        else setPage('radio');
    };

    const clear = () => Alert.alert('Borrar historial de Radio', 'Se borrarán tus escuchas, me gusta y saltos de Radio en este dispositivo. La sesión activa terminará.', [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Borrar historial', style: 'destructive', onPress: () => { void radio.clearHistory(); } },
    ]);

    return (
        <Modal visible animationType={reducedMotion ? 'none' : 'slide'} presentationStyle="fullScreen" onRequestClose={back}>
            <View accessibilityViewIsModal style={[styles.screen, {
                backgroundColor: colors.background, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
            }]}>
                <PlayerBackground theme={theme} wide={width > height} />
                <View style={[styles.header, { borderBottomColor: chrome.border }]}>
                    <Pressable accessibilityRole="button" accessibilityLabel={page === 'radio' ? closeLabel : 'Volver a Radio'}
                        onPress={back} style={({ pressed }) => [styles.back, pressed && { backgroundColor: chrome.pressedSurface }]}>
                        <Ionicons name="chevron-back" size={25} color={colors.text} accessible={false} />
                    </Pressable>
                    <Ionicons name="radio-outline" color={colors.primary} size={27} accessible={false} />
                    <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Radio</Text>
                </View>
                <ScrollView key={page} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
                    keyboardShouldPersistTaps="handled">
                    {!ready ? <View accessibilityLiveRegion="polite" style={radioLayout.row}>
                        <ActivityIndicator color={colors.primary} />
                        <RadioCaption>Cargando Radio…</RadioCaption>
                    </View> : <>
                    <RadioOptions options={{ radio: 'Radio', settings: 'Configuración', history: 'Historial' }} value={page} onChange={setPage} />
                    {Boolean(radio.message) && <InlineNotice>{radio.message}</InlineNotice>}
                    {page === 'radio' && <>
                        <RadioCard>
                            <View style={radioLayout.row}>
                                <View style={radioLayout.flex}>
                                    <RadioHeading>{radio.active ? 'Radio activa' : 'Radio desactivada'}</RadioHeading>
                                    <RadioCaption>{context.reasons.length ? context.reasons.join(' · ') : context.label}</RadioCaption>
                                </View>
                                {context.energyCurve && <EnergyChart points={context.energyCurve} compact />}
                            </View>
                            <RadioCaption>{[radioPersonalityLabels[personality], `Similitud ${radioSimilarityLabels[similarity].toLowerCase()}`,
                                source, ...(downloadedOnly ? ['Solo descargas'] : [])].join(' · ')}</RadioCaption>
                            <RadioOptions options={{ auto: 'Automático', ...momentLabels }} value={radio.manualMoment ?? 'auto'}
                                onChange={value => { void radio.setMoment(value === 'auto' ? null : value); }} />
                            <View style={radioLayout.wrap}>
                                <RadioButton label={radio.active ? 'Detener Radio' : 'Iniciar Radio'} filled
                                    icon={radio.active ? 'stop-outline' : 'play-outline'}
                                    disabled={!radio.active && (!currentSong || (scope === 'playlists' && !playlistIds.length))}
                                    onPress={() => { void (radio.active ? radio.stop() : radio.start()); }} />
                            </View>
                            {!radio.active && scope === 'playlists' && !playlistIds.length && (
                                <RadioCaption>Elige al menos una playlist en Configuración.</RadioCaption>
                            )}
                        </RadioCard>
                        {currentSong && <RadioCard>
                            <RadioHeading>En reproducción</RadioHeading>
                            <RadioSong song={currentSong} />
                            {radio.active && <View style={radioLayout.wrap}>
                                <RadioButton label={isPlaying ? 'Pausar' : 'Reproducir'} icon={isPlaying ? 'pause-outline' : 'play-outline'}
                                    onPress={() => { void togglePlay(); }} />
                                <RadioButton label={liked ? 'Me gusta guardado' : 'Me gusta en Radio'} icon={liked ? 'heart' : 'heart-outline'}
                                    accessibilityLabel={liked ? 'Quitar me gusta de Radio' : 'Me gusta en Radio'}
                                    selected={liked} onPress={() => { void radio.like(!liked); }} />
                                <RadioButton label="Saltar canción" icon="play-skip-forward-outline" onPress={() => { void nextSong(); }} />
                            </View>}
                        </RadioCard>}
                        {radio.active && (
                            <RadioCard>
                                <RadioHeading>Próxima recomendación</RadioHeading>
                                {radio.busy && <View accessibilityLiveRegion="polite" style={radioLayout.row}>
                                    <ActivityIndicator color={colors.primary} />
                                    <RadioCaption>Buscando canciones compatibles…</RadioCaption>
                                </View>}
                                {next && !radio.busy && <>
                                    <RadioRecommendation key={radioSongKey(next.song)} pick={next} startOpen />
                                    <View style={radioLayout.wrap}>
                                        <RadioButton label="Descartar recomendación" icon="close-outline" onPress={() => { void radio.reject(); }} />
                                    </View>
                                </>}
                                {!next && !radio.busy && <>
                                    <RadioCaption>Por ahora no hay una recomendación para esta canción.</RadioCaption>
                                    <View style={radioLayout.wrap}>
                                        <RadioButton label="Reintentar" icon="refresh-outline" onPress={() => { void radio.retry(); }} />
                                    </View>
                                </>}
                            </RadioCard>
                        )}
                        {radio.active && next && !radio.busy && radio.recommendations.length > 1 && <>
                            <RadioHeading>Alternativas</RadioHeading>
                            {radio.recommendations.slice(1).map(pick => (
                                <RadioCard key={radioSongKey(pick.song)}>
                                    <RadioRecommendation pick={pick} />
                                    <View style={radioLayout.wrap}>
                                        <RadioButton label="Elegir siguiente" accessibilityLabel={`Elegir ${pick.song.title} como siguiente`}
                                            icon="play-forward-outline" onPress={() => { void radio.choose(radioSongKey(pick.song)); }} />
                                    </View>
                                </RadioCard>
                            ))}
                        </>}
                    </>}
                    {page === 'settings' && <RadioPreferences settings={radio.settings}
                        configure={patch => { void radio.configure(patch); }} playlists={radio.playlists}
                        loadPlaylists={() => { void radio.loadPlaylists(); }} />}
                    {page === 'history' && <RadioCard>
                        <RadioHeading>Historial local</RadioHeading>
                        {radio.recentEvents.length === 0 && <RadioCaption>Aquí aparecerán tus interacciones con Radio.</RadioCaption>}
                        <View style={radioLayout.wrap}>
                            <RadioButton label="Borrar historial" icon="trash-outline" danger
                                disabled={!radio.active && radio.recentEvents.length === 0} onPress={clear} />
                        </View>
                        {radio.recentEvents.map((event, index) => (
                            <View key={`${event.at}-${event.kind}-${event.song.id}-${index}`}
                                style={[styles.historyRow, { borderTopColor: chrome.border }]}>
                                <Text style={[styles.songTitle, { color: colors.text }]}>{event.song.title}</Text>
                                <RadioCaption>{historyLabels[event.kind] ?? event.kind} · {new Date(event.at).toLocaleString()}</RadioCaption>
                            </View>
                        ))}
                    </RadioCard>}
                    </>}
                </ScrollView>
            </View>
        </Modal>
    );
}

function RadioSong({ song }: { song: Song }) {
    const { colors } = useRadioTheme();
    return (
        <View style={radioLayout.row}>
            <AlbumArt coverArtId={song.coverArt} size={48} borderRadius={6} iconSize={21} />
            <View style={radioLayout.flex}>
                <Text style={[styles.songTitle, { color: colors.text }]}>{song.title}</Text>
                <RadioCaption>{song.artist}</RadioCaption>
            </View>
        </View>
    );
}

function RadioRecommendation({ pick, startOpen = false }: { pick: RadioPick; startOpen?: boolean }) {
    const [showReasons, setShowReasons] = useState(startOpen);
    return (
        <>
            <RadioSong song={pick.song} />
            <RadioCaption>Compatibilidad {Math.round(pick.compatibility * 100)}% · Calidad de datos {Math.round(pick.confidence * 100)}%</RadioCaption>
            <View style={radioLayout.wrap}>
                <RadioButton label={showReasons ? 'Ocultar razones' : '¿Por qué esta canción?'}
                    icon={showReasons ? 'chevron-up' : 'chevron-down'} onPress={() => setShowReasons(open => !open)} />
            </View>
            {showReasons && (pick.explanation.length > 0
                ? pick.explanation.map((reason, index) => <RadioCaption key={`${index}-${reason}`}>• {reason}</RadioCaption>)
                : <RadioCaption>Hay poca información musical para explicar esta recomendación.</RadioCaption>)}
            {showReasons && pick.evidence.missing.length > 0 && (
                <RadioCaption>Datos musicales ausentes · {pick.evidence.missing.map(item => missingLabels[item]).join(', ')}</RadioCaption>
            )}
        </>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    header: { borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, gap: 8 },
    back: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
    title: { fontSize: 26, fontWeight: '800' },
    content: { gap: 14, paddingHorizontal: 16, paddingTop: 14, width: '100%', maxWidth: 760, alignSelf: 'center' },
    songTitle: { fontSize: 16, fontWeight: '700' },
    historyRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 9, gap: 3 },
});
