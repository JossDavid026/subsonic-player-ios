import { NativeModules, Platform } from 'react-native';
import TrackPlayer, { Event, State } from 'react-native-track-player';
import NetInfo from '@react-native-community/netinfo';
import { File } from 'expo-file-system';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from './CacheManager';
import { preparedIOSAudio } from './downloadAudioNative';
import { isTelevision, isTVStreamUrl } from './television';
import { useConfigStore } from '../store/configStore';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { useLocalPlaylistStore } from '../store/localPlaylistStore';
import { endRadioForAlarm, usePlayerStore } from '../store/playerStore';
import { useSleepTimerStore } from '../store/sleepTimerStore';
import type { Alarm, AlarmSession } from '../store/alarmStore';
import type { Song } from '../types';

const { AlarmModule } = NativeModules;
const cancelled = new Error('alarm_session_ended');
let playerWork: Promise<unknown> = Promise.resolve();
let queueOwner: AlarmPlayback | null = null;

/** Also used around startup restoration: the two owners must never rebuild the queue together. */
export function withAlarmPlayerLock<T>(work: () => Promise<T>): Promise<T> {
    const result = playerWork.then(work, work);
    playerWork = result.catch(() => {});
    return result;
}

async function bounded<T>(work: Promise<T>, milliseconds = 6000): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('alarm_load_timeout')), milliseconds);
        })]);
    } finally { clearTimeout(timeout); }
}

function buildAlarmTrack(song: Song, uri: string, artwork?: string | null) {
    const track: any = { id: song.id, url: uri, title: song.title, artist: song.artist,
        album: song.album, duration: song.duration, artwork: artwork || undefined };
    const lowered = uri.toLowerCase();
    if (/\.m3u8|manifesttype=hls|format=m3u8/.test(lowered)) track.type = 'hls';
    else if (/\.mpd|manifesttype=mpeg_dash|format=mpd/.test(lowered)) track.type = 'dash';
    return track;
}

