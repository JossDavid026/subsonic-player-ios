import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { InlineNotice } from '../../components/InlineNotice';
import { sourceEnd, type MashupEdits } from './arrangement';
import { carriesVocals, detectVocalEvents } from './linguistics';
import { MAX_PITCH_SEMITONES, MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE, measureWindow, musicalPitch, observedBpm, tempoMatch } from './music';
import {
    MashupButton, MashupSection, mashupStyles, mashupTime, stemLabels, useMashupTheme,
} from './MashupControls';
import type { MashupArrangement, MashupClip, MashupIssue, MashupSection as MusicalSection, MashupStem, MashupTrack, MashupVocalEvent, VocalStrategy } from './types';

const allStems: readonly MashupStem[] = ['instrumental', 'vocals', 'drums', 'bass', 'other', 'mix'];
const sectionNames: Record<MusicalSection['kind'], string> = {
    intro: 'Intro', outro: 'Salida', phrase: 'Frase', rise: 'Subida', breakdown: 'Break', chorus: 'Posible coro', drop: 'Posible drop',
};
const sectionsPerPage = 8;
const vocalLabels: Record<VocalStrategy, string> = {
    exclude: 'Excluir cruces', alternate: 'Alternar voces', overlap: 'Permitir cruces',
};
const vocalChoices = Object.keys(vocalLabels) as VocalStrategy[];
const issueLabels: Record<MashupIssue['code'], string> = {
    selection: 'El arreglo necesita una base y capas de al menos dos canciones.',
    'duplicate-track': 'Hay canciones repetidas.',
    'unused-track': 'Hay una canción seleccionada sin clips en este arreglo.',
    'stale-source': 'Cambió un archivo de origen.',
    'missing-stem': 'Hay una fuente sin los stems separados.',
    'invalid-timing': 'Revisa los tiempos, la velocidad y el tono de los clips.',
    'invalid-gain': 'Revisa la ganancia y la automatización de los clips.',
    'layer-capacity': 'Demasiadas capas simultáneas para el motor.',
    'tempo-unknown': 'Falta una medida fiable de tempo.',
    'tempo-conflict': 'Hay un cambio considerable de tempo.',
    'harmony-unknown': 'Falta una medida fiable de tonalidad.',
    'harmony-conflict': 'Puede haber un conflicto armónico.',
    'vocal-conflict': 'Se superponen fragmentos con actividad vocal.',
    'word-cut': 'Un límite parece caer dentro de una palabra.',
    density: 'La mezcla tiene un pasaje con muchas capas simultáneas.',
    'energy-change': 'Hay un cambio de energía entre fragmentos.',
    transition: 'Conviene revisar una transición.',
    headroom: 'Conviene reducir la ganancia de las capas superpuestas.',
    'alternatives-exhausted': 'Ya se probaron las alternativas disponibles.',
};

export const mashupIssueLabel = (issue: MashupIssue) =>
    issue.code === 'word-cut' && issue.word ? `Un corte podría interrumpir «${issue.word}».` : issueLabels[issue.code];

const eventNames: Record<MashupVocalEvent['kind'], string> = {
    'count-in': 'Conteo', hook: 'Posible gancho', 'phrase-start': 'Inicio de frase', 'phrase-end': 'Final de frase',
};
const vocalClock = (seconds: number) => seconds.toFixed(2).replace('.', ',') + ' s';
const estimate = (value: number) => Math.round(value * 100) + ' %';
const eventKey = (event: MashupVocalEvent) => `${event.kind}/${event.startSeconds}/${event.text}`;

function trackStems(track: MashupTrack): readonly MashupStem[] {
    return track.hasStems ? allStems : ['mix'] as const;
}

function sectionLabel(section: MusicalSection) {
    const name = sectionNames[section.kind];
    if (section.quality === 'unknown') return `${name} (sin confirmar)`;
    if (section.quality === 'estimated' && section.kind !== 'chorus' && section.kind !== 'drop') return `${name} (estimada)`;
    return name;
}

