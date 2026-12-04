import md5 from 'md5';
import { subsonicApi } from '../../api/subsonic';
import { useAuthStore } from '../../store/authStore';
import { useConfigStore } from '../../store/configStore';
import { useDownloadStore } from '../../store/downloadStore';
import { useLibraryStore } from '../../store/libraryStore';
import { useLocalPlaylistStore } from '../../store/localPlaylistStore';
import { useNetworkStore } from '../../store/networkStore';
import { CacheManager } from '../../services/CacheManager';
import { lyricsFromSubsonic } from '../../services/lyrics';
import type { Song } from '../../types';

export function catalogScope() {
  const { appMode, serverConfig, localLibraryPath } = useConfigStore.getState();
  const user = useAuthStore.getState().user?.email.trim().toLowerCase();
  const server = serverConfig?.url ? new URL(serverConfig.url) : null;
  return md5(JSON.stringify([user ?? 'guest', appMode, appMode === 'local' ? localLibraryPath
    : [server?.origin, server?.pathname.replace(/\/+$/, ''), serverConfig?.username]]));
}

export function observeMashupScope(update: (scope: string) => void) {
  const sync = () => {
    const { appMode, serverConfig, localLibraryPath } = useConfigStore.getState();
    const { isReady, user, skippedLocalOnly } = useAuthStore.getState();
    const active = isReady && (appMode === 'local' ? Boolean(localLibraryPath) && Boolean(user || skippedLocalOnly)
      : appMode === 'cloud' && Boolean(user && serverConfig));
    update(active ? catalogScope() : '');
  };
  useConfigStore.subscribe(sync);
  useAuthStore.subscribe(sync);
  sync();
}

type SourceList = { id: string; name: string };
export class MashupCatalog {
  constructor(private readonly guard: () => void, private readonly streamingOnly = false) {}

  private async downloads() {
    this.guard();
    if (this.streamingOnly) return null;
    await useDownloadStore.getState().loadDownloads();
    this.guard();
    return useDownloadStore.getState();
  }

  async playlists(): Promise<SourceList[]> {
    if (this.streamingOnly) {
      this.guard();
      const remote = await subsonicApi.getPlaylists();
      this.guard();
      return remote;
    }
    if (useConfigStore.getState().appMode === 'local') {
      await useLocalPlaylistStore.getState().loadPlaylists();
      this.guard();
      return useLocalPlaylistStore.getState().playlists.map(({ id, name }) => ({ id, name }));
    }
    const downloads = await this.downloads();
    const cached = Object.values(downloads?.downloadedPlaylists ?? {}).map(item => item.playlist);
    if (useNetworkStore.getState().isOffline) return cached;
    try {
      const remote = await subsonicApi.getPlaylists();
      this.guard();
      return remote;
    } catch (error) {
      this.guard();
      if (cached.length) return cached;
      throw error;
    }
  }

  /** Stream memberships to the caller. A local playlist collection is read only once. */
  async visitPlaylistSongs(ids: readonly string[] | null, visit: (list: SourceList, songs: Song[]) => void,
    check = this.guard): Promise<void> {
    const selected = ids && new Set(ids);
    const lists = await this.playlists();
    check();
    const local = !this.streamingOnly && useConfigStore.getState().appMode === 'local'
      ? new Map(useLocalPlaylistStore.getState().playlists.map(list => [list.id, list.songs])) : null;
    for (const list of lists) {
      if (selected && !selected.has(list.id)) continue;
      try {
        const songs = local ? local.get(list.id) ?? [] : await this.songs(list.id, '', false, check);
        check();
        visit(list, songs);
      } catch (error) { check(); if (selected) throw error; }
    }
  }

  async songs(id?: string, search = '', all = false, check = this.guard): Promise<Song[]> {
    check();
    const config = useConfigStore.getState();
    const query = search.trim().toLowerCase();
    const filter = (songs: Song[]) => songs.filter(song => !query ||
      [song.title, song.artist, song.album].some(field => field?.toLowerCase().includes(query)));
    if (!this.streamingOnly && config.appMode === 'local') {
      if (id) {
        await useLocalPlaylistStore.getState().loadPlaylists();
        check();
        return filter(useLocalPlaylistStore.getState().playlists.find(item => item.id === id)?.songs ?? []);
      }
      if (!useLibraryStore.getState().localSongs.length && config.localLibraryPath) {
        await useLibraryStore.getState().scanLocalLibrary(config.localLibraryPath);
      }
      check();
      return filter(useLibraryStore.getState().localSongs);
    }
    const downloads = await this.downloads();
    const offline = !this.streamingOnly && useNetworkStore.getState().isOffline;
    if (id) {
      const cached = downloads?.downloadedPlaylists[id]?.songs;
      if (!offline) {
        try {
          const list = await subsonicApi.getPlaylist(id);
          check();
          return filter(list.songs);
        } catch (error) { check(); if (!cached) throw error; }
      }
      if (!cached) throw new Error('Esta playlist necesita conexión al servidor.');
      return filter(cached);
    }
    const songs = new Map(Object.values(downloads?.downloadedSongs ?? {}).map(({ song }) => [song.id, song]));
    if (!offline && query) {
      const result = await subsonicApi.search(search.trim(), 80);
      for (const song of result.song ?? []) songs.set(song.id, song);
    } else if (!offline && all) {
      // Artist display names can be merged by the facade. Enumerate albums by ID and offset instead.
      const seen = new Set<string>();
      for (let offset = 0;;) {
        const page = await subsonicApi.getAlbums('newest', 200, offset);
        check();
        const albums = page.filter(album => !seen.has(album.id));
        if (!albums.length) break; // Also bounds servers that ignore the offset.
        for (const album of albums) {
          if (seen.has(album.id)) continue;
          seen.add(album.id);
          const result = await subsonicApi.getAlbum(album.id);
          check();
          for (const song of result.songs) songs.set(song.id, song);
        }
        offset += page.length;
      }
    } else if (!offline && !songs.size) {
      for (const album of await subsonicApi.getAlbums('newest', 6)) {
        check();
        for (const song of (await subsonicApi.getAlbum(album.id)).songs) songs.set(song.id, song);
      }
    }
    check();
    return filter([...songs.values()]);
  }

