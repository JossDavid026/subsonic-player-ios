import React, { useCallback } from 'react';
import { Text, View } from 'react-native';
import { subsonicApi } from '../../api/subsonic';
import { offlineStems } from '../../features/automix/stemsNative';
import { useDownloadStore } from '../../store/downloadStore';
import { useLibraryStore } from '../../store/libraryStore';
import { useNetworkStore } from '../../store/networkStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVCollection } from './TVCollection';
import { TVAction, tvStyles } from './TVUI';
import { playlistArt } from './tvMedia';
import { useTVResource } from './useTVResource';

export async function loadTVPlaylist(id: string) {
    const downloads = useDownloadStore.getState();
    if (!useNetworkStore.getState().isOffline) {
        try { return await subsonicApi.getPlaylist(id); } catch { /* Try the offline copy. */ }
    }
    await downloads.loadDownloads();
    const stored = useDownloadStore.getState().downloadedPlaylists[id];
    if (!stored) throw new Error('Playlist unavailable');
    return { playlist: stored.playlist, songs: stored.songs.filter(song => downloads.validateDownload(song.id)) };
}

export function TVPlaylistDetailScreen({ navigation, route }: TVScreenProps<'TVPlaylistDetail'>) {
    const { playlistId, playlistName } = route.params;
    const offline = useNetworkStore(state => state.isOffline);
    const load = useCallback(() => loadTVPlaylist(playlistId), [playlistId, offline]);
    const playlist = useTVResource(load);
    const item = playlist.value?.playlist;
    const songs = playlist.value?.songs;
    const custom = useLibraryStore(state => state.customPlaylistImages[playlistId]);
    const progress = useDownloadStore(state => state.playlistDownloadProgress?.playlistId === playlistId ? state.playlistDownloadProgress : null);
    const pending = useDownloadStore(state => state.pendingPlaylistIds.includes(playlistId));
    const downloaded = useDownloadStore(state => Boolean(state.downloadedPlaylists[playlistId] && songs?.every(song => Boolean(state.downloadedSongs[song.id]))));

    return <TVCollection navigation={navigation} title={item?.name || playlistName || 'Playlist'}
        detail={songs ? `${songs.length} canciones` : undefined} icon="musical-notes"
        uri={item ? playlistArt(item, custom) : undefined} loading={playlist.loading} failed={playlist.failed}
        retry={playlist.reload} songs={songs}
        extras={item && songs && songs.length > 0 && <>
            <View style={tvStyles.row}>
                <TVAction label={downloaded ? 'Descargada' : pending || progress ? 'En descargas' : 'Descargar playlist'}
                    icon={downloaded ? 'checkmark-circle-outline' : 'download-outline'} focusKey="playlist/download"
                    onPress={() => {
                        if (downloaded || pending || progress) navigation.navigate('TVDownloads');
                        else void useDownloadStore.getState().downloadPlaylist(item, songs);
                    }} disabled={offline && !downloaded && !pending} />
                {offlineStems && <TVAction label="Preparar stems" icon="layers-outline" focusKey="playlist/stems"
                    onPress={() => navigation.push('TVPlaylistStems', { playlistId, playlistName: item.name })} />}
            </View>
            {progress && <Text style={tvStyles.body}>{progress.completed} de {progress.total} canciones descargadas</Text>}
        </>} />;
}
