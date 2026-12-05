import React, { useState, useEffect, useRef, useCallback, useMemo, useReducer } from 'react';
import {
    View,
    Text,
    Modal,
    StyleSheet,
    TouchableOpacity,
    ScrollView,
    TextInput,
    NativeScrollEvent,
    NativeSyntheticEvent,
    Switch,
    Image,
    NativeModules,
    Alert,
    Platform,
    KeyboardAvoidingView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { isTelevision } from '../services/television';
import { useThemeStore, useAlarmStore, useLibraryStore, useConfigStore } from '../store';
import { AlarmSurface } from './AlarmSurface';
import { getThemeChrome } from '../theme/chrome';
import type { Theme } from '../store/themeStore';
import type { Alarm, AlarmMode } from '../store/alarmStore';
import { formatAlarmCountdown } from '../store/alarmStore';
import { useLocalPlaylistStore } from '../store/localPlaylistStore';
import { CacheManager } from '../services/CacheManager';
import { iosMusicAlarm, prepareMusicAlarm, type AlarmPlaylistChoice } from '../services/iosMusicAlarm';
import { IOSMusicAlarmPanel } from './IOSMusicAlarmPanel';

import { subsonicApi } from '../api/subsonic';

function resolvePlaylistCoverUri(playlistId: string, customUri?: string | null, remoteUri?: string | null): string | null {
    const candidate = customUri || remoteUri || playlistId;
    if (!candidate) return null;
    if (/^https?:\/\//i.test(candidate)) {
        return CacheManager.getPlaylistCoverUri(playlistId, candidate) || candidate;
    }
    if (/^\/|^file:\/\/|^content:\/\/|^data:/i.test(candidate)) return candidate;
    return CacheManager.getCoverArtUri(candidate, subsonicApi.getCoverArtUrl(candidate, 300) || null);
}

const { AlarmModule } = NativeModules;

const ITEM_HEIGHT = 56;
const VISIBLE_ITEMS = 3;
const PICKER_HEIGHT = ITEM_HEIGHT * VISIBLE_ITEMS;

// ======================== ALARM FORM STATE ========================
type AlarmFormState = {
    hourIndex: number;
    minuteIndex: number;
    isAM: boolean;
    days: boolean[];
    name: string;
    mode: AlarmMode;
    playlistId?: string;
    soundEnabled: boolean;
    snoozeEnabled: boolean;
    snoozeMinutes: number;
    vibrationEnabled: boolean;
};

type AlarmFormAction =
    | { type: 'SET_ALL'; payload: Partial<AlarmFormState> }
    | { type: 'SET_HOUR'; payload: number }
    | { type: 'SET_MINUTE'; payload: number }
    | { type: 'SET_AM'; payload: boolean }
    | { type: 'SET_DAYS'; payload: boolean[] }
    | { type: 'SET_NAME'; payload: string }
    | { type: 'SET_MODE'; payload: AlarmMode }
    | { type: 'SET_PLAYLIST'; payload: string | undefined }
    | { type: 'SET_SOUND'; payload: boolean }
    | { type: 'SET_SNOOZE'; payload: boolean }
    | { type: 'SET_SNOOZE_MINUTES'; payload: number }
    | { type: 'SET_VIBRATION'; payload: boolean }
    | { type: 'RESET' };

// Stable default state to prevent re-initialization
const DEFAULT_FORM_STATE: AlarmFormState = {
    hourIndex: 0,
    minuteIndex: 0,
    isAM: true,
    days: [false, true, true, true, true, true, false],
    name: '',
    mode: 'all_random',
    playlistId: undefined,
    soundEnabled: true,
    snoozeEnabled: true,
    snoozeMinutes: 5,
    vibrationEnabled: true,
};

const alarmFormReducer = (state: AlarmFormState, action: AlarmFormAction): AlarmFormState => {
    switch (action.type) {
        case 'SET_ALL':
            return { ...state, ...action.payload };
        case 'SET_HOUR':
            return { ...state, hourIndex: action.payload };
        case 'SET_MINUTE':
            return { ...state, minuteIndex: action.payload };
        case 'SET_AM':
            return { ...state, isAM: action.payload };
        case 'SET_DAYS':
            return { ...state, days: action.payload };
        case 'SET_NAME':
            return { ...state, name: action.payload };
        case 'SET_MODE':
            return { ...state, mode: action.payload };
        case 'SET_PLAYLIST':
            return { ...state, playlistId: action.payload };
        case 'SET_SOUND':
            return { ...state, soundEnabled: action.payload };
        case 'SET_SNOOZE':
            return { ...state, snoozeEnabled: action.payload };
        case 'SET_SNOOZE_MINUTES':
            return { ...state, snoozeMinutes: action.payload };
        case 'SET_VIBRATION':
            return { ...state, vibrationEnabled: action.payload };
        case 'RESET':
            return { ...DEFAULT_FORM_STATE };
        default:
            return state;
    }
};

interface AlarmModalProps {
    visible: boolean;
    onClose: () => void;
}

const DAY_LABELS = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
const DAY_FULL_LABELS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

// Generate arrays for scroll pickers
const HOURS = Array.from({ length: 12 }, (_, i) => i + 1); // 1-12
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

// ======================== WHEEL PICKER ========================
const WheelPicker: React.FC<{
    data: number[];
    selectedIndex: number;
    onValueChange: (index: number) => void;
    formatValue?: (val: number) => string;
    primaryColor: string;
    label: string;
    textSecondaryColor: string;
}> = ({ data, selectedIndex, onValueChange, formatValue, primaryColor, textSecondaryColor, label }) => {
    const scrollRef = useRef<ScrollView>(null);
    const initialIndex = useRef(selectedIndex);
    const positioned = useRef(false);

    const select = (index: number) => {
        const clamped = Math.max(0, Math.min(data.length - 1, index));
        onValueChange(clamped);
        scrollRef.current?.scrollTo({ y: clamped * ITEM_HEIGHT, animated: false });
    };
    const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        if (!positioned.current) return;
        const index = Math.round(event.nativeEvent.contentOffset.y / ITEM_HEIGHT);
        onValueChange(Math.max(0, Math.min(index, data.length - 1)));
    };

    return (
        <View style={[pickerStyles.wheelContainer, { height: PICKER_HEIGHT }]} accessible
            accessibilityRole="adjustable" accessibilityLabel={label}
            accessibilityValue={{ min: data[0], max: data[data.length - 1], now: data[selectedIndex] }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={({ nativeEvent }) => select(selectedIndex + (nativeEvent.actionName === 'increment' ? 1 : -1))}>
            <ScrollView
                ref={scrollRef}
                showsVerticalScrollIndicator={false}
                snapToInterval={ITEM_HEIGHT}
                decelerationRate="fast"
                nestedScrollEnabled={true}
                onScroll={handleScroll}
                scrollEventThrottle={16}
                onContentSizeChange={() => {
                    if (positioned.current) return;
                    positioned.current = true;
                    scrollRef.current?.scrollTo({ y: initialIndex.current * ITEM_HEIGHT, animated: false });
                }}
                contentContainerStyle={{ paddingVertical: (PICKER_HEIGHT - ITEM_HEIGHT) / 2 }}
            >
                {data.map((item, index) => {
                    const isSelected = index === selectedIndex;
                    const distance = Math.abs(index - selectedIndex);
                    const displayValue = formatValue ? formatValue(item) : item.toString();
                    const opacity = distance === 0 ? 1 : distance === 1 ? 0.78 : 0.45;

                    return (
                        <TouchableOpacity key={item} onPress={() => select(index)} style={[pickerStyles.wheelItem, { height: ITEM_HEIGHT }]}>
                            <Text
                                style={[
                                    pickerStyles.wheelItemText,
                                    {
                                        color: isSelected ? primaryColor : textSecondaryColor,
                                        opacity,
                                        fontSize: isSelected ? 44 : 26,
                                        fontWeight: isSelected ? '500' : '400',
                                    },
                                ]}
                            >
                                {displayValue}
                            </Text>
                        </TouchableOpacity>
                    );
                })}
            </ScrollView>
        </View>
    );
};

function nextOccurrence(alarm: Alarm) {
    return Math.min((alarm.enabled && alarm.nextFireTime) || Infinity, alarm.snoozeAt || Infinity);
}

// ======================== ALARM LIST ITEM ========================
const AlarmListItem: React.FC<{
    alarm: Alarm;
    theme: Theme;
    upcoming: boolean;
    onToggle: () => void;
    onPress: () => void;
    onDelete: () => void;
    busy: boolean;
    now: number;
}> = ({ alarm, theme, upcoming, onToggle, onPress, onDelete, busy, now }) => {
    const { colors } = theme;
    const chrome = getThemeChrome(theme);
    const hour12 = alarm.hour === 0 ? 12 : alarm.hour > 12 ? alarm.hour - 12 : alarm.hour;
    const ampm = alarm.hour < 12 ? 'a.m.' : 'p.m.';
    const minuteStr = alarm.minute.toString().padStart(2, '0');
    const hasDays = alarm.days.some(d => d);
    const next = nextOccurrence(alarm);

    const getDaysLabel = () => {
        if (!hasDays) {
            // show next fire date
            if (!alarm.enabled || !alarm.nextFireTime) return 'Una sola vez';
            const target = new Date(alarm.nextFireTime);
            const dayNames = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
            const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
            return `${dayNames[target.getDay()]}, ${target.getDate()} ${months[target.getMonth()]}`;
        }
        const allDays = alarm.days.every(d => d);
        if (allDays) return 'Todos los días';
        const weekdays = alarm.days[1] && alarm.days[2] && alarm.days[3] && alarm.days[4] && alarm.days[5] && !alarm.days[0] && !alarm.days[6];
        if (weekdays) return 'Lun a Vie';
        const weekend = alarm.days[0] && alarm.days[6] && !alarm.days[1] && !alarm.days[2] && !alarm.days[3] && !alarm.days[4] && !alarm.days[5];
        if (weekend) return 'Fines de semana';
        return alarm.days.map((d, i) => d ? DAY_LABELS[i] : null).filter(Boolean).join(' ');
    };

    return (
        <View style={[styles.alarmItem, { backgroundColor: colors.surface, borderColor: upcoming ? colors.primary : chrome.border }]}>
            <TouchableOpacity style={styles.alarmItemLeft} accessibilityRole="button"
                onPress={onPress}
                onLongPress={() => {
                    Alert.alert(
                        'Eliminar alarma',
                        `¿Eliminar la alarma de las ${hour12}:${minuteStr} ${ampm}?`,
                        [
                            { text: 'Cancelar', style: 'cancel' },
                            { text: 'Eliminar', style: 'destructive', onPress: onDelete },
                        ]
                    );
                }}
                activeOpacity={0.7}
            >
                {upcoming && <View style={styles.nextRow}>
                    <Ionicons name="alarm-outline" size={16} color={colors.text} />
                    <Text style={[styles.nextLabel, { color: colors.text }]}>Próxima alarma</Text>
                </View>}
                <View style={styles.alarmTimeRow}>
                    <Text style={[styles.alarmTime, { color: alarm.enabled ? colors.text : colors.textSecondary }]}>
                        {hour12}:{minuteStr}
                    </Text>
                    <Text style={[styles.alarmAmPm, { color: alarm.enabled ? colors.text : colors.textSecondary }]}>
                        {ampm}
                    </Text>
                </View>
                <View style={styles.alarmMetaRow}>
                    {alarm.name ? (
                        <Text style={[styles.alarmName, { color: colors.textSecondary }]} numberOfLines={1}>
                            {alarm.name} • {getDaysLabel()}
                        </Text>
                    ) : (
                        <Text style={[styles.alarmDays, { color: colors.textSecondary }]}>
                            {getDaysLabel()}
                        </Text>
                    )}
                </View>
                {Number.isFinite(next) && (
                    <Text style={[styles.alarmDays, { color: colors.textSecondary }]}>
                        {formatAlarmCountdown(next, now)} · {new Date(next).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </Text>
                )}
                {Boolean(alarm.schedulingError) && <Text style={[styles.alarmDays, { color: colors.textSecondary }]}>Pendiente de permiso o programación</Text>}
            </TouchableOpacity>
            <Switch accessibilityLabel={`${alarm.enabled ? 'Desactivar' : 'Activar'} alarma de las ${hour12}:${minuteStr} ${ampm}`}
                value={alarm.enabled}
                disabled={busy}
                onValueChange={onToggle}
                thumbColor={alarm.enabled ? colors.primary : colors.textSecondary}
                trackColor={{ false: chrome.border, true: chrome.primarySoft }}
            />
        </View>
    );
};

// ======================== MAIN ALARM MODAL ========================
export const AlarmModal: React.FC<AlarmModalProps> = ({ visible, onClose }) => {
    const { currentTheme } = useThemeStore();
    const { alarms, busyIds, addAlarm, updateAlarm, deleteAlarm, toggleAlarm } = useAlarmStore();
    const [saving, setSaving] = useState(false);
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!visible) return;
        setNow(Date.now());
        const interval = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(interval);
    }, [visible]);
    const { playlists, fetchPlaylists } = useLibraryStore();
    const { appMode } = useConfigStore();
    const localPlaylists = useLocalPlaylistStore(state => state.playlists);
    const loadLocalPlaylists = useLocalPlaylistStore(state => state.loadPlaylists);
    const customPlaylistImages = useLibraryStore(state => state.customPlaylistImages);
    const alarmListScroll = useRef<ScrollView>(null);
    const lastDraftRef = useRef<AlarmFormState | null>(null);
    const wasVisibleRef = useRef(false);

    // "list" = alarm list, "edit" = create/edit form
    const [screen, setScreen] = useState<'list' | 'edit'>('list');
    const [editingAlarmId, setEditingAlarmId] = useState<string | null>(null);

    // ---- Edit form state using reducer to prevent cascading re-renders ----
    // Use stable initial state to prevent re-initialization
    const [formState, dispatch] = useReducer(alarmFormReducer, DEFAULT_FORM_STATE);

    // Destructure form state for convenience - these trigger re-renders when changed
    const {
        hourIndex: selectedHourIndex,
        minuteIndex: selectedMinuteIndex,
        isAM,
        days: selectedDays,
        name: alarmName,
        mode: selectedMode,
        playlistId: selectedPlaylistId,
        soundEnabled,
        snoozeEnabled,
        snoozeMinutes,
        vibrationEnabled,
    } = formState;

    // Individual setters that dispatch to reducer - ensure stable references
    const setSelectedHourIndex = useCallback((val: number) => {
        dispatch({ type: 'SET_HOUR', payload: val });
    }, []);
    const setSelectedMinuteIndex = useCallback((val: number) => {
        dispatch({ type: 'SET_MINUTE', payload: val });
    }, []);
    const setIsAM = useCallback((val: boolean) => {
        dispatch({ type: 'SET_AM', payload: val });
    }, []);
    const setSelectedDays = useCallback((val: boolean[]) => {
        dispatch({ type: 'SET_DAYS', payload: val });
    }, []);
    const setAlarmName = useCallback((val: string) => {
        dispatch({ type: 'SET_NAME', payload: val });
    }, []);
    const setSelectedMode = useCallback((val: AlarmMode) => {
        dispatch({ type: 'SET_MODE', payload: val });
    }, []);
    const setSelectedPlaylistId = useCallback((val: string | undefined) => {
        dispatch({ type: 'SET_PLAYLIST', payload: val });
    }, []);
    const setSoundEnabled = useCallback((val: boolean) => {
        dispatch({ type: 'SET_SOUND', payload: val });
    }, []);
    const setSnoozeEnabled = useCallback((val: boolean) => {
        dispatch({ type: 'SET_SNOOZE', payload: val });
    }, []);
    const setSnoozeMinutes = useCallback((val: number) => {
        dispatch({ type: 'SET_SNOOZE_MINUTES', payload: val });
    }, []);
    const setVibrationEnabled = useCallback((val: boolean) => {
        dispatch({ type: 'SET_VIBRATION', payload: val });
    }, []);

    // Sort alarms by time
    const sortedAlarms = useMemo(() => {
        return [...alarms].sort((a, b) => {
            const aMin = a.hour * 60 + a.minute;
            const bMin = b.hour * 60 + b.minute;
            return aMin - bMin;
        });
    }, [alarms]);

    // Fixed: Only fetch playlists when first becoming visible, don't reset edit state
    useEffect(() => {
        if (visible && !wasVisibleRef.current) {
            if (appMode === 'local') {
                loadLocalPlaylists();
            } else {
                fetchPlaylists();
            }
        }
        wasVisibleRef.current = visible;
    }, [visible, appMode, fetchPlaylists, loadLocalPlaylists]);

    // Track last draft for create form - update ref when form changes
    useEffect(() => {
        lastDraftRef.current = formState;
    }, [formState]);

    const openCreateForm = () => {
        setEditingAlarmId(null);
        const draft = lastDraftRef.current ?? { ...DEFAULT_FORM_STATE };
        dispatch({ type: 'SET_ALL', payload: draft });
        setScreen('edit');
    };

    const openEditForm = (alarm: Alarm) => {
        setEditingAlarmId(alarm.id);
        let h = alarm.hour;
        const am = h < 12;
        if (h === 0) h = 12;
        else if (h > 12) h -= 12;

        // Batch all state updates in a single dispatch to prevent cascading re-renders
        dispatch({
            type: 'SET_ALL',
            payload: {
                hourIndex: h - 1,
                minuteIndex: alarm.minute,
                isAM: am,
                days: [...alarm.days],
                name: alarm.name,
                mode: alarm.mode,
                playlistId: alarm.playlistId,
                snoozeEnabled: alarm.snoozeEnabled,
                snoozeMinutes: alarm.snoozeMinutes,
                vibrationEnabled: alarm.vibrationEnabled,
                soundEnabled: alarm.soundEnabled !== false,
            },
        });
        setScreen('edit');
    };

    const handleSave = async () => {
        if (saving) return;
        // Check permissions first on Android
        if (Platform.OS === 'android' && AlarmModule?.checkAllAlarmPermissions) {
            try {
                const permissions = await AlarmModule.checkAllAlarmPermissions();

                if (!permissions.areNotificationsEnabled) {
                    Alert.alert('Permisos de notificación',
                        'Las notificaciones están desactivadas. La alarma necesita notificaciones para funcionar.',
                        [
                            { text: 'Cancelar', style: 'cancel' },
                            { text: 'Abrir Configuración', onPress: () => require('react-native').Linking.openSettings() },
                        ]
                    );
                    return;
                }
                if (!permissions.canScheduleExactAlarms) {
                    Alert.alert('Permiso de alarma exacta',
                        'Necesitas permitir "Alarmas y recordatorios" en la configuración.',
                        [
                            { text: 'Cancelar', style: 'cancel' },
                            { text: 'Abrir Configuración', onPress: () => AlarmModule.openExactAlarmSettings?.().catch(console.warn) },
                        ]
                    );
                    return;
                }
                if (!permissions.canUseFullScreenIntent) {
                    Alert.alert('Permiso de pantalla completa',
                        'Activa el permiso de "Pantalla completa" para que la alarma despierte tu teléfono.',
                        [
                            { text: 'Cancelar', style: 'cancel' },
                            { text: 'Activar', onPress: () => AlarmModule.requestFullScreenIntentPermission().catch(console.warn) },
                        ]
                    );
                    return;
                }
                if (!permissions.isIgnoringBatteryOptimizations) {
                    Alert.alert('Optimización de batería',
                        'Samsung puede detener la alarma. Desactiva la optimización de batería.\n\nToca "Permitir" en el siguiente diálogo.',
                        [
                            { text: 'Omitir', style: 'cancel', onPress: () => proceedWithSave() },
                            {
                                text: 'Desactivar', onPress: async () => {
                                    try { await AlarmModule.requestBatteryOptimizationExemption(); } catch { }
                                    proceedWithSave();
                                }
                            },
                        ]
                    );
                    return;
                }
            } catch {
                Alert.alert('No se pudieron verificar los permisos', 'Inténtalo de nuevo antes de guardar la alarma.');
                return;
            }
        }
        proceedWithSave();
    };

    const proceedWithSave = async () => {
        if (saving) return;
        setSaving(true);
        let hours24 = HOURS[selectedHourIndex];
        if (isAM) {
            if (hours24 === 12) hours24 = 0;
        } else {
            if (hours24 !== 12) hours24 += 12;
        }

        const alarmData = {
            hour: hours24,
            minute: MINUTES[selectedMinuteIndex],
            days: selectedDays,
            enabled: true,
            name: alarmName,
            mode: selectedMode,
            playlistId: selectedPlaylistId,
            snoozeEnabled,
            snoozeMinutes,
            vibrationEnabled,
            soundEnabled,
        };

        try {
            const saved = editingAlarmId
                ? await updateAlarm(editingAlarmId, alarmData)
                : await addAlarm(alarmData);
            if (!saved) return;
            dispatch({ type: 'RESET' });
            setScreen('list');
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteAlarm = (id: string) => {
        deleteAlarm(id);
    };

    const toggleDay = (index: number) => {
        const newDays = [...selectedDays];
        newDays[index] = !newDays[index];
        setSelectedDays(newDays);
    };

    const getSelectedDaysText = () => {
        const activeDays = selectedDays.map((active, i) => active ? DAY_FULL_LABELS[i] : null).filter(Boolean);
        if (activeDays.length === 0) return 'Una sola vez';
        if (activeDays.length === 7) return 'Todos los días';
        if (activeDays.length === 5 && !selectedDays[0] && !selectedDays[6]) return 'Lun a Vie';
        if (activeDays.length === 2 && selectedDays[0] && selectedDays[6]) return 'Fines de semana';
        return `Cada ${activeDays.join(', ')}`;
    };

    const getModeLabel = () => {
        if (selectedMode === 'radio') return 'Radio según la hora';
        if (selectedMode === 'all_random') {
            if (appMode === 'local') return 'Tu música local';
            return 'Toda la música (Aleatorio)';
        }
        if (selectedMode === 'playlist' && selectedPlaylistId) {
            const sourcePlaylists = appMode === 'local'
                ? localPlaylists.map((pl) => ({ id: pl.id, name: pl.name }))
                : playlists;
            const pl = sourcePlaylists.find(p => p.id === selectedPlaylistId);
            return pl ? pl.name : 'Seleccionar playlist';
        }
        return 'Seleccionar playlist';
    };

    const playlistOptions = useMemo(() => {
        if (appMode === 'local') {
            return localPlaylists.map((pl) => ({
                id: pl.id,
                name: pl.name,
                coverArt: pl.coverArtUri ?? undefined,
            }));
        }
        return playlists;
    }, [appMode, localPlaylists, playlists]);

    const colors = currentTheme.colors;
    const chrome = getThemeChrome(currentTheme);
    const upcomingAlarm = sortedAlarms.reduce<Alarm | undefined>((first, alarm) =>
        nextOccurrence(alarm) < (first ? nextOccurrence(first) : Infinity) ? alarm : first, undefined);

    const renderPlaylistPicker = (options: AlarmPlaylistChoice[], selectedId: string | undefined,
        select: (playlist: AlarmPlaylistChoice) => void, disabled = false) => (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.playlistScrollRow} contentContainerStyle={styles.playlistScrollContent}>
            {options.map(playlist => {
                const selected = selectedId === playlist.id;
                const cover = resolvePlaylistCoverUri(playlist.id, customPlaylistImages[playlist.id], playlist.coverArt);
                return (
                    <TouchableOpacity key={playlist.id}
                        style={[styles.playlistCard, { borderColor: selected ? colors.primary : 'transparent', backgroundColor: chrome.mutedSurface }]}
                        accessibilityRole="button" accessibilityLabel={playlist.name} accessibilityState={{ selected, disabled }}
                        disabled={disabled} onPress={() => select(playlist)}>
                        {cover ? <Image source={{ uri: cover }} style={styles.playlistCardImage} /> : (
                            <View style={[styles.playlistCardPlaceholder, { backgroundColor: chrome.primarySoft }]}>
                                <Ionicons name="musical-notes" size={24} color={colors.primary} />
                            </View>
                        )}
                        <Text style={[styles.playlistCardName, { color: selected ? colors.primary : colors.text }]} numberOfLines={2}>{playlist.name}</Text>
                        {selected && (
                            <View style={[styles.playlistCardCheck, { backgroundColor: colors.primary }]}>
                                <Ionicons name="checkmark" size={12} color={chrome.onPrimary} />
                            </View>
                        )}
                    </TouchableOpacity>
                );
            })}
        </ScrollView>
    );

    const alarmList = sortedAlarms.map(alarm => (
        <AlarmListItem
            key={alarm.id}
            alarm={alarm}
            theme={currentTheme}
            upcoming={alarm.id === upcomingAlarm?.id}
            busy={busyIds.includes(alarm.id)}
            now={now}
            onToggle={() => toggleAlarm(alarm.id)}
            onPress={() => openEditForm(alarm)}
            onDelete={() => handleDeleteAlarm(alarm.id)}
        />
    ));

    const renderListScreen = () => (
        <>
            <View style={[styles.listHeader, { backgroundColor: chrome.elevatedSurface }]}>
                <TouchableOpacity onPress={onClose} style={styles.iconButton} accessibilityRole="button" accessibilityLabel="Cerrar alarmas">
                    <Ionicons name="chevron-back" size={24} color={colors.text} />
                </TouchableOpacity>
                <Text accessibilityRole="header" style={[styles.listTitle, { color: colors.text }]}>Alarmas</Text>
                {!iosMusicAlarm && sortedAlarms.length > 0 && (
                    <TouchableOpacity onPress={openCreateForm} style={[styles.iconButton, { backgroundColor: colors.primary }]}
                        accessibilityRole="button" accessibilityLabel="Crear alarma">
                        <Ionicons name="add" size={24} color={chrome.onPrimary} />
                    </TouchableOpacity>
                )}
            </View>

            {iosMusicAlarm ? (
                <ScrollView ref={alarmListScroll} style={styles.alarmListScroll} contentContainerStyle={styles.alarmListContent}>
                    <IOSMusicAlarmPanel theme={currentTheme} cloudMode={appMode === 'cloud'}
                        renderPlaylists={(selected, busy) => playlists.length > 0 && renderPlaylistPicker(playlists, selected, prepareMusicAlarm, busy)}
                        refreshPlaylist={prepareMusicAlarm}
                        revealGuide={offset => alarmListScroll.current?.scrollTo({ y: offset, animated: true })} />
                    <Text accessibilityRole="header" style={[styles.editTitle, { color: colors.text }]}>Avisos por notificación</Text>
                    {alarmList}
                    <TouchableOpacity onPress={openCreateForm} accessibilityRole="button"
                        style={[styles.action, { backgroundColor: colors.primary }]}>
                        <Ionicons name="add" size={20} color={chrome.onPrimary} />
                        <Text style={[styles.actionText, { color: chrome.onPrimary }]}>Crear aviso</Text>
                    </TouchableOpacity>
                </ScrollView>
            ) : sortedAlarms.length === 0 ? (
                <View style={styles.emptyContainer}>
                    <View style={[styles.emptyPanel, { backgroundColor: chrome.elevatedSurface, borderColor: chrome.border }]}>
                        <Ionicons name="alarm-outline" size={44} color={colors.text} />
                        <Text style={[styles.emptyTitle, { color: colors.text }]}>Sin alarmas</Text>
                        <TouchableOpacity onPress={openCreateForm} accessibilityRole="button"
                            style={[styles.action, { backgroundColor: colors.primary }]}>
                            <Ionicons name="add" size={20} color={chrome.onPrimary} />
                            <Text style={[styles.actionText, { color: chrome.onPrimary }]}>Crear alarma</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            ) : (
                <ScrollView
                    style={styles.alarmListScroll}
                    contentContainerStyle={styles.alarmListContent}
                    showsVerticalScrollIndicator={false}
                >
                    {alarmList}
                </ScrollView>
            )}
        </>
    );

    // ======================== EDIT SCREEN ========================
    const renderEditScreen = () => (
        <>
            <View style={[styles.listHeader, { backgroundColor: chrome.elevatedSurface }]}>
                <TouchableOpacity style={styles.iconButton} accessibilityRole="button" accessibilityLabel="Cancelar"
                    onPress={() => { dispatch({ type: 'RESET' }); setScreen('list'); }}>
                    <Ionicons name="chevron-back" size={24} color={colors.text} />
                </TouchableOpacity>
                <Text accessibilityRole="header" style={[styles.editTitle, { color: colors.text }]}>
                    {editingAlarmId ? 'Editar alarma' : 'Nueva alarma'}
                </Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={saving ? 'Guardando' : 'Guardar'}
                    style={[styles.action, { backgroundColor: colors.primary }]} onPress={handleSave} disabled={saving}>
                    <Text style={[styles.actionText, { color: chrome.onPrimary }]}>{saving ? 'Guardando…' : 'Guardar'}</Text>
                </TouchableOpacity>
            </View>

            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                style={styles.keyboardAvoider}
            >
                <ScrollView
                    style={styles.scrollContainer}
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={styles.scrollContentContainer}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="on-drag"
                    contentInsetAdjustmentBehavior="never"
                >
                    {/* Time Picker */}
                    <View style={[pickerStyles.timePickerArea, { backgroundColor: chrome.elevatedSurface, borderColor: chrome.border }]}>
                        <Text style={[styles.nextLabel, { color: colors.textSecondary }]}>Hora de la alarma</Text>
                        <View style={pickerStyles.timePickerRow}>
                            <WheelPicker
                                data={HOURS}
                                selectedIndex={selectedHourIndex}
                                onValueChange={setSelectedHourIndex}
                                formatValue={(v) => v.toString()}
                                primaryColor={colors.text}
                                label="Hora"
                                textSecondaryColor={colors.textSecondary}
                            />
                            <Text style={[pickerStyles.colonText, { color: colors.text }]}>:</Text>
                            <WheelPicker
                                data={MINUTES}
                                selectedIndex={selectedMinuteIndex}
                                onValueChange={setSelectedMinuteIndex}
                                formatValue={(v) => v.toString().padStart(2, '0')}
                                primaryColor={colors.text}
                                label="Minutos"
                                textSecondaryColor={colors.textSecondary}
                            />
                            <View style={pickerStyles.ampmContainer}>
                                <TouchableOpacity
                                    style={[pickerStyles.ampmButton, isAM && { backgroundColor: colors.primary }]}
                                    accessibilityRole="button" accessibilityState={{ selected: isAM }} onPress={() => setIsAM(true)}
                                >
                                    <Text style={[pickerStyles.ampmText, { color: isAM ? chrome.onPrimary : colors.textSecondary }, isAM && pickerStyles.ampmTextActive]}>a.m.</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={[pickerStyles.ampmButton, !isAM && { backgroundColor: colors.primary }]}
                                    accessibilityRole="button" accessibilityState={{ selected: !isAM }} onPress={() => setIsAM(false)}
                                >
                                    <Text style={[pickerStyles.ampmText, { color: !isAM ? chrome.onPrimary : colors.textSecondary }, !isAM && pickerStyles.ampmTextActive]}>p.m.</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>

                    {/* Settings Card */}
                    <View style={[styles.settingsCard, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
                        {/* Days selector */}
                        <View style={styles.settingSection}>
                            <View style={styles.settingRowSpaced}>
                                <Text style={[styles.daysText, { color: colors.textSecondary }]}>{getSelectedDaysText()}</Text>
                                <Ionicons name="calendar-outline" size={20} color={colors.textSecondary} />
                            </View>
                            <View style={styles.daysRow}>
                                {DAY_LABELS.map((label, index) => (
                                    <TouchableOpacity
                                        key={index}
                                        style={[styles.dayChip, selectedDays[index] ? { backgroundColor: colors.primary } : { backgroundColor: 'transparent' }]}
                                        accessibilityRole="button" accessibilityLabel={DAY_FULL_LABELS[index]} accessibilityState={{ selected: selectedDays[index] }}
                                        onPress={() => toggleDay(index)}
                                    >
                                        <Text style={[styles.dayChipText, {
                                            color: selectedDays[index] ? chrome.onPrimary : colors.textSecondary,
                                            fontWeight: selectedDays[index] ? '700' : '500',
                                        }]}>{label}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                        </View>

                        <View style={[styles.divider, { backgroundColor: chrome.border }]} />

                        {/* Name */}
                        <View style={styles.settingSection}>
                            <TextInput
                                style={[styles.nameInput, { color: colors.text, borderBottomColor: chrome.border }]}
                                accessibilityLabel="Nombre de la alarma" placeholder="Nombre de la alarma"
                                placeholderTextColor={colors.textSecondary}
                                value={alarmName}
                                onChangeText={setAlarmName}
                            />
                        </View>

                        <View style={[styles.divider, { backgroundColor: chrome.border }]} />

                        {/* Music */}
                        <View style={styles.settingSection}>
                            <View style={styles.settingRowSpaced}>
                                <View>
                                    <Text style={[styles.settingLabel, { color: colors.text }]}>Música de alarma</Text>
                                    <Text style={[styles.settingSubLabel, { color: colors.textSecondary }]}>{getModeLabel()}</Text>
                                </View>
                                <Switch accessibilityLabel="Música de alarma" value={soundEnabled} onValueChange={setSoundEnabled} thumbColor={soundEnabled ? colors.primary : colors.textSecondary} trackColor={{ false: chrome.border, true: chrome.primarySoft }} />
                            </View>

                            {soundEnabled && (
                                <View style={styles.musicOptions}>
                                    <TouchableOpacity
                                        style={[styles.musicOptionRow, {
                                            backgroundColor: selectedMode === 'all_random' ? chrome.primarySoft : 'transparent',
                                            borderColor: selectedMode === 'all_random' ? colors.primary : chrome.border,
                                        }]}
                                        onPress={() => setSelectedMode('all_random')}
                                    >
                                        <View style={[styles.musicOptionIcon, { backgroundColor: chrome.primarySoft }]}>
                                            <Ionicons name="shuffle" size={20} color={colors.primary} />
                                        </View>
                                        <View style={styles.musicOptionInfo}>
                                            <Text style={[styles.musicOptionTitle, { color: colors.text }]}>
                                                Aleatorio
                                            </Text>
                                            <Text style={[styles.musicOptionSub, { color: colors.textSecondary }]}>
                                                {appMode === 'local'
                                                        ? 'Tu biblioteca del dispositivo'
                                                        : 'Toda tu música'}
                                            </Text>
                                        </View>
                                        {selectedMode === 'all_random' && <Ionicons name="checkmark-circle" size={22} color={colors.primary} />}
                                    </TouchableOpacity>

                                    {(Platform.OS === 'ios' || Platform.OS === 'android' && !isTelevision) && (
                                        <TouchableOpacity accessibilityRole="radio" accessibilityState={{ checked: selectedMode === 'radio' }}
                                            style={[styles.musicOptionRow, {
                                                backgroundColor: selectedMode === 'radio' ? chrome.primarySoft : 'transparent',
                                                borderColor: selectedMode === 'radio' ? colors.primary : chrome.border,
                                            }]}
                                            onPress={() => setSelectedMode('radio')}>
                                            <View style={[styles.musicOptionIcon, { backgroundColor: chrome.primarySoft }]}>
                                                <Ionicons name="radio-outline" size={20} color={colors.primary} />
                                            </View>
                                            <View style={styles.musicOptionInfo}>
                                                <Text style={[styles.musicOptionTitle, { color: colors.text }]}>Radio</Text>
                                                <Text style={[styles.musicOptionSub, { color: colors.textSecondary }]}>Música según la hora de la alarma</Text>
                                            </View>
                                            {selectedMode === 'radio' && <Ionicons name="checkmark-circle" size={22} color={colors.primary} />}
                                        </TouchableOpacity>
                                    )}

                                    <TouchableOpacity
                                        style={[styles.musicOptionRow, {
                                            backgroundColor: selectedMode === 'playlist' ? chrome.primarySoft : 'transparent',
                                            borderColor: selectedMode === 'playlist' ? colors.primary : chrome.border,
                                        }]}
                                        onPress={() => setSelectedMode('playlist')}
                                    >
                                        <View style={[styles.musicOptionIcon, { backgroundColor: chrome.primarySoft }]}>
                                            <Ionicons name="list" size={20} color={colors.primary} />
                                        </View>
                                        <View style={styles.musicOptionInfo}>
                                            <Text style={[styles.musicOptionTitle, { color: colors.text }]}>Playlist</Text>
                                            <Text style={[styles.musicOptionSub, { color: colors.textSecondary }]}>Selecciona una playlist</Text>
                                        </View>
                                        {selectedMode === 'playlist' && <Ionicons name="checkmark-circle" size={22} color={colors.primary} />}
                                    </TouchableOpacity>

                                    {selectedMode === 'playlist' && playlistOptions.length > 0 &&
                                        renderPlaylistPicker(playlistOptions, selectedPlaylistId, playlist => setSelectedPlaylistId(playlist.id))}
                                </View>
                            )}
                        </View>

                        <View style={[styles.divider, { backgroundColor: chrome.border }]} />

                        {/* Vibration */}
                        <View style={styles.settingSection}>
                            <View style={styles.settingRowSpaced}>
                                <Text style={[styles.settingLabel, { color: colors.text }]}>Vibración</Text>
                                <Switch accessibilityLabel="Vibración" value={vibrationEnabled} onValueChange={setVibrationEnabled} thumbColor={vibrationEnabled ? colors.primary : colors.textSecondary} trackColor={{ false: chrome.border, true: chrome.primarySoft }} />
                            </View>
                        </View>

                        <View style={[styles.divider, { backgroundColor: chrome.border }]} />

                        {/* Snooze */}
                        <View style={styles.settingSection}>
                            <View style={styles.settingRowSpaced}>
                                <View>
                                    <Text style={[styles.settingLabel, { color: colors.text }]}>Posponer</Text>
                                    <Text style={[styles.settingSubLabel, { color: colors.textSecondary }]}>{snoozeMinutes} minutos</Text>
                                </View>
                                <Switch accessibilityLabel="Posponer" value={snoozeEnabled} onValueChange={setSnoozeEnabled} thumbColor={snoozeEnabled ? colors.primary : colors.textSecondary} trackColor={{ false: chrome.border, true: chrome.primarySoft }} />
                            </View>
                            {snoozeEnabled && (
                                <View style={styles.snoozeAdjust}>
                                    <TouchableOpacity style={[styles.snoozeBtn, { borderColor: chrome.border }]} accessibilityRole="button" accessibilityLabel="Restar un minuto" onPress={() => setSnoozeMinutes(Math.max(1, snoozeMinutes - 1))}>
                                        <Ionicons name="remove" size={18} color={colors.textSecondary} />
                                    </TouchableOpacity>
                                    <Text style={[styles.snoozeValue, { color: colors.text }]}>{snoozeMinutes} min</Text>
                                    <TouchableOpacity style={[styles.snoozeBtn, { borderColor: chrome.border }]} accessibilityRole="button" accessibilityLabel="Sumar un minuto" onPress={() => setSnoozeMinutes(Math.min(30, snoozeMinutes + 1))}>
                                        <Ionicons name="add" size={18} color={colors.textSecondary} />
                                    </TouchableOpacity>
                                </View>
                            )}
                        </View>
                    </View>

                    {/* Delete button (only when editing) */}
                    {Boolean(editingAlarmId) && (
                        <TouchableOpacity
                            style={styles.deleteButton}
                            onPress={() => {
                                if (editingAlarmId) {
                                    deleteAlarm(editingAlarmId);
                                    dispatch({ type: 'RESET' });
                                    setScreen('list');
                                }
                            }}
                        >
                            <Ionicons name="trash-outline" size={18} color={chrome.danger} />
                            <Text style={[styles.deleteButtonText, { color: chrome.danger }]}>Eliminar alarma</Text>
                        </TouchableOpacity>
                    )}

                    <View style={{ height: 40 }} />
                </ScrollView>
            </KeyboardAvoidingView>
        </>
    );

    return (
        <Modal
            visible={visible}
            animationType="slide"
            transparent={false}
            onRequestClose={() => {
                if (screen === 'edit') { dispatch({ type: 'RESET' }); setScreen('list'); }
                else onClose();
            }}
        >
            {visible && <AlarmSurface theme={currentTheme}>{screen === 'list' ? renderListScreen() : renderEditScreen()}</AlarmSurface>}
        </Modal>
    );
};

// ======================== STYLES ========================
const styles = StyleSheet.create({
    listHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
    listTitle: { flex: 1, fontSize: 26, fontWeight: '700', letterSpacing: -0.7 },
    editTitle: { flex: 1, fontSize: 20, fontWeight: '600' },
    iconButton: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    action: { minHeight: 48, paddingHorizontal: 18, borderRadius: 16, gap: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
    actionText: { fontSize: 16, fontWeight: '700' },
    alarmListScroll: { flex: 1 },
    alarmListContent: { alignSelf: 'center', width: '100%', maxWidth: 620, padding: 16, gap: 12 },
    emptyContainer: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', padding: 20 },
    emptyPanel: { width: '100%', maxWidth: 440, alignItems: 'center', borderRadius: 24, borderWidth: 1, padding: 24, gap: 14 },
    emptyTitle: { fontSize: 24, fontWeight: '600' },
    alarmItem: { flexDirection: 'row', alignItems: 'center', padding: 20, borderRadius: 20, borderWidth: 1 },
    alarmItemLeft: { flex: 1, marginRight: 12, gap: 4 },
    nextRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    nextLabel: { fontSize: 14, fontWeight: '600' },
    alarmTimeRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' },
    alarmTime: { fontSize: 44, fontWeight: '400', letterSpacing: -1.5, fontVariant: ['tabular-nums'] },
    alarmAmPm: { fontSize: 16, marginLeft: 6 },
    alarmMetaRow: { flexDirection: 'row', alignItems: 'center' },
    alarmName: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
    alarmDays: { fontSize: 14 },
    keyboardAvoider: { flex: 1 },
    scrollContainer: { flex: 1 },
    scrollContentContainer: { alignSelf: 'center', width: '100%', maxWidth: 620, padding: 16, gap: 12 },

    // Settings Card
    settingsCard: { borderRadius: 20, borderWidth: 1, overflow: 'hidden' },
    settingSection: { paddingHorizontal: 20, paddingVertical: 16 },
    settingRowSpaced: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 20 },

    daysText: { fontSize: 14, marginBottom: 12 },
    daysRow: { flexDirection: 'row', gap: 4, justifyContent: 'space-between', alignItems: 'center' },
    dayChip: { flex: 1, maxWidth: 46, minHeight: 44, borderRadius: 20, justifyContent: 'center', alignItems: 'center' },
    dayChipText: { fontSize: 14 },

    nameInput: { fontSize: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },

    settingLabel: { fontSize: 16, fontWeight: '500' },
    settingSubLabel: { fontSize: 13, marginTop: 2 },

    musicOptions: { marginTop: 14, gap: 10 },
    musicOptionRow: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 14, borderWidth: 1 },
    musicOptionIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
    musicOptionInfo: { flex: 1 },
    musicOptionTitle: { fontSize: 15, fontWeight: '600' },
    musicOptionSub: { fontSize: 12, marginTop: 2 },

    playlistScrollRow: { marginTop: 12 },
    playlistScrollContent: { gap: 10, paddingVertical: 4 },
    playlistCard: { width: 100, borderRadius: 12, borderWidth: 2, overflow: 'hidden', padding: 6, alignItems: 'center' },
    playlistCardImage: { width: 86, height: 86, borderRadius: 8 },
    playlistCardPlaceholder: { width: 86, height: 86, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
    playlistCardName: { fontSize: 11, fontWeight: '600', marginTop: 6, textAlign: 'center' },
    playlistCardCheck: { position: 'absolute', top: 8, right: 8, width: 20, height: 20, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },

    snoozeAdjust: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 14, gap: 16 },
    snoozeBtn: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
    snoozeValue: { fontSize: 16, fontWeight: '600', minWidth: 60, textAlign: 'center' },

    deleteButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 16, paddingVertical: 14, gap: 8 },
    deleteButtonText: { fontSize: 16, fontWeight: '500' },
});

const pickerStyles = StyleSheet.create({
    timePickerArea: { borderRadius: 20, borderWidth: 1, padding: 16 },
    timePickerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
    wheelContainer: { flexShrink: 1, width: 82, overflow: 'hidden' },
    wheelItem: { justifyContent: 'center', alignItems: 'center' },
    wheelItemText: { fontVariant: ['tabular-nums'] },
    colonText: { fontSize: 48, fontWeight: '200', marginHorizontal: 4, paddingBottom: 4 },
    ampmContainer: { marginLeft: 16, justifyContent: 'center', gap: 8 },
    ampmButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
    ampmText: { fontSize: 18, fontWeight: '400' },
    ampmTextActive: { fontWeight: '600' },
});
