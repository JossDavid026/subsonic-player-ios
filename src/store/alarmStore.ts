import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { usePlayerStore } from './playerStore';
import { AlarmPlayback, withAlarmPlayerLock } from '../services/AlarmPlayback';

const { AlarmModule } = NativeModules;

export type AlarmMode = 'all_random' | 'playlist' | 'song' | 'radio';

export interface Alarm {
    id: string;
    hour: number;        // 0-23
    minute: number;      // 0-59
    days: boolean[];     // [Dom, Lun, Mar, Mié, Jue, Vie, Sáb] — empty/all-false = one-time
    enabled: boolean;
    name: string;
    mode: AlarmMode;
    playlistId?: string;
    songId?: string;
    snoozeEnabled: boolean;
    snoozeMinutes: number;
    vibrationEnabled: boolean;
    createdAt: number;
    soundEnabled?: boolean; // Old definitions default to music on.
    maxRingMinutes?: number; // 0 = unlimited, until David chooses a default.
    nextFireTime?: number;
    snoozeAt?: number;
    schedulingError?: string | null;
}

export interface AlarmSession {
    sessionId: string;
    alarmId: string;
    alarm: Alarm;
    startedAt: number;
    muted: boolean;
    music: boolean;
    legacy?: boolean;
}

interface AlarmStore {
    alarms: Alarm[];
    isRinging: boolean;
    triggeredAlarmId: string | null;
    session: AlarmSession | null;
    audio: 'tone' | 'music';
    busyIds: string[];
    addAlarm: (alarm: Omit<Alarm, 'id' | 'createdAt'>) => Promise<boolean>;
    updateAlarm: (id: string, updates: Partial<Alarm>) => Promise<boolean>;
    deleteAlarm: (id: string) => Promise<boolean>;
    toggleAlarm: (id: string) => Promise<boolean>;
    dismissAlarm: () => Promise<boolean>;
    snoozeAlarm: (minutes?: number) => Promise<boolean>;
    setMuted: (muted: boolean) => Promise<void>;
    checkPendingAlarm: () => Promise<boolean>;
    reconcileAlarms: () => Promise<boolean>;
    restorePlaybackIfIdle: () => Promise<void>;
    startListening: () => () => void;
}

// Generate a unique ID
const generateId = (): string => {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
};

/** Calendar days, not multiples of 24 h: the native scheduler uses the same wall-clock rule. */
export const calculateNextFireTime = (alarm: Pick<Alarm, 'hour' | 'minute' | 'days'>, now = new Date()): number => {
    const recurring = alarm.days.some(Boolean);
    for (let offset = 0; offset <= 7; offset++) {
        const target = new Date(now);
        target.setDate(target.getDate() + offset);
        target.setHours(alarm.hour, alarm.minute, 0, 0);
        if ((!recurring || alarm.days[target.getDay()]) && target.getTime() > now.getTime()) return target.getTime();
    }
    throw new Error('No hay una fecha válida para la alarma');
};

