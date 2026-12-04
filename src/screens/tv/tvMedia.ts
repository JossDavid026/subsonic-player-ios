import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';
import { usePlayerStore } from '../../store/playerStore';
import type { Album, Artist, Playlist, Song } from '../../types';
import type { TVNavigation } from '../../navigation/tvRoutes';
import type { TVTileItem } from './TVUI';

export function playlistArt(playlist: Playlist, custom?: string) {
    const cover = custom || playlist.coverArt || playlist.id;
    if (/^https?:\/\//i.test(cover)) return CacheManager.getPlaylistCoverUri(playlist.id, cover) || cover;
    if (/^(\/|file:|content:)/i.test(cover)) return cover;
    return CacheManager.getCoverArtUri(cover, subsonicApi.getCoverArtUrl(cover, 480)) || undefined;
}

export function albumTile(album: Album, navigation: TVNavigation): TVTileItem {
    return { id: album.id, title: album.name, subtitle: album.artist, cover: album.coverArt, icon: 'disc',
        onPress: () => navigation.push('TVAlbumDetail', { albumId: album.id, albumName: album.name }) };
}

export function artistTile(artist: Artist, navigation: TVNavigation): TVTileItem {
    return { id: artist.id, title: artist.name, cover: artist.coverArt, icon: 'person',
        subtitle: artist.albumCount === undefined ? undefined : `${artist.albumCount} álbumes`,
        onPress: () => navigation.push('TVArtistDetail', { artistId: artist.id, artistName: artist.name }) };
}

export function playlistTile(playlist: Playlist, navigation: TVNavigation, custom?: string): TVTileItem {
    return { id: playlist.id, title: playlist.name, subtitle: `${playlist.songCount} canciones`,
        uri: playlistArt(playlist, custom), icon: 'musical-notes',
        onPress: () => navigation.push('TVPlaylistDetail', { playlistId: playlist.id, playlistName: playlist.name }) };
}

export function shuffleTVTracks(songs: Song[]) {
    const shuffled = [...songs];
    for (let index = shuffled.length - 1; index > 0; index--) {
        const pick = Math.floor(Math.random() * (index + 1));
        [shuffled[index], shuffled[pick]] = [shuffled[pick], shuffled[index]];
    }
    return shuffled;
}

let playbackRequest = 0;

export async function playTVTrack(song: Song, queue: Song[], navigation: TVNavigation) {
    const request = ++playbackRequest;
    const playback = usePlayerStore.getState();
    playback.clearError();
    try {
        await playback.initTrackPlayer();
        if (request !== playbackRequest || !navigation.isFocused()) return;
        if (!usePlayerStore.getState().isTrackPlayerReady) throw new Error('TrackPlayer unavailable');
        await playback.playSong(song, queue);
        if (request === playbackRequest && navigation.isFocused()) navigation.navigate('TVPlayer');
    } catch {
        if (request !== playbackRequest || !navigation.isFocused()) return;
        usePlayerStore.setState(state => ({
            player: { ...state.player, lastError: 'No se pudo reproducir la canción. Inténtalo de nuevo.' },
        }));
        navigation.navigate('TVPlayer');
    }
}
