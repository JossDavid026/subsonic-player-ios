import { chooseDownloadQuality } from '../../components/downloadQualityDialog';
import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import TrackPlayer from 'react-native-track-player';
import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';
import { useConfigStore } from '../../store/configStore';
import { useDownloadStore } from '../../store/downloadStore';
import { useLocalPlaylistStore } from '../../store/localPlaylistStore';
import { useNetworkStore } from '../../store/networkStore';
import { useThemeStore } from '../../store/themeStore';
import { getThemeChrome } from '../../theme/chrome';
import type { Playlist, Song } from '../../types';
import { offlineStems, playlistStemSong, type StemPreparationResult } from './stemsNative';
import { FastPreparationSwitch, StemAccelerationSwitch, StemPlaybackSwitch, StemPreparationDetails } from './PreparationControls';

type PlaylistSource = Pick<Playlist, 'id' | 'name' | 'songCount'> & { songs?: Song[] };
type StemRow = StemPreparationResult & {
    id: string; title: string; state: keyof typeof statusLabels; reason?: string; skipped: boolean; percent: number; priority?: boolean;
};
type StemCandidate = { id: string; song: Song };
type StemBatch = {
    id: string; name: string; mode: 'running' | 'paused' | 'cancelled'; total: number;
    ready: number; failed: number; missing: number; percent: number; position?: number;
    active: boolean; stage?: string; tracks?: StemRow[];
};
type StemQueue = {
    available: boolean; fast: boolean; accelerated?: boolean; whilePlaying?: boolean; plugged: boolean; playing: boolean;
    networkWaiting?: string; batches: StemBatch[];
};

const statusLabels = {
    pending: 'Pendiente', processing: 'Procesando', ready: 'Listo',
    failed: 'Falló', missing: 'Sin descargar · pendiente', cancelled: 'Cancelada',
};

function stemInput(song: Song) {
    const downloads = useDownloadStore.getState().downloadedSongs;
    const path = song.id.startsWith('local-') ? song.path : downloads[song.id] ? CacheManager.getLocalUri(song.id, song.suffix) : null;
    const uri = path?.startsWith('/') ? `file://${path.split('/').map(encodeURIComponent).join('/')}` : path;
    return { song: playlistStemSong(song), uri: uri && /^(file|content):/.test(uri) ? uri : null };
}