function newClip(track: MashupTrack, stem: MashupStem, id: string): MashupClip {
    const durationSeconds = Math.min(8, track.durationSeconds);
    const fadeSeconds = Math.min(0.025, durationSeconds * 0.15);
    return {
        id, trackId: track.song.id, fingerprint: track.fingerprint, stem,
        sourceStartSeconds: 0, timelineStartSeconds: 0,
        durationSeconds, playbackRate: 1,
        pitchSemitones: 0, gainDb: -6, fadeInSeconds: fadeSeconds, fadeOutSeconds: fadeSeconds,
        sourceBpm: track.analysis.bpm ?? undefined, sync: 'free',
    };
}

export function MashupTimeline({ arrangement, tracks, activeId, onSelect }: {
    arrangement: MashupArrangement;
    tracks: readonly MashupTrack[];
    activeId?: string;
    onSelect?: (id: string) => void;
}) {
    const { colors, chrome } = useMashupTheme();
    const byId = new Map(tracks.map(track => [track.song.id, track]));
    const duration = Math.max(1, arrangement.durationSeconds);
    return (
        <View style={styles.timeline}>
            <View style={styles.ruler}>
                {[0, 0.25, 0.5, 0.75, 1].map(ratio => (
                    <Text key={ratio} style={[styles.rulerTime, { color: colors.textSecondary }]}>
                        {mashupTime(ratio * arrangement.durationSeconds)}
                    </Text>
                ))}
            </View>
            {arrangement.clips.map(clip => {
                const track = byId.get(clip.trackId);
                const label = `${track?.song.title ?? 'Canción'} · ${stemLabels[clip.stem]}`;
                const start = mashupTime(clip.timelineStartSeconds);
                const end = mashupTime(clip.timelineStartSeconds + clip.durationSeconds);
                const selected = activeId === clip.id;
                const segment = track?.analysis.sections.find(section =>
                    section.startSeconds <= clip.sourceStartSeconds && clip.sourceStartSeconds < section.endSeconds);
                const carriesVoice = carriesVocals(clip.stem);
                const markers = carriesVoice && track ? detectVocalEvents(track, arrangement.quality)
                    .filter(event => event.startSeconds >= clip.sourceStartSeconds && event.startSeconds <= sourceEnd(clip)).slice(0, 72) : [];
                const vocalActivity = carriesVoice && track
                    ? measureWindow(track, clip.sourceStartSeconds, sourceEnd(clip)).vocalActivity : null;
                const voiceLabel = vocalActivity !== null
                    ? `Actividad vocal estimada ${Math.round(vocalActivity * 100)} de 100`
                    : carriesVoice ? 'Actividad vocal desconocida' : null;
                const details = [
                    segment && sectionLabel(segment),
                    clip.sync === 'aligned' ? 'Alineada' : clip.sync === 'estimated' ? 'Sincronía estimada' : null,
                    clip.fadeInSeconds > 0 || clip.fadeOutSeconds > 0 ? 'Con fundido' : null,
                    voiceLabel,
                ].filter(Boolean);
                const content = (
                    <>
                        <Text style={{ color: colors.text }}>{label}</Text>
                        <View
                            accessible={false}
                            style={[styles.trackBar, { backgroundColor: chrome.mutedSurface }]}
                        >
                            <View style={[
                                styles.clipBar, {
                                    backgroundColor: clip.stem === 'vocals' || selected ? colors.primary : colors.textSecondary,
                                    left: `${Math.min(100, clip.timelineStartSeconds / duration * 100)}%`,
                                    width: `${Math.min(100, clip.durationSeconds / duration * 100)}%`,
                                },
                            ]} />
                            {markers.map(marker => (
                                <View key={eventKey(marker)} style={[styles.vocalMarker, {
                                    backgroundColor: marker.kind === 'count-in' ? colors.text : chrome.onPrimary,
                                    width: marker.kind === 'count-in' ? 3 : 2,
                                    top: marker.kind === 'phrase-end' ? 4 : 0,
                                    bottom: marker.kind === 'phrase-start' ? 4 : 0,
                                    left: `${Math.min(99, (clip.timelineStartSeconds +
                                        (marker.startSeconds - clip.sourceStartSeconds) / clip.playbackRate) / duration * 100)}%`,
                                }]} />
                            ))}
                        </View>
                        <Text style={{ color: colors.textSecondary }}>
                            {[start + '–' + end, ...details].join(' · ')}
                        </Text>
                    </>
                );
                return onSelect ? (
                    <Pressable key={clip.id} accessibilityRole="button" accessibilityState={{ selected }}
                        accessibilityLabel={[`Editar ${label}, de ${start} a ${end}`, voiceLabel].filter(Boolean).join('. ')}
                        onPress={() => onSelect(clip.id)}
                        style={({ pressed }) => [styles.timelineRow, {
                            backgroundColor: selected ? chrome.primarySoft : pressed ? chrome.pressedSurface : chrome.mutedSurface,
                        }]}>
                        {content}
                    </Pressable>
                ) : <View key={clip.id} style={styles.timelineRow}>{content}</View>;
            })}
        </View>
    );
}

