import React, { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import {
    matchMood, momentLabels, moments, moodLabels, normalizePhrase,
    type CustomRadioContext, type MoodTarget, type RadioMoment,
} from './context';
import { defaultCustomContext, type RadioSettings } from './settings';
import {
    EnergyEditor, RadioButton, RadioCaption, RadioCard, RadioHeading, RadioInput, RadioOptions, RadioStepper,
    RadioSwitch, radioLayout,
} from './RadioControls';

export const radioPersonalityLabels = { conservative: 'Conservadora', exploratory: 'Exploradora', nostalgic: 'Nostálgica', dynamic: 'Dinámica' };
export const radioSimilarityLabels = { close: 'Cercana', balanced: 'Equilibrada', open: 'Abierta' };
const sourceChoices = { library: 'Toda la biblioteca', playlists: 'Playlists elegidas' };
const voiceChoices = { any: 'Indistinta', instrumental: 'Instrumental', vocal: 'Con voz' };
const scoreLabels = { compatibility: 'Compatibilidad', context: 'Contexto', history: 'Historial' };
const distanceLabels = { bpm: 'BPM', key: 'Tonalidad Camelot', energy: 'Energía', voice: 'Voz', structure: 'Estructura' };
const diversityLabels = { artist: 'Diversidad de artista', album: 'Diversidad de álbum' };
const restrictionLabels = { genre: 'Género estricto', key: 'Tonalidad compatible', tempo: 'Margen de BPM estricto' };

type PlaylistChoice = { id: string; name: string };
type Configure = (patch: Partial<RadioSettings>) => void;

export function RadioPreferences({ settings, configure, playlists, loadPlaylists }: {
    settings: RadioSettings;
    configure: Configure;
    playlists: PlaylistChoice[];
    loadPlaylists: () => void;
}) {
    const [page, setPage] = useState<'basic' | 'context' | 'weights'>('basic');
    return (
        <>
            <RadioOptions options={{ basic: 'Biblioteca', context: 'Contexto y mood', weights: 'Ajustes finos' }}
                value={page} onChange={setPage} />
            {page === 'basic' && <SourcePreferences {...{ settings, configure, playlists, loadPlaylists }} />}
            {page === 'context' && <ContextPreferences {...{ settings, configure }} />}
            {page === 'weights' && <RankingPreferences {...{ settings, configure }} />}
        </>
    );
}

function SourcePreferences({ settings, configure, playlists, loadPlaylists }: {
    settings: RadioSettings; configure: Configure; playlists: PlaylistChoice[]; loadPlaylists: () => void;
}) {
    const [showPlaylists, setShowPlaylists] = useState(false);
    const togglePlaylist = (id: string) => configure({
        playlistIds: settings.playlistIds.includes(id)
            ? settings.playlistIds.filter(item => item !== id) : [...settings.playlistIds, id],
    });
    const list = [...playlists, ...settings.playlistIds.filter(id => !playlists.some(list => list.id === id))
        .map(id => ({ id, name: 'Playlist guardada sin conexión' }))];
    return (
        <>
            <RadioCard>
                <RadioHeading>Fuentes</RadioHeading>
                <RadioOptions options={sourceChoices} value={settings.scope} onChange={scope => configure({ scope })} />
                {settings.scope === 'playlists' && <>
                    <RadioCaption>{settings.playlistIds.length === 1 ? '1 playlist seleccionada'
                        : settings.playlistIds.length > 1 ? `${settings.playlistIds.length} playlists seleccionadas` : 'Selecciona al menos una playlist.'}</RadioCaption>
                    <View style={radioLayout.wrap}>
                        <RadioButton label={showPlaylists ? 'Ocultar playlists' : 'Elegir playlists'} icon="list-outline"
                            onPress={() => { if (!showPlaylists) loadPlaylists(); setShowPlaylists(!showPlaylists); }} />
                    </View>
                    {showPlaylists && (list.length ? <View style={radioLayout.wrap}>
                        {list.map(list => <RadioButton key={list.id} label={list.name} selected={settings.playlistIds.includes(list.id)}
                            onPress={() => togglePlaylist(list.id)} />)}
                    </View> : <RadioCaption>Las playlists aparecerán aquí cuando estén disponibles.</RadioCaption>)}
                </>}
                <RadioSwitch label="Solo descargas" checked={settings.downloadedOnly} onChange={downloadedOnly => configure({ downloadedOnly })} />
            </RadioCard>
            <RadioCard>
                <RadioHeading>Personalidad</RadioHeading>
                <RadioOptions options={radioPersonalityLabels} value={settings.personality} onChange={personality => configure({ personality })} />
                <RadioHeading>Similitud</RadioHeading>
                <RadioOptions options={radioSimilarityLabels} value={settings.similarity} onChange={similarity => configure({ similarity })} />
            </RadioCard>
        </>
    );
}

function MoodPreferences({ settings, configure, openDictionary }: {
    settings: RadioSettings; configure: Configure; openDictionary: () => void;
}) {
    const [moodText, setMoodText] = useState(settings.moodText);
    const match = matchMood(moodText, settings.dictionary);
    return (
        <RadioCard>
            <RadioHeading>Mood libre</RadioHeading>
            <RadioInput label="¿Qué quieres escuchar?" placeholder="Ej. noche tranquila o día lluvioso"
                value={moodText} onChangeText={setMoodText} maxLength={200} returnKeyType="done"
                onSubmitEditing={() => configure({ moodText })} />
            {match.recognized.length > 0 && <RadioCaption>Reconocidas · {match.recognized.map(({ phrase }) => phrase).join(', ')}</RadioCaption>}
            {match.unknown.length > 0 && <RadioCaption>Desconocidas · {match.unknown.join(', ')}</RadioCaption>}
            <View style={radioLayout.wrap}>
                <RadioButton label="Aplicar mood" filled disabled={moodText.trim() === settings.moodText}
                    onPress={() => configure({ moodText })} />
                {Boolean(moodText) && <RadioButton label="Limpiar mood" onPress={() => { setMoodText(''); configure({ moodText: '' }); }} />}
                <RadioButton label="Editar diccionario" icon="book-outline" onPress={openDictionary} />
            </View>
        </RadioCard>
    );
}

function ContextPreferences({ settings, configure }: { settings: RadioSettings; configure: Configure }) {
    const [showDictionary, setShowDictionary] = useState(false);
    const [editor, setEditor] = useState<CustomRadioContext | null>(null);
    const [selectedMoment, setSelectedMoment] = useState<RadioMoment>('morning');
    const customContexts = settings.customContexts;
    const selectedContext = customContexts.find(context => context.id === settings.customContextId);
    const saveContext = (context: CustomRadioContext) => {
        const known = customContexts.some(existing => existing.id === context.id);
        const next = known ? customContexts.map(existing => existing.id === context.id ? context : existing) : [...customContexts, context];
        configure({ customContexts: next });
        setEditor(null);
    };
    const deleteContext = (context: CustomRadioContext) => {
        Alert.alert('Eliminar contexto', `Se quitará «${context.label}» y sus palabras asociadas.`, [
            { text: 'Cancelar', style: 'cancel' },
            {
                text: 'Eliminar', style: 'destructive', onPress: () => {
                    configure({ customContexts: customContexts.filter(existing => existing.id !== context.id) });
                    setEditor(null);
                },
            },
        ]);
    };
    const updateSchedule = (profile: RadioSettings['schedule'][RadioMoment]) =>
        configure({ schedule: { ...settings.schedule, [selectedMoment]: profile } });
    return (
        <>
            <MoodPreferences {...{ settings, configure }} openDictionary={() => setShowDictionary(open => !open)} />
            {showDictionary && <MoodDictionary {...{ settings, configure }} />}
            <RadioCard>
                <RadioHeading>Horarios locales</RadioHeading>
                <RadioSwitch label="Según la hora del día" checked={settings.timeContextEnabled}
                    onChange={timeContextEnabled => configure({ timeContextEnabled })} />
                <RadioOptions options={momentLabels} value={selectedMoment} onChange={setSelectedMoment} />
                <ScheduleEditor key={selectedMoment} moment={selectedMoment} schedule={settings.schedule} onChange={updateSchedule} />
            </RadioCard>
            <RadioCard>
                <RadioHeading>Contextos personalizados</RadioHeading>
                <RadioCaption>Crea un perfil y elígelo directamente o asígnale una frase del diccionario.</RadioCaption>
                <View style={radioLayout.wrap}>
                    <RadioButton label="Automático" selected={!settings.customContextId} onPress={() => configure({ customContextId: null })} />
                    {customContexts.map(context => <RadioButton key={context.id} label={context.label}
                        selected={settings.customContextId === context.id}
                        onPress={() => configure({ customContextId: context.id })} />)}
                </View>
                <View style={radioLayout.wrap}>
                    <RadioButton label="Crear contexto" icon="add-outline"
                        onPress={() => setEditor(defaultCustomContext(`radio-${Date.now().toString(36)}`))} />
                    {selectedContext && <RadioButton label="Editar contexto" icon="create-outline"
                        onPress={() => setEditor(selectedContext)} />}
                </View>
                {editor && <CustomContextEditor key={editor.id} context={editor} onSave={saveContext} onCancel={() => setEditor(null)}
                    onDelete={customContexts.some(context => context.id === editor.id) ? () => deleteContext(editor) : undefined} />}
            </RadioCard>
        </>
    );
}

const asTime = (value: number) => [Math.floor(value / 60), value % 60].map(part => String(part).padStart(2, '0')).join(':');

function ScheduleEditor({ moment, schedule, onChange }: {
    moment: RadioMoment; schedule: RadioSettings['schedule']; onChange: (profile: RadioSettings['schedule'][RadioMoment]) => void;
}) {
    const profile = schedule[moment];
    const [time, setTime] = useState(asTime(profile.startMinute));
    const [error, setError] = useState('');
    const [from, setFrom] = useState(profile.bpmRange?.[0]?.toString() ?? '');
    const [to, setTo] = useState(profile.bpmRange?.[1]?.toString() ?? '');
    const [bpmError, setBpmError] = useState('');
    const saveTime = () => {
        const parts = /^(\d{1,2}):([0-5]\d)$/.exec(time.trim());
        if (!parts || Number(parts[1]) > 23) {
            setError('Escribe una hora entre 00:00 y 23:59.');
            return;
        }
        const startMinute = Number(parts[1]) * 60 + Number(parts[2]);
        if (moments.some(other => other !== moment && schedule[other].startMinute === startMinute)) {
            setError('Elige una hora diferente a la de las otras franjas.');
            return;
        }
        onChange({ ...profile, startMinute });
        setTime(asTime(startMinute));
        setError('');
    };
    const next = moments.map(other => schedule[other].startMinute)
        .filter(start => start !== profile.startMinute)
        .sort((first, second) => (first - profile.startMinute + 1440) % 1440 - (second - profile.startMinute + 1440) % 1440)[0];
    return (
        <>
            <RadioCaption>{momentLabels[moment]} · {asTime(profile.startMinute)} a {asTime(next)}</RadioCaption>
            <View style={styles.fields}>
                <View style={radioLayout.flex}>
                    <RadioInput label="Hora de inicio" value={time} onChangeText={setTime}
                        maxLength={5} placeholder="06:00" onSubmitEditing={saveTime} />
                </View>
                <RadioButton label="Guardar hora" onPress={saveTime} />
            </View>
            {Boolean(error) && <RadioCaption>{error}</RadioCaption>}
            <EnergyEditor profile={profile} onChange={next => onChange({ ...profile, ...next })} />
            <BpmFields {...{ from, to, setFrom, setTo }} />
            {Boolean(bpmError) && <RadioCaption>{bpmError}</RadioCaption>}
            <View style={radioLayout.wrap}>
                <RadioButton label="Guardar rango BPM" onPress={() => {
                    const bpmRange = parseBpmRange(from, to);
                    if (bpmRange === false) return setBpmError(invalidBpmRange);
                    onChange({ ...profile, bpmRange });
                    setBpmError('');
                }} />
            </View>
        </>
    );
}

function MoodDictionary({ settings, configure }: { settings: RadioSettings; configure: Configure }) {
    const [phrase, setPhrase] = useState('');
    const [editing, setEditing] = useState<string | null>(null);
    const [targets, setTargets] = useState<MoodTarget[]>([]);
    const [search, setSearch] = useState('');
    const options = Object.fromEntries([
        ...moments.map(moment => [`moment:${moment}`, momentLabels[moment]]),
        ...Object.entries(moodLabels).map(([mood, label]) => [`mood:${mood}`, label]),
        ['weather:rain', 'Lluvia'],
        ...settings.customContexts.map(context => [`context:${context.id}`, context.label]),
    ]) as Record<MoodTarget, string>;
    const normalized = normalizePhrase(phrase);
    const query = normalizePhrase(search);
    const existing = editing ?? settings.dictionary.find(rule => rule.phrase === normalized)?.phrase;
    const reset = () => { setPhrase(''); setEditing(null); setTargets([]); };
    const save = () => {
        const dictionary = [...settings.dictionary.filter(rule => rule.phrase !== normalized && rule.phrase !== editing), { phrase: normalized, targets }];
        configure({ dictionary });
        reset();
    };
    return (
        <RadioCard>
            <RadioHeading>Diccionario</RadioHeading>
            <RadioInput label="Palabra o frase" value={phrase} onChangeText={setPhrase} maxLength={80} placeholder="Ej. carretera nocturna" />
            <RadioCaption>Asociar con uno o varios contextos</RadioCaption>
            <View style={radioLayout.wrap}>
                {(Object.keys(options) as MoodTarget[]).map(target => (
                    <RadioButton key={target} label={options[target]} selected={targets.includes(target)} onPress={() => setTargets(items =>
                        items.includes(target) ? items.filter(item => item !== target) : [...items, target])} />
                ))}
            </View>
            <View style={radioLayout.wrap}>
                <RadioButton label={existing ? 'Actualizar frase' : 'Agregar frase'} filled disabled={!normalized || !targets.length} onPress={save} />
                {existing && <RadioButton label="Eliminar frase" danger onPress={() => {
                    configure({ dictionary: settings.dictionary.filter(rule => rule.phrase !== existing) });
                    reset();
                }} />}
                {editing && <RadioButton label="Cancelar edición" onPress={reset} />}
            </View>
            <RadioInput label="Buscar frase guardada" value={search} onChangeText={setSearch} />
            <View style={radioLayout.wrap}>
                {settings.dictionary.filter(rule => rule.phrase.includes(query)).map(rule => (
                    <RadioButton key={rule.phrase} label={`${rule.phrase} · ${rule.targets.map(target => options[target]).join(', ')}`} selected={normalized === rule.phrase}
                        onPress={() => { setPhrase(rule.phrase); setEditing(rule.phrase); setTargets(rule.targets); }} />
                ))}
            </View>
        </RadioCard>
    );
}

function splitList(value: string): string[] {
    return value.split(',').map(item => item.trim()).filter(Boolean);
}

const invalidBpmRange = 'Escribe un rango de BPM válido de 40 a 240, o deja vacíos ambos campos.';

function parseBpmRange(from: string, to: string): readonly [number, number] | null | false {
    if (!from.trim() && !to.trim()) return null;
    const min = Number(from);
    const max = Number(to);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 40 || max > 240 || min > max) return false;
    return [min, max];
}

