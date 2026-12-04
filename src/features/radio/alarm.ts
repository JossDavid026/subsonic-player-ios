import { catalogScope } from '../mashup/catalog';
import { RadioCatalog } from './catalog';
import { matchMood } from './context';
import { radioContextFit, type RadioCandidate } from './engine';
import { recall } from './memory';
import { RadioProfiles } from './profiles';
import { getRadioContext, type RadioSettings } from './settings';
import type { Song } from '../../types';

export function alarmRadioContext(settings: RadioSettings, hour: number, minute: number) {
    return getRadioContext({
        ...settings, timeContextEnabled: true, customContextId: null, moodText: '',
    }, { hour, minute });
}

export async function selectAlarmRadioSongs({ hour, minute, sessionId, offline, guard }: {
    hour: number; minute: number; sessionId: string; offline: boolean; guard: () => void;
}): Promise<{ songs: Song[]; downloadedOnly: boolean }> {
    const scope = catalogScope();
    const check = () => {
        guard();
        if (scope !== catalogScope()) throw new Error('Cambió la biblioteca de Radio.');
    };
    const saved = await recall(scope);
    check();
    const settings = { ...saved.settings, downloadedOnly: offline || saved.settings.downloadedOnly };
    const context = alarmRadioContext(settings, hour, minute);
    const library = new RadioCatalog(check);
    const profiles = new RadioProfiles(library.catalog, scope, sessionId);
    try {
        const members = await library.load(settings);
        check();
        if (!members.length) return { songs: [], downloadedOnly: settings.downloadedOnly };
        // Rotate a bounded sample of a large local library on each alarm.
        const offset = Math.floor(Math.random() * members.length);
        const sample = Array.from({ length: Math.min(48, members.length) },
            (_, index) => members[(offset + index) % members.length]);
        const candidates: RadioCandidate[] = [];
        for (let index = 0; index < sample.length; index += 4) {
            check();
            const batch = await Promise.all(sample.slice(index, index + 4).map(async member => {
                if (!await library.playable(member.song, settings)) return null;
                check();
                return {
                    track: await profiles.get(member.song),
                    playlistNames: member.playlistNames,
                    playlistTargets: member.playlistNames.flatMap(name =>
                        matchMood(name, settings.dictionary).recognized.flatMap(rule => rule.targets)),
                };
            }));
            for (const candidate of batch) if (candidate) candidates.push(candidate);
        }
        check();
        const songs: Song[] = [];
        while (candidates.length && songs.length < 20) {
            const position = songs.length;
            const ranked = candidates.map((candidate, index) => ({ index, fit: radioContextFit(candidate, context, position) }));
            const best = ranked.reduce((left, right) => right.fit > left.fit ? right : left);
            songs.push(candidates.splice(best.index, 1)[0].track.song);
        }
        return { songs, downloadedOnly: settings.downloadedOnly };
    } finally { profiles.close(); }
}
