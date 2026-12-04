import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import TrackPlayer from 'react-native-track-player';
import { CacheManager } from '../../services/CacheManager';
import { downloadWithStems, useDownloadStore } from '../../store/downloadStore';
import { useThemeStore } from '../../store/themeStore';
import { usePlayerStore } from '../../store/playerStore';
import { getThemeChrome } from '../../theme/chrome';
import type { Song } from '../../types';
import { chooseDownloadQuality, requestSongDownload } from '../../components/downloadQualityDialog';
import { qualityLabel } from '../../services/downloadQuality';
import { offlineStems, playlistStemSong, type StemStatus } from './stemsNative';
import { FastPreparationSwitch, PreparationProgress, StemAccelerationSwitch, StemPlaybackSwitch, StemPreparationDetails } from './PreparationControls';
import { PlaylistStemsPanel } from './PlaylistStemsPanel';

import { adjustStemMix, stemChannels, stemMix, stemMixChanged, stemMuted } from './stemMix';
import { useStemMix } from './useStemMix';

export function OfflineStemsPanel({ song }: { song: Song }) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    const downloading = useDownloadStore(state => state.currentDownload?.songId === song.id);
    const playingSong = usePlayerStore(state => state.player.isPlaying);
    const localIOS = Platform.OS === 'ios' && song.id.startsWith('local-');
    const [uri, setUri] = useState<string | null>(null);
    const [status, setStatus] = useState<StemStatus>();
    const [working, setWorking] = useState(false);
    const [notice, setNotice] = useState('');
    const controls = useStemMix(uri, status, setNotice);
    const [playlistStemsOpen, setPlaylistStemsOpen] = useState(false);
    const processing = useRef(false);
    const mounted = useRef(false);

    useEffect(() => {
        mounted.current = true;
        const bridge = offlineStems;
        if (!bridge) return;
        const poll = async () => {
            try {
                const local = localIOS ? song.path ?? null : useDownloadStore.getState().downloadedSongs[song.id]
                    ? CacheManager.getLocalUri(song.id, song.suffix) : null;
                const state = await (bridge.stemSongStatus?.(local, song.id) ?? bridge.status(local));
                if (mounted.current) {
                    setUri(local);
                    setStatus(state);
                }
            } catch (error) {
                if (mounted.current) setNotice(message(error));
            }
        };
        void useDownloadStore.getState().loadDownloads()
            .then(() => CacheManager.init()).then(poll)
            .catch(error => { if (mounted.current) setNotice(message(error)); });
        const timer = setInterval(() => void poll(), 500);
        return () => {
            mounted.current = false;
            clearInterval(timer);
            void bridge.stopComparison().catch(() => {});
        };
    }, [localIOS, song.id, song.path, song.suffix]);

    const action = async (operation: () => Promise<string | void>) => {
        if (processing.current || !offlineStems) return;
        processing.current = true;
        setWorking(true);
        setNotice('');
        try {
            const result = await operation();
            if (!mounted.current) return;
            const local = localIOS ? song.path ?? null : useDownloadStore.getState().downloadedSongs[song.id]
                ? CacheManager.getLocalUri(song.id, song.suffix) : null;
            setUri(local);
            setStatus(await (offlineStems.stemSongStatus?.(local, song.id) ?? offlineStems.status(local)));
            if (result) setNotice(result);
        } catch (error) {
            if (mounted.current) setNotice(message(error));
        } finally {
            processing.current = false;
            if (mounted.current) setWorking(false);
        }
    };

    const downloadOriginal = () => requestSongDownload([song], quality => action(async () => {
        const downloads = useDownloadStore.getState();
        const lastFailure = downloads.failures[0]?.id;
        await downloads.downloadSong(song, quality ?? 'flac', { replace: true });
        const state = useDownloadStore.getState();
        const failure = state.failures[0];
        if (failure?.id !== lastFailure && failure?.song?.id === song.id) throw new Error(failure.reason);
        const published = state.downloadedSongs[song.id] && CacheManager.getLocalUri(song.id, song.suffix);
        if (!published) throw new Error('La descarga quedó pendiente. Consulta su estado en Descargas.');
        await offlineStems?.useOriginal(published);
        controls.reset();
        return 'Canción descargada.';
    }));

    const prepareStems = (converting = false) => chooseDownloadQuality([song], 'stems', quality => action(async () => {
        if (offlineStems?.enqueueStemSong) {
            await offlineStems.enqueueStemSong(JSON.stringify(playlistStemSong(song)), uri, quality);
            return;
        }
        if (!uri) return downloadWithStems(song, quality);
        if (offlineStems?.enqueueQuality) await offlineStems.enqueueQuality(uri, song.title, quality, null);
        else await offlineStems?.enqueue(uri, song.title);
    }), converting);

    const bridge = offlineStems;
    if (!bridge || status?.available === false) return null;
    if (song.id.startsWith('local-') && !localIOS) return (
        <View style={[styles.section, { borderColor: chrome.border }]}>
            <Pressable accessibilityRole="button" onPress={() => setPlaylistStemsOpen(true)}
                style={[styles.button, { backgroundColor: chrome.mutedSurface }]}>
                <Text style={{ color: theme.colors.text, fontWeight: '600' }}>Stems de la playlist</Text>
            </Pressable>
            {playlistStemsOpen && <PlaylistStemsPanel visible onClose={() => setPlaylistStemsOpen(false)} />}
        </View>
    );

    const disabled = working || downloading || !status;
    const setStemAcceleration = bridge.setStemAcceleration;
    const preparing = status?.phase === 'separate' || status?.phase === 'render';
    const comparing = status?.phase === 'compare';
    const live = Boolean(bridge.setLiveMix);
    const mix = comparing ? stemMix(status.gains, status.muted) : controls.mix;
    const adjusted = stemMixChanged(mix);
    const waiting = status?.waitingForPlayback ? 'En espera de que se pause la reproducción'
        : status?.fast || status?.plugged ? 'En cola' : 'En espera de carga';
    const detail = comparing ? 'A → B → A · original, remezcla y original'
        : status?.hasStems ? (live ? 'Los ajustes se escuchan en vivo.' : 'Stems listos para ajustar.')
            : 'Preparación opcional para esta canción.';
    const button = (label: string, onPress: () => void, blocked = false, key = label) => (
        <Pressable key={key} accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ disabled: disabled || blocked }} disabled={disabled || blocked}
            style={[styles.button, { backgroundColor: chrome.mutedSurface, opacity: disabled || blocked ? 0.5 : 1 }]}
            onPress={onPress}>
            <Text style={{ color: theme.colors.text, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
        </Pressable>
    );

    return (
        <View style={[styles.section, { borderColor: chrome.border }]}>
            <Text style={[styles.title, { color: theme.colors.text }]}>Stems · {song.title}</Text>
            {status?.hasStems && (
                <Text style={{ color: theme.colors.textSecondary }}>
                    {status.quality ? qualityLabel(status.quality) : 'PCM float32'}
                </Text>
            )}
            {status?.hasStems && status.phase !== 'separate' && <StemPreparationDetails result={status} />}
            <FastPreparationSwitch value={Boolean(status?.fast)} disabled={disabled}
                onChange={fast => void action(() => bridge.setFast('STEMS', fast))} />
            {bridge.setStemsWhilePlaying && <StemPlaybackSwitch value={Boolean(status?.whilePlaying)} disabled={disabled}
                onChange={enabled => void action(() => bridge.setStemsWhilePlaying!(enabled))} />}
            {setStemAcceleration && typeof status?.accelerated === 'boolean' &&
                <StemAccelerationSwitch value={status.accelerated} disabled={disabled}
                    onChange={enabled => void action(() => setStemAcceleration(enabled))} />}
            {status && status.remaining > 0
                ? <PreparationProgress progress={status.progress} remaining={status.remaining} waiting={waiting} />
                : <Text style={{ color: theme.colors.textSecondary }} accessibilityLiveRegion="polite">{detail}</Text>}
            {(notice || status?.error) ? (
                <Text style={{ color: theme.colors.text }} accessibilityLiveRegion="polite">{notice || status?.error}</Text>
            ) : null}
            {(working || downloading) && <Text style={{ color: theme.colors.textSecondary }}>Preparando descarga o tarea…</Text>}
            <View style={styles.actions}>
                {button('Stems de la playlist', () => setPlaylistStemsOpen(true))}
                {!preparing && button(uri
                    ? status?.hasStems ? 'Convertir calidad de stems' : 'Preparar stems del archivo local'
                    : 'Descargar con stems', () => void prepareStems(Boolean(status?.hasStems)))}
                {!localIOS && button(uri ? 'Volver a descargar canción' : 'Descargar canción', () => void downloadOriginal(), preparing)}
                {uri && (preparing || comparing) &&
                    button(preparing ? 'Cancelar preparación' : 'Editar ganancias', () => void action(() => bridge.cancel(uri)))}
                {uri && (status?.saved || (!comparing && adjusted)) &&
                    button('Usar original', () => void action(async () => {
                        await bridge.useOriginal(uri);
                        controls.reset();
                    }))}
                {playingSong && (preparing || status?.hasStems) &&
                    button('Pausar la canción', () => void action(() => TrackPlayer.pause()))}
            </View>
            {playlistStemsOpen && <PlaylistStemsPanel visible onClose={() => setPlaylistStemsOpen(false)} />}
            {status?.saved && <Text style={{ color: theme.colors.textSecondary }}>Remezcla guardada para la próxima carga de la canción.</Text>}
            {uri && status?.hasStems && !preparing && (
                <>
                    {stemChannels.map(({ title, index }) => {
                        const gain = mix.gains[index];
                        const muted = stemMuted(mix, index);
                        return (
                            <View style={styles.control} key={title}>
                                <Text style={{ color: theme.colors.text, flex: 1 }}>{title} · {gain > 0 ? '+' : ''}{gain} dB{muted ? ' · Off' : ''}</Text>
                                {([-1, 1] as const).map(delta => (
                                    <Pressable key={delta} accessibilityRole="button"
                                        accessibilityLabel={`${delta < 0 ? 'Bajar' : 'Subir'} ${title} 1 dB`}
                                        disabled={disabled || comparing || adjustStemMix(mix, index, delta) === mix}
                                        style={[styles.step, { backgroundColor: chrome.mutedSurface }]}
                                        onPress={() => controls.change(index, delta)}>
                                        <Text style={{ color: theme.colors.text, fontSize: 18 }}>{delta < 0 ? '−' : '+'}</Text>
                                    </Pressable>
                                ))}
                                {(live || Platform.OS === 'ios' && bridge.requestStemComparison) && <Switch accessibilityLabel={`Silenciar ${title}`} value={muted}
                                    disabled={disabled || comparing} onValueChange={() => controls.change(index)}
                                    trackColor={{ false: chrome.border, true: theme.colors.primary }} />}
                            </View>
                        );
                    })}
                    <View style={styles.actions}>
                        {status.phase !== 'compare' && button('Preparar comparación A/B',
                            () => void action(() => controls.compare(uri)),
                            status.waitingForPlayback || !adjusted)}
                        {!comparing && bridge.saveLiveMix && button('Guardar remezcla',
                            () => void action(() => controls.save(uri)),
                            !adjusted && !controls.edited)}
                        {comparing && button(status.playing ? 'Detener comparación' : 'Escuchar A/B',
                            () => void action(() => status.playing ? bridge.stopComparison() : bridge.compare(uri)),
                            status.waitingForPlayback && !status.playing)}
                        {comparing && button('Guardar remezcla', () => void action(() => bridge.approve(uri)), !status.compared || status.playing)}
                    </View>
                    {comparing && status.waitingForPlayback && !status.playing &&
                        <Text style={{ color: theme.colors.textSecondary }}>Pausa la canción para escuchar A/B.</Text>}
                </>
            )}
        </View>
    );
}

function message(error: unknown) {
    return error instanceof Error ? error.message : 'No se pudo completar la operación de stems.';
}

const styles = StyleSheet.create({
    section: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14, gap: 9 },
    title: { fontWeight: '700', fontSize: 16 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
    control: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
});
