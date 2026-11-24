import type { Track } from 'react-native-track-player';
import type { Song } from '../../types';

export type RadioPlaybackEvent = {
    kind: 'current' | 'played' | 'skip' | 'completed' | 'partial' | 'repeat' | 'stop';
    song: Song;
};

type Outcome = 'skip' | 'completed' | 'partial';

type Entry = {
    id: string;
    song: Song;
    localUri?: string;
    seed?: boolean;
    played?: boolean;
    outcome?: Outcome;
};

type ManualSession = { currentSong: Song | null; position: number };
type Session<Manual extends ManualSession> = {
    id: string;
    scope: string;
    previous: Manual | null;
    current: Entry | null;
    next: Entry | null;
    position: number;
};
type PlaybackRecord = Omit<Session<ManualSession>, 'previous'>;

type NativeQueue = {
    getQueue(): Promise<Track[]>;
    getActiveTrackIndex(): Promise<number | undefined>;
    add(tracks: Track[]): Promise<unknown>;
    setQueue(tracks: Track[]): Promise<unknown>;
    remove(indexes: number[]): Promise<unknown>;
    skip(index: number, position?: number): Promise<unknown>;
    pause(): Promise<unknown>;
    play(): Promise<unknown>;
    seekTo(position: number): Promise<unknown>;
};

type Dependencies<Manual extends ManualSession> = {
    native: NativeQueue;
    initialize(): Promise<void>;
    scope(): string;
    capture(): Promise<{ previous: Manual | null; playing: boolean }>;
    isolateManual(): Promise<void>;
    restore(previous: Manual | null, resume: boolean, isCurrent: () => boolean): Promise<void>;
    discard(): Promise<void>;
    repeatOff(): Promise<unknown>;
    resolve(song: Song, localUri?: string): Promise<Track | null>;
    read(): Promise<string | null>;
    write(raw: string | null): Promise<void>;
    readManual(): Promise<string | null>;
    writeManual(raw: string | null): Promise<void>;
    show(session: { previous: Manual | null; current: Song | null; position: number; recommendation: boolean } | null): void;
};

type Controls = {
    begin(id: string): Promise<void>;
    end(id: string): Promise<void>;
    setNext(id: string, song: Song | null, localUri?: string): Promise<void>;
    resume(id: string): Promise<boolean>;
    abandon(id: string): Promise<void>;
    isPrivate(track?: Track): boolean;
    persistedPrivacy(track?: Track): Promise<boolean>;
};

let controls: Controls | undefined;
const events = new Set<(event: RadioPlaybackEvent) => void>();
const privacyObservers = new Set<() => void>();

function transport() {
    if (!controls) throw new Error('El reproductor de Radio todavía no está preparado.');
    return controls;
}

export const beginRadioPlayback = (sessionId: string) => transport().begin(sessionId);
export const endRadioPlayback = (sessionId: string) => transport().end(sessionId);
export const setRadioNext = (sessionId: string, song: Song | null, localUri?: string) => transport().setNext(sessionId, song, localUri);
export const resumeRadioPlayback = (sessionId: string) => transport().resume(sessionId);
export const abandonRadioPlayback = (sessionId: string) => transport().abandon(sessionId);

export function subscribeRadioPlayback(listener: (event: RadioPlaybackEvent) => void) {
    events.add(listener);
    return () => { events.delete(listener); };
}

export function subscribeRadioPlaybackPrivacy(listener: () => void) {
    privacyObservers.add(listener);
    return () => { privacyObservers.delete(listener); };
}

export function isRadioTrack(track?: Track) {
    return typeof track?.radioSessionId === 'string';
}

export function isPrivateRadioPlayback(track?: Track) {
    return isRadioTrack(track) || controls?.isPrivate(track) === true;
}

export function persistedRadioPlaybackPrivacy(track?: Track) {
    return isRadioTrack(track) ? Promise.resolve(true) : controls?.persistedPrivacy(track) ?? Promise.resolve(false);
}

function emit(kind: RadioPlaybackEvent['kind'], entry: Entry) {
    for (const listener of events) {
        try { listener({ kind, song: entry.song }); }
        catch (error) { console.warn('[Radio] Error en un observador de reproducción:', error); }
    }
}

function sameEntry(track: Track | undefined, entry: Entry | null, sessionId: string) {
    if (!track || !entry) return false;
    if (entry.seed) return !isRadioTrack(track) && String(track.id) === entry.song.id;
    return track.radioSessionId === sessionId && track.radioEntryId === entry.id;
}

