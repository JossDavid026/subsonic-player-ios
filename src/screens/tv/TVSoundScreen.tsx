import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { AnalysisStatus, autoMix, type AutoMixSettings } from '../../features/automix/native';
import { soundEnhancement, type SoundSettings } from '../../features/automix/soundNative';
import { useAutoMixPreparation } from '../../features/automix/preparation';
import { useAudioFxStore } from '../../store/audioFxStore';
import { useSleepTimerStore } from '../../store/sleepTimerStore';
import { isEqSupported } from '../../services/equalizerNative';
import { EQ_FREQUENCIES, EQ_PRESETS } from '../../services/eqPresets';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVHeading, TVPage, tvStyles, tvTime } from './TVUI';
import { useTVNativeState } from './useTVNativeState';

const modes = ['Desactivado', 'Suave', 'Inmersivo'];
const profiles = ['KEMAR', 'KU100', 'CIPIC'];
const comparison = ['A · Original', 'B · Efectos', 'C · Efectos al mismo volumen'];
const mixes = ['Suave', 'DJ', 'Adaptativo', 'DJ forzado'];
const readSound = () => soundEnhancement?.getSoundEnhancement() ?? Promise.resolve(undefined);
const readMix = () => autoMix?.getAutoMixConfiguration() ?? Promise.resolve(undefined);

function Choices({ labels, selected, namespace, choose, disabled }: {
    labels: readonly string[]; selected: number; namespace: string; choose: (index: number) => void;
    disabled?: (index: number) => boolean;
}) {
    return <View style={tvStyles.row}>{labels.map((label, index) => <TVAction key={label} label={label}
        selected={selected === index} focusKey={`${namespace}/${index}`} onPress={() => choose(index)}
        disabled={disabled?.(index)} />)}</View>;
}

function TVEnhancement() {
    const state = useTVNativeState(readSound);
    const values = state.value;
    const update = (changes: Partial<SoundSettings>) => {
        const bridge = soundEnhancement;
        if (!values?.available || !bridge || state.busy) return;
        const next = { ...values, ...changes };
        void state.run(() => bridge.configureSoundEnhancement(next.enabled, next.spatial, next.hrtf, next.original));
    };
    return <View style={tvStyles.section}>
        <Text style={tvStyles.sectionTitle}>Mejora de sonido</Text>
        <Text style={tvStyles.body}>Ajusta el nivel y el espacio de la música. Usa audífonos para Inmersivo.</Text>
        {values?.available ? <>
            <View style={tvStyles.row}>
                <TVAction label={values.enabled ? 'Mejora activada' : 'Activar mejora'} icon="sparkles-outline" selected={values.enabled}
                    focusKey="sound/enhance" onPress={() => update({ enabled: !values.enabled })} />
            </View>
            <Choices labels={modes} selected={values.spatial} namespace="sound/spatial" choose={spatial => update({ spatial })}
                disabled={index => index === 2 && !values.hrtfAvailable} />
            {values.spatial === 2 && <Choices labels={profiles} selected={values.hrtf} namespace="sound/profile" choose={hrtf => update({ hrtf })} />}
            {(values.enabled || values.spatial > 0) && <>
                <Choices labels={comparison} selected={values.comparison ?? Number(!values.original)} namespace="sound/compare"
                    disabled={index => values.failed || (index === 2 && !soundEnhancement?.compareSoundEnhancement)}
                    choose={index => {
                        const compare = soundEnhancement?.compareSoundEnhancement;
                        if (compare) void state.run(() => compare(index));
                        else update({ original: index === 0 });
                    }} />
                {values.comparison === 2 && (values.matchLimited || !values.matchReady) &&
                    <Text style={tvStyles.body}>{values.matchLimited ? 'El limitador protege los picos.' : 'Midiendo el volumen original…'}</Text>}
            </>}
        </> : <Text style={tvStyles.body}>{values ? 'El efecto no está disponible en esta salida.' : 'Comprobando la salida…'}</Text>}
        {(state.error || values?.failed) && <Text style={tvStyles.error}>{state.error || 'La mejora se desactivó. La música sigue con el audio original.'}</Text>}
    </View>;
}

