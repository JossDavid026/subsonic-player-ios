import {
    curveLabels, moments, moods, normalizePhrase, resolveRadioContext,
    type CustomRadioContext, type EnergyShape, type MoodRule, type MoodTarget,
    type RadioMoment, type RadioSchedule, type RadioVoice,
} from './context';

export type RadioPersonality = 'conservative' | 'exploratory' | 'nostalgic' | 'dynamic';
export type RadioSimilarity = 'close' | 'balanced' | 'open';

export interface RadioSettings {
    scope: 'library' | 'playlists';
    playlistIds: string[];
    downloadedOnly: boolean;
    personality: RadioPersonality;
    similarity: RadioSimilarity;
    timeContextEnabled: boolean;
    schedule: RadioSchedule;
    customContexts: CustomRadioContext[];
    customContextId: string | null;
    dictionary: MoodRule[];
    moodText: string;
    weights: { compatibility: number; context: number; history: number };
    distanceWeights: { bpm: number; key: number; energy: number; voice: number; structure: number };
    diversity: { artist: number; album: number };
    exploration: number;
    recentWindow: number;
    historyHalfLifeDays: number;
    bpmMargin: number;
    secondaryRestrictions: { genre: boolean; key: boolean; tempo: boolean };
}

function rules(target: MoodTarget | MoodTarget[], phrases: string[]): MoodRule[] {
    return phrases.map(phrase => ({ phrase: normalizePhrase(phrase), targets: Array.isArray(target) ? target : [target] }));
}

export const defaultRadioSettings: RadioSettings = {
    scope: 'library',
    playlistIds: [],
    downloadedOnly: false,
    personality: 'dynamic',
    similarity: 'balanced',
    timeContextEnabled: true,
    schedule: {
        morning: { startMinute: 360, energy: 0.65, shape: 'build', bpmRange: [105, 158] },
        afternoon: { startMinute: 720, energy: 0.5, shape: 'constant', bpmRange: null },
        night: { startMinute: 1140, energy: 0.3, shape: 'relax', bpmRange: [60, 105] },
    },
    customContexts: [
        { ...defaultCustomContext('road'), label: 'Carretera nocturna', energy: 0.55, shape: 'wave',
            bpmRange: [85, 128], preferredMoods: ['nocturno'], variety: 0.7 },
        { ...defaultCustomContext('training'), label: 'Entrenamiento', energy: 0.8, shape: 'rising',
            bpmRange: [112, 162], preferredMoods: ['intenso'] },
        { ...defaultCustomContext('focus'), label: 'Concentración', energy: 0.45, voice: 'instrumental',
            preferredMoods: ['enfocado'], variety: 0.3 },
        { ...defaultCustomContext('reading'), label: 'Lectura', energy: 0.3, voice: 'instrumental',
            preferredMoods: ['tranquilo'], discovery: 0.25 },
        { ...defaultCustomContext('sunday'), label: 'Domingo tranquilo', energy: 0.4, shape: 'relax',
            preferredMoods: ['tranquilo'], variety: 0.4 },
    ],
    customContextId: null,
    dictionary: [
        ...rules('moment:morning', ['mañana', 'despertar', 'despierta', 'levantarse', 'buenos días', 'amanecer', 'energía', 'ánimo', 'empezar el día']),
        ...rules('moment:afternoon', ['tarde', 'atardecer']),
        ...rules('moment:night', ['noche', 'dormir', 'descanso', 'relax', 'tranquilo', 'tranquila', 'luna', 'insomnio']),
        ...rules('mood:melancolico', ['nostalgia', 'nostálgico', 'recuerdos', 'triste', 'melancolía', 'melancólico', 'para llorar']),
        ...rules(['weather:rain', 'mood:melancolico'], ['lluvia', 'día lluvioso']),
        ...rules(['weather:rain', 'mood:nocturno', 'mood:melancolico'], ['lluvia nocturna']),
        ...rules('mood:alegre', ['alegre', 'feliz', 'animado']),
        ...rules('mood:intenso', ['intenso', 'potente']),
        ...rules('mood:enfocado', ['enfocado']),
        ...rules(['context:focus','mood:enfocado'], ['concentración']),
        ...rules('context:road', ['carretera', 'carretera nocturna']),
        ...rules('context:training', ['entrenamiento']),
        ...rules('context:reading', ['lectura']),
        ...rules('context:sunday', ['domingo tranquilo']),
        ...rules('mood:nocturno', ['nocturno', 'nocturna']),
    ],
    moodText: '',
    weights: { compatibility: 0.55, context: 0.3, history: 0.15 },
    distanceWeights: { bpm: 0.28, key: 0.25, energy: 0.22, voice: 0.12, structure: 0.13 },
    diversity: { artist: 0.6, album: 0.55 },
    exploration: 0.5,
    recentWindow: 12,
    historyHalfLifeDays: 30,
    bpmMargin: 18,
    secondaryRestrictions: { genre: false, key: false, tempo: false },
};

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const within = (value: unknown, fallback: number, min = 0, max = 1) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const among = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === 'string' && allowed.includes(value as T) ? value as T : fallback;
const integers = (value: unknown, fallback: number, min: number, max: number) =>
    Math.round(within(value, fallback, min, max));