function BpmFields({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (text: string) => void; setTo: (text: string) => void }) {
    return (
        <View style={styles.fields}>
            <View style={radioLayout.flex}>
                <RadioInput label="BPM mínimo" value={from} onChangeText={setFrom} keyboardType="number-pad" maxLength={3} />
            </View>
            <View style={radioLayout.flex}>
                <RadioInput label="BPM máximo" value={to} onChangeText={setTo} keyboardType="number-pad" maxLength={3} />
            </View>
        </View>
    );
}

function CustomContextEditor({ context, onSave, onCancel, onDelete }: {
    context: CustomRadioContext; onSave: (context: CustomRadioContext) => void;
    onCancel: () => void; onDelete?: () => void;
}) {
    const [draft, setDraft] = useState(context);
    const [from, setFrom] = useState(context.bpmRange?.[0]?.toString() ?? '');
    const [to, setTo] = useState(context.bpmRange?.[1]?.toString() ?? '');
    const [keys, setKeys] = useState(context.preferredKeys.join(', '));
    const [genres, setGenres] = useState(context.preferredGenres.join(', '));
    const [tags, setTags] = useState(context.preferredTags.join(', '));
    const [error, setError] = useState('');
    const patch = (changes: Partial<CustomRadioContext>) => setDraft(current => ({ ...current, ...changes }));
    const save = () => {
        if (!draft.label.trim()) return;
        const bpmRange = parseBpmRange(from, to);
        if (bpmRange === false) {
            setError(invalidBpmRange);
            return;
        }
        const preferredKeys = splitList(keys.toUpperCase());
        if (preferredKeys.some(key => !/^(?:[1-9]|1[0-2])[AB]$/.test(key))) {
            setError('Usa tonalidades Camelot como 8A, 9A o 8B.');
            return;
        }
        onSave({
            ...draft, preferredKeys, preferredGenres: splitList(genres), preferredTags: splitList(tags),
            bpmRange: bpmRange ?? undefined,
        });
    };
    return (
        <View style={radioLayout.column}>
            <RadioInput label="Nombre del contexto" value={draft.label} onChangeText={label => patch({ label })}
                placeholder="Ej. Entrenamiento" maxLength={64} />
            <EnergyEditor profile={draft} onChange={patch} />
            <BpmFields {...{ from, to, setFrom, setTo }} />
            <RadioInput label="Tonalidades Camelot" placeholder="8A, 9A, 8B" value={keys} onChangeText={setKeys} />
            <RadioInput label="Géneros separados por coma" value={genres} onChangeText={setGenres} />
            <RadioInput label="Etiquetas separadas por coma" value={tags} onChangeText={setTags} />
            <RadioCaption>Moods preferidos</RadioCaption>
            <View style={radioLayout.wrap}>
                {Object.entries(moodLabels).map(([name, label]) => {
                    const mood = name as CustomRadioContext['preferredMoods'][number];
                    const selected = draft.preferredMoods.includes(mood);
                    return <RadioButton key={name} label={label} selected={selected} onPress={() => patch({
                        preferredMoods: selected ? draft.preferredMoods.filter(item => item !== mood) : [...draft.preferredMoods, mood],
                    })} />;
                })}
            </View>
            <RadioCaption>Presencia vocal</RadioCaption>
            <RadioOptions options={voiceChoices} value={draft.voice} onChange={voice => patch({ voice })} />
            <RadioStepper label="Descubrimiento" value={Math.round(draft.discovery * 100)} onChange={discovery => patch({ discovery: discovery / 100 })} />
            <RadioStepper label="Variedad" value={Math.round(draft.variety * 100)} onChange={variety => patch({ variety: variety / 100 })} />
            {Boolean(error) && <RadioCaption>{error}</RadioCaption>}
            <View style={radioLayout.wrap}>
                <RadioButton label="Guardar contexto" filled disabled={!draft.label.trim()} onPress={save} />
                <RadioButton label="Cancelar edición" onPress={onCancel} />
                {onDelete && <RadioButton label="Eliminar contexto" danger onPress={onDelete} />}
            </View>
        </View>
    );
}

