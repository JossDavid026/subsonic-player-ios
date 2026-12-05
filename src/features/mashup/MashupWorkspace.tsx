import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import TrackPlayer, { usePlayWhenReady } from 'react-native-track-player';
import * as DocumentPicker from 'expo-document-picker';
import { InlineNotice, type NoticeTone } from '../../components/InlineNotice';
import { usePlayerStore } from '../../store/playerStore';
import type { Song } from '../../types';
import { FastPreparationSwitch } from '../automix/PreparationControls';
import { clipEnd, evaluateMashup, type MashupEdits } from './arrangement';
import {
    MashupButton, MashupHeading, MashupIconButton, MashupSection, mashupStyles, mashupTime, modeLabels, useMashupTheme,
} from './MashupControls';
import { MashupEditor, MashupTimeline, mashupIssueLabel } from './MashupEditor';
import { MashupLanguageControls, MashupTrackLanguage } from './MashupLanguageControls';
import { bridge } from './native';
import { defaultLanguageStatus } from './languageSources';
import { MashupSourcePicker, MashupSurprisePicker, type SurpriseOptions } from './MashupSourcePicker';
import { arrangementSignature } from './planner';
import { setFastStemPreparation, type Progress, type StemPreparationState } from './preparation';
import { MashupAlternativesExhaustedError, MashupSession, shownMashupProposals, type MashupDraft, type SavedMashup } from './session';
import { updateWorkspaceSelection } from './workspaceSelection';
import type { MashupMode } from './types';

type Screen = 'setup' | 'songs' | 'surprise' | 'result' | 'editor' | 'saved';
type Playlist = Awaited<ReturnType<MashupSession['playlists']>>[number];
type PreviewState = Awaited<ReturnType<MashupSession['previewState']>>;
type Work = { active: () => boolean; stage: Progress; commit: (description: string) => void };
type Operation = { cancelled: boolean; cancellable: boolean };
const screenTitles: Record<Screen, string> = {
    setup: 'Mashup', songs: 'Elegir canciones', surprise: 'Sorpréndeme',
    result: 'Resultado', editor: 'Editar capas', saved: 'Mashups guardados',
};
const modes = Object.keys(modeLabels) as MashupMode[];
const modeDescriptions: Record<MashupMode, string> = {
    manual: 'Ajusta stems, entradas y ganancias de cada capa.',
    automatic: 'Deja que Disaylix organice las canciones que elegiste.',
    professional: 'Explora y compara varias propuestas para tus canciones.',
};

export interface MashupWorkspaceHandle { back(): void }