  /** Bounded, unpersonalized server sample. Sorting and listening signals stay on the phone. */
  async librarySample(size: number): Promise<Song[]> {
    this.guard();
    if (!this.streamingOnly && useConfigStore.getState().appMode === 'local') return this.songs();
    const downloads = await this.downloads();
    const songs = new Map(Object.values(downloads?.downloadedSongs ?? {}).map(({ song }) => [song.id, song]));
    if (this.streamingOnly || !useNetworkStore.getState().isOffline) {
      try {
        const page = await subsonicApi.getRandomSongs(size);
        this.guard();
        for (const song of page) songs.set(song.id, song);
      } catch (error) {
        this.guard();
        if (!songs.size) throw error;
      }
    }
    return [...songs.values()];
  }

  private ownsDownload(song: Song) {
    const existing = useDownloadStore.getState().downloadedSongs[song.id]?.song;
    return existing && existing.title === song.title && existing.artist === song.artist &&
      (!existing.size || !song.size || existing.size === song.size) &&
      (!existing.duration || !song.duration || existing.duration === song.duration);
  }

  /** Uses only the selected library's owned offline copy or the scoped Mashup cache. */
  localAudio(song: Song, ownedOnly = false): string | null {
    if (this.streamingOnly) return null;
    if (useConfigStore.getState().appMode === 'local') {
      if (song.path?.startsWith('/')) return 'file://' + song.path;
      return song.path && /^(file|content):\/\//.test(song.path) ? song.path : null;
    }
    const owned = this.ownsDownload(song);
    if (ownedOnly && !owned) return null;
    const key = owned ? song.id : this.transientId(song);
    const uri = CacheManager.getLocalUri(key, song.suffix);
    return uri && CacheManager.validateDownload(key, song.suffix) ? uri : null;
  }

  private transientId(song: Song) {
    const revision = JSON.stringify([song.id, song.size, song.duration, song.bitRate, song.suffix]);
    return 'mashup-' + catalogScope() + '-' + md5(revision);
  }

  async synchronizedServerLyrics(song: Song) {
    this.guard();
    if (useConfigStore.getState().appMode !== 'cloud' || useNetworkStore.getState().isOffline || song.id.startsWith('local-')) return null;
    const evidence = lyricsFromSubsonic(await subsonicApi.getLyricsBySongId(song.id));
    this.guard();
    return evidence?.syncedLyrics ?? null;
  }

  async audio(song: Song): Promise<string> {
    this.guard();
    if (this.streamingOnly) throw new Error('El catálogo de streaming solo ofrece metadatos.');
    if (useConfigStore.getState().appMode === 'local') {
      const path = song.path;
      if (path?.startsWith('/')) return 'file://' + path;
      if (path && /^(file|content):\/\//.test(path)) return path;
      throw new Error('No se encuentra el archivo local de ' + song.title);
    }
    await this.downloads();
    await CacheManager.init();
    this.guard();
    const local = this.localAudio(song);
    if (local) return local;
    const cachedSong = this.ownsDownload(song) ? song : { ...song, id: this.transientId(song) };
    const net = useNetworkStore.getState();
    if (net.isOffline) throw new Error('Se necesita conexión para obtener ' + song.title + '.');
    if (useConfigStore.getState().downloadWifiOnly && !net.isWifi) throw new Error('La descarga de ' + song.title + ' espera a tener Wi-Fi.');
    const url = subsonicApi.getStreamUrl(song.id, { original: true });
    // Use the ordinary bounded cache. Discovery does not add every inspected song to Downloads.
    const bytes = await CacheManager.downloadSong(cachedSong, url, { priority: 'user' });
    this.guard();
    const uri = CacheManager.getLocalUri(cachedSong.id, song.suffix);
    if (!bytes || !uri) throw new Error(CacheManager.getLastDownloadError(cachedSong.id) || 'No se pudo obtener ' + song.title);
    return uri;
  }
}