export function MashupEditor({ arrangement, tracks, issues, onEdit, onDone, previewLabel, onPreview }: {
    arrangement: MashupArrangement;
    tracks: readonly MashupTrack[];
    issues: readonly MashupIssue[];
    onEdit: (edits: MashupEdits) => void;
    onDone: () => void;
    previewLabel: string;
    onPreview?: () => void;
}) {
    const { colors } = useMashupTheme();
    const [selected, setSelected] = useState(arrangement.clips[0]?.id);
    const [adding, setAdding] = useState(false);
    const [sequence, setSequence] = useState(1);
    const clip = arrangement.clips.find(item => item.id === selected);
    const track = tracks.find(item => item.song.id === clip?.trackId);
    const errors = [...new Set(issues.filter(issue => issue.severity === 'error').map(mashupIssueLabel))];

    const updateClip = (next: MashupClip) =>
        onEdit({ clips: arrangement.clips.map(item => item.id === next.id ? next : item) });

    const addClip = (source: MashupTrack) => {
        let suffix = sequence;
        while (arrangement.clips.some(item => item.id === `manual-${suffix}`)) suffix++;
        const stem = source.hasStems ? source.song.id === arrangement.baseId ? 'instrumental' : 'vocals' : 'mix';
        const next = newClip(source, stem, `manual-${suffix}`);
        setSequence(suffix + 1);
        setSelected(next.id);
        setAdding(false);
        onEdit({ clips: [...arrangement.clips, next] });
    };

    return (
        <ScrollView contentContainerStyle={mashupStyles.content}>
            <MashupSection title="Línea temporal">
                <Text style={{ color: colors.textSecondary }}>
                    {mashupTime(arrangement.durationSeconds)}{arrangement.targetBpm ? ` · ${Math.round(arrangement.targetBpm)} BPM` : ''}
                </Text>
                {arrangement.clips.length > 0 &&
                    <MashupTimeline arrangement={arrangement} tracks={tracks} activeId={selected} onSelect={setSelected} />}
                <MashupButton label={adding ? 'Cerrar selector' : 'Agregar capa'} icon={adding ? 'close' : 'add'}
                    onPress={() => setAdding(value => !value)} />
                {adding && tracks.map(source => (
                    <MashupButton key={source.song.id} label={source.song.title} onPress={() => addClip(source)} />
                ))}
            </MashupSection>
            <MashupSection title="Tempo y voces">
                <NumberField title="Tempo de referencia (BPM)" value={arrangement.targetBpm} min={1}
                    onValue={targetBpm => onEdit({ targetBpm })} />
                <View style={mashupStyles.buttons}>
                    {vocalChoices.map(vocalStrategy => (
                        <MashupButton key={vocalStrategy} label={vocalLabels[vocalStrategy]}
                            selected={(arrangement.vocalStrategy ?? 'alternate') === vocalStrategy}
                            onPress={() => onEdit({ vocalStrategy })} />
                    ))}
                </View>
                <Text style={{ color: colors.textSecondary }}>
                    Aplica el tempo en cada capa. La estrategia vocal guía los reintentos.
                </Text>
            </MashupSection>
            {clip && track && <ClipEditor key={clip.id} clip={clip} track={track} tracks={tracks}
                arrangement={arrangement} issues={issues} onChange={updateClip}
                onRemove={() => {
                    const remaining = arrangement.clips.filter(item => item.id !== clip.id);
                    setSelected(remaining[0]?.id);
                    onEdit({ clips: remaining });
                }} />}
            {errors.map(error => <InlineNotice key={error} tone="error">{error}</InlineNotice>)}
            {onPreview && <MashupButton label={previewLabel} icon="headset-outline" onPress={onPreview} />}
            <MashupButton label="Volver al resultado" icon="checkmark-outline" variant="primary" onPress={onDone} />
        </ScrollView>
    );
}