export function PlaylistStemsPanel({ visible, source, onClose }: {
    visible: boolean; source?: PlaylistSource; onClose: () => void;
}) {
    const theme = useThemeStore(state => state.currentTheme);
    const chrome = getThemeChrome(theme);
    const { colors } = theme;
    const insets = useSafeAreaInsets();
    const localMode = useConfigStore(state => state.appMode === 'local');
    const offline = useNetworkStore(state => state.isOffline);
    const [selected, setSelected] = useState<PlaylistSource>();
    const [sources, setSources] = useState<PlaylistSource[]>([]);
    const [queue, setQueue] = useState<StemQueue>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [songChoices, setSongChoices] = useState<StemCandidate[]>();
    const operation = useRef(false);
    const selection = source ?? selected;
    const id = selection?.id;
    const bridge = offlineStems;
    const setStemAcceleration = bridge?.setStemAcceleration;

    useEffect(() => {
        if (!visible || !bridge?.playlistStemsStatus) return;
        let open = true;
        const refresh = async () => {
            try {
                const next = JSON.parse(await bridge.playlistStemsStatus(id ?? null)) as StemQueue;
                if (open) setQueue(next);
            } catch {
                if (open) setError('No se pudo leer la cola de stems.');
            }
        };
        void useDownloadStore.getState().loadDownloads().then(refresh).catch(() => {
            if (open) setError('No se pudo cargar la biblioteca descargada.');
        });
        const timer = setInterval(() => void refresh(), 500);
        return () => { open = false; clearInterval(timer); };
    }, [bridge, id, visible]);

    useEffect(() => {
        if (!visible || source) return;
        let open = true;
        async function load() {
            const downloads = useDownloadStore.getState();
            await downloads.loadDownloads();
            const cached = Object.values(useDownloadStore.getState().downloadedPlaylists)
                .map(entry => ({ ...entry.playlist, songs: entry.songs }));
            if (localMode) {
                await useLocalPlaylistStore.getState().loadPlaylists();
                const local = useLocalPlaylistStore.getState().playlists;
                if (open) setSources(local.map(list => ({ ...list, songCount: list.songs.length })));
                return;
            }
            if (open) setSources(cached);
            if (!offline) {
                const playlists = await subsonicApi.getPlaylists();
                if (open) setSources(playlists);
            }
        }
        void load().catch(() => { if (open) setError('No se pudieron consultar las playlists del servidor.'); });
        return () => { open = false; };
    }, [localMode, offline, source, visible]);

    const act = async (change: () => Promise<void>) => {
        if (operation.current || !bridge) return;
        operation.current = true;
        setBusy(true);
        setError('');
        try {
            await change();
            setQueue(JSON.parse(await bridge.playlistStemsStatus(id ?? null)) as StemQueue);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'No se pudo actualizar la cola.');
        } finally {
            operation.current = false;
            setBusy(false);
        }
    };

    const getSongs = async (list: PlaylistSource) => {
        await useDownloadStore.getState().loadDownloads();
        const downloads = useDownloadStore.getState();
        const songs = list.songs ?? (useNetworkStore.getState().isOffline
            ? downloads.downloadedPlaylists[list.id]?.songs
            : (await subsonicApi.getPlaylist(list.id)).songs);
        if (!songs?.length || (useNetworkStore.getState().isOffline && songs.length !== list.songCount)) {
            throw new Error('Abre la playlist completa con conexión para poner todas sus canciones en cola.');
        }
        return songs;
    };

    const start = (force: boolean) => void act(async () => {
        if (!selection || !bridge) return;
        const songs = await getSongs(selection);
        const entries = songs.map(stemInput);
        await chooseDownloadQuality(songs, 'stems', async quality => {
            const requests = entries.map(entry => ({ ...entry, quality }));
            try {
                await bridge.enqueuePlaylistStems(selection.id, selection.name, JSON.stringify(requests), force);
                setQueue(JSON.parse(await bridge.playlistStemsStatus(id ?? null)) as StemQueue);
            } catch (error) {
                setError(error instanceof Error ? error.message : 'No se pudo iniciar la preparación.');
            }
        }, false, 'playlist');
    });

    const selectSong = (list: PlaylistSource) => void act(async () => {
        const songs = await getSongs(list);
        setSongChoices(songs.map((song, position) => ({ id: `${song.id}:${position}`, song })));
    });

    const startSong = (song: Song) => chooseDownloadQuality([song], 'stems', quality => act(async () => {
        const input = stemInput(song);
        await bridge?.enqueueStemSong?.(JSON.stringify(input.song), input.uri, quality);
        setSongChoices(undefined);
    }));

    const batch = queue?.batches.find(candidate => candidate.id === id);
    const complete = Boolean(batch && batch.ready + batch.failed === batch.total);
    const canStart = !batch || complete || batch.mode === 'cancelled';
    const button = (label: string, onPress: () => void, primary = false) => (
        <Pressable accessibilityRole="button" disabled={busy} onPress={onPress}
            style={[styles.button, { backgroundColor: primary ? colors.primary : chrome.mutedSurface, opacity: busy ? 0.55 : 1 }]}>
            <Text style={{ color: primary ? chrome.onPrimary : colors.text, fontWeight: '700' }}>{label}</Text>
        </Pressable>
    );
    const choices = new Map(sources.map(list => [list.id, list]));
    const batchesById = new Map(queue?.batches.map(list => [list.id, list]));
    queue?.batches.forEach(list => { if (!choices.has(list.id)) choices.set(list.id, { ...list, songCount: list.total }); });
    const choose = (list: PlaylistSource) => { setError(''); setSelected(list); };
    const remaining = batch ? batch.total - batch.ready - batch.failed : 0;
    const waiting = !batch ? null : batch.mode === 'cancelled' ? 'Cola cancelada'
        : complete ? 'Preparación terminada' : batch.mode === 'paused' ? 'Cola pausada' : batch.active ? batch.stage ?? 'Preparando…'
        : batch.missing === remaining && queue?.networkWaiting ? queue.networkWaiting
        : queue?.playing && !queue.whilePlaying ? 'En espera de que se pause la reproducción'
        : !queue?.fast && !queue?.plugged ? 'En espera de carga' : 'En cola';
    const close = () => { setSelected(undefined); setSongChoices(undefined); setError(''); onClose(); };

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
            <View style={[styles.backdrop, { backgroundColor: chrome.scrim }]}>
                <Pressable accessibilityLabel="Cerrar cola de stems" onPress={close} style={StyleSheet.absoluteFill} />
                <View style={[styles.sheet, { backgroundColor: chrome.sheetSurface }]}>
                    <View style={[styles.heading, { borderColor: chrome.border }]}>
                        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Stems de la playlist</Text>
                        <Pressable accessibilityRole="button" accessibilityLabel="Cerrar" onPress={close} style={styles.close}>
                            <Ionicons name="close" size={24} color={colors.text} />
                        </Pressable>
                    </View>
                    <FlatList<StemRow | PlaylistSource | StemCandidate> contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}
                        data={songChoices ?? (id ? batch?.tracks ?? [] : Array.from(choices.values()))}
                        keyExtractor={item => item.id}
                        ListHeaderComponent={(
                            <View style={styles.section}>
                                {selection && <Text style={[styles.name, { color: colors.text }]}>{selection.name}</Text>}
                                {!source && selected && button('Todas las playlists', () => { setSelected(undefined); setSongChoices(undefined); setError(''); })}
                                {queue?.available === false && <Text style={{ color: colors.textSecondary }}>{Platform.OS === 'ios'
                                    ? 'El motor de Stems no está disponible en este paquete.'
                                    : 'Stems requiere Android de 64 bits.'}</Text>}
                                {queue?.available && <FastPreparationSwitch value={queue.fast} disabled={busy}
                                    onChange={fast => void act(() => bridge!.setFast('STEMS', fast))} />}
                                {queue?.available && bridge?.setStemsWhilePlaying &&
                                    <StemPlaybackSwitch value={Boolean(queue.whilePlaying)} disabled={busy}
                                        onChange={enabled => void act(() => bridge.setStemsWhilePlaying!(enabled))} />}
                                {queue?.available && setStemAcceleration && typeof queue.accelerated === 'boolean' &&
                                    <StemAccelerationSwitch value={queue.accelerated} disabled={busy}
                                        onChange={enabled => void act(() => setStemAcceleration(enabled))} />}
                                {batch && (
                                    <View style={styles.section}>
                                        <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>
                                            {batch.position && batch.mode !== 'cancelled' ? `Canción ${batch.position} de ${batch.total} · ` : ''}
                                            {batch.percent} % total · {waiting}
                                        </Text>
                                        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: batch.percent }}
                                            style={[styles.bar, { backgroundColor: chrome.border }]}>
                                            <View style={[styles.bar, { width: `${batch.percent}%`, backgroundColor: colors.primary }]} />
                                        </View>
                                        <Text style={{ color: colors.textSecondary }}>
                                            {batch.ready === 1 ? '1 lista' : `${batch.ready} listas`} · {batch.failed === 1 ? '1 falló' : `${batch.failed} fallaron`}
                                            {batch.missing ? ` · ${batch.missing} sin descargar` : ''}
                                        </Text>
                                    </View>
                                )}
                                {queue?.available && selection && (canStart ? (
                                    <View style={styles.actions}>
                                        {button('Preparar stems', () => start(false), true)}
                                        {button('Reprocesar todos', () => start(true))}
                                    </View>
                                ) : batch && (
                                    <View style={styles.actions}>
                                        {queue.playing && !queue.whilePlaying && button('Pausar la reproducción', () => void act(() => TrackPlayer.pause()))}
                                        {batch.mode === 'paused'
                                            ? button('Continuar cola', () => void act(() => bridge!.controlPlaylistStems(batch.id, 'running')), true)
                                            : button('Pausar cola', () => void act(() => bridge!.controlPlaylistStems(batch.id, 'paused')))}
                                        {button('Cancelar cola', () => void act(() => bridge!.controlPlaylistStems(batch.id, 'cancelled')))}
                                    </View>
                                ))}
                                {queue?.available && selection && bridge?.enqueueStemSong && (songChoices
                                    ? button('Volver a la cola', () => setSongChoices(undefined))
                                    : canStart && button('Descargar stems por canción', () => selectSong(selection)))}
                                {error !== '' && <Text accessibilityLiveRegion="polite" style={{ color: chrome.warning }}>{error}</Text>}
                                {!id && queue?.available && choices.size === 0 && <Text style={{ color: colors.textSecondary }}>No hay playlists disponibles.</Text>}
                            </View>
                        )}
                        renderItem={({ item }) => 'state' in item ? (
                            <View style={[styles.row, { borderColor: chrome.border }]}>
                                <Text style={{ color: colors.text }}>{item.title}</Text>
                                <Text style={{ color: item.state === 'failed' ? chrome.warning : colors.textSecondary }}>
                                    {item.skipped ? 'Listo · ya tenía stems' : statusLabels[item.state]}
                                    {item.state === 'processing' ? ` · ${item.percent} %` : ''}
                                    {item.priority ? ' · Prioridad' : ''}
                                    {item.state === 'missing' && queue?.networkWaiting ? ` · ${queue.networkWaiting}` : ''}
                                    {item.reason ? ` · ${item.reason}` : ''}
                                </Text>
                                {item.state === 'ready' && <StemPreparationDetails result={item} />}
                                {bridge?.prioritizePlaylistStem && batch?.mode === 'running' && !item.priority &&
                                    (item.state === 'pending' || item.state === 'missing' || item.state === 'failed') &&
                                    button(item.state === 'failed' ? 'Reintentar con prioridad' : 'Dar prioridad',
                                        () => void act(() => bridge.prioritizePlaylistStem!(batch.id, item.id)))}
                            </View>
                        ) : 'song' in item ? (
                            <View style={[styles.row, { borderColor: chrome.border }]}>
                                <Text style={{ color: colors.text }}>{item.song.title}</Text>
                                {button('Descargar stems', () => void startSong(item.song))}
                            </View>
                        ) : (
                            <Pressable accessibilityRole="button" onPress={() => choose(item)}
                                style={[styles.row, { borderColor: chrome.border }]}>
                                <Text style={{ color: colors.text }}>{item.name}</Text>
                                <Text style={{ color: colors.textSecondary }}>
                                    {batchesById.has(item.id) ? `${batchesById.get(item.id)?.percent} % total`
                                        : item.songCount === 1 ? '1 canción' : `${item.songCount} canciones`}
                                </Text>
                            </Pressable>
                        )}
                    />
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
    sheet: { width: '100%', maxWidth: 580, height: '80%', borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' },
    heading: { paddingHorizontal: 20, minHeight: 54, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { fontSize: 21, fontWeight: '700' },
    name: { fontSize: 18, fontWeight: '700' },
    close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    content: { padding: 20, gap: 2 },
    section: { gap: 10 },
    bar: { overflow: 'hidden', height: 6, borderRadius: 3 },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    button: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10 },
    row: { minHeight: 48, justifyContent: 'center', paddingVertical: 9, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth },
});
