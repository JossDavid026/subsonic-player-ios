import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import TrackPlayer from 'react-native-track-player';
import { subsonicApi } from '../../api/subsonic';
import { offlineStems, playlistStemSong } from '../../features/automix/stemsNative';
import { CacheManager } from '../../services/CacheManager';
import { downloadWithStems, useDownloadStore } from '../../store/downloadStore';
import { useNetworkStore } from '../../store/networkStore';
import { usePlayerStore } from '../../store/playerStore';
import type { TVNavigation } from '../../navigation/tvRoutes';
import type { Song } from '../../types';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, tvStyles } from './TVUI';
import { useTVNativeState } from './useTVNativeState';

import { adjustStemMix, stemChannels, stemMix, stemMixChanged, stemMuted } from '../../features/automix/stemMix';
import { useStemMix } from '../../features/automix/useStemMix';

export function TVStemsScreen({ navigation, route }: {
    navigation: Pick<TVNavigation, 'goBack'>;
    route: { params: { song: Song } };
}) {
    const { song } = route.params;
    const bridge = offlineStems;
    const active = useIsFocused();
    const offline = useNetworkStore(store => store.isOffline);
    const playing = usePlayerStore(store => store.player.isPlaying);
    const record = useDownloadStore(store => store.downloadedSongs[song.id]);
    const uri = record ? CacheManager.getLocalUri(song.id, song.suffix) : null;
    const read = useCallback(() => bridge?.status(uri) ?? Promise.resolve(undefined), [bridge, uri]);
    const state = useTVNativeState(read);
    const { value: status, run } = state;
    const [mixError, setMixError] = useState('');
    const controls = useStemMix(uri, status, setMixError);
    const preparing = status?.phase === 'separate' || status?.phase === 'render';
    const comparing = status?.phase === 'compare';
    const mix = comparing ? stemMix(status.gains, status.muted) : controls.mix;
    const adjusted = stemMixChanged(mix);

    useEffect(() => {
        if (!active) return;
        void useDownloadStore.getState().loadDownloads();
        return () => { void bridge?.stopComparison().catch(() => {}); };
    }, [active, bridge]);

    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Separar pistas" detail={`${song.title} · ${song.artist}`} /></View>
        {!bridge || status?.available === false ? <TVFeedback title="Separación de pistas no disponible en esta televisión"
            detail="Requiere la versión de 64 bits y un dispositivo capaz de procesar el modelo." />
            : !status ? <TVFeedback title="Comprobando la separación de pistas…" busy={!state.error} /> : <>
            <Text style={tvStyles.body}>Ajusta la voz, la batería, el bajo y el resto de instrumentos por separado.</Text>
            {status.progress ? <TVFeedback title={status.progress.title}
                detail={`${status.progress.percent}% · ${status.remaining} pendientes`} busy />
                : status.remaining > 0 && <Text style={tvStyles.body}>{status.waitingForPlayback ? 'Pausa la música para continuar.'
                    : status.fast || status.plugged ? 'Preparación en cola.' : 'En espera de alimentación.'}</Text>}
            <View style={[tvStyles.row, tvStyles.section]}>
                {!uri && !song.id.startsWith('local-') && <TVAction label="Descargar con stems" icon="download-outline"
                    focusKey="stems/download" disabled={offline} onPress={() => void run(() => downloadWithStems(song))} />}
                {uri && !status.hasStems && !preparing && <TVAction label="Preparar pistas" icon="layers-outline"
                    focusKey="stems/prepare" onPress={() => void run(() => bridge.enqueue(uri, song.title))} />}
                <TVAction label={status.fast ? 'Modo rápido activado' : 'Modo rápido'} selected={status.fast}
                    icon="flash-outline" focusKey="stems/fast" onPress={() => void run(() => bridge.setFast('STEMS', !status.fast))} />
                {playing && <TVAction label="Pausar música" icon="pause" focusKey="stems/pause"
                    onPress={() => void run(() => TrackPlayer.pause())} />}
                {uri && (preparing || comparing) && <TVAction label={preparing ? 'Cancelar preparación' : 'Volver a ajustar'}
                    focusKey="stems/cancel" onPress={() => void run(() => bridge.cancel(uri))} />}
                {uri && (status.saved || (!comparing && adjusted)) && <TVAction label="Usar original" focusKey="stems/original"
                    onPress={() => void run(async () => { await bridge.useOriginal(uri); controls.reset(); })} />}
            </View>
            {uri && status.hasStems && !preparing && <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Remezcla</Text>
                {stemChannels.map(({ title, index }) => <View key={index} style={tvStyles.row}>
                    <Text style={[tvStyles.body, { width: 135 }]}>{title} · {mix.gains[index]} dB</Text>
                    {([-1, 1] as const).map(delta => <TVAction key={delta} label={delta < 0 ? '−1 dB' : '+1 dB'}
                        focusKey={`stems/gain/${index}/${delta}`} disabled={state.busy || comparing || adjustStemMix(mix, index, delta) === mix}
                        onPress={() => controls.change(index, delta)} />)}
                    {bridge.setLiveMix && <TVAction label={stemMuted(mix, index) ? 'Restaurar' : 'Silenciar'}
                        selected={stemMuted(mix, index)} focusKey={`stems/mute/${index}`} disabled={state.busy || comparing}
                        onPress={() => controls.change(index)} />}
                </View>)}
                <View style={tvStyles.row}>
                    {!comparing ? <>
                        <TVAction label="Preparar comparación A/B" focusKey="stems/render"
                            disabled={state.busy || status.waitingForPlayback || !adjusted} onPress={() => void run(() => controls.compare(uri))} />
                        {bridge.saveLiveMix && <TVAction label="Guardar remezcla" focusKey="stems/save"
                            disabled={state.busy || (!adjusted && !controls.edited)} onPress={() => void run(() => controls.save(uri))} />}
                    </>
                        : <>
                            <TVAction label={status.playing ? 'Detener comparación' : 'Escuchar A/B'} focusKey="stems/compare"
                                disabled={status.waitingForPlayback && !status.playing}
                                onPress={() => void run(() => status.playing ? bridge.stopComparison() : bridge.compare(uri))} />
                            <TVAction label="Guardar remezcla" focusKey="stems/save" disabled={!status.compared || status.playing}
                                onPress={() => void run(() => bridge.approve(uri))} />
                        </>}
                </View>
            </View>}
            {status.saved && <Text style={tvStyles.body}>La remezcla se usará la próxima vez que abras esta canción.</Text>}
            {(mixError || status.error) && <Text style={tvStyles.error}>{mixError || status.error}</Text>}
        </>}
        {(state.busy || state.error) && <Text accessibilityLiveRegion="polite" style={state.error ? tvStyles.error : tvStyles.body}>
            {state.error || 'Aplicando cambios…'}
        </Text>}
    </TVPage>;
}

