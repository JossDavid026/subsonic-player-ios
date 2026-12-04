import { create } from 'zustand/react';
import { CacheManager } from '../../services/CacheManager';
import { useAuthStore } from '../../store/authStore';
import { useDownloadStore, type DownloadedSong } from '../../store/downloadStore';
import { AnalysisStatus, autoMix } from './native';
import { offlineStems, type AutoMixPreparationStatus } from './stemsNative';

interface LocalDownload {
    record: DownloadedSong;
    uri: string;
    status: AnalysisStatus;
}

interface Preparation {
    songs: LocalDownload[];
    scope: string;
    scanning: boolean;
    status: AutoMixPreparationStatus | null;
    error: string | null;
    scan: () => Promise<void>;
    poll: () => Promise<void>;
    prepare: () => Promise<void>;
    pause: () => Promise<void>;
    setFast: (fast: boolean) => Promise<void>;
}

const scopeKey = () => useAuthStore.getState().user?.email.trim().toLowerCase() || 'guest';

export const useAutoMixPreparation = create<Preparation>((set, get) => ({
    songs: [],
    scope: '',
    scanning: false,
    status: null,
    error: null,
    scan: async () => {
        if (!autoMix || get().scanning) return;
        const scope = scopeKey();
        set({ scanning: true, ...(get().scope === scope ? {} : { songs: [], error: null }) });
        try {
            await useDownloadStore.getState().loadDownloads();
            await CacheManager.init();
            const files = Object.values(useDownloadStore.getState().downloadedSongs).flatMap(record => {
                const uri = CacheManager.getLocalUri(record.song.id, record.song.suffix);
                return uri ? [{ record, uri }] : [];
            });
            const songs: LocalDownload[] = [];
            for (let offset = 0; offset < files.length; offset += 64) {
                if (scopeKey() !== scope) return;
                const batch = files.slice(offset, offset + 64);
                const results = await autoMix.getAutoMixAnalysis(batch.map(({ uri }) => uri));
                batch.forEach((file, index) => songs.push({ ...file, status: results[index] ?? AnalysisStatus.Unavailable }));
            }
            if (scopeKey() === scope) set({ songs, scope });
        } catch {
            set({ error: 'No se pudo comprobar la biblioteca de AutoMix.' });
        } finally {
            set({ scanning: false });
        }
    },
    poll: async () => {
        if (!offlineStems?.autoMixStatus) return;
        try {
            const status = await offlineStems.autoMixStatus();
            const previous = get().status;
            set({ status });
            if (previous && previous.remaining > 0 && status.remaining === 0) void get().scan();
        } catch {
            set({ error: 'No se pudo consultar la cola de AutoMix.' });
        }
    },
    prepare: async () => {
        if (!offlineStems?.prepareAutoMix || get().scanning || get().scope !== scopeKey()) return;
        const songs = get().songs
            .filter(({ status }) => status === AnalysisStatus.Missing || status === AnalysisStatus.Quick)
            .map(({ record, uri }) => ({ uri, id: record.song.id, title: record.song.title }));
        set({ error: null });
        try {
            await offlineStems.prepareAutoMix(songs);
            await get().poll();
        } catch {
            set({ error: 'No se pudo guardar la cola de AutoMix.' });
        }
    },
    pause: async () => {
        try {
            await offlineStems?.pauseAutoMix();
            await get().poll();
        } catch {
            set({ error: 'No se pudo pausar la preparación.' });
        }
    },
    setFast: async fast => {
        try {
            await offlineStems?.setFast('AUTOMIX', fast);
            await get().poll();
        } catch {
            set({ error: 'No se pudo guardar el modo rápido.' });
        }
    },
}));