function markTrack(track: Track, sessionId: string, entry: Entry): Track {
    return entry.seed ? track : {
        ...track, radioSessionId: sessionId, radioEntryId: entry.id, radioLocalUri: entry.localUri,
    };
}

export class RadioPlayback<Manual extends ManualSession> {
    private session: Session<Manual> | null = null;
    private beginning: string | null = null;
    private stopping: Promise<void> | null = null;
    private operations: Promise<unknown> = Promise.resolve();
    private writes: Promise<void> = Promise.resolve();
    private recommendationRevision = 0;
    private playing = false;
    private shouldStartEmpty = false;
    private advance: { play: boolean } | null = null;
    private lastCheckpoint = 0;
    private endingManually = false;

    constructor(private readonly dependencies: Dependencies<Manual>) {
        controls = this;
    }

    get active() { return this.beginning !== null || this.session !== null || this.stopping !== null; }
    get sessionId() { return this.session?.id ?? this.beginning; }
    get restoring() { return this.endingManually; }

    private serialize<T>(operation: () => Promise<T>) {
        const result = this.operations.then(operation);
        this.operations = result.catch(() => {});
        return result;
    }

    private notifyPrivacy() {
        for (const listener of privacyObservers) listener();
    }

    private show() {
        const session = this.session;
        this.dependencies.show(session ? {
            previous: session.previous,
            current: session.current?.song ?? null,
            position: session.position,
            recommendation: Boolean(session.current && !session.current.seed),
        } : null);
    }

    private save() {
        const session = this.session;
        const raw = session ? JSON.stringify({
            id: session.id, scope: session.scope, current: session.current, next: session.next, position: session.position,
        }) : null;
        return this.write(raw);
    }

    private write(raw: string | null) {
        const result = this.writes.catch(() => {}).then(() => this.dependencies.write(raw));
        this.writes = result;
        return result;
    }

    private checkpoint() {
        void this.save().catch(error => console.warn('[Radio] No se pudo guardar la estación:', error));
    }

    private async savedRecord(checkScope = true) {
        await this.writes.catch(() => {});
        const raw = await this.dependencies.read().catch(() => null);
        if (!raw) return null;
        try {
            const saved = JSON.parse(raw) as PlaybackRecord;
            return typeof saved.id === 'string' && typeof saved.scope === 'string'
                && Number.isFinite(saved.position) && (!checkScope || saved.scope === this.dependencies.scope())
                ? saved : null;
        } catch {
            return null;
        }
    }

    private async saved(checkScope = true): Promise<Session<Manual> | null> {
        const record = await this.savedRecord(checkScope);
        if (!record) return null;
        const raw = await this.dependencies.readManual().catch(() => null);
        if (!raw) return null;
        try {
            const snapshot = JSON.parse(raw) as Pick<Session<Manual>, 'id' | 'scope' | 'previous'>;
            return snapshot.id === record.id && snapshot.scope === record.scope
                ? { ...record, previous: snapshot.previous } : null;
        } catch {
            return null;
        }
    }

    async hasSavedSession() {
        return this.active || (await this.savedRecord()) !== null;
    }

    isPrivate(track?: Track) {
        if (this.endingManually) return isRadioTrack(track);
        if (this.beginning) return true;
        const session = this.session;
        return !!session && (!track || sameEntry(track, session.current, session.id) || sameEntry(track, session.next, session.id));
    }

    async persistedPrivacy(track?: Track) {
        if (this.isPrivate(track)) return true;
        // Protect the native seed before the account has hydrated. No media is
        // resolved until the transport checks the saved scope at adoption.
        const saved = await this.savedRecord(false);
        return !!saved && (sameEntry(track, saved.current, saved.id) || sameEntry(track, saved.next, saved.id));
    }

