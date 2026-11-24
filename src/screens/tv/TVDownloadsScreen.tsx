import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useDownloadStore } from '../../store/downloadStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVFeedback, TVHeading, TVPage, TVSongs, TVTiles, tvStyles } from './TVUI';
import { playlistTile, playTVTrack } from './tvMedia';

export function TVDownloadsScreen({ navigation }: TVScreenProps<'TVDownloads'>) {
    const downloads = useDownloadStore();
    const [limit, setLimit] = useState(40);
    const [loading, setLoading] = useState(true);
    const songs = Object.values(downloads.downloadedSongs).sort((a, b) => b.downloadedAt - a.downloadedAt).map(item => item.song);
    const playlists = Object.values(downloads.downloadedPlaylists);
    const progress = downloads.playlistDownloadProgress;
    const pending = downloads.pendingPlaylistIds.length;

    useEffect(() => {
        let current = true;
        void useDownloadStore.getState().loadDownloads().finally(() => { if (current) setLoading(false); });
        return () => { current = false; };
    }, []);

    return <TVPage preferred={songs.length ? 'download/play' : 'nav/TVDownloads'}>
        <TVHeading title="Descargas" detail="Música guardada en esta televisión para escuchar sin conexión." />
        {songs.length > 0 && <View style={tvStyles.row}>
            <TVAction label="Reproducir descargas" icon="play" filled focusKey="download/play" onPress={() => void playTVTrack(songs[0], songs, navigation)} />
        </View>}
        {progress && <TVFeedback title={progress.playlistName}
            detail={`${progress.completed} de ${progress.total} · ${progress.currentSongTitle}`} busy />}
        {downloads.currentDownload && <TVFeedback busy title={`Descargando ${downloads.currentDownload.songTitle}…`} />}
        {pending > 0 && <View style={tvStyles.section}>
            <Text style={tvStyles.body}>{downloads.pausedReason ? `${pending} playlists en espera de conexión` : `${pending} playlists pendientes`}</Text>
            <TVAction label="Reanudar pendientes" icon="refresh-outline" focusKey="download/resume"
                onPress={() => void downloads.resumePendingDownloads({ manual: true })} />
        </View>}
        {downloads.failures.length > 0 && <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Descargas con errores</Text>
            {downloads.failures.slice(0, 10).map(item => <View key={item.id} style={tvStyles.section}>
                <Text style={tvStyles.body}>{item.title}</Text>
                <TVAction label="Reintentar" icon="refresh-outline" focusKey={`download/retry/${item.id}`}
                    onPress={() => void downloads.retryFailure(item.id)} />
            </View>)}
        </View>}
        <TVTiles title="Playlists descargadas" namespace="download/playlists" rail
            items={playlists.map(({ playlist }) => playlistTile(playlist, navigation))} />
        {songs.length > 0 ? <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Canciones</Text>
            <TVSongs namespace="download/songs" songs={songs.slice(0, limit)} onPlay={song => void playTVTrack(song, songs, navigation)}
                onOptions={song => navigation.push('TVTrackOptions', { song })} />
            {songs.length > limit && <TVAction label="Mostrar más" icon="chevron-down" focusKey="download/more"
                onPress={() => setLimit(value => value + 40)} />}
        </View> : !progress && !pending && <TVFeedback busy={loading} title={loading ? 'Cargando descargas…' : 'Todavía no hay descargas'}
            detail={loading ? undefined : 'Abre una playlist y elige Descargar playlist. También puedes descargar canciones desde sus opciones.'} />}
    </TVPage>;
}