/** No networking before local paths/downloaded metadata have been considered. */
export function resolveAlarmUri(song: Song, local: boolean, offline: boolean): string | null {
    if (isTelevision) {
        if (local || offline) return null;
        const streamUrl = subsonicApi.getStreamUrl(song.id);
        return isTVStreamUrl(streamUrl) ? streamUrl : null;
    }
    if (local) {
        if (!song.path) return null;
        if (/^content:\/\//i.test(song.path)) return song.path;
        try { return new File(song.path).exists ? song.path : null; } catch { return null; }
    }
    const cached = CacheManager.getLocalUri(song.id, song.suffix);
    if (cached) return cached;
    return offline ? null : subsonicApi.getStreamUrl(song.id);
}

export class AlarmPlayback {
    private stopped = false;
    private muted: boolean;
    private timer?: ReturnType<typeof setTimeout>;
    private listeners: Array<{ remove: () => void }> = [];
    private lastTrack: string | null = null;
    private lastPosition = 0;
    private lastAdvance = Date.now();
    private checking = false;
    private audio: 'tone' | 'music' = 'tone';
    private previousVolume: number | null = null;

    constructor(readonly session: AlarmSession, private onAudio: (audio: 'tone' | 'music') => void) {
        this.muted = session.muted;
        // This action also cancels the existing native sleep alarm.
        useSleepTimerStore.getState().cancelTimer();
    }

    private async assertActive(): Promise<void> {
        if (this.stopped) throw cancelled;
        const active = await AlarmModule.isSessionActive(this.session.sessionId);
        if (this.stopped || !active) throw cancelled;
    }

    private async wait<T>(promise: Promise<T>): Promise<T> {
        const result = await promise;
        await this.assertActive();
        return result;
    }

    private async mutate(work: () => Promise<unknown>): Promise<void> {
        await withAlarmPlayerLock(async () => {
            await this.assertActive();
            queueOwner = this;
            await this.wait(work());
        });
        await this.assertActive();
    }

    private downloaded(alarm: Alarm): Song[] {
        const state = useDownloadStore.getState();
        if (alarm.mode === 'playlist') return [...(state.downloadedPlaylists[alarm.playlistId || '']?.songs || [])];
        if (alarm.mode === 'song') {
            const song = state.downloadedSongs[alarm.songId || '']?.song;
            if (song) return [song];
            const fromPlaylist = Object.values(state.downloadedPlaylists).flatMap(p => p.songs).find(s => s.id === alarm.songId);
            return fromPlaylist ? [fromPlaylist] : [];
        }
        return Object.values(state.downloadedSongs).map(entry => entry.song);
    }

    private async loadRadio(offline: boolean) {
        let selecting = true;
        try {
            const { selectAlarmRadioSongs } = await this.wait(import('../features/radio/alarm'));
            const { hour, minute } = this.session.alarm;
            const result = await this.wait(bounded(selectAlarmRadioSongs({
                hour, minute, sessionId: this.session.sessionId, offline,
                guard: () => { if (!selecting || this.stopped) throw cancelled; },
            })));
            return { songs: result.songs, offline: offline || result.downloadedOnly };
        } finally { selecting = false; }
    }

    private async loadSongs(): Promise<{ songs: Song[]; local: boolean; offline: boolean }> {
        let config = useConfigStore.getState();
        if (!config.appMode || (config.appMode === 'cloud' && !config.serverConfig)) {
            await this.wait(config.loadConfig());
            config = useConfigStore.getState();
        }
        const alarm = this.session.alarm;
        const local = config.appMode === 'local';
        if (local) {
            if (isTelevision) return { songs: [], local, offline: true };
            if (alarm.mode === 'radio') return { ...await this.loadRadio(true), local };
            if (alarm.mode === 'playlist') {
                await this.wait(useLocalPlaylistStore.getState().loadPlaylists());
                return { songs: useLocalPlaylistStore.getState().getPlaylist(alarm.playlistId || '')?.songs || [], local, offline: true };
            }
            if (!useLibraryStore.getState().localSongs.length && config.localLibraryPath) {
                await this.wait(useLibraryStore.getState().scanLocalLibrary(config.localLibraryPath));
            }
            const songs = useLibraryStore.getState().localSongs;
            return { songs: alarm.mode === 'song' ? songs.filter(s => s.id === alarm.songId) : [...songs], local, offline: true };
        }
        if (!isTelevision) await this.wait(useDownloadStore.getState().loadDownloads());
        const saved = this.downloaded(alarm);
        const network = await this.wait(bounded(NetInfo.fetch(), 3000).catch(() => null));
        const offline = !network || network.isConnected === false || network.isInternetReachable === false || !config.serverConfig;
        if (alarm.mode === 'radio' && !isTelevision) {
            if (!offline) subsonicApi.setConfig(config.serverConfig!);
            return { ...await this.loadRadio(offline), local };
        }
        if (offline) return { songs: saved, local, offline: true };
        subsonicApi.setConfig(config.serverConfig!);
        try {
            let songs: Song[] = [];
            if (alarm.mode === 'playlist') {
                songs = (await this.wait(bounded(subsonicApi.getPlaylist(alarm.playlistId || '')))).songs || [];
            } else if (alarm.mode === 'song') {
                const song = await this.wait(bounded(subsonicApi.getSong(alarm.songId || '')));
                if (song) songs = [song];
            } else songs = await this.wait(bounded(subsonicApi.getRandomSongs(30)));
            return { songs: songs.length ? songs : saved, local, offline: false };
        } catch (error) {
            await this.assertActive();
            return { songs: saved, local, offline: true };
        }
    }

    async start(): Promise<void> {
        try {
            await this.assertActive();
            if (this.session.alarm.soundEnabled === false) {
                // A native music queue can survive a JS restart even when the store says
                // uninitialized. Reconnect before pausing it in tone-only mode.
                await this.mutate(() => usePlayerStore.getState().initTrackPlayer());
                await this.mutate(() => TrackPlayer.pause());
                return;
            }
            const { songs, local, offline } = await this.wait(this.loadSongs());
            if (this.session.alarm.mode !== 'song' && this.session.alarm.mode !== 'radio') {
                for (let i = songs.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [songs[i], songs[j]] = [songs[j], songs[i]];
                }
            }
            let resolved = songs.flatMap(song => {
                const uri = resolveAlarmUri(song, local, offline);
                return uri ? [{ song, uri }] : [];
            });
            if (Platform?.OS === 'ios') {
                const playable: typeof resolved = [];
                for (const entry of resolved) {
                    const uri = await this.wait(preparedIOSAudio(entry.uri).catch(() => null));
                    if (uri) playable.push({ ...entry, uri });
                }
                resolved = playable;
            }
            if (!resolved.length) return; // The native tone is already sounding.
            await this.mutate(() => usePlayerStore.getState().initTrackPlayer());
            if (this.session.alarm.mode === 'radio' && !isTelevision) await this.mutate(endRadioForAlarm);
            this.previousVolume = await this.wait(TrackPlayer.getVolume());
            await this.mutate(() => TrackPlayer.reset());
            const playableSongs = resolved.map(entry => entry.song);
            await this.assertActive();
            usePlayerStore.setState(state => ({ player: { ...state.player, queue: playableSongs,
                originalQueue: playableSongs, currentIndex: 0, currentSong: playableSongs[0], shuffleMode: false } }));
            const track = (entry: typeof resolved[number]) => ({
                ...buildAlarmTrack(entry.song, entry.uri, CacheManager.getCoverArtUri(entry.song.coverArt, null)),
                alarmSessionId: this.session.sessionId,
            });
            await this.mutate(() => TrackPlayer.add(track(resolved[0])));
            await this.mutate(() => TrackPlayer.setVolume(this.muted ? 0 : 1));
            const prepared = await this.wait(AlarmModule.prepareMusic(this.session.sessionId));
            if (!prepared) return;
            await this.mutate(() => TrackPlayer.play());
            this.listeners = [Event.PlaybackError, Event.PlaybackQueueEnded].map(event =>
                TrackPlayer.addEventListener(event, () => { void this.fallback(); }));
            this.scheduleMonitor();
            // Bounded batches, no detached jobs that could add tracks after a stop.
            for (let i = 1; i < resolved.length; i += 10) {
                await this.mutate(() => TrackPlayer.add(resolved.slice(i, i + 10).map(track)));
            }
        } catch (error) {
            if (error === cancelled) await this.stop();
            else {
                console.warn('[Alarm] Music unavailable; keeping native tone', error);
                await this.fallback();
            }
        }
    }

    private scheduleMonitor() {
        if (this.stopped) return;
        this.timer = setTimeout(() => {
            void this.checkProgress().finally(() => this.scheduleMonitor());
        }, 1000);
    }

    /** Playing alone is insufficient: the same alarm track must advance at nonzero volume. */
    async checkProgress(): Promise<void> {
        if (this.checking || this.stopped) return;
        this.checking = true;
        try {
            await this.assertActive();
            const state = await this.wait(TrackPlayer.getPlaybackState());
            const track = await this.wait(TrackPlayer.getActiveTrack());
            const progress = await this.wait(TrackPlayer.getProgress());
            const volume = await this.wait(TrackPlayer.getVolume());
            const id = track ? String(track.id) : null;
            const correctQueue = queueOwner === this && track?.alarmSessionId === this.session.sessionId
                && usePlayerStore.getState().player.queue.some(s => s.id === id);
            const advancing = id === this.lastTrack && progress.position > this.lastPosition + 0.05;
            this.lastTrack = id;
            this.lastPosition = progress.position;
            if (!this.muted && correctQueue && state.state === State.Playing && volume > 0 && advancing) {
                this.lastAdvance = Date.now();
                if (await this.wait(AlarmModule.confirmMusic(this.session.sessionId))) {
                    this.audio = 'music';
                    this.onAudio('music');
                } else await this.fallback();
            } else if (state.state !== State.Playing || !correctQueue || volume === 0 || Date.now() - this.lastAdvance >= 3000) {
                await this.fallback();
            }
        } catch (error) {
            if (error === cancelled) await this.stop();
            else await this.fallback();
        } finally { this.checking = false; }
    }

    private async fallback(): Promise<void> {
        try {
            await this.assertActive();
            if (this.muted) return;
            if (await this.wait(AlarmModule.resumeTone(this.session.sessionId))) {
                this.audio = 'tone';
                this.onAudio('tone');
            }
        } catch (error) {
            if (error === cancelled) await this.stop();
            // Bridge failures leave the native lease responsible for restoring the tone.
        }
    }

    async setMuted(muted: boolean): Promise<void> {
        await this.assertActive();
        if (!await this.wait(AlarmModule.setSessionMuted(this.session.sessionId, muted))) throw cancelled;
        this.muted = muted;
        if (queueOwner === this && this.previousVolume !== null && usePlayerStore.getState().isTrackPlayerReady) {
            await this.mutate(() => TrackPlayer.setVolume(muted ? 0 : 1));
        }
    }

    /** Invalidate immediately; then pause behind any already submitted player command. */
    stop(): Promise<void> {
        this.stopped = true;
        clearTimeout(this.timer);
        this.listeners.forEach(listener => listener.remove());
        this.listeners = [];
        return withAlarmPlayerLock(async () => {
            if (queueOwner === this) {
                await TrackPlayer.pause();
                if (this.previousVolume !== null) await TrackPlayer.setVolume(this.previousVolume);
                queueOwner = null;
            }
            await AlarmModule.acknowledgeStop(this.session.sessionId);
        }).catch(error => console.warn('[Alarm] Native media pause fallback remains armed', error));
    }
}
