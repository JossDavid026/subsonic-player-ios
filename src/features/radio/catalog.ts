import { getInfoAsync } from 'expo-file-system/legacy';
import type { Song } from '../../types';
import { useConfigStore } from '../../store/configStore';
import { useDownloadStore } from '../../store/downloadStore';
import { useNetworkStore } from '../../store/networkStore';
import { MashupCatalog } from '../mashup/catalog';
import { bridge } from '../mashup/native';
import { radioSongKey } from './identity';
import type { RadioSettings } from './settings';

export interface RadioMember { song: Song; playlistNames: string[]; playlistIds: string[] }

export class RadioCatalog {
  readonly catalog: MashupCatalog;
  private members = new Map<string, RadioMember>();
  private memberships = new Map<string, Map<string,string>>();
  private signature = '';
  private sampledAt = 0;
  private complete = false;
  private pending?: { key: string; work: Promise<RadioMember[]> };

  constructor(private readonly guard: () => void) { this.catalog = new MashupCatalog(guard); }

  async load(settings: RadioSettings, all = false): Promise<RadioMember[]> {
    const key = JSON.stringify([settings.scope, settings.playlistIds, settings.downloadedOnly, useNetworkStore.getState().isOffline, all]);
    if (this.pending?.key === key) return this.pending.work;
    const work = this.collect(settings, all);
    const item = { key, work };
    this.pending = item;
    try { return await work; } finally { if (item === this.pending) this.pending = undefined; }
  }

  private async collect(settings: RadioSettings, all: boolean) {
    const offline = useNetworkStore.getState().isOffline;
    const local = useConfigStore.getState().appMode === 'local';
    const selected = settings.scope === 'playlists';
    const signature = JSON.stringify([local, offline, settings.downloadedOnly, selected, [...settings.playlistIds].sort()]);
    const fresh = signature !== this.signature;
    if (fresh) {
      this.signature = signature;
      this.members.clear();
      this.memberships.clear();
      this.complete = false;
    }
    // A stale load must not populate a replacement catalog after a scope change.
    const check = () => { this.guard(); if (signature !== this.signature) throw new Error('Cambió el alcance de Radio.'); };
    if (fresh || (!this.complete && (all || Date.now() - this.sampledAt > 180_000))) {
      try {
        await useDownloadStore.getState().loadDownloads();
        check();
        const songs = selected ? [] : local ? await this.catalog.songs()
          : settings.downloadedOnly || offline ? Object.values(useDownloadStore.getState().downloadedSongs).map(d => d.song)
          : all ? await this.catalog.songs(undefined, '', true, check) : await this.catalog.librarySample(96);
        check();
        for (const song of songs) this.members.set(radioSongKey(song), { song, playlistNames: [], playlistIds: [] });
        if (fresh) {
          // Memberships supply semantic context also when browsing the entire library.
          const indexMembership = () => this.catalog.visitPlaylistSongs(selected ? settings.playlistIds : null, (list, tracks) => {
              for (const song of tracks) {
                const key = radioSongKey(song);
                const lists = this.memberships.get(key) ?? new Map<string,string>();
                lists.set(list.id, list.name);
                this.memberships.set(key, lists);
                if (selected) this.members.set(key, { song, playlistNames: [], playlistIds: [] });
              }
          }, check).catch(error => { check(); if (selected) throw error; });
          // Online membership is secondary for unrestricted library playback.
          if (selected || local || offline) await indexMembership();
          else void indexMembership().catch(() => {});
        }
        this.complete = selected || settings.downloadedOnly || offline || local || all;
        this.sampledAt = Date.now();
      } catch (error) {
        if (this.signature === signature) this.signature = '';
        throw error;
      }
    }
    return Array.from(this.members.values(), ({ song }) => {
      const memberships = this.memberships.get(radioSongKey(song));
      return { song, playlistNames: [...(memberships?.values() ?? [])], playlistIds: [...(memberships?.keys() ?? [])] };
    });
  }

  get exhaustive() { return this.complete; }

  requiresLocal(settings: RadioSettings) {
    return useConfigStore.getState().appMode === 'local' || settings.downloadedOnly || useNetworkStore.getState().isOffline;
  }

  async playbackUri(song: Song, settings: RadioSettings): Promise<string | undefined> {
    if (!this.requiresLocal(settings)) return undefined;
    const uri = this.catalog.localAudio(song, true);
    if (!uri || !await this.playable(song, settings)) throw new Error('El archivo local de ' + song.title + ' ya no está disponible.');
    return uri;
  }

  async playable(song: Song, settings: RadioSettings): Promise<boolean> {
    const local = useConfigStore.getState().appMode === 'local';
    if (!local && !settings.downloadedOnly && !useNetworkStore.getState().isOffline) return true;
    const uri = this.catalog.localAudio(song, true);
    if (!uri) return false;
    if (!local) return true;
    if (bridge?.readableAudio) return bridge.readableAudio(uri).catch(() => false);
    return getInfoAsync(uri).then(info => info.exists && !info.isDirectory).catch(() => false);
  }
}
