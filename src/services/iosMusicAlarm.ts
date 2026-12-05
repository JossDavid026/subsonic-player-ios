import { NativeModules, Platform } from 'react-native';
import { create } from 'zustand/react';
import { subsonicApi } from '../api/subsonic';
import { useConfigStore } from '../store/configStore';
import { useDownloadStore } from '../store/downloadStore';
import { useNetworkStore } from '../store/networkStore';
import { CacheManager } from './CacheManager';

export interface AlarmPlaylistChoice {
    id: string;
    name: string;
    coverArt?: string;
}

export interface IOSMusicAlarmState {
    enabled: boolean;
    shuffle: boolean;
    ready: number;
    playlist?: AlarmPlaylistChoice & { total: number };
    showGuide: boolean;
    playing: boolean;
}

interface MusicAlarmBridge {
    getMusicAlarm(): Promise<IOSMusicAlarmState>;
    setMusicAlarmEnabled(enabled: boolean): Promise<IOSMusicAlarmState>;
    setMusicAlarmShuffle(shuffle: boolean): Promise<IOSMusicAlarmState>;
    beginMusicAlarmPlaylist(id: string, name: string, total: number): Promise<string>;
    addMusicAlarmTrack(generation: string, trackKey: string, source: string | null): Promise<boolean>;
    commitMusicAlarmPlaylist(generation: string): Promise<IOSMusicAlarmState>;
    cancelMusicAlarmPlaylist(generation: string): Promise<void>;
    removeMusicAlarmPlaylist(): Promise<IOSMusicAlarmState>;
    stopMusicAlarm(): Promise<IOSMusicAlarmState>;
    openMusicAlarmShortcuts(): Promise<boolean>;
}

export const iosMusicAlarm = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 17
    && typeof NativeModules.AlarmModule?.getMusicAlarm === 'function'
    ? NativeModules.AlarmModule as MusicAlarmBridge : undefined;

type Preparation = {
    progress: { name: string; done: number; total: number } | null;
    error: string | null;
};

export const useMusicAlarmPreparation = create<Preparation>(() => ({ progress: null, error: null }));

export async function prepareMusicAlarm(playlist: AlarmPlaylistChoice): Promise<void> {
    const bridge = iosMusicAlarm;
    if (!bridge || useMusicAlarmPreparation.getState().progress) return;
    const set = useMusicAlarmPreparation.setState;
    const scope = useConfigStore.getState().getCloudFingerprint();
    const isCurrent = () => {
        const config = useConfigStore.getState();
        return config.appMode === 'cloud' && config.getCloudFingerprint() === scope;
    };
    // Set the lock before the first await, including while resolving the playlist.
    set({ error: null, progress: { name: playlist.name, done: 0, total: 0 } });
    let generation: string | undefined;
    try {
        if (!scope || !isCurrent()) throw new Error('Conecta tu biblioteca Subsonic para preparar una playlist.');
        const offline = useNetworkStore.getState().isOffline;
        const downloaded = useDownloadStore.getState().downloadedPlaylists[playlist.id];
        const result = offline && downloaded ? downloaded : await subsonicApi.getPlaylist(playlist.id);
        const { songs } = result;
        if (!songs.length) throw new Error('La playlist está vacía. Agrega canciones y vuelve a prepararla.');
        await CacheManager.init();
        if (!isCurrent()) throw new Error('Cambió la conexión a Subsonic. Vuelve a elegir la playlist.');
        generation = await bridge.beginMusicAlarmPlaylist(playlist.id, result.playlist.name || playlist.name, songs.length);
        let ready = 0;
        let downloadIssue: string | undefined;
        for (const [index, song] of songs.entries()) {
            if (!isCurrent()) break;
            set({ progress: { name: playlist.name, done: index, total: songs.length } });
            const trackKey = `${scope}:${song.id}`;
            let source = CacheManager.getVerifiedLocalUri(song.id, song.suffix);
            let available = await bridge.addMusicAlarmTrack(generation, trackKey, source);
            if (!available && !source && isCurrent()) {
                const network = useNetworkStore.getState();
                if (network.isOffline) {
                    downloadIssue = 'Sin conexión. Conéctate para preparar las canciones que faltan.';
                } else if (useConfigStore.getState().downloadWifiOnly && !network.isWifi) {
                    downloadIssue = 'Conéctate a Wi-Fi para preparar las canciones que faltan.';
                } else {
                    const remote = subsonicApi.getStreamUrl(song.id);
                    if (remote && CacheManager.isOfflineDownloadSupportedUrl(remote)) {
                        await CacheManager.downloadSong(song, remote, { priority: 'user', isInterrupted: () => !isCurrent() });
                        if (!isCurrent()) break;
                        source = CacheManager.getVerifiedLocalUri(song.id, song.suffix);
                        if (source) available = await bridge.addMusicAlarmTrack(generation, trackKey, source);
                        else downloadIssue = CacheManager.getLastDownloadError(song.id) ?? downloadIssue;
                    }
                }
            }
            if (available) ready++;
        }
        if (!isCurrent()) throw new Error('Cambió la conexión a Subsonic. Vuelve a elegir la playlist.');
        if (!ready && downloadIssue) throw new Error(downloadIssue);
        await bridge.commitMusicAlarmPlaylist(generation);
        generation = undefined;
        if (downloadIssue && ready < songs.length) set({ error: downloadIssue });
    } catch (error) {
        set({ error: error instanceof Error ? error.message : 'No se pudo preparar la playlist de la alarma.' });
    } finally {
        if (generation) await bridge.cancelMusicAlarmPlaylist(generation).catch(console.warn);
        set({ progress: null });
    }
}