    begin(id: string) {
        if (this.session?.id === id) return Promise.resolve();
        if (this.active) return Promise.reject(new Error('Ya hay una sesión de Radio en el reproductor.'));
        const scope = this.dependencies.scope();
        const isCurrent = () => scope === this.dependencies.scope();
        this.beginning = id;
        this.notifyPrivacy();
        return this.serialize(async () => {
            let nativeChanged = false;
            try {
                await this.dependencies.initialize();
                if (!isCurrent() || this.stopping) throw new Error('Cambió la biblioteca de Radio.');
                const { previous, playing } = await this.dependencies.capture();
                const seed = previous?.currentSong;
                this.playing = playing;
                this.shouldStartEmpty = !seed;
                this.session = {
                    id, scope, previous, position: previous?.position ?? 0, next: null,
                    current: seed ? { id, song: seed, seed: true, played: true } : null,
                };
                await this.dependencies.writeManual(JSON.stringify({ id, scope, previous }));
                await this.save();
                if (!isCurrent() || this.stopping) throw new Error('Cambió la biblioteca de Radio.');
                const { native } = this.dependencies;
                const [queue, index] = await Promise.all([native.getQueue(), native.getActiveTrackIndex()]);
                if (seed && (index === undefined || !sameEntry(queue[index], this.session.current, id))) {
                    throw new Error('La canción cambió mientras se activaba Radio. Inténtalo de nuevo.');
                }
                await this.dependencies.isolateManual();
                const otherIndexes = queue.flatMap((_, candidate) => candidate === index ? [] : [candidate]);
                nativeChanged = true;
                if (otherIndexes.length) await native.remove(otherIndexes);
                await this.dependencies.repeatOff();
                this.show();
            } catch (error) {
                const previous = this.session?.previous;
                this.endingManually = true;
                try {
                    if (nativeChanged && previous !== undefined) {
                        if (isCurrent()) await this.dependencies.restore(previous, true, isCurrent);
                        else await this.dependencies.discard();
                    }
                } finally {
                    this.session = null;
                    this.endingManually = false;
                    this.show();
                    await this.save().catch(() => {});
                    await this.dependencies.writeManual(null).catch(() => {});
                }
                throw error;
            } finally {
                this.beginning = null;
                this.notifyPrivacy();
            }
        });
    }

    private async selectNext(session: Session<Manual>, song: Song | null, track: Track | null, localUri?: string) {
        const { native } = this.dependencies;
        const [queue, index] = await Promise.all([native.getQueue(), native.getActiveTrackIndex()]);
        const active = index === undefined ? undefined : queue[index];
        if (sameEntry(active, session.next, session.id)) this.transition(active, undefined, session.position / 1000);
        if (session.current && !sameEntry(active, session.current, session.id)) return;

        const previousNext = session.next;
        const upcoming = queue.flatMap((item, candidate) =>
            item.radioSessionId === session.id && (index === undefined || candidate > index) ? [candidate] : []);
        const sameNext = song && previousNext?.song.id === song.id && previousNext.localUri === localUri && upcoming.some(candidate =>
            sameEntry(queue[candidate], previousNext, session.id));
        if (sameNext) return;
        const past = index !== undefined && index >= 8 ? queue.slice(0, index - 1).map((_, candidate) => candidate) : [];
        if (upcoming.length || past.length) await native.remove([...past, ...upcoming]);
        session.next = null;
        if (!track || !song) {
            this.checkpoint();
            return;
        }
        const entry = { id: `${session.id}:${Date.now()}:${this.recommendationRevision}`, song, localUri };
        session.next = entry;
        try {
            // Append without restarting the active transport, including native transitions.
            await native.add([markTrack(track, session.id, entry)]);
        } catch (error) {
            if (session.next === entry) session.next = null;
            this.checkpoint();
            throw error;
        }
        this.checkpoint();

        if (this.advance && index !== undefined) {
            const { play } = this.advance;
            this.advance = null;
            await native.skip(index - past.length + 1);
            if (play && !this.stopping) await native.play();
        } else if (index === undefined) {
            const starting = this.shouldStartEmpty;
            this.shouldStartEmpty = false;
            if (starting && !this.stopping) await native.play();
        }
    }

    async setNext(id: string, song: Song | null, localUri?: string) {
        const scope = this.dependencies.scope();
        if (this.session?.id !== id || this.session.scope !== scope || this.stopping) return;
        const revision = ++this.recommendationRevision;
        const track = song ? await this.dependencies.resolve(song, localUri) : null;
        return this.serialize(async () => {
            const session = this.session;
            if (session?.id !== id || scope !== this.dependencies.scope() || revision !== this.recommendationRevision || this.stopping) return;
            if (song && !track) {
                if (localUri) await this.selectNext(session, null, null);
                throw new Error(localUri ? 'La descarga de la siguiente canción de Radio ya no está disponible.'
                    : 'No se pudo preparar la siguiente canción de Radio.');
            }
            await this.selectNext(session, song, track, localUri);
        });
    }