interface StemBatch {
    id: string; mode: 'running' | 'paused' | 'cancelled'; total: number;
    ready: number; failed: number; missing: number; percent: number;
}
interface StemQueue { available: boolean; fast: boolean; batches: StemBatch[]; }

async function loadTVPlaylist(id: string) {
    const downloads = useDownloadStore.getState();
    if (!useNetworkStore.getState().isOffline) {
        try { return await subsonicApi.getPlaylist(id); } catch { /* Try the offline copy. */ }
    }
    await downloads.loadDownloads();
    const stored = useDownloadStore.getState().downloadedPlaylists[id];
    if (!stored) throw new Error('Playlist unavailable');
    return { playlist: stored.playlist, songs: stored.songs.filter(song => downloads.validateDownload(song.id)) };
}

export function TVPlaylistStemsScreen({ navigation, route }: {
    navigation: Pick<TVNavigation, 'goBack'>;
    route: { params: { playlistId: string; playlistName: string } };
}) {
    const { playlistId, playlistName } = route.params;
    const bridge = offlineStems;
    const read = useCallback(async () => {
        if (!bridge) return undefined;
        return JSON.parse(await bridge.playlistStemsStatus(playlistId)) as StemQueue;
    }, [bridge, playlistId]);
    const { value: queue, run, busy, error } = useTVNativeState(read);
    const [startError, setStartError] = useState('');
    const batch = queue?.batches.find(item => item.id === playlistId);
    const completed = batch && batch.ready + batch.failed >= batch.total;

    const enqueue = (force: boolean) => void run(async () => {
        if (!bridge) return;
        setStartError('');
        const { playlist, songs } = await loadTVPlaylist(playlistId);
        if (!songs.length || (useNetworkStore.getState().isOffline && songs.length !== playlist.songCount)) {
            setStartError('Abre la playlist completa con conexión para preparar todas sus canciones.');
            return;
        }
        const downloads = useDownloadStore.getState().downloadedSongs;
        const entries = songs.map(song => {
            const candidate = song.id.startsWith('local-') ? song.path : downloads[song.id]
                ? CacheManager.getLocalUri(song.id, song.suffix) : null;
            const local = candidate?.startsWith('/') ? `file://${candidate}` : candidate;
            return { song: playlistStemSong(song), uri: local && /^(file|content):/.test(local) ? local : null };
        });
        await bridge.enqueuePlaylistStems(playlistId, playlistName, JSON.stringify(entries), force);
    });

    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Stems de la playlist" detail={playlistName} /></View>
        {!bridge || queue?.available === false ? <TVFeedback title="Separación de pistas no disponible en esta televisión" />
            : !queue ? <TVFeedback title="Consultando la cola…" busy={!error} /> : <>
            <Text style={tvStyles.body}>Prepara las canciones en segundo plano. Puedes pausar y reanudar la cola.</Text>
            {batch && <TVFeedback title={`${batch.ready} de ${batch.total} canciones listas`}
                detail={`${batch.percent}% · ${batch.failed} con error · ${batch.missing} por descargar`} />}
            <View style={[tvStyles.row, tvStyles.section]}>
                {(!batch || completed || batch.mode === 'cancelled') && <TVAction label={completed ? 'Preparar de nuevo' : 'Preparar playlist'}
                    filled icon="layers-outline" focusKey="playlist-stems/prepare" onPress={() => enqueue(Boolean(completed))} />}
                {batch && !completed && batch.mode !== 'cancelled' && <>
                    <TVAction label={batch.mode === 'paused' ? 'Reanudar cola' : 'Pausar cola'} focusKey="playlist-stems/toggle"
                        onPress={() => void run(() => bridge.controlPlaylistStems(playlistId, batch.mode === 'paused' ? 'running' : 'paused'))} />
                    <TVAction label="Cancelar cola" focusKey="playlist-stems/cancel"
                        onPress={() => void run(() => bridge.controlPlaylistStems(playlistId, 'cancelled'))} />
                </>}
                <TVAction label="Modo rápido" icon="flash-outline" selected={queue.fast} focusKey="playlist-stems/fast"
                    onPress={() => void run(() => bridge.setFast('STEMS', !queue.fast))} />
            </View>
        </>}
        {(error || startError || busy) && <Text accessibilityLiveRegion="polite" style={error || startError ? tvStyles.error : tvStyles.body}>
            {startError || error || 'Actualizando la cola…'}
        </Text>}
    </TVPage>;
}