function TVAutoMix() {
    const focused = useIsFocused();
    const state = useTVNativeState(readMix);
    const prep = useAutoMixPreparation();
    const { poll, scan, status } = prep;
    const values = state.value;
    const eligible = prep.songs.filter(item => item.status === AnalysisStatus.Missing || item.status === AnalysisStatus.Quick).length;
    const running = Boolean(status && status.remaining > 0 && !status.paused);

    useEffect(() => {
        if (!focused || !values?.enabled) return;
        void scan();
        void poll();
        const timer = setInterval(() => void poll(), 1000);
        return () => clearInterval(timer);
    }, [focused, values?.enabled, poll, scan]);

    const update = (changes: Partial<AutoMixSettings>) => {
        const bridge = autoMix;
        if (!bridge || !values?.available || state.busy) return;
        const next = { ...values, ...changes };
        void state.run(async () => {
            await bridge.configureAutoMix(next.enabled, next.fadeSeconds, next.personality);
            if (changes.enabled === false && running) await prep.pause();
        });
    };

    return <View style={tvStyles.section}>
        <Text style={tvStyles.sectionTitle}>AutoMix</Text>
        <Text style={tvStyles.body}>Mezcla las transiciones entre canciones descargadas y preparadas.</Text>
        {values?.available ? <>
            <View style={tvStyles.row}>
                <TVAction label={values.enabled ? 'AutoMix activado' : 'Activar AutoMix'} icon="shuffle" selected={values.enabled}
                    focusKey="automix/toggle" onPress={() => update({ enabled: !values.enabled })} />
            </View>
            {values.enabled && <>
                <Choices labels={mixes} selected={values.personality} namespace="automix/mode" choose={personality => update({ personality })} />
                <View style={tvStyles.row}>
                    <Text style={tvStyles.body}>Fundido · {values.fadeSeconds} s</Text>
                    <TVAction label="−1 s" focusKey="automix/fade-minus" disabled={values.fadeSeconds <= 2}
                        onPress={() => update({ fadeSeconds: values.fadeSeconds - 1 })} />
                    <TVAction label="+1 s" focusKey="automix/fade-plus" disabled={values.fadeSeconds >= 16}
                        onPress={() => update({ fadeSeconds: values.fadeSeconds + 1 })} />
                </View>
                {status && <Text style={tvStyles.body}>{status.progress ? `${status.progress.title} · ${status.progress.percent}%`
                    : running ? `${status.remaining} canciones pendientes` : `${eligible} descargas listas para analizar`}</Text>}
                <View style={tvStyles.row}>
                    <TVAction label={status?.fast ? 'Modo rápido activado' : 'Modo rápido'} icon="flash-outline" selected={status?.fast}
                        focusKey="automix/fast" onPress={() => void prep.setFast(!status?.fast)} />
                    <TVAction label={running ? 'Pausar preparación' : 'Preparar descargas'} icon={running ? 'pause' : 'download-outline'}
                        focusKey="automix/prepare" disabled={!running && (!eligible || prep.scanning)}
                        onPress={() => void (running ? prep.pause() : prep.prepare())} />
                </View>
            </>}
        </> : <Text style={tvStyles.body}>{values ? 'AutoMix no está disponible en este dispositivo.' : 'Comprobando AutoMix…'}</Text>}
        {(state.error || prep.error) && <Text style={tvStyles.error}>{state.error || prep.error}</Text>}
    </View>;
}