export function formatAlarmCountdown(at: number, now = Date.now()): string {
    const minutes = Math.max(0, Math.ceil((at - now) / 60_000));
    if (!minutes) return 'Sonará ahora';
    return `Sonará en ${Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} h ` : ''}${minutes % 60} min`;
}

function normalize(alarm: Alarm): Alarm {
    return { ...alarm, soundEnabled: alarm.soundEnabled !== false, maxRingMinutes: alarm.maxRingMinutes ?? 0,
        enabled: alarm.enabled && !alarm.schedulingError,
        nextFireTime: alarm.schedulingError ? undefined : alarm.nextFireTime,
        snoozeAt: alarm.schedulingError ? 0 : alarm.snoozeAt };
}

function native(): any {
    if (!AlarmModule?.reconcileAlarms) throw new Error('La agenda nativa de alarmas no está disponible');
    return AlarmModule;
}

function report(error: unknown): false {
    Alert.alert('No se pudo completar la alarma', error instanceof Error ? error.message : String(error));
    return false;
}

let agendaWork: Promise<unknown> = Promise.resolve();
function serializeAgenda<T>(work: () => Promise<T>): Promise<T> {
    const result = agendaWork.then(work, work);
    agendaWork = result.catch(() => {});
    return result;
}
let initialized = false;
let playback: AlarmPlayback | null = null;
let checks: Promise<boolean> = Promise.resolve(false);
let storageReady = false;
let hydrationError: unknown;
let finishHydration: () => void;
const hydrated = new Promise<void>(resolve => { finishHydration = resolve; });

async function waitForHydration(): Promise<void> {
    await hydrated;
    if (hydrationError) throw new Error('No se pudieron leer las alarmas guardadas. Vuelve a abrir la aplicación.');
}

async function reconcile(): Promise<void> {
    await waitForHydration();
    const result: Alarm[] = JSON.parse(await native().reconcileAlarms(JSON.stringify(useAlarmStore.getState().alarms)));
    useAlarmStore.setState({ alarms: result.map(normalize) });
    initialized = true;
    const failed = result.find(alarm => alarm.schedulingError);
    if (failed) throw new Error(failed.schedulingError!);
}

async function save(alarm: Alarm): Promise<Alarm> {
    if (alarm.enabled) {
        const permissions = await native().checkAllAlarmPermissions();
        if (!permissions.canScheduleExactAlarms) throw new Error(Platform.OS === 'ios'
            ? 'Permite las notificaciones de Subsonic Player en Ajustes.'
            : 'Permite Alarmas y recordatorios en Ajustes y vuelve a activar la alarma.');
        if (!permissions.areNotificationsEnabled) throw new Error('Activa las notificaciones para conservar los controles de la alarma.');
    }
    return normalize(JSON.parse(await native().upsertAlarm(JSON.stringify(alarm))));
}

export const useAlarmStore = create<AlarmStore>()(
    persist(
        (set, get) => ({
            alarms: [],
            isRinging: false,
            triggeredAlarmId: null,

            session: null,
            audio: 'tone',
            busyIds: [],

            addAlarm: (alarmData) => serializeAgenda(async () => {
                try {
                    if (!initialized) await reconcile();
                    const alarm = await save({ ...alarmData, soundEnabled: alarmData.soundEnabled !== false,
                        maxRingMinutes: alarmData.maxRingMinutes ?? 0, id: generateId(), createdAt: Date.now() });
                    set(state => ({ alarms: [...state.alarms, alarm] }));
                    return true;
                } catch (error) { return report(error); }
            }),

            updateAlarm: (id, updates) => serializeAgenda(async () => {
                set(state => ({ busyIds: [...state.busyIds, id] }));
                try {
                    if (!initialized) await reconcile();
                    const existing = get().alarms.find(a => a.id === id);
                    if (!existing) return false;
                    const alarm = await save({ ...existing, ...updates, id });
                    set(state => ({ alarms: state.alarms.map(a => a.id === id ? alarm : a) }));
                    return true;
                } catch (error) { return report(error); }
                finally { set(state => ({ busyIds: state.busyIds.filter(value => value !== id) })); }
            }),

            deleteAlarm: (id) => serializeAgenda(async () => {
                try {
                    if (!initialized) await reconcile();
                    await native().removeAlarm(id);
                    set(state => ({ alarms: state.alarms.filter(a => a.id !== id) }));
                    return true;
                } catch (error) { return report(error); }
            }),

            toggleAlarm: async (id) => {
                if (get().busyIds.includes(id)) return false;
                const alarm = get().alarms.find(a => a.id === id);
                if (!alarm) return false;
                return get().updateAlarm(id, { enabled: !alarm.enabled });
            },

            dismissAlarm: async () => {
                const session = get().session;
                if (!session) return false;
                try {
                    // Invalidate JS immediately; even a delayed native acknowledgement cannot resume it.
                    const stopped = playback?.stop();
                    await native().finishSession(session.sessionId);
                    await stopped;
                    await get().checkPendingAlarm();
                    await get().reconcileAlarms();
                    return true;
                } catch (error) { return report(error); }
            },

            snoozeAlarm: async (minutes) => {
                const session = get().session;
                if (!session || !session.alarm.snoozeEnabled) return false;
                try {
                    // Native commits the new alarm before ending this session or silencing anything.
                    await native().snoozeSession(session.sessionId, Math.max(1, Math.min(30, minutes ?? session.alarm.snoozeMinutes)));
                    if (playback?.session.sessionId === session.sessionId) await playback.stop();
                    await get().checkPendingAlarm();
                    await get().reconcileAlarms();
                    return true;
                } catch (error) { return report(error); }
            },

            setMuted: async (muted) => {
                const current = playback;
                if (!current) return;
                try {
                    await current.setMuted(muted);
                    if (get().session?.sessionId === current.session.sessionId) {
                        set(state => ({ session: state.session ? { ...state.session, muted } : null }));
                    }
                } catch (error) { report(error); }
            },

            checkPendingAlarm: () => {
                checks = checks.catch(() => false).then(async () => {
                    if (!AlarmModule?.checkPendingAlarm) return false;
                    const raw = await AlarmModule.checkPendingAlarm();
                    const session: AlarmSession | null = raw ? JSON.parse(raw) : null;
                    if (session?.sessionId === get().session?.sessionId && !(get().session?.legacy && !session?.legacy)) {
                        if (session) set({ session, audio: session.music ? 'music' : 'tone' });
                        return Boolean(session);
                    }
                    const previous = playback;
                    playback = null;
                    if (previous) await previous.stop();
                    set({ session: null, isRinging: false, triggeredAlarmId: null, audio: 'tone' });
                    if (!session || !await AlarmModule.isSessionActive(session.sessionId)) return false;
                    // The native snapshot works even while AsyncStorage is still hydrating.
                    set({ session, isRinging: true, triggeredAlarmId: session.alarmId, audio: session.music ? 'music' : 'tone' });
                    const current = new AlarmPlayback(session, audio => {
                        if (get().session?.sessionId === session.sessionId) set({ audio });
                    });
                    playback = current;
                    void current.start();
                    return true;
                }).catch(error => {
                    console.warn('[Alarm] Pending session read failed; native tone retained', error);
                    return get().isRinging;
                });
                return checks;
            },

            reconcileAlarms: () => serializeAgenda(async () => {
                if (!AlarmModule) return false;
                try { await reconcile(); await get().checkPendingAlarm(); return true; }
                catch (error) { return report(error); }
            }),

            restorePlaybackIfIdle: async () => {
                await withAlarmPlayerLock(async () => {
                    const pending = await AlarmModule?.checkPendingAlarm();
                    if (pending || get().isRinging) return;
                    await usePlayerStore.getState().initTrackPlayer();
                    // Native audio may begin while restoration runs. Its JS takeover waits for this lock.
                    if (await AlarmModule?.checkPendingAlarm()) return;
                    if (Platform?.OS === 'android' || Platform?.OS === 'ios') {
                        const { useRadio } = await import('../features/radio/runtime');
                        await useRadio.getState().initialize();
                        if (useRadio.getState().active || await AlarmModule?.checkPendingAlarm()) return;
                    }
                    await usePlayerStore.getState().restorePlaybackSession();
                });
                await get().checkPendingAlarm();
            },

            startListening: () => {
                if (!AlarmModule) return () => {};
                const subscription = new NativeEventEmitter(AlarmModule).addListener('AlarmSessionChanged', event => {
                    if (event.reason === 'ended' && get().session?.sessionId === event.sessionId) {
                        void playback?.stop();
                        set({ session: null, isRinging: false, triggeredAlarmId: null, audio: 'tone' });
                    }
                    void get().checkPendingAlarm();
                    if ((event.reason === 'started' || event.reason === 'ended') && useAlarmStore.persist.hasHydrated()) {
                        void get().reconcileAlarms();
                    }
                });
                return () => subscription.remove();
            },
        }),
        {
            name: 'alarm-storage-v2',
            storage: createJSONStorage(() => ({
                getItem: key => AsyncStorage.getItem(key),
                removeItem: key => AsyncStorage.removeItem(key),
                // Ringing state may be published before hydration. Do not persist its empty list.
                setItem: (key, value) => storageReady ? AsyncStorage.setItem(key, value) : Promise.resolve(),
            })),
            onRehydrateStorage: () => (_state, error) => {
                hydrationError = error;
                storageReady = !error;
                finishHydration();
            },
            partialize: (state) => ({
                alarms: state.alarms,
            }),
        }
    )
);