const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
const list = (value: unknown, limit = 24, length = 80): string[] => Array.isArray(value)
    ? [...new Set(value.map(item => text(item, length)).filter(Boolean))].slice(0, limit) : [];
const shapes = Object.keys(curveLabels) as EnergyShape[];

function range(value: unknown): readonly [number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(bpm => typeof bpm === 'number' && Number.isFinite(bpm))) return;
    const [low, high] = value.map(bpm => integers(bpm, 120, 40, 240)).sort((a, b) => a - b);
    return [low, high];
}

export function defaultCustomContext(id: string): CustomRadioContext {
    return {
        id, label: '', energy: 0.5, shape: 'constant', preferredKeys: [],
        preferredGenres: [], preferredTags: [], preferredMoods: [], voice: 'any', discovery: 0.5, variety: 0.55,
    };
}

function customContexts(value: unknown): CustomRadioContext[] {
    if (!Array.isArray(value)) return [];
    const result = new Map<string, CustomRadioContext>();
    for (const item of value) {
        const raw = asObject(item);
        const id = text(raw.id, 80);
        const label = text(raw.label, 64);
        if (!id || !label || result.has(id) || moments.some(moment => moment === id)) continue;
        const defaults = defaultCustomContext(id);
        const voiceOptions: RadioVoice[] = ['any', 'instrumental', 'vocal'];
        const preferredMoods = list(raw.preferredMoods);
        result.set(id, {
            id, label,
            energy: within(raw.energy, defaults.energy),
            shape: among(raw.shape, shapes, defaults.shape),
            bpmRange: range(raw.bpmRange),
            preferredKeys: list(raw.preferredKeys).map(key => key.toUpperCase()).filter(key => /^(?:[1-9]|1[0-2])[AB]$/.test(key)),
            preferredGenres: list(raw.preferredGenres),
            preferredTags: list(raw.preferredTags),
            preferredMoods: moods.filter(mood => preferredMoods.includes(mood)),
            voice: among(raw.voice, voiceOptions, defaults.voice),
            discovery: within(raw.discovery, defaults.discovery),
            variety: within(raw.variety, defaults.variety),
        });
        if (result.size >= 48) break;
    }
    return [...result.values()];
}

function normalizeSchedule(value: unknown): RadioSchedule {
    const schedule = asObject(value);
    const defaults = defaultRadioSettings.schedule;
    const result = {} as RadioSchedule;
    for (const moment of moments) {
        const profile = asObject(schedule[moment]);
        const oldHour = typeof profile.startHour === 'number' ? profile.startHour * 60 : undefined;
        result[moment] = {
            startMinute: integers(profile.startMinute ?? oldHour, defaults[moment].startMinute, 0, 1439),
            energy: within(profile.energy, defaults[moment].energy),
            shape: among(profile.shape, shapes, defaults[moment].shape),
            bpmRange: 'bpmRange' in profile ? range(profile.bpmRange) ?? null : defaults[moment].bpmRange,
        };
    }
    if (new Set(moments.map(moment => result[moment].startMinute)).size < moments.length) {
        for (const moment of moments) result[moment].startMinute = defaults[moment].startMinute;
    }
    return result;
}

