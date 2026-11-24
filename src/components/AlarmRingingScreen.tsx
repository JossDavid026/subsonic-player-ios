import React, { useEffect, useMemo, useState } from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAlarmStore, usePlayerStore, useThemeStore } from '../store';
import { subsonicApi } from '../api/subsonic';
import { getThemeChrome } from '../theme/chrome';
import { AlarmSurface } from './AlarmSurface';

export const AlarmRingingScreen: React.FC = () => {
    const isRinging = useAlarmStore(state => state.isRinging);
    const dismissAlarm = useAlarmStore(state => state.dismissAlarm);
    const snoozeAlarm = useAlarmStore(state => state.snoozeAlarm);
    const session = useAlarmStore(state => state.session);
    const audio = useAlarmStore(state => state.audio);
    const setMuted = useAlarmStore(state => state.setMuted);
    const currentSong = usePlayerStore(state => state.player.currentSong);
    const theme = useThemeStore(state => state.currentTheme);
    const { colors } = theme;
    const chrome = getThemeChrome(theme);
    const [now, setNow] = useState(() => new Date());
    const [minutes, setMinutes] = useState(5);
    const alarm = session?.alarm;
    const muted = session?.muted ?? false;

    useEffect(() => {
        setMinutes(alarm?.snoozeMinutes ?? 5);
    }, [session?.sessionId, alarm?.snoozeMinutes]);

    useEffect(() => {
        if (!isRinging) return;
        let timer: ReturnType<typeof setTimeout>;
        const tick = () => {
            const current = new Date();
            setNow(current);
            timer = setTimeout(tick, 60_000 - current.getTime() % 60_000);
        };
        tick();
        return () => clearTimeout(timer);
    }, [isRinging]);

    const cover = useMemo(() => {
        if (audio !== 'music' || !currentSong?.coverArt) return null;
        try { return subsonicApi.getCoverArtUrl(currentSong.coverArt, 160); } catch { return null; }
    }, [currentSong?.coverArt, audio]);

    if (!isRinging) return null;

    const time = [now.getHours(), now.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
    const date = now.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    const status = muted ? 'Alarma silenciada' : audio === 'music' ? 'Sonando con música' : 'Sonando con tono de respaldo';
    const panel = { backgroundColor: chrome.elevatedSurface, borderColor: chrome.border };
    return (
        <Modal visible animationType="fade" onRequestClose={dismissAlarm}>
            <AlarmSurface theme={theme}>
                <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                    <View style={[styles.clock, panel]}>
                        <View style={styles.heading}>
                            <Ionicons name="alarm-outline" size={23} color={colors.text} />
                            <Text style={[styles.name, { color: colors.text }]}>{alarm?.name || 'Alarma'}</Text>
                        </View>
                        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.time, { color: colors.text }]}>{time}</Text>
                        <Text style={[styles.date, { color: colors.textSecondary }]}>{date}</Text>
                    </View>
                    <View style={[styles.controls, panel]}>
                        <View style={styles.audioRow}>
                            {cover ? <Image source={{ uri: cover }} style={styles.art} /> : (
                                <View style={[styles.art, { backgroundColor: chrome.mutedSurface }]}>
                                    <Ionicons name={audio === 'music' ? 'musical-notes' : 'notifications-outline'} size={24} color={colors.text} />
                                </View>
                            )}
                            <View style={styles.metadata}>
                                {audio === 'music' && currentSong && (
                                    <Text style={[styles.track, { color: colors.text }]} numberOfLines={2}>
                                        {[currentSong.title, currentSong.artist].filter(Boolean).join(' · ')}
                                    </Text>
                                )}
                                <Text style={{ color: colors.textSecondary }}>{status}</Text>
                            </View>
                            <TouchableOpacity style={styles.iconButton} onPress={() => setMuted(!muted)}
                                accessibilityRole="button" accessibilityLabel={muted ? 'Activar sonido' : 'Silenciar alarma'}>
                                <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={22} color={colors.text} />
                            </TouchableOpacity>
                        </View>
                        <TouchableOpacity style={[styles.primaryButton, { backgroundColor: colors.primary }]}
                            accessibilityRole="button" onPress={dismissAlarm}>
                            <Ionicons name="stop-circle-outline" size={24} color={chrome.onPrimary} />
                            <Text style={[styles.buttonText, { color: chrome.onPrimary }]}>Detener alarma</Text>
                        </TouchableOpacity>
                        {alarm?.snoozeEnabled !== false && (
                            <View style={[styles.snooze, { borderColor: chrome.border }]}>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Restar un minuto"
                                    style={styles.iconButton} disabled={minutes <= 1} onPress={() => setMinutes(n => Math.max(1, n - 1))}>
                                    <Ionicons name="remove" size={22} color={colors.textSecondary} />
                                </TouchableOpacity>
                                <TouchableOpacity accessibilityRole="button" onPress={() => snoozeAlarm(minutes)} style={styles.snoozeAction}>
                                    <Text style={[styles.buttonText, { color: colors.text }]}>Posponer {minutes} min</Text>
                                </TouchableOpacity>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Sumar un minuto"
                                    style={styles.iconButton} disabled={minutes >= 30} onPress={() => setMinutes(n => Math.min(30, n + 1))}>
                                    <Ionicons name="add" size={22} color={colors.textSecondary} />
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                </ScrollView>
            </AlarmSurface>
        </Modal>
    );
};

const styles = StyleSheet.create({
    content: { flexGrow: 1, justifyContent: 'space-between', alignItems: 'center', gap: 48, padding: 20 },
    clock: { width: '100%', maxWidth: 460, borderRadius: 24, borderWidth: 1, padding: 24, marginTop: 16 },
    heading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    name: { flexShrink: 1, fontWeight: '600', fontSize: 19 },
    time: { fontSize: 84, fontWeight: '300', fontVariant: ['tabular-nums'], letterSpacing: -3 },
    date: { fontSize: 16 },
    controls: { width: '100%', maxWidth: 460, borderRadius: 24, borderWidth: 1, padding: 16, gap: 12 },
    audioRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    art: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    metadata: { flex: 1 },
    track: { fontSize: 16, fontWeight: '600' },
    iconButton: { width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
    primaryButton: { minHeight: 56, padding: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 16 },
    buttonText: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
    snooze: { borderWidth: 1, borderRadius: 16, flexDirection: 'row', alignItems: 'center' },
    snoozeAction: { flex: 1, minHeight: 52, justifyContent: 'center' },
});
