import React, { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useLibrarySelection } from '../../hooks/usePersonalLibrary';
import { useDownloadStore } from '../../store/downloadStore';
import { usePlayerStore } from '../../store/playerStore';
import { useNetworkStore } from '../../store/networkStore';
import { offlineStems } from '../../features/automix/stemsNative';
import { useLibraryStore } from '../../store/libraryStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVHeading, TVPage, tvStyles } from './TVUI';

export function TVTrackOptionsScreen({ navigation, route }: TVScreenProps<'TVTrackOptions'>) {
    const { song, queueIndex } = route.params;
    const queueLength = usePlayerStore(state => state.player.queue.length);
    const activeIndex = usePlayerStore(state => state.player.currentIndex);
    const queueItem = usePlayerStore(state => queueIndex === undefined ? undefined : state.player.queue[queueIndex]);
    const [notice, setNotice] = useState('');
    const [adding, setAdding] = useState(false);
    const saved = useLibrarySelection('songs', song.id);
    const offline = useNetworkStore(state => state.isOffline);
    const downloaded = useDownloadStore(state => Boolean(state.downloadedSongs[song.id]));
    const downloading = useDownloadStore(state => state.currentDownload?.songId === song.id);
    const playlists = useLibraryStore(state => state.playlists);
    const [selectPlaylist, setSelectPlaylist] = useState(false);

    const choosePlaylist = async (playlistId: string) => {
        if (adding) return;
        setAdding(true);
        try {
            await useLibraryStore.getState().addSongToPlaylist(playlistId, song.id);
            setNotice('Canción agregada.');
        } catch { setNotice('No se pudo agregar la canción.'); }
        finally { setAdding(false); }
    };

    const moveQueueItem = async (offset: number) => {
        const playback = usePlayerStore.getState();
        if (queueIndex === undefined || playback.player.queue[queueIndex] !== queueItem) return;
        try {
            await playback.reorderQueue(queueIndex, queueIndex + offset);
            navigation.goBack();
        } catch { setNotice('No se pudo mover la canción.'); }
    };

    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title={song.title} detail={song.artist} /></View>
        <View style={tvStyles.row}>
            <TVAction label="Reproducir a continuación" icon="play-forward-outline" focusKey="options/next" onPress={() => {
                usePlayerStore.getState().addNext(song);
                setNotice('Agregada a continuación.');
            }} />
            <TVAction label="Agregar a la cola" icon="list-outline" focusKey="options/queue" onPress={() => {
                usePlayerStore.getState().addToQueue(song);
                setNotice('Agregada a la cola.');
            }} />
            {!offline && !song.id.startsWith('local-') && <TVAction label="Agregar a playlist" icon="add-outline" focusKey="options/playlist"
                selected={selectPlaylist} onPress={() => {
                    if (!selectPlaylist && !playlists.length) void useLibraryStore.getState().fetchPlaylists();
                    setSelectPlaylist(value => !value);
                }} />}
            {saved.available && <TVAction label={saved.label} icon="bookmark-outline" focusKey="options/save"
                onPress={() => { if (!saved.pending) void saved.run(); }} />}
            {!song.id.startsWith('local-') && <TVAction label={downloaded ? 'Quitar descarga' : downloading ? 'Descargando…' : 'Descargar'}
                icon={downloaded ? 'trash-outline' : 'download-outline'} focusKey="options/download"
                disabled={offline && !downloaded} onPress={() => {
                    if (downloading) return;
                    if (downloaded) Alert.alert('Quitar descarga', `Se quitará «${song.title}» de esta televisión.`, [
                        { text: 'Cancelar', style: 'cancel' },
                        { text: 'Quitar', style: 'destructive', onPress: () => void useDownloadStore.getState().removeDownload(song.id) },
                    ], { cancelable: true });
                    else void useDownloadStore.getState().downloadSong(song);
                }} />}
            {offlineStems && <TVAction label="Separar pistas" icon="layers-outline" focusKey="options/stems"
                onPress={() => navigation.push('TVStems', { song })} />}
            {song.albumId && <TVAction label="Ir al álbum" icon="disc-outline" focusKey="options/album"
                onPress={() => navigation.push('TVAlbumDetail', { albumId: song.albumId!, albumName: song.album })} />}
        </View>
        {queueIndex !== undefined && queueItem?.id === song.id && <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Orden de la cola</Text>
            <View style={tvStyles.row}>
                <TVAction label="Mover arriba" icon="arrow-up" focusKey="queue/up" disabled={queueIndex === 0}
                    onPress={() => void moveQueueItem(-1)} />
                <TVAction label="Mover abajo" icon="arrow-down" focusKey="queue/down" disabled={queueIndex >= queueLength - 1}
                    onPress={() => void moveQueueItem(1)} />
                <TVAction label="Quitar de la cola" icon="close" focusKey="queue/remove" disabled={queueIndex === activeIndex}
                    onPress={() => {
                        const playback = usePlayerStore.getState();
                        if (playback.player.queue[queueIndex] !== queueItem || playback.player.currentIndex === queueIndex) return;
                        playback.removeFromQueue(queueIndex);
                        navigation.goBack();
                    }} />
            </View>
        </View>}
        {notice && <Text accessibilityLiveRegion="polite" style={[tvStyles.body, tvStyles.section]}>{notice}</Text>}
        {selectPlaylist && <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Elige una playlist</Text>
            {playlists.length ? playlists.map(playlist => <TVAction key={playlist.id} label={playlist.name}
                focusKey={`options/playlist/${playlist.id}`} icon="albums-outline" onPress={() => void choosePlaylist(playlist.id)} />)
                : <Text style={tvStyles.body}>No hay playlists disponibles.</Text>}
        </View>}
    </TVPage>;
}