function dictionary(value: unknown, contexts: readonly CustomRadioContext[]): MoodRule[] {
    const targets = new Set<MoodTarget>([
        'weather:rain',
        ...moments.map(moment => `moment:${moment}` as const),
        ...moods.map(mood => `mood:${mood}` as const),
        ...contexts.map(context => `context:${context.id}` as const),
    ]);
    const items = Array.isArray(value) ? value : defaultRadioSettings.dictionary;
    const rulesByPhrase = new Map<string, MoodRule>();
    for (const item of items) {
        const raw = asObject(item);
        const phrase = normalizePhrase(text(raw.phrase, 80));
        const supplied = (Array.isArray(raw.targets) ? raw.targets : [raw.target]) as MoodTarget[];
        const valid = supplied.filter(target => targets.has(target));
        if (phrase && valid.length) {
            const existing = rulesByPhrase.get(phrase)?.targets ?? [];
            rulesByPhrase.set(phrase, { phrase, targets: [...new Set([...existing, ...valid])] });
        }
        if (rulesByPhrase.size >= 240) break;
    }
    return [...rulesByPhrase.values()];
}

function weights<T extends Record<string, number>>(value: unknown, defaults: T): T {
    const raw = asObject(value);
    return Object.fromEntries(Object.entries(defaults).map(([name, fallback]) =>
        [name, within(raw[name], fallback)])) as T;
}

export function normalizeRadioSettings(value: unknown): RadioSettings {
    const raw = asObject(value);
    const defaults = defaultRadioSettings;
    const contexts = customContexts(raw.customContexts ?? defaults.customContexts);
    const secondaryRestrictions = asObject(raw.secondaryRestrictions);
    return {
        scope: among(raw.scope, ['library', 'playlists'], defaults.scope),
        playlistIds: list(raw.playlistIds, 120, 256),
        downloadedOnly: flag(raw.downloadedOnly, defaults.downloadedOnly),
        personality: among(raw.personality, ['conservative', 'exploratory', 'nostalgic', 'dynamic'], defaults.personality),
        similarity: among(raw.similarity, ['close', 'balanced', 'open'], defaults.similarity),
        timeContextEnabled: flag(raw.timeContextEnabled, defaults.timeContextEnabled),
        schedule: normalizeSchedule(raw.schedule),
        customContexts: contexts,
        customContextId: contexts.find(context => context.id === raw.customContextId)?.id ?? null,
        dictionary: dictionary(raw.dictionary, contexts),
        moodText: text(raw.moodText, 200),
        weights: weights(raw.weights, defaults.weights),
        distanceWeights: weights(raw.distanceWeights, defaults.distanceWeights),
        diversity: weights(raw.diversity, defaults.diversity),
        exploration: within(raw.exploration, defaults.exploration),
        recentWindow: integers(raw.recentWindow, defaults.recentWindow, 0, 100),
        historyHalfLifeDays: integers(raw.historyHalfLifeDays, defaults.historyHalfLifeDays, 1, 365),
        bpmMargin: integers(raw.bpmMargin, defaults.bpmMargin, 4, 80),
        secondaryRestrictions: {
            genre: flag(secondaryRestrictions.genre, defaults.secondaryRestrictions.genre),
            key: flag(secondaryRestrictions.key, defaults.secondaryRestrictions.key),
            tempo: flag(secondaryRestrictions.tempo, defaults.secondaryRestrictions.tempo),
        },
    };
}

export function getRadioContext(settings: RadioSettings, { hour, minute, manualMoment }: {
    hour: number;
    minute?: number;
    manualMoment?: RadioMoment | null;
}) {
    return resolveRadioContext({
        timeContextEnabled: settings.timeContextEnabled,
        schedule: settings.schedule,
        customContexts: settings.customContexts,
        customContextId: settings.customContextId,
        dictionary: settings.dictionary,
        moodText: settings.moodText,
        hour, minute, manualMoment,
    });
}
