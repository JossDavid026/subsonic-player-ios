import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Theme } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';
import { iosMusicAlarm, useMusicAlarmPreparation, type IOSMusicAlarmState } from '../services/iosMusicAlarm';

const setupSteps = [
    'En Atajos, toca Automatización. Pulsa + o la opción para crear tu primera automatización personal.',
    'Elige Hora del día. Fija la hora y los días que quieres que suene.',
    'Selecciona Ejecutar inmediatamente. Si ves Preguntar antes de ejecutar, desactívalo.',
    'Toca Siguiente. Abre una automatización vacía y agrega Reproducir alarma de Subsonic. Puedes buscarla en la app Disaylix dentro de Atajos.',
    'Toca Listo. Comprueba que la automatización quedó activa en la pestaña Automatización.',
    'Para probarla, usa ▶ en el editor si aparece. Si falta ese botón, ejecuta manualmente el atajo de reproducción. Luego prueba la hora de disparo programándola unos minutos más tarde y bloqueando el iPhone.',
];

const help = [
    ['Reproducir y detener desde Atajos', 'En la pestaña Atajos, busca Disaylix entre los atajos de apps y toca Reproducir alarma de Subsonic. La acción usa la playlist preparada. Toca Detener alarma de Subsonic para apagar la música. Para guardar cualquiera como atajo propio, pulsa +, agrega la acción de Disaylix y toca Listo.'],
    ['Cambiar la hora o eliminar la automatización', 'En Atajos, abre Automatización y toca la que creaste para cambiar la hora. Para eliminarla, desliza esa fila hacia la izquierda y toca Eliminar.'],
    ['No aparecen las acciones', 'Abre Disaylix una vez después de instalar o actualizar. Vuelve a Atajos y busca Disaylix o el nombre completo de la acción. Si reinstalaste, prepara y activa otra vez la playlist. Si Atajos perdió la acción, vuelve a agregarla.'],
    ['Atajos pide confirmación', 'Abre la automatización y revisa que tenga Ejecutar inmediatamente. Ejecuta la acción manualmente con el iPhone desbloqueado y atiende cualquier aviso de Atajos.'],
    ['Faltan canciones o cambió la playlist', 'Vuelve a elegir la playlist o toca Actualizar playlist con conexión. Mantén Disaylix abierto hasta terminar. La alarma conserva su propia copia. Quitar playlist borra esa copia. Si desactivas la alarma en Disaylix, Atajos seguirá teniendo el horario y la acción quedará en silencio.'],
    ['El iPhone estaba bloqueado o se interrumpió el audio', 'Después de reiniciar, desbloquéalo una vez. Verifica el volumen multimedia y la salida de audio. Evita cerrar Disaylix a la fuerza antes de la prueba. Una llamada u otro audio puede interrumpir la alarma. Si Atajos sigue pidiendo desbloquear, prueba de nuevo con el iPhone abierto y revisa el resultado de la automatización.'],
];

type Props = {
    theme: Theme;
    cloudMode: boolean;
    renderPlaylists: (selectedId: string | undefined, busy: boolean) => React.ReactNode;
    refreshPlaylist: (playlist: NonNullable<IOSMusicAlarmState['playlist']>) => void;
    revealGuide: (offset: number) => void;
};

