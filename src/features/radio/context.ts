import type { RadioMood } from './compatibility';

export const moments = ['morning', 'afternoon', 'night'] as const;
export type RadioMoment = typeof moments[number];

export const momentLabels: Record<RadioMoment, string> = {
    morning: 'Mañana',
    afternoon: 'Tarde',
    night: 'Noche',
};

export const moodLabels: Record<RadioMood, string> = {
    tranquilo: 'Tranquilo',
    alegre: 'Alegre',
    melancolico: 'Melancólico',
    intenso: 'Intenso',
    enfocado: 'Enfocado',
    nocturno: 'Nocturno',
};
export const moods = Object.keys(moodLabels) as RadioMood[];

export const curveLabels = {
    constant: 'Constante',
    rising: 'Ascendente',
    falling: 'Descendente',
    wave: 'Ondulación',
    build: 'Construcción',
    relax: 'Relajación',
} as const;
export type EnergyShape = keyof typeof curveLabels;
export type EnergyCurve = readonly [number, number, number];
export type EnergyProfile = { energy: number; shape: EnergyShape };
export type RadioSchedule = Record<RadioMoment, EnergyProfile & { startMinute: number; bpmRange: readonly [number, number] | null }>;
export type RadioVoice = 'any' | 'instrumental' | 'vocal';

export interface CustomRadioContext extends EnergyProfile {
    id: string;
    label: string;
    bpmRange?: readonly [number, number];
    preferredKeys: string[];
    preferredGenres: string[];
    preferredTags: string[];
    preferredMoods: RadioMood[];
    voice: RadioVoice;
    discovery: number;
    variety: number;
}

export type MoodTarget = `moment:${RadioMoment}` | `mood:${RadioMood}` | `context:${string}` | 'weather:rain';
export interface MoodRule {
    phrase: string;
    targets: MoodTarget[];
}

export interface MoodMatch {
    recognized: MoodRule[];
    unknown: string[];
}

export interface RadioContext {
    id: string;
    label: string;
    moment: RadioMoment | null;
    reasons: string[];
    energyCurve?: EnergyCurve;
    preferredMoods: RadioMood[];
    preferredGenres?: string[];
    bpmRange?: readonly [number, number];
    preferredKeys?: string[];
    preferredTags?: string[];
    voice?: RadioVoice;
    discovery?: number;
    variety?: number;
    mood: MoodMatch;
}

const offsets: Record<EnergyShape, EnergyCurve> = {
    constant: [0, 0, 0],
    rising: [-0.25, 0, 0.25],
    falling: [0.25, 0, -0.25],
    wave: [-0.15, 0.25, -0.15],
    build: [-0.3, -0.15, 0.3],
    relax: [0.2, -0.15, -0.23],
};

export function curveEnergy({ energy, shape }: EnergyProfile): EnergyCurve {
    const [start, middle, end] = offsets[shape];
    const point = (offset: number) => Math.max(0, Math.min(1, energy + offset));
    return [point(start), point(middle), point(end)];
}

export function scheduledMoment(schedule: RadioSchedule, hour: number, minute = 0): RadioMoment {
    const requestedTime = hour * 60 + minute;
    const localMinute = Number.isFinite(requestedTime) ? ((requestedTime % 1440) + 1440) % 1440 : 0;
    const elapsed = (start: number) => (localMinute - start + 1440) % 1440;
    return moments.reduce((closest, moment) =>
        elapsed(schedule[moment].startMinute) < elapsed(schedule[closest].startMinute) ? moment : closest);
}

export function normalizePhrase(input: string): string {
    return input.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function matchMood(input: string, dictionary: readonly MoodRule[]): MoodMatch {
    const words = normalizePhrase(input).split(' ').filter(Boolean);
    const candidates = dictionary.map(rule => ({ rule, terms: normalizePhrase(rule.phrase).split(' ').filter(Boolean) }))
        .filter(({ terms }) => terms.length > 0)
        .sort((first, second) => second.terms.length - first.terms.length);
    const result: MoodMatch = { recognized: [], unknown: [] };
    const covered = new Set<number>();
    for (let index = 0; index < words.length; index++) {
        for (const { rule, terms } of candidates) {
            if (!terms.every((term, offset) => term === words[index + offset])) continue;
            if (!result.recognized.includes(rule)) result.recognized.push(rule);
            terms.forEach((_, offset) => covered.add(index + offset));
        }
    }
    result.unknown = [...new Set(words.filter((_, index) => !covered.has(index)))];
    return result;
}

const momentMoods: Record<RadioMoment, RadioMood[]> = {
    morning: ['alegre'],
    afternoon: [],
    night: ['tranquilo', 'nocturno'],
};

interface ResolveContextOptions {
    timeContextEnabled: boolean;
    schedule: RadioSchedule;
    customContexts: readonly CustomRadioContext[];
    customContextId: string | null;
    dictionary: readonly MoodRule[];
    moodText: string;
    hour: number;
    minute?: number;
    manualMoment?: RadioMoment | null;
}

export function resolveRadioContext(options: ResolveContextOptions): RadioContext {
    const mood = matchMood(options.moodText, options.dictionary);
    const targets = mood.recognized.flatMap(rule => rule.targets);
    const moodMoment = targets.map(target => moments.find(moment => target === `moment:${moment}`)).find(Boolean);
    const clockMoment = options.timeContextEnabled ? scheduledMoment(options.schedule, options.hour, options.minute) : null;
    const moment = options.manualMoment ?? moodMoment ?? clockMoment;
    const custom = options.customContexts.find(context => context.id === options.customContextId)
        ?? targets.map(target => options.customContexts.find(context => target === `context:${context.id}`)).find(Boolean);
    const rain = targets.includes('weather:rain');
    const selectedMoods = moods.filter(item => targets.includes(`mood:${item}`));
    if (rain && !selectedMoods.includes('tranquilo')) selectedMoods.push('tranquilo');
    const momentProfile = moment ? options.schedule[moment] : undefined;
    const rainProfile: EnergyProfile = { energy: 0.35, shape: 'relax' };
    const rainAsProfile = rain && !options.manualMoment && !moodMoment;
    const profile = custom ?? (rainAsProfile ? rainProfile : momentProfile);
    const preferredMoods = [...new Set([...selectedMoods, ...(custom?.preferredMoods ?? (moment && !selectedMoods.length ? momentMoods[moment] : []))])];
    const momentReason = options.manualMoment ? 'Momento elegido manualmente'
        : moodMoment ? 'Momento reconocido en el mood' : 'Hora local';
    const reasons = moment ? [`${momentReason} · ${momentLabels[moment]}`] : [];
    if (rain) reasons.push('Mood de lluvia');
    if (custom) reasons.push(`Contexto · ${custom.label}`);
    if (selectedMoods.length) reasons.push(`Mood · ${selectedMoods.map(item => moodLabels[item]).join(', ')}`);
    return {
        ...custom,
        id: custom?.id ?? (rainAsProfile ? 'rain' : moment) ?? 'neutral',
        label: custom?.label ?? (rainAsProfile ? 'Lluvia' : moment ? momentLabels[moment] : 'Sin franja horaria'),
        moment,
        reasons,
        energyCurve: profile ? curveEnergy(profile) : undefined,
        bpmRange: custom ? custom.bpmRange : rainAsProfile ? undefined : momentProfile?.bpmRange ?? undefined,
        preferredMoods,
        mood,
    };
}