export const MashupWorkspace = forwardRef<MashupWorkspaceHandle, {
    song: Song;
    positionSeconds: number;
    onBack: () => void;
    onClose: () => void;
}>(function MashupWorkspace({ song, positionSeconds, onBack, onClose }, ref) {
    const { colors, chrome } = useMashupTheme();
    const [session] = useState(() => new MashupSession());
    const [screen, setScreen] = useState<Screen>('setup');
    const [selection, setSelection] = useState({ songs: [song], baseId: song.id });
    const { songs, baseId } = selection;
    const [mode, setMode] = useState<MashupMode>('automatic');
    const [playlist, setPlaylist] = useState<Playlist | null>(null);
    const [surprise, setSurprise] = useState<SurpriseOptions>({});
    const [draft, setDraft] = useState<MashupDraft>();
    const [language, setLanguage] = useState(defaultLanguageStatus);
    const [languageBusy, setLanguageBusy] = useState(false);
    const [selectedCandidate, setSelectedCandidate] = useState(0);
    const [saved, setSaved] = useState<SavedMashup[]>([]);
    const [name, setName] = useState('');
    const [saveCopy, setSaveCopy] = useState(false);
    const [previewUri, setPreviewUri] = useState<string>();
    const [preview, setPreview] = useState<PreviewState>('stopped');
    const [progress, setProgress] = useState<{ text: string; cancellable: boolean; stems?: StemPreparationState }>();
    const [notice, setNotice] = useState<{ text: string; tone: NoticeTone }>();
    const [pausing, setPausing] = useState(false);
    const [changingFast, setChangingFast] = useState(false);
    const isPlaying = usePlayerStore(state => state.player.isPlaying);
    const wantsPlayback = usePlayWhenReady();
    const mainPlaying = wantsPlayback ?? isPlaying;
    const mounted = useRef(false);
    const operation = useRef<Operation | null>(null);
    const comparison = draft?.candidates[selectedCandidate];
    const visibleTracks = draft?.tracks.map(track =>
        language.mode === 'off' && track.linguistics?.source === 'whisper' ? { ...track, linguistics: undefined } : track);
    const visibleIssues = comparison?.evaluation.issues.filter(issue => language.mode !== 'off' || issue.code !== 'word-cut') ?? [];
    const invalid = Boolean(comparison?.evaluation.issues.some(issue => issue.severity === 'error'));
    const canPreview = Boolean(comparison && !invalid);
    const pollingLanguage = language.model?.state === 'downloading' || language.model?.state === 'cancelling' ||
        Object.values(language.tracks).some(job => job.state === 'pending' || job.state === 'processing');

    useEffect(() => {
        mounted.current = true;
        const lifecycle = AppState.addEventListener('change', state => {
            if (state !== 'active') void session.stop().catch(() => {});
        });
        return () => {
            mounted.current = false;
            lifecycle.remove();
            session.dispose();
        };
    }, [session]);

    useEffect(() => {
        let active = true;
        let reading = false;
        const refresh = async () => {
            if (reading || AppState.currentState === 'background') return;
            reading = true;
            try {
                const status = await session.languageStatus();
                if (active) setLanguage(status);
            } catch {
                // A generation or account change can invalidate this workspace.
            } finally { reading = false; }
        };
        void refresh();
        const timer = pollingLanguage ? setInterval(() => void refresh(), 900) : undefined;
        return () => { active = false; clearInterval(timer); };
    }, [session, pollingLanguage, screen]);

    useEffect(() => {
        if (!mainPlaying) return;
        void session.stop().catch(() => {});
        setPreview('stopped');
    }, [mainPlaying, session]);

    useEffect(() => {
        if (screen !== 'result' && screen !== 'editor') return;
        let live = true;
        let reading = false;
        let reportedFailure = false;
        const refresh = async () => {
            if (reading) return;
            reading = true;
            try {
                const state = await session.previewState();
                if (live) {
                    setPreview(state);
                    reportedFailure = false;
                }
            } catch (error) {
                if (!live) return;
                setPreview('stopped');
                if (!reportedFailure) {
                    reportedFailure = true;
                    setNotice({ text: error instanceof Error ? error.message : 'No se pudo consultar la previsualización.', tone: 'error' });
                }
            } finally {
                reading = false;
            }
        };
        void refresh();
        const timer = setInterval(() => void refresh(), 600);
        return () => { live = false; clearInterval(timer); };
    }, [screen, session]);

    const run = async (initial: string, task: (work: Work) => Promise<void>, cancellable = true) => {
        if (operation.current) return;
        const current: Operation = { cancelled: false, cancellable };
        operation.current = current;
        setNotice(undefined);
        setProgress({ text: initial, cancellable });
        const active = () => mounted.current && !current.cancelled;
        const stage: Progress = (text, stems) => { if (active()) setProgress({ text, stems, cancellable: current.cancellable }); };
        try {
            await task({
                active, stage, commit: text => {
                    current.cancellable = false;
                    stage(text);
                },
            });
        } catch (error) {
            if (active()) setNotice({ text: error instanceof Error ? error.message : 'No se pudo completar la tarea.',
                tone: error instanceof MashupAlternativesExhaustedError ? 'info' : 'error' });
        } finally {
            operation.current = null;
            if (mounted.current) setProgress(undefined);
        }
    };

    const stopPreview = async () => {
        setPreview('stopped');
        await session.stop();
    };

    const cancel = () => {
        if (!operation.current?.cancellable || operation.current.cancelled) return;
        operation.current.cancelled = true;
        session.cancel();
        setProgress({ text: 'Cancelando…', cancellable: false });
    };

    const go = (next: Screen) => {
        setNotice(undefined);
        if (screen === 'result') void stopPreview().catch(() => {});
        if (next !== 'songs') setPlaylist(null);
        setScreen(next);
    };

    const back = () => {
        if (operation.current) {
            cancel();
            return;
        }
        if (screen === 'songs' && playlist) setPlaylist(null);
        else if (screen === 'setup') onBack();
        else if (screen === 'editor') go('result');
        else if (screen === 'result' && draft?.origin === 'surprise') go('surprise');
        else go('setup');
    };
    useImperativeHandle(ref, () => ({ back }));

    const changeSelection = (item: Song) => {
        setSelection(current => updateWorkspaceSelection(current, { type: 'toggle', song: item }));
    };

    const pauseMain = async () => {
        if (pausing) return;
        setPausing(true);
        try {
            await TrackPlayer.pause();
        } catch {
            if (mounted.current) setNotice({ text: 'No se pudo pausar el reproductor.', tone: 'error' });
        } finally {
            if (mounted.current) setPausing(false);
        }
    };

    const changeFast = async (fast: boolean) => {
        if (changingFast) return;
        setChangingFast(true);
        try {
            await setFastStemPreparation(fast);
            if (mounted.current) setProgress(current => current?.stems
                ? { ...current, stems: { ...current.stems, fast } } : current);
        } catch {
            if (mounted.current) setNotice({ text: 'No se pudo actualizar Modo rápido.', tone: 'error' });
        } finally {
            if (mounted.current) setChangingFast(false);
        }
    };

    const prepareCandidate = async (next: MashupDraft, index: number, work: Work) => {
        work.stage('Preparando previsualización…');
        const uri = await session.render(next, index, work.stage);
        if (work.active()) setPreviewUri(uri);
        return uri;
    };

    const installDraft = async (next: MashupDraft, work: Work, retainedName?: string) => {
        if (!work.active()) return;
        const base = next.songs.find(item => item.id === next.baseId);
        setDraft(next);
        setSelectedCandidate(0);
        setName(retainedName ?? `${base?.title || 'Nueva mezcla'} · Mashup`);
        if (retainedName === undefined) setSaveCopy(false);
        setPreviewUri(undefined);
        setScreen('result');
        if (next.candidates[0] && !next.candidates[0].evaluation.issues.some(issue => issue.severity === 'error')) {
            await prepareCandidate(next, 0, work);
        }
    };

    const generate = () => void run('Consultando canciones…', async work => {
        const player = usePlayerStore.getState().player;
        const position = player.currentSong?.id === baseId ? player.position / 1000 : baseId === song.id ? positionSeconds : 0;
        const next = await session.create(songs, baseId, mode, position, work.stage);
        await installDraft(next, work);
    });

    const languageAction = async (task: () => ReturnType<MashupSession['languageStatus']>) => {
        if (languageBusy) return;
        setNotice(undefined);
        setLanguageBusy(true);
        try {
            const status = await task();
            if (mounted.current) setLanguage(status);
        } catch (error) {
            if (mounted.current) setNotice({ text: error instanceof Error ? error.message : 'No se pudo actualizar el análisis de voz.', tone: 'error' });
        } finally {
            if (mounted.current) setLanguageBusy(false);
        }
    };

    const refreshEvidence = (replan = false) => {
        if (!draft) return;
        void run(replan ? 'Comparando cortes con las notas disponibles…' : 'Actualizando puntos de voz…', async work => {
            const next = await session.refreshEvidence(draft, replan, selectedCandidate);
            if (!work.active()) return;
            if (replan) {
                await stopPreview();
                await installDraft(next, work, name);
            } else setDraft(next);
        });
    };

    const attachLrc = (track: MashupDraft['tracks'][number]) => {
        if (!draft) return;
        void run('Asociando letra sincronizada…', async work => {
            const selection = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: false });
            if (selection.canceled || !work.active()) return;
            const file = selection.assets[0];
            if (!/\.lrc$/i.test(file.name)) throw new Error('Elige un archivo con extensión .lrc.');
            const next = await session.attachLrc(draft, track, file.uri);
            if (work.active()) setDraft(next);
        });
    };

    const discover = () => void run('Explorando biblioteca…', async work => {
        const next = await session.surprise(surprise, work.stage);
        await installDraft(next, work);
    });

    const retry = () => {
        if (!draft) return;
        void run('Buscando otra composición…', async work => {
            await stopPreview();
            const next = await session.retry(draft, work.stage, selectedCandidate);
            await installDraft(next, work, name);
        });
    };

    const chooseCandidate = (index: number) => {
        if (!draft || index === selectedCandidate) return;
        void run('Preparando propuesta…', async work => {
            await stopPreview();
            if (!work.active()) return;
            setSelectedCandidate(index);
            setPreviewUri(undefined);
            if (!draft.candidates[index].evaluation.issues.some(issue => issue.severity === 'error')) {
                await prepareCandidate(draft, index, work);
            }
        });
    };

    const listen = (restart = false) => {
        if (!draft || mainPlaying || !canPreview) return;
        void run('Abriendo previsualización…', async work => {
            if (preview === 'playing' && !restart) {
                await session.pause();
                if (work.active()) setPreview('paused');
                return;
            }
            const uri = previewUri ?? await prepareCandidate(draft, selectedCandidate, work);
            if (!work.active() || AppState.currentState !== 'active') return;
            await (restart ? session.restart(uri) : session.play(uri));
            if (work.active()) setPreview(await session.previewState());
        });
    };

    const editArrangement = (edits: MashupEdits) => {
        if (!draft || !comparison || operation.current) return;
        const arrangement = {
            ...comparison.arrangement,
            ...edits,
            durationSeconds: edits.clips
                ? edits.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0)
                : comparison.arrangement.durationSeconds,
        };
        const evaluation = evaluateMashup(arrangement, draft.tracks, draft.options?.maxLayers);
        const candidates = draft.candidates.map((candidate, index) => index === selectedCandidate
            ? { ...candidate, arrangement, evaluation, signature: arrangementSignature(arrangement) } : candidate);
        setDraft({ ...draft, candidates, excluded: shownMashupProposals(draft) });
        void stopPreview().catch(() => {});
        setPreviewUri(undefined);
    };

    const save = () => {
        if (!draft || !canPreview || !name.trim()) return;
        void run('Guardando mashup…', async work => {
            if (!previewUri) await prepareCandidate(draft, selectedCandidate, work);
            if (!work.active()) return;
            work.commit('Guardando mashup…');
            await session.save(draft, selectedCandidate, name.trim(), work.stage);
            if (work.active()) {
                setSaveCopy(true);
                setNotice({ text: 'Mashup guardado.', tone: 'success' });
            }
        });
    };

    const exportAudio = () => {
        if (!draft || !bridge?.exportAudio || !canPreview) return;
        const share = bridge.exportAudio.bind(bridge);
        void run('Preparando exportación…', async work => {
            const uri = await session.render(draft, selectedCandidate, work.stage);
            if (!work.active()) return;
            work.commit('Abriendo la hoja de compartir…');
            await share(uri, name.trim() || 'Mashup');
        });
    };

    const discard = () => {
        if (!draft) return;
        void run('Descartando borrador…', async work => {
            await stopPreview();
            await session.discard(draft, selectedCandidate);
            if (!work.active()) return;
            setDraft(undefined);
            setPreviewUri(undefined);
            go(draft.origin === 'surprise' ? 'surprise' : 'setup');
        }, false);
    };

    const loadSaved = () => {
        go('saved');
        void run('Leyendo mashups guardados…', async work => {
            const items = await session.saved();
            if (work.active()) setSaved(items);
        });
    };

    const openSaved = (item: SavedMashup) => void run('Abriendo mashup…', async work => {
        const next = await session.open(item.id);
        if (work.active()) {
            setSelection({ songs: next.songs, baseId: next.baseId });
            setMode(next.mode);
            setSaveCopy(true);
            if (next.origin === 'surprise') setSurprise(next.options ?? {});
        }
        await installDraft(next, work, item.name);
    });

    const removeSaved = (item: SavedMashup) => {
        Alert.alert('Eliminar mashup', `¿Eliminar «${item.name}» de tus proyectos guardados?`, [
            { text: 'Cancelar', style: 'cancel' },
            {
                text: 'Eliminar', style: 'destructive', onPress: () => void run('Eliminando mashup…', async work => {
                    await session.remove(item.id);
                    if (work.active()) {
                        setSaved(items => items.filter(savedItem => savedItem.id !== item.id));
                        setPreviewUri(undefined);
                    }
                }, false),
            },
        ]);
    };

    const working = progress !== undefined;
    const pauseButton = <MashupButton label={pausing ? 'Pausando…' : 'Pausar reproductor'} icon="pause-outline"
        disabled={pausing} onPress={() => void pauseMain()} />;

    return (
        <View style={styles.workspace} accessibilityViewIsModal>
            <MashupHeading title={screenTitles[screen]} onBack={back} onClose={onClose} locked={working && !progress.cancellable} />
            {working && (
                <View style={[styles.status, { borderBottomColor: chrome.border, backgroundColor: chrome.mutedSurface }]}>
                    <View style={mashupStyles.row} accessibilityLiveRegion="polite">
                        <ActivityIndicator color={colors.primary} />
                        <Text style={[styles.flex, { color: colors.text }]}>{progress.text}</Text>
                    </View>
                    {progress.stems && <FastPreparationSwitch value={progress.stems.fast} disabled={changingFast}
                        onChange={fast => void changeFast(fast)} />}
                    <View style={mashupStyles.buttons}>
                        {mainPlaying && (!progress.stems || progress.stems.waitingForPlayback) && pauseButton}
                        {progress.cancellable && <MashupButton label="Cancelar" onPress={cancel} />}
                    </View>
                </View>
            )}
            {notice && <View style={styles.notice}><InlineNotice tone={notice.tone}>{notice.text}</InlineNotice></View>}
            {screen === 'setup' && (
                <FlatList
                    data={songs}
                    keyExtractor={item => item.id}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={styles.setup}
                    ListHeaderComponent={
                        <View style={styles.setupHeader}>
                            <View style={mashupStyles.buttons}>
                                <MashupButton label="Sorpréndeme" variant="accent" icon="sparkles-outline"
                                    disabled={working} onPress={discover} />
                                <MashupIconButton label="Fuentes y ajustes de Sorpréndeme" icon="options-outline"
                                    disabled={working} onPress={() => go('surprise')} />
                                <MashupButton label="Guardados" icon="folder-outline" disabled={working} onPress={loadSaved} />
                            </View>
                            {draft && <MashupButton label="Continuar borrador" icon="arrow-forward-outline"
                                disabled={working} onPress={() => go('result')} />}
                            <MashupSection title="Canciones">
                                <Text style={{ color: colors.textSecondary }}>Marca una canción como base y agrega las capas que quieras.</Text>
                            </MashupSection>
                        </View>
                    }
                    renderItem={({ item }) => (
                        <View style={[styles.song, { backgroundColor: chrome.mutedSurface }]}>
                            <View style={styles.songIdentity}>
                                <Text style={[styles.strong, { color: colors.text }]}>{item.title}</Text>
                                <Text style={{ color: colors.textSecondary }}>{item.artist || 'Artista desconocido'}</Text>
                            </View>
                            <MashupButton label={baseId === item.id ? 'Base' : 'Usar de base'} selected={baseId === item.id}
                                accessibilityLabel={`Usar ${item.title} como base`} disabled={working}
                                onPress={() => setSelection(current => updateWorkspaceSelection(current, { type: 'base', id: item.id }))} />
                            <MashupIconButton label={`Quitar ${item.title}`} icon="close-outline" disabled={working}
                                onPress={() => setSelection(current => updateWorkspaceSelection(current, { type: 'remove', id: item.id }))} />
                        </View>
                    )}
                    ListFooterComponent={
                        <View style={styles.setupFooter}>
                            <MashupButton label="Agregar canciones" icon="add-outline" disabled={working} onPress={() => go('songs')} />
                            <MashupSection title="Modo">
                                <View style={mashupStyles.buttons}>
                                    {modes.map(item => (
                                        <MashupButton key={item} label={modeLabels[item]} selected={item === mode}
                                            onPress={() => setMode(item)} disabled={working} />
                                    ))}
                                </View>
                                <Text style={{ color: colors.textSecondary }}>{modeDescriptions[mode]}</Text>
                            </MashupSection>
                            <MashupLanguageControls status={language} disabled={working || languageBusy}
                                onQuality={quality => void languageAction(() => session.configureLanguage('quality', quality))}
                                onMode={mode => void languageAction(() => session.configureLanguage('mode', mode))}
                                onModel={action => void languageAction(() => session.modelAction(action))} />
                            <MashupButton label="Mézclala ahora" variant="primary" icon="musical-notes-outline"
                                disabled={working || songs.length < 2 || !baseId} onPress={generate} />
                        </View>
                    }
                />
            )}
            {screen === 'songs' && <MashupSourcePicker session={session} selected={songs} baseId={baseId} playlist={playlist}
                onPlaylist={setPlaylist} onToggle={changeSelection} onDone={() => go('setup')} />}
            {screen === 'surprise' && <MashupSurprisePicker session={session} options={surprise}
                onOptions={setSurprise} onDiscover={discover} busy={working} />}
            {screen === 'result' && draft && comparison && (
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={mashupStyles.content}>
                    <MashupSection title={draft.origin === 'surprise' ? 'Sorpréndeme' : modeLabels[draft.mode]}>
                        <Text style={[styles.strong, { color: colors.text }]}>
                            {mashupTime(comparison.arrangement.durationSeconds)}
                            {comparison.arrangement.targetBpm ? ` · ${Math.round(comparison.arrangement.targetBpm)} BPM` : ''}
                        </Text>
                        <Text style={{ color: colors.textSecondary }}>
                            Afinidad musical estimada: {Math.round(comparison.evaluation.score * 100)} de 100
                        </Text>
                        {!working && <View style={mashupStyles.buttons}>
                            {mainPlaying ? pauseButton : (
                                <>
                                    <MashupButton label={preview === 'playing' ? 'Pausar' : preview === 'paused' ? 'Continuar' : 'Escuchar'}
                                        icon={preview === 'playing' ? 'pause' : 'play'} variant="primary"
                                        disabled={!canPreview} onPress={() => listen()} />
                                    <MashupButton label="Reiniciar" icon="refresh-outline"
                                        disabled={!canPreview} onPress={() => listen(true)} />
                                </>
                            )}
                        </View>}
                    </MashupSection>
                    {draft.candidates.length > 1 && (
                        <MashupSection title="Comparar propuestas">
                            <View style={mashupStyles.buttons}>
                                {draft.candidates.map((candidate, index) => {
                                    const label = String.fromCharCode(65 + index);
                                    return <MashupButton key={`${candidate.signature}-${index}`} label={`Propuesta ${label}`}
                                        selected={selectedCandidate === index} disabled={working} onPress={() => chooseCandidate(index)} />;
                                })}
                            </View>
                        </MashupSection>
                    )}
                    <MashupSection title="Canciones de origen">
                        {draft.songs.map(item => (
                            <View key={item.id} style={[styles.origin, { borderBottomColor: chrome.border }]}>
                                <Text style={[styles.strong, { color: colors.text }]}>
                                    {item.id === comparison.arrangement.baseId ? 'Base · ' : ''}{item.title}
                                </Text>
                                <Text style={{ color: colors.textSecondary }}>
                                    {[item.artist, ...(draft.sources[item.id] ?? [])].filter(Boolean).join(' · ')}
                                </Text>
                                {draft.tracks.filter(track => track.song.id === item.id).map(track =>
                                    <MashupTrackLanguage key={track.fingerprint} track={track} status={language}
                                        disabled={working || languageBusy} onLrc={() => attachLrc(track)}
                                        onPrepare={() => void languageAction(() => session.prepareWords(track))}
                                        onCancel={() => void languageAction(() => session.cancelWords(track))} />)}
                            </View>
                        ))}
                        <View style={mashupStyles.buttons}>
                            <MashupButton label="Actualizar puntos de voz" disabled={working} onPress={() => refreshEvidence()} />
                            {draft.mode !== 'manual' && <MashupButton label="Replanificar estas canciones"
                                disabled={working} onPress={() => refreshEvidence(true)} />}
                        </View>
                    </MashupSection>
                    <MashupSection title="Capas">
                        <MashupTimeline arrangement={comparison.arrangement} tracks={visibleTracks ?? draft.tracks} />
                        <MashupButton label="Editar capas" icon="options-outline" disabled={working}
                            onPress={() => go('editor')} />
                    </MashupSection>
                    <MashupFindings warnings={draft.warnings} issues={visibleIssues} />
                    <MashupSection title="Nombre del mashup">
                        <TextInput accessibilityLabel="Nombre del mashup" value={name} onChangeText={setName} editable={!working}
                            style={[mashupStyles.input, { color: colors.text, borderColor: chrome.border }]} />
                        <View style={mashupStyles.buttons}>
                            <MashupButton label={saveCopy ? 'Guardar copia' : 'Guardar'} variant="primary" icon="save-outline"
                                disabled={working || !canPreview || !name.trim()} onPress={save} />
                            {bridge?.exportAudio && <MashupButton label="Exportar WAV" icon="share-outline"
                                disabled={working || !canPreview} onPress={exportAudio} />}
                            <MashupButton label="Reintentar" icon="refresh-outline" disabled={working} onPress={retry} />
                            <MashupButton label="Volver a configurar" disabled={working}
                                onPress={() => go(draft.origin === 'surprise' ? 'surprise' : 'setup')} />
                            <MashupButton label="Descartar" variant="danger" icon="trash-outline" disabled={working} onPress={discard} />
                        </View>
                    </MashupSection>
                </ScrollView>
            )}
            {screen === 'editor' && draft && comparison &&
                <MashupEditor arrangement={comparison.arrangement} tracks={visibleTracks ?? draft.tracks}
                    issues={visibleIssues}
                    onEdit={editArrangement} onDone={() => go('result')} previewLabel={preview === 'playing' ? 'Pausar' : 'Escuchar mezcla'}
                    onPreview={mainPlaying || working || !canPreview ? undefined : () => listen()} />}
            {screen === 'saved' && (
                <FlatList
                    data={saved}
                    keyExtractor={item => item.id}
                    contentContainerStyle={mashupStyles.content}
                    ListEmptyComponent={working ? null : (
                        <Text style={{ color: colors.textSecondary }}>Los mashups que guardes aparecerán aquí.</Text>
                    )}
                    renderItem={({ item }) => (
                        <View style={[styles.savedItem, { backgroundColor: chrome.mutedSurface }]}>
                            <View>
                                <Text style={[styles.strong, { color: colors.text }]}>{item.name}</Text>
                                <Text style={{ color: colors.textSecondary }}>
                                    {modeLabels[item.mode]} · {mashupTime(item.durationSeconds)} · {new Date(item.createdAt).toLocaleDateString()}
                                </Text>
                            </View>
                            <View style={mashupStyles.buttons}>
                                <MashupButton label="Abrir" icon="folder-open-outline" disabled={working} onPress={() => openSaved(item)} />
                                <MashupIconButton label={`Eliminar ${item.name}`} icon="trash-outline" disabled={working} onPress={() => removeSaved(item)} />
                            </View>
                        </View>
                    )}
                />
            )}
        </View>
    );
});