function TVEqualizer() {
    const audio = useAudioFxStore();
    const [available, setAvailable] = useState(false);
    const [showBands, setShowBands] = useState(false);
    const [presetPage, setPresetPage] = useState(0);
    useEffect(() => { void isEqSupported().then(setAvailable); }, []);
    const presets = EQ_PRESETS.slice(presetPage * 8, (presetPage + 1) * 8);
    return <View style={tvStyles.section}>
        <Text style={tvStyles.sectionTitle}>Ecualización y volumen</Text>
        <View style={tvStyles.row}>
            <TVAction label="Normalizar volumen" selected={audio.normalizationEnabled} icon="volume-medium-outline"
                focusKey="eq/normalization" onPress={() => audio.setNormalizationEnabled(!audio.normalizationEnabled)} />
            {audio.normalizationEnabled && <TVAction label={audio.normalizationMode === 'track' ? 'Por canción' : 'Por álbum'}
                focusKey="eq/normalization-mode" onPress={() => audio.setNormalizationMode(audio.normalizationMode === 'track' ? 'album' : 'track')} />}
            {available && <TVAction label={audio.eqMode === 'off' ? 'Activar ecualizador' : 'Ecualizador activado'} icon="options-outline"
                selected={audio.eqMode !== 'off'} focusKey="eq/toggle" onPress={() => audio.setEqMode(audio.eqMode === 'off' ? 'manual' : 'off')} />}
        </View>
        {available && audio.eqMode !== 'off' && <>
            <View style={tvStyles.row}>
                {presets.map(preset => <TVAction key={preset.id} label={preset.name} selected={audio.presetId === preset.id}
                    focusKey={`eq/preset/${preset.id}`} onPress={() => audio.setPreset(preset.id)} />)}
                {EQ_PRESETS.length > 8 && <TVAction label="Más ajustes" icon="chevron-forward" focusKey="eq/presets"
                    onPress={() => setPresetPage((presetPage + 1) % Math.ceil(EQ_PRESETS.length / 8))} />}
                <TVAction label="Ajuste manual" selected={showBands} focusKey="eq/bands"
                    onPress={() => { setShowBands(!showBands); if (!showBands) audio.setEqMode('manual'); }} />
            </View>
            {showBands && <TVBands />}
        </>}
    </View>;
}

function TVBands() {
    const gains = useAudioFxStore(state => state.manualGains);
    const [band, setBand] = useState(0);
    return <View style={tvStyles.row}>
        <TVAction label="Banda anterior" icon="chevron-back" focusKey="eq/prev-band" onPress={() => setBand((band + gains.length - 1) % gains.length)} />
        <Text style={tvStyles.body}>{EQ_FREQUENCIES[band]} Hz · {gains[band]} dB</Text>
        <TVAction label="−1 dB" focusKey="eq/minus" onPress={() => useAudioFxStore.getState().setManualGain(band, Math.max(-12, gains[band] - 1))} />
        <TVAction label="+1 dB" focusKey="eq/plus" onPress={() => useAudioFxStore.getState().setManualGain(band, Math.min(12, gains[band] + 1))} />
        <TVAction label="Banda siguiente" icon="chevron-forward" focusKey="eq/next-band" onPress={() => setBand((band + 1) % gains.length)} />
    </View>;
}

function TVTimer() {
    const timer = useSleepTimerStore();
    return <View style={tvStyles.section}>
        <Text style={tvStyles.sectionTitle}>Temporizador</Text>
        {timer.isActive && <Text style={tvStyles.body}>La música se detendrá en {tvTime(timer.remainingSeconds * 1000)}.</Text>}
        <View style={tvStyles.row}>
            {[15, 30, 60].map(minutes => <TVAction key={minutes} label={`${minutes} min`} focusKey={`timer/${minutes}`}
                onPress={() => timer.startTimer(minutes)} />)}
            <TVAction label="Terminar canción" focusKey="timer/finish" selected={timer.finishCurrentSong} onPress={timer.toggleFinishCurrentSong} />
            {timer.isActive && <TVAction label="Cancelar temporizador" icon="close" focusKey="timer/cancel" onPress={timer.cancelTimer} />}
        </View>
    </View>;
}

export function TVSoundScreen({ navigation }: TVScreenProps<'TVSound'>) {
    return <TVPage preferred="back" sidebar={false}>
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Sonido" detail="Ajusta cómo suena la música en esta televisión." /></View>
        {soundEnhancement && <TVEnhancement />}
        {autoMix && <TVAutoMix />}
        <TVEqualizer />
        <TVTimer />
    </TVPage>;
}