function ClipEditor({ clip, track, tracks, arrangement, issues, onChange, onRemove }: {
    clip: MashupClip;
    track: MashupTrack;
    tracks: readonly MashupTrack[];
    arrangement: MashupArrangement;
    issues: readonly MashupIssue[];
    onChange: (clip: MashupClip) => void;
    onRemove: () => void;
}) {
    const { colors } = useMashupTheme();
    const { targetBpm, baseId } = arrangement;
    const [showSongs, setShowSongs] = useState(false);
    const [sectionPage, setSectionPage] = useState<number | null>(null);
    const update = (changes: Partial<MashupClip>) => {
        const next = { ...clip, ...changes };
        const available = Math.max(0, (track.durationSeconds - next.sourceStartSeconds) / next.playbackRate);
        next.durationSeconds = Math.min(next.durationSeconds, available);
        next.fadeInSeconds = Math.min(next.fadeInSeconds, next.durationSeconds);
        next.fadeOutSeconds = Math.min(next.fadeOutSeconds, next.durationSeconds - next.fadeInSeconds);
        next.automation = next.automation?.filter(point => point.timeSeconds <= next.durationSeconds);
        onChange(next);
    };

    const setSource = (source: MashupTrack) => {
        const stem = trackStems(source).includes(clip.stem) ? clip.stem : 'mix';
        const next = newClip(source, stem, clip.id);
        onChange({ ...next, timelineStartSeconds: clip.timelineStartSeconds, gainDb: clip.gainDb });
        setShowSongs(false);
        setSectionPage(null);
    };

    const setTiming = (changes: Partial<MashupClip>) => update({ ...changes, sync: 'free' });
    const maxSource = Math.max(0, track.durationSeconds - 0.1 * clip.playbackRate);
    const maxDuration = Math.max(0.1, (track.durationSeconds - clip.sourceStartSeconds) / clip.playbackRate);
    const localBpm = observedBpm(track, clip.sourceStartSeconds, sourceEnd(clip));
    const rate = tempoMatch(targetBpm, localBpm)?.rate;
    const suggestedRate = rate !== undefined && rate >= MIN_PLAYBACK_RATE && rate <= MAX_PLAYBACK_RATE ? rate : undefined;
    const baseTrack = track.song.id !== baseId ? tracks.find(source => source.song.id === baseId) : undefined;
    const baseClip = arrangement.clips.find(layer => layer.trackId === baseId);
    const pitch = baseTrack ? musicalPitch(baseTrack, track, baseClip?.pitchSemitones) : undefined;
    const { sections } = track.analysis;
    const numberOfPages = Math.ceil(sections.length / sectionsPerPage);
    const page = sectionPage ?? 0;
    const startIndex = page * sectionsPerPage;
    const visibleSections = sectionPage === null ? [] : sections.slice(startIndex, startIndex + sectionsPerPage);
    const toggleSections = () => {
        if (sectionPage !== null) {
            setSectionPage(null);
            return;
        }
        const current = sections.findIndex(section => section.startSeconds <= clip.sourceStartSeconds
            && section.endSeconds > clip.sourceStartSeconds);
        setSectionPage(Math.floor(Math.max(0, current) / sectionsPerPage));
    };
    const detected = [
        track.analysis.bpm ? `${Math.round(track.analysis.bpm)} BPM` : 'Tempo desconocido',
        track.analysis.key ?? 'Tonalidad desconocida',
    ].join(' · ');
    const cutWarnings = issues.filter(issue => issue.clipId === clip.id && issue.code === 'word-cut');
    const setBoundary = (side: 'start' | 'end', point: number) => {
        if (side === 'start') setTiming({ sourceStartSeconds: point });
        else setTiming({ durationSeconds: (point - clip.sourceStartSeconds) / clip.playbackRate });
    };

    return (
        <MashupSection title="Editar capa">
            <Text style={{ color: colors.text }}>{track.song.title} · {detected}</Text>
            <MashupButton label={showSongs ? 'Cerrar canciones de origen' : 'Cambiar canción de origen'}
                icon="musical-note-outline" onPress={() => setShowSongs(value => !value)} />
            {showSongs && tracks.map(source => (
                <MashupButton key={source.song.id} label={source.song.title} selected={source.song.id === track.song.id}
                    onPress={() => setSource(source)} />
            ))}
            <Text style={{ color: colors.text }}>Stem</Text>
            <View style={mashupStyles.buttons}>
                {trackStems(track).map(stem => (
                    <MashupButton key={stem} label={stemLabels[stem]} selected={clip.stem === stem} onPress={() => update({ stem })} />
                ))}
            </View>
            {sections.length === 0
                ? <Text style={{ color: colors.textSecondary }}>Secciones desconocidas. Puedes elegir el fragmento por tiempo.</Text>
                : (
                    <MashupButton label={sectionPage === null ? 'Elegir sección sugerida' : 'Ocultar secciones'} onPress={toggleSections} />
                )}
            {sectionPage !== null && (
                <>
                    <View style={mashupStyles.buttons}>
                        {visibleSections.map(section => (
                            <MashupButton key={`${section.kind}-${section.startSeconds}-${section.endSeconds}`}
                                label={`${sectionLabel(section)} · ${mashupTime(section.startSeconds)}–${mashupTime(section.endSeconds)}`}
                                onPress={() => setTiming({
                                    sourceStartSeconds: section.startSeconds,
                                    durationSeconds: (section.endSeconds - section.startSeconds) / clip.playbackRate,
                                })} />
                        ))}
                    </View>
                    {numberOfPages > 1 && (
                        <View style={mashupStyles.buttons}>
                            <MashupButton label="Anteriores" icon="chevron-back" disabled={page === 0} onPress={() => setSectionPage(page - 1)} />
                            <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>
                                Página {page + 1} de {numberOfPages}
                            </Text>
                            <MashupButton label="Siguientes" icon="chevron-forward" disabled={page + 1 === numberOfPages} onPress={() => setSectionPage(page + 1)} />
                        </View>
                    )}
                </>
            )}
            {track.linguistics && carriesVocals(clip.stem) && <VocalSuggestions
                key={track.song.id} track={track} clip={clip} quality={arrangement.quality} onBoundary={setBoundary} />}
            {cutWarnings.map(warning => {
                const side = warning.boundary;
                const point = warning.suggestedSourceSeconds;
                const canApply = side && point !== undefined && (side === 'start' ? point <= maxSource
                    : point <= track.durationSeconds && point >= clip.sourceStartSeconds + 0.1 * clip.playbackRate);
                return (
                    <View key={side} style={styles.fields}>
                        <Text style={{ color: colors.textSecondary }}>{mashupIssueLabel(warning)}</Text>
                        {canApply && <MashupButton label={`Corte en el pulso · ${vocalClock(point)}`}
                            onPress={() => setBoundary(side, point)} />}
                    </View>
                );
            })}
            <View style={styles.fields}>
                <NumberField title="Inicio en canción (s)" value={clip.sourceStartSeconds} min={0} max={maxSource}
                    onValue={sourceStartSeconds => setTiming({ sourceStartSeconds })} />
                <NumberField title="Entrada en mezcla (s)" value={clip.timelineStartSeconds} min={0}
                    onValue={timelineStartSeconds => setTiming({ timelineStartSeconds })} />
                <NumberField title="Duración de capa (s)" value={clip.durationSeconds} min={0.1} max={maxDuration}
                    onValue={durationSeconds => setTiming({ durationSeconds })} />
                <NumberField title="Velocidad (×)" value={clip.playbackRate} min={MIN_PLAYBACK_RATE} max={MAX_PLAYBACK_RATE}
                    onValue={playbackRate => setTiming({ playbackRate })} />
                <NumberField title="Tono (semitonos)" value={clip.pitchSemitones} min={-MAX_PITCH_SEMITONES} max={MAX_PITCH_SEMITONES} integer
                    onValue={pitchSemitones => update({ pitchSemitones })} />
                <NumberField title="Ganancia (dB)" value={clip.gainDb} min={-48} max={6}
                    onValue={gainDb => update({ gainDb })} />
                <NumberField title="Fundido inicial (s)" value={clip.fadeInSeconds} min={0} max={Math.max(0, clip.durationSeconds - clip.fadeOutSeconds)}
                    onValue={fadeInSeconds => update({ fadeInSeconds })} />
                <NumberField title="Fundido final (s)" value={clip.fadeOutSeconds} min={0} max={Math.max(0, clip.durationSeconds - clip.fadeInSeconds)}
                    onValue={fadeOutSeconds => update({ fadeOutSeconds })} />
            </View>
            <View style={mashupStyles.buttons}>
                {suggestedRate !== undefined && <MashupButton label={`Ajustar tempo a ${Math.round(targetBpm ?? 0)} BPM`}
                    onPress={() => setTiming({ playbackRate: suggestedRate })} />}
                {pitch && pitch.affinity !== null && pitch.semitones !== clip.pitchSemitones && (
                    <MashupButton label={`Usar tono sugerido (${pitch.semitones > 0 ? '+' : ''}${pitch.semitones} st)`}
                        onPress={() => update({ pitchSemitones: pitch.semitones })} />
                )}
                <MashupButton label={clip.automation?.length ? 'Quitar automatización' : 'Atenuar los últimos segundos'}
                    onPress={() => update({ automation: clip.automation?.length ? undefined : [
                        { timeSeconds: Math.max(0, clip.durationSeconds - 3), gainDb: 0 },
                        { timeSeconds: clip.durationSeconds, gainDb: -9 },
                    ] })} />
                <MashupButton label="Quitar capa" variant="danger" icon="trash-outline" onPress={onRemove} />
            </View>
        </MashupSection>
    );
}