function WeightControls<T extends string>({ values, labels, onChange }: {
    values: Record<T, number>; labels: Record<T, string>; onChange: (values: Record<T, number>) => void;
}) {
    return (Object.keys(labels) as T[]).map(key => (
        <RadioStepper key={key} label={labels[key]} value={Math.round(values[key] * 100)}
            onChange={value => onChange({ ...values, [key]: value / 100 })} />
    ));
}

function RankingPreferences({ settings, configure }: { settings: RadioSettings; configure: Configure }) {
    return (
        <>
            <RadioCard>
                <RadioHeading>Pesos de recomendación</RadioHeading>
                <WeightControls labels={scoreLabels} values={settings.weights} onChange={weights => configure({ weights })} />
                <RadioHeading>Distancia musical</RadioHeading>
                <WeightControls labels={distanceLabels} values={settings.distanceWeights}
                    onChange={distanceWeights => configure({ distanceWeights })} />
            </RadioCard>
            <RadioCard>
                <RadioHeading>Variedad e historial</RadioHeading>
                <WeightControls labels={diversityLabels} values={settings.diversity} onChange={diversity => configure({ diversity })} />
                <RadioStepper label="Exploración" value={Math.round(settings.exploration * 100)}
                    onChange={value => configure({ exploration: value / 100 })} />
                <RadioStepper label="Ventana reciente" value={settings.recentWindow} max={100} step={1} suffix=""
                    onChange={recentWindow => configure({ recentWindow })} />
                <RadioCaption>Canciones recientes que la Radio procura no repetir.</RadioCaption>
                <RadioStepper label="Vida media del historial" value={settings.historyHalfLifeDays} min={1} max={365} step={1} suffix=" d"
                    onChange={historyHalfLifeDays => configure({ historyHalfLifeDays })} />
                <RadioCaption>Días para que el peso de una escucha previa se reduzca a la mitad.</RadioCaption>
            </RadioCard>
            <RadioCard>
                <RadioHeading>Restricciones secundarias</RadioHeading>
                <RadioStepper label="Margen de BPM" value={settings.bpmMargin} min={4} max={80} step={1} suffix=""
                    onChange={bpmMargin => configure({ bpmMargin })} />
                {(Object.keys(restrictionLabels) as (keyof typeof restrictionLabels)[]).map(key => (
                    <RadioSwitch key={key} label={restrictionLabels[key]} checked={settings.secondaryRestrictions[key]}
                        onChange={checked => configure({ secondaryRestrictions: { ...settings.secondaryRestrictions, [key]: checked } })} />
                ))}
            </RadioCard>
        </>
    );
}

const styles = StyleSheet.create({
    fields: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
});