export function IOSMusicAlarmPanel({ theme, cloudMode, renderPlaylists, refreshPlaylist, revealGuide }: Props) {
    const bridge = iosMusicAlarm;
    const { colors } = theme;
    const chrome = getThemeChrome(theme);
    const [state, setState] = useState<IOSMusicAlarmState>();
    const [working, setWorking] = useState(false);
    const [showGuide, setShowGuide] = useState(false);
    const [error, setError] = useState<string>();
    const busy = useRef(false);
    const guideOffset = useRef<number>(undefined);
    const preparing = useMusicAlarmPreparation(value => value.progress !== null);
    const progress = useMusicAlarmPreparation(value => value.progress);
    const preparationError = useMusicAlarmPreparation(value => value.error);

    useEffect(() => {
        if (!bridge) return;
        let current = true;
        const refresh = () => {
            void bridge.getMusicAlarm().then(value => {
                if (current && !busy.current) setState(value);
            }).catch(() => {
                if (current) setError('No se pudo leer la configuración de la alarma.');
            });
        };
        refresh();
        const subscription = AppState.addEventListener('change', value => { if (value === 'active') refresh(); });
        return () => { current = false; subscription.remove(); };
    }, [bridge, preparing]);

    if (!bridge) return null;

    const showSetupGuide = () => {
        setShowGuide(true);
        if (guideOffset.current !== undefined) revealGuide(guideOffset.current);
    };
    const update = async (operation: () => Promise<IOSMusicAlarmState>) => {
        if (busy.current) return;
        busy.current = true;
        setWorking(true);
        setError(undefined);
        try {
            const value = await operation();
            setState(value);
            if (value.showGuide) showSetupGuide();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'No se pudo guardar el cambio.');
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };
    const openShortcuts = async () => {
        showSetupGuide();
        setError(undefined);
        const opened = await bridge.openMusicAlarmShortcuts().catch(() => false);
        if (!opened) setError('No pudimos abrir Atajos. Ábrela desde la pantalla de inicio o instálala desde App Store y sigue la guía.');
    };
    const button = (label: string, icon: keyof typeof Ionicons.glyphMap, onPress: () => void, disabled = false) => (
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled }} onPress={onPress} disabled={disabled}
            style={[styles.button, { backgroundColor: chrome.mutedSurface, borderColor: chrome.border, opacity: disabled ? 0.55 : 1 }]}>
            <Ionicons name={icon} size={19} color={colors.primary} />
            <Text style={[styles.buttonText, { color: colors.text }]}>{label}</Text>
        </TouchableOpacity>
    );
    const playlist = state?.playlist;

    return (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>Alarma musical con Atajos</Text>
            <View style={styles.row}>
                <Text style={[styles.label, { color: colors.text }]}>Alarma activa</Text>
                <Switch accessibilityLabel="Alarma activa" value={state?.enabled ?? false}
                    disabled={!state || working || (!state.enabled && state.ready === 0)}
                    trackColor={{ false: chrome.border, true: colors.primary }}
                    onValueChange={enabled => void update(() => bridge.setMusicAlarmEnabled(enabled))} />
            </View>
            <View style={styles.row}>
                <Text style={[styles.label, { color: colors.text }]}>Reproducción aleatoria</Text>
                <Switch accessibilityLabel="Reproducción aleatoria" value={state?.shuffle ?? false} disabled={!state || working}
                    trackColor={{ false: chrome.border, true: colors.primary }}
                    onValueChange={shuffle => void update(() => bridge.setMusicAlarmShuffle(shuffle))} />
            </View>
            <Text style={[styles.label, { color: colors.text }]}>Playlist de la alarma</Text>
            <Text style={{ color: colors.textSecondary }}>
                {playlist ? `${playlist.name} · ${state.ready} de ${playlist.total} listas para sonar`
                    : 'Elige una playlist de Subsonic para preparar sus canciones sin conexión.'}
            </Text>
            {cloudMode && renderPlaylists(playlist?.id, preparing || working || !state)}
            {!cloudMode && <Text style={{ color: colors.textSecondary }}>Conecta tu biblioteca Subsonic para elegir o actualizar una playlist.</Text>}
            {progress && (
                <View style={styles.row}>
                    <ActivityIndicator color={colors.primary} />
                    <Text accessibilityLiveRegion="polite" style={[styles.label, { color: colors.textSecondary }]}>
                        {progress.total ? `Preparando ${progress.name} · ${progress.done} de ${progress.total}` : `Cargando ${progress.name}…`}
                    </Text>
                </View>
            )}
            {playlist && (
                <View style={styles.actions}>
                    {cloudMode && button('Actualizar playlist', 'refresh-outline', () => refreshPlaylist(playlist), preparing || working)}
                    {button('Quitar playlist', 'trash-outline', () => void update(() => bridge.removeMusicAlarmPlaylist()), preparing || working)}
                </View>
            )}
            {playlist && state.ready === 0 && !preparing && (
                <Text accessibilityRole="alert" style={{ color: chrome.danger }}>La playlist ya no tiene archivos disponibles. Vuelve a prepararla antes de usar la alarma.</Text>
            )}
            {preparationError && <Text accessibilityRole="alert" style={{ color: chrome.danger }}>{preparationError}</Text>}
            {state?.playing && button('Detener alarma', 'stop-circle-outline', () => void update(() => bridge.stopMusicAlarm()), working)}
            {button('Configurar hora en Atajos', 'time-outline', () => void openShortcuts(), preparing)}
            {button(showGuide ? 'Ocultar ayuda' : 'Ayuda para usar Atajos', 'help-circle-outline', () => {
                if (showGuide) {
                    guideOffset.current = undefined;
                    setShowGuide(false);
                } else {
                    showSetupGuide();
                }
            })}
            {error && <Text accessibilityRole="alert" style={{ color: chrome.danger }}>{error}</Text>}
            {showGuide && (
                <View style={[styles.guide, { borderColor: chrome.border }]}
                    onLayout={event => {
                        const firstLayout = guideOffset.current === undefined;
                        guideOffset.current = event.nativeEvent.layout.y;
                        if (firstLayout) revealGuide(guideOffset.current);
                    }}>
                    <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>Configura la hora una sola vez</Text>
                    {setupSteps.map((step, index) => (
                        <Text key={step} style={[styles.instructions, { color: colors.text }]}>{index + 1}. {step}</Text>
                    ))}
                    {help.map(([title, detail]) => (
                        <View key={title} style={styles.helpItem}>
                            <Text accessibilityRole="header" style={[styles.label, { color: colors.text }]}>{title}</Text>
                            <Text style={[styles.instructions, { color: colors.textSecondary }]}>{detail}</Text>
                        </View>
                    ))}
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    card: { padding: 16, borderWidth: 1, borderRadius: 24, gap: 12 },
    heading: { fontSize: 19, fontWeight: '700' },
    row: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    label: { flexShrink: 1, fontSize: 15, fontWeight: '600' },
    button: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, gap: 8, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12 },
    buttonText: { flexShrink: 1, fontWeight: '600' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    guide: { borderTopWidth: 1, paddingTop: 12, gap: 10 },
    instructions: { lineHeight: 21 },
    helpItem: { gap: 4, marginTop: 6 },
});