function VocalSuggestions({ track, clip, quality, onBoundary }: {
    track: MashupTrack;
    clip: MashupClip;
    quality: MashupArrangement['quality'];
    onBoundary: (side: 'start' | 'end', point: number) => void;
}) {
    const { colors } = useMashupTheme();
    const [page, setPage] = useState<number | null>(null);
    const [selection, setSelection] = useState<string>();
    const evidence = track.linguistics;
    if (!evidence?.observations.length) return null;
    const markers = detectVocalEvents(track, quality);
    const current = Math.max(0, Math.min(page ?? 0, Math.ceil(markers.length / 6) - 1));
    const selected = markers.find(marker => eventKey(marker) === selection);
    const position = selected?.startSeconds ?? clip.sourceStartSeconds;
    const words = evidence.observations.filter(item => item.kind !== 'segment' &&
        item.startSeconds >= position - 2 && item.startSeconds <= (selected?.endSeconds ?? position) + 4).slice(0, 20);
    const observations = words.length ? words : evidence.observations.filter(item =>
        item.startSeconds <= position + 6 && (item.endSeconds ?? item.startSeconds) >= position - 2).slice(0, 8);
    const selectPage = (next: number) => { setPage(next); setSelection(undefined); };
    const maximumStart = track.durationSeconds - 0.1 * clip.playbackRate;
    const minimumEnd = clip.sourceStartSeconds + 0.1 * clip.playbackRate;

    return (
        <>
            <MashupButton label={page === null ? 'Ver puntos y palabras' : 'Ocultar puntos de voz'}
                icon="chatbubble-ellipses-outline" onPress={() => {
                    if (page !== null) { setPage(null); setSelection(undefined); return; }
                    const index = markers.findIndex(marker => marker.startSeconds >= clip.sourceStartSeconds - 2);
                    selectPage(Math.floor(Math.max(0, index) / 6));
                }} />
            {page !== null && (
                <>
                    <Text style={{ color: colors.textSecondary }}>{evidence.source === 'lrc' ? 'LRC con tiempos por línea'
                        : `Whisper · tiempos estimados${evidence.language ? ` · ${evidence.language}` : ''}`}</Text>
                    {!!markers.length && <View style={mashupStyles.buttons}>
                        {markers.slice(current * 6, current * 6 + 6).map(marker => (
                            <MashupButton key={eventKey(marker)} label={`${eventNames[marker.kind]} · ${vocalClock(marker.startSeconds)}`}
                                selected={eventKey(marker) === selection} onPress={() => setSelection(eventKey(marker))} />
                        ))}
                    </View>}
                    {markers.length > 6 && <View style={mashupStyles.buttons}>
                        <MashupButton label="Puntos anteriores" disabled={current === 0} onPress={() => selectPage(current - 1)} />
                        <MashupButton label="Puntos siguientes" disabled={(current + 1) * 6 >= markers.length} onPress={() => selectPage(current + 1)} />
                    </View>}
                    {selected && (
                        <>
                            <Text style={{ color: colors.text }}>{selected.text}</Text>
                            <Text style={{ color: colors.textSecondary }}>
                                Texto {estimate(selected.textConfidence)} · Tiempo {estimate(selected.timeConfidence)} · Evento {estimate(selected.confidence)}
                            </Text>
                            <View style={mashupStyles.buttons}>
                                {selected.kind === 'phrase-end' ? (
                                    <MashupButton label="Usar como salida" disabled={selected.startSeconds < minimumEnd}
                                        onPress={() => onBoundary('end', selected.startSeconds)} />
                                ) : (
                                    <MashupButton label="Usar como entrada" disabled={selected.startSeconds > maximumStart}
                                        onPress={() => onBoundary('start', selected.startSeconds)} />
                                )}
                                {selected.anchorSeconds !== undefined && Math.abs(selected.anchorSeconds - selected.startSeconds) > 0.05 && (
                                    <MashupButton label={`Entrada en compás · ${vocalClock(selected.anchorSeconds)}`}
                                        disabled={selected.anchorSeconds > maximumStart}
                                        onPress={() => onBoundary('start', selected.anchorSeconds!)} />
                                )}
                                <MashupButton label="Ignorar punto" onPress={() => setSelection(undefined)} />
                            </View>
                        </>
                    )}
                    {observations.map((item, index) => (
                        <Text key={`${item.startSeconds}/${index}`} style={{ color: colors.textSecondary }}>
                            {vocalClock(item.startSeconds)}{item.endSeconds !== undefined ? `–${vocalClock(item.endSeconds)}` : ''} · {item.text}
                            {' · Texto '}{estimate(item.textConfidence)}{' · Tiempo '}{estimate(item.timeConfidence)}
                        </Text>
                    ))}
                    {!observations.length && <Text style={{ color: colors.textSecondary }}>Sin observaciones cerca de este corte.</Text>}
                </>
            )}
        </>
    );
}