function MashupFindings({ warnings, issues }: {
    warnings: readonly string[];
    issues: NonNullable<ReturnType<typeof evaluateMashup>>['issues'];
}) {
    const { colors } = useMashupTheme();
    const [expanded, setExpanded] = useState(false);
    const errors = [...new Set(issues.filter(issue => issue.severity === 'error').map(mashupIssueLabel))];
    const hints = [...new Set([...warnings, ...issues.filter(issue => issue.severity === 'warning').map(mashupIssueLabel)])];
    return (
        <View style={styles.findings}>
            {errors.map(text => <InlineNotice key={text} tone="error">{text}</InlineNotice>)}
            {hints.length > 0 && (
                <MashupButton label={expanded ? 'Ocultar detalles del análisis' : 'Ver detalles del análisis'}
                    icon={expanded ? 'chevron-up' : 'information-circle-outline'} onPress={() => setExpanded(value => !value)} />
            )}
            {expanded && hints.map(text => <Text key={text} style={[mashupStyles.caption, { color: colors.textSecondary }]}>{text}</Text>)}
        </View>
    );
}

const styles = StyleSheet.create({
    workspace: { flex: 1 },
    flex: { flex: 1 },
    setup: { padding: 16, gap: 8 },
    setupHeader: { gap: 16 },
    setupFooter: { gap: 16, paddingTop: 8 },
    song: { padding: 8, borderRadius: 10, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
    songIdentity: { flex: 1, minWidth: 110, gap: 2, paddingHorizontal: 4 },
    strong: { fontSize: 16, fontWeight: '700' },
    savedItem: { padding: 12, borderRadius: 10, gap: 8 },
    origin: { paddingVertical: 8, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth },
    status: { borderBottomWidth: StyleSheet.hairlineWidth, padding: 12, gap: 8 },
    findings: { gap: 8 },
    notice: { paddingHorizontal: 16 },
});
