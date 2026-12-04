import React from 'react';
import { Alert, Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { MashupButton, MashupSection, mashupStyles, useMashupTheme } from './MashupControls';
import type { MashupLanguageStatus, WhisperMode, WhisperModelAction } from './languageSources';
import type { MashupPlanningQuality, MashupTrack } from './types';

const mib = (bytes: number) => (bytes / 1048576).toFixed(1).replace('.', ',') + ' MiB';

export function MashupLanguageControls({ status, disabled, onQuality, onMode, onModel }: {
    status: MashupLanguageStatus;
    disabled: boolean;
    onQuality: (quality: MashupPlanningQuality) => void;
    onMode: (mode: WhisperMode) => void;
    onModel: (action: WhisperModelAction) => void;
}) {
    const { colors } = useMashupTheme();
    const enabled = status.mode !== 'off';
    const model = status.model;
    const downloading = model?.state === 'downloading' || model?.state === 'cancelling';
    const download = () => {
        if (!model) return;
        Alert.alert('Descargar modelo local', `¿Descargar ${model.name} (${mib(model.bytes)})? Requiere ${mib(model.requiredBytes)} libres.`, [
            { text: 'Cancelar', style: 'cancel' },
            { text: 'Descargar', onPress: () => onModel('download') },
        ]);
    };
    const remove = () => Alert.alert('Borrar modelo local', 'Puedes volver a descargar el modelo cuando lo necesites. Las notas guardadas siguen disponibles.', [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Borrar', style: 'destructive', onPress: () => onModel('remove') },
    ]);

    return (
        <>
            <MashupSection title="Calidad de planificación">
                <View style={mashupStyles.buttons}>
                    <MashupButton label="Rápida" selected={status.quality === 'rapid'} disabled={disabled} onPress={() => onQuality('rapid')} />
                    <MashupButton label="Detallada" selected={status.quality === 'detailed'} disabled={disabled} onPress={() => onQuality('detailed')} />
                </View>
                <Text style={{ color: colors.textSecondary }}>{status.quality === 'rapid'
                    ? 'Propone una mezcla con las notas que ya tiene.'
                    : 'Compara más entradas, salidas y cruces de voces.'}</Text>
            </MashupSection>
            <MashupSection title="Análisis de voz">
                <View style={[mashupStyles.row, styles.switchRow]}>
                    <Text style={{ color: colors.text }}>Con Whisper</Text>
                    <Switch accessibilityLabel="Con Whisper" value={enabled} trackColor={{ true: colors.primary }}
                        disabled={!status.supported || disabled} onValueChange={value => onMode(value ? 'demand' : 'off')} />
                </View>
                <Text style={{ color: colors.textSecondary }}>{status.supported
                    ? 'Reconoce palabras en el dispositivo para sugerir cortes. Puedes crear el mashup mientras el análisis está pendiente.'
                    : Platform.OS === 'ios' ? 'El modelo de voz no está disponible. Puedes usar letras LRC.'
                    : 'El reconocimiento requiere Android móvil de 64 bits. Puedes usar letras LRC.'}</Text>
                {enabled && (
                    <View style={mashupStyles.buttons}>
                        <MashupButton label="Bajo demanda" selected={status.mode === 'demand'} disabled={disabled} onPress={() => onMode('demand')} />
                        <MashupButton label="Automático al preparar" selected={status.mode === 'automatic'} disabled={disabled}
                            onPress={() => onMode('automatic')} />
                    </View>
                )}
                {enabled && status.mode === 'automatic' && <Text style={{ color: colors.textSecondary }}>
                    Analiza sin reproducción y con el dispositivo conectado al cargador cuando faltan notas vocales.
                </Text>}
                {model && (enabled || model.state === 'installed' || downloading) && (
                    <>
                        <Text style={{ color: colors.text }}>
                            {model.name} · {mib(model.bytes)} · {model.state === 'installed' ? 'Instalado' : downloading
                                ? model.state === 'cancelling' ? 'Cancelando…' : `${Math.floor(100 * model.downloadedBytes / model.bytes)} %`
                                : 'Sin instalar'}
                        </Text>
                        {Platform.OS !== 'ios' && enabled && !downloading && model.state !== 'installed' && <Text style={{ color: colors.textSecondary }}>
                            Necesita {mib(model.requiredBytes)} libres. Disponibles {mib(model.availableBytes)}.
                        </Text>}
                        {enabled && model.error && <Text style={{ color: colors.textSecondary }}>{model.error}</Text>}
                        <View style={mashupStyles.buttons}>
                            {model.state === 'installed' && <MashupButton label={Platform.OS === 'ios' ? 'Desactivar modelo' : 'Borrar modelo'}
                                disabled={disabled} onPress={Platform.OS === 'ios' ? () => onModel('remove') : remove} />}
                            {downloading && <MashupButton label="Cancelar descarga" disabled={model.state === 'cancelling'}
                                onPress={() => onModel('cancel')} />}
                            {enabled && !downloading && model.state !== 'installed' &&
                                <MashupButton label={Platform.OS === 'ios' ? 'Activar modelo incluido' : 'Descargar modelo'} icon="download-outline"
                                    disabled={disabled || model.availableBytes < model.requiredBytes} onPress={download} />}
                        </View>
                    </>
                )}
            </MashupSection>
        </>
    );
}

export function MashupTrackLanguage({ track, status, disabled, onPrepare, onCancel, onLrc }: {
    track: MashupTrack;
    status: MashupLanguageStatus;
    disabled: boolean;
    onPrepare: () => void;
    onCancel: () => void;
    onLrc: () => void;
}) {
    const { colors } = useMashupTheme();
    const job = status.tracks[track.fingerprint];
    const active = job?.state === 'pending' || job?.state === 'processing';
    const evidence = track.linguistics;
    const completed = job?.state === 'ready' || evidence?.source === 'whisper' && evidence.state === 'ready';
    const enabled = status.mode !== 'off';
    const jobLabels: Record<NonNullable<typeof job>['state'], string> = {
        pending: job?.percent ? `Análisis en espera · ${job.percent} %` : 'En espera de recursos',
        processing: `Analizando voz · ${job?.percent ?? 0} %`,
        ready: 'Análisis de voz disponible',
        partial: 'Análisis de voz parcial',
        cancelled: 'Análisis cancelado',
        error: job?.error || 'No se pudo analizar la voz',
    };
    const evidenceLabel = evidence?.source === 'lrc' ? 'Letra LRC por línea'
        : enabled && evidence?.source === 'whisper' ? evidence.state === 'partial' ? 'Whisper · cobertura parcial' : 'Whisper' : undefined;

    return (
        <>
            {evidenceLabel && <Text style={{ color: colors.textSecondary }}>{evidenceLabel}</Text>}
            {enabled && (job || !evidenceLabel) && <Text style={{ color: colors.textSecondary }}>
                {job ? jobLabels[job.state] : status.model?.state === 'installed' ? 'Disponible para analizar' : 'Instala el modelo para analizar palabras'}
            </Text>}
            <View style={mashupStyles.buttons}>
                <MashupButton label="Asociar LRC" disabled={disabled} onPress={onLrc}
                    accessibilityLabel={`Asociar LRC a ${track.song.title}`} />
                {enabled && status.model?.state === 'installed' && !completed && !active &&
                    <MashupButton label={job?.state === 'partial' || evidence?.state === 'partial' ? 'Completar análisis' : 'Analizar palabras'}
                        accessibilityLabel={`Analizar palabras de ${track.song.title}`} disabled={disabled} onPress={onPrepare} />}
                {enabled && active && <MashupButton label="Cancelar análisis" onPress={onCancel}
                    accessibilityLabel={`Cancelar análisis de ${track.song.title}`} />}
            </View>
        </>
    );
}

const styles = StyleSheet.create({
    switchRow: { justifyContent: 'space-between' },
});