function NumberField({ title, min, max = Infinity, integer = false, value, onValue }: {
    title: string;
    value: number | null;
    min: number;
    max?: number;
    integer?: boolean;
    onValue: (value: number) => void;
}) {
    const { colors, chrome } = useMashupTheme();
    const [text, setText] = useState<string | null>(null);
    const parsed = text?.trim() ? Number(text.replace(',', '.')) : NaN;
    const isValid = (number: number) => Number.isFinite(number) && number >= min && number <= max && (!integer || Number.isInteger(number));
    const invalid = text !== null && !isValid(parsed);
    return (
        <View style={styles.field}>
            <Text style={{ color: colors.text }}>{title}</Text>
            <TextInput accessibilityLabel={title} value={text ?? (value === null ? '' : String(Number(value.toFixed(3))))}
                placeholder={value === null ? 'Desconocido' : undefined} placeholderTextColor={colors.textSecondary}
                keyboardType={min < 0 ? 'numeric' : integer ? 'number-pad' : 'decimal-pad'}
                style={[mashupStyles.input, { color: colors.text, borderColor: invalid ? chrome.danger : chrome.border }]}
                onChangeText={setText}
                onEndEditing={({ nativeEvent }) => {
                    const input = nativeEvent.text.trim();
                    const number = input ? Number(input.replace(',', '.')) : NaN;
                    if (text !== null && isValid(number)) onValue(number);
                    setText(null);
                }} selectTextOnFocus />
            {invalid && <Text style={{ color: chrome.danger }}>
                {Number.isFinite(max) ? `${Number(min.toFixed(3))} a ${Number(max.toFixed(3))}` : `Desde ${min}`}
            </Text>}
        </View>
    );
}

const styles = StyleSheet.create({
    timeline: { gap: 4 },
    ruler: { flexDirection: 'row', justifyContent: 'space-between', gap: 4 },
    rulerTime: { fontSize: 12, fontVariant: ['tabular-nums'] },
    timelineRow: { minHeight: 55, padding: 8, borderRadius: 8, gap: 4 },
    trackBar: { height: 8, borderRadius: 4, overflow: 'hidden' },
    clipBar: { top: 0, bottom: 0, position: 'absolute', borderRadius: 4, minWidth: 2 },
    vocalMarker: { position: 'absolute' },
    fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    field: { minWidth: 140, flexBasis: '43%', flexGrow: 1, gap: 4 },
});