    end(id: string) { return this.finish(id, true); }
    abandon(id: string) { return this.finish(id, false); }

    private finish(id: string, restorePrevious: boolean, resume = true) {
        if (this.stopping) return this.stopping;
        if (this.sessionId && this.sessionId !== id) return Promise.resolve();
        this.recommendationRevision++;
        this.stopping = this.serialize(async () => {
            const live = this.session;
            const session = live ?? await this.saved(false);
            if (session?.id !== id) {
                if (!restorePrevious && !live && (await this.savedRecord(false))?.id === id) await this.write(null);
                return;
            }
            this.endingManually = true;
            this.advance = null;
            this.shouldStartEmpty = false;
            const isCurrent = () => session.scope === this.dependencies.scope();
            let restored = false;
            try {
                if (restorePrevious && isCurrent()) {
                    await this.dependencies.restore(session.previous, resume, isCurrent);
                    restored = isCurrent();
                    if (!restored) await this.dependencies.discard();
                } else if (live) {
                    await this.dependencies.discard();
                }
                await this.write(null);
                this.session = null;
                await this.dependencies.writeManual(null).catch(console.warn);
            } catch (error) {
                this.session = session;
                throw error;
            } finally {
                this.endingManually = false;
                this.show();
                this.notifyPrivacy();
            }
            if (restored && session.current) {
                this.finishEntry(session.current, 'partial');
                emit('stop', session.current);
            }
        }).finally(() => { this.stopping = null; });
        return this.stopping;
    }

    async endForManualAction(resume = true) {
        if (this.stopping) return this.stopping;
        if (this.beginning) await this.operations;
        if (this.session) await this.finish(this.session.id, true, resume);
    }

    async adopt(queue: Track[], nativeIndex: number, playing: boolean) {
        const saved = await this.saved();
        if (!saved || this.beginning || this.session) return false;
        const active = queue[nativeIndex];
        if (!sameEntry(active, saved.current, saved.id) && !sameEntry(active, saved.next, saved.id)
            && active?.radioSessionId !== saved.id) return false;
        if (sameEntry(active, saved.next, saved.id)) {
            saved.current = saved.next;
            saved.next = null;
            saved.position = 0;
        }
        if (!sameEntry(active, saved.current, saved.id)) {
            if (!active.listeningSong || typeof active.radioEntryId !== 'string') return false;
            saved.current = { id: active.radioEntryId, song: active.listeningSong, played: true, localUri: active.radioLocalUri };
            saved.next = null;
            saved.position = 0;
        }
        this.session = saved;
        this.playing = playing;
        this.show();
        this.notifyPrivacy();
        return true;
    }

    async hasOrphanedTracks(queue: Track[], activeIndex: number) {
        if (this.active) return false;
        const saved = await this.savedRecord(false);
        if (queue.some(isRadioTrack)) {
            return !saved || saved.scope !== this.dependencies.scope()
                || queue.some(track => isRadioTrack(track) && track.radioSessionId !== saved.id);
        }
        return !!saved && saved.scope !== this.dependencies.scope() && sameEntry(queue[activeIndex], saved.current, saved.id);
    }

    resume(id: string) {
        return this.serialize(async () => {
            if (this.session?.id === id) return true;
            const saved = await this.saved();
            if (saved?.id !== id || this.session) return false;
            await this.dependencies.initialize();
            const adoptedId = this.sessionId;
            if (adoptedId) return adoptedId === id;
            const entries = [saved.current, saved.next].filter((entry): entry is Entry => entry !== null);
            const tracks = await Promise.all(entries.map(async entry => {
                const track = await this.dependencies.resolve(entry.song, entry.localUri);
                return track ? markTrack(track, id, entry) : null;
            }));
            if (this.stopping || saved.scope !== this.dependencies.scope()) return false;
            if (entries.length > 0 && !tracks[0]) return false;
            if (tracks.length === 2 && !tracks[1]) saved.next = null;

            this.session = saved;
            this.show();
            this.notifyPrivacy();
            try {
                const { native } = this.dependencies;
                await native.pause();
                await native.setQueue(tracks.filter((track): track is Track => track !== null));
                if (!saved.current && tracks[0]) this.transition(tracks[0]);
                await this.dependencies.repeatOff();
                if (tracks.length && saved.position > 0) await native.seekTo(saved.position / 1000);
                return true;
            } catch (error) {
                this.session = null;
                this.show();
                this.notifyPrivacy();
                throw error;
            }
        });
    }

    private finishEntry(entry: Entry | null, outcome: Outcome) {
        if (!entry || (!entry.played && outcome !== 'skip') || entry.outcome) return;
        entry.outcome = outcome;
        emit(outcome, entry);
    }

    private markPlayed() {
        const current = this.session?.current;
        if (!current || current.played) return;
        current.played = true;
        emit('played', current);
        this.checkpoint();
    }

    transition(track: Track | undefined, lastTrack?: Track, lastPosition?: number, allowPlayback = true) {
        const session = this.session;
        if (!session || this.endingManually || !track) return false;
        if (sameEntry(track, session.current, session.id)) return false;
        if (!sameEntry(track, session.next, session.id)) return false;

        const previous = session.current;
        if (previous) {
            const seconds = sameEntry(lastTrack, previous, session.id) ? lastPosition ?? 0 : session.position / 1000;
            const duration = previous.song.duration;
            this.finishEntry(previous, duration > 0 && seconds >= Math.max(duration - 2, duration * 0.9) ? 'completed' : 'partial');
        }
        session.current = session.next;
        session.next = null;
        session.position = 0;
        this.show();
        if (session.current) emit('current', session.current);
        if (this.playing && allowPlayback) this.markPlayed();
        this.checkpoint();
        return true;
    }

    updatePlaying(playing: boolean) {
        if (!this.session || this.endingManually) return;
        this.playing = playing;
        if (playing) this.markPlayed();
    }

    pauseRequested() {
        this.playing = false;
        this.shouldStartEmpty = false;
        if (this.advance) this.advance.play = false;
    }

    playRequested() {
        if (!this.session) return true;
        if (this.advance) {
            this.advance.play = true;
            return false;
        }
        if (!this.session.current) {
            this.shouldStartEmpty = true;
            return false;
        }
        return true;
    }

    progress(position: number, fromPlayingEvent = false) {
        if (!this.session || this.endingManually) return;
        if (fromPlayingEvent && position > this.session.position) {
            this.playing = true;
            this.markPlayed();
        }
        this.session.position = position;
        const now = Date.now();
        if (now - this.lastCheckpoint >= 15_000) {
            this.lastCheckpoint = now;
            this.checkpoint();
        }
    }

    seek(position: number) {
        const session = this.session;
        if (!session || this.endingManually) return;
        if (session.current?.played && session.position >= 10_000 && position <= 1_000) emit('repeat', session.current);
        session.position = position;
        this.checkpoint();
    }

    previous() {
        const current = this.session?.current;
        if (!current || this.stopping) return Promise.resolve();
        return this.serialize(async () => {
            if (this.session?.current !== current || this.stopping) return;
            await this.dependencies.native.seekTo(0);
            if (current.played) emit('repeat', current);
            this.session.position = 0;
            this.show();
            this.checkpoint();
        });
    }

    next() {
        return this.serialize(async () => {
            const session = this.session;
            if (!session || this.stopping) return;
            const { native } = this.dependencies;
            const [queue, index] = await Promise.all([native.getQueue(), native.getActiveTrackIndex()]);
            if (index === undefined || !sameEntry(queue[index], session.current, session.id)) return;
            this.finishEntry(session.current, 'skip');
            this.checkpoint();
            if (index + 1 < queue.length) await native.skip(index + 1);
            else this.advance = { play: this.playing };
        });
    }

    ended(allowAdvance: boolean, endedIndex?: number) {
        const session = this.session;
        const entry = session?.current;
        const play = allowAdvance && this.playing;
        if (!session || !entry || this.stopping) return Promise.resolve();
        const advance = { play };
        this.advance = advance;
        return this.serialize(async () => {
            if (this.session?.current !== entry || this.stopping) return;
            const { native } = this.dependencies;
            const [queue, index] = await Promise.all([native.getQueue(), native.getActiveTrackIndex()]);
            if (index === undefined || (endedIndex !== undefined && index !== endedIndex) || !sameEntry(queue[index], entry, session.id)) {
                if (this.advance === advance) this.advance = null;
                return;
            }
            this.finishEntry(entry, 'completed');
            this.checkpoint();
            if (sameEntry(queue[index + 1], session.next, session.id) && this.advance === advance) {
                this.advance = null;
                await native.skip(index + 1);
                if (advance.play && !this.stopping) await native.play();
            }
        });
    }
}
