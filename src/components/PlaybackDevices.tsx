import React, { useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, Alert, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store/themeStore';
import { useDeviceStore } from '../store/deviceStore';
import { useAuthStore } from '../store/authStore';
import { deviceRequest, waitForDeviceCommand, type PlaybackDevice } from '../api/devices';
import { getThemeChrome } from '../theme/chrome';
import { InlineNotice, type NoticeTone } from './InlineNotice';

export function iconForDevice(type: string): keyof typeof Ionicons.glyphMap {
  return type === 'tv' ? 'tv-outline' : type === 'computer' ? 'desktop-outline' : 'phone-portrait-outline';
}

type DeviceAction = 'rename' | 'transfer' | 'delete';
type Feedback = { tone: NoticeTone; message: string } | null;

function DeviceRow({ device, current, managing, busy, onAction }: {
  device: PlaybackDevice; current: boolean; managing: boolean; busy: boolean;
  onAction: (device: PlaybackDevice, action: DeviceAction, name?: string) => Promise<boolean>;
}) {
  const theme = useThemeStore(state => state.currentTheme);
  const colors = theme.colors;
  const chrome = getThemeChrome(theme);
  const [name, setName] = useState(device.name);
  const [editing, setEditing] = useState(false);
  const selectDisabled = busy || !device.online || device.isActive;
  const remove = () => Alert.alert('Quitar reproductor',
    `${device.name} dejará de aparecer hasta que vuelva a conectarse.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Quitar', style: 'destructive', onPress: () => void onAction(device, 'delete') },
    ]);

  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: device.isActive ? chrome.border : 'transparent' }]}>
      <View style={styles.header}>
        <View style={[styles.icon, { backgroundColor: chrome.mutedSurface }]}>
          <Ionicons name={iconForDevice(device.type)} size={24} color={colors.text} />
        </View>
        <View style={styles.copy}>
          <Text style={[styles.name, { color: colors.text }]}>{device.name}</Text>
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{current ? 'Este dispositivo · ' : ''}{device.online ? 'Disponible' : 'Sin conexión'}</Text>
          {device.isActive && <Text style={[styles.selected, { color: colors.text }]}>Destino seleccionado</Text>}
        </View>
        {managing && (
          <Pressable
            accessibilityRole="button" accessibilityLabel={editing ? 'Cancelar edición' : `Opciones de ${device.name}`}
            disabled={busy}
            onPress={() => { setName(device.name); setEditing(value => !value); }}
            style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: chrome.pressedSurface }]}
          >
            <Ionicons name={editing ? 'close' : 'ellipsis-horizontal'} size={22} color={colors.textSecondary} />
          </Pressable>
        )}
      </View>
      {!!device.state?.currentSong?.title && (
        <Text style={[styles.song, { color: colors.textSecondary }]} numberOfLines={2}>
          {device.state.isPlaying ? 'Reproduce' : 'En pausa'} · {device.state.currentSong.title}
        </Text>
      )}
      {editing ? (
        <View style={styles.editing}>
          <Text style={[styles.fieldLabel, { color: colors.text }]}>Nombre del reproductor</Text>
          <TextInput
            accessibilityLabel="Nombre del reproductor" value={name} onChangeText={setName}
            maxLength={80} autoFocus editable={!busy}
            style={[styles.input, { color: colors.text, borderColor: chrome.border, backgroundColor: chrome.mutedSurface }]}
          />
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={busy || !name.trim()}
              onPress={async () => { if (await onAction(device, 'rename', name.trim())) setEditing(false); }}
              style={({ pressed }) => [styles.action, { backgroundColor: chrome.mutedSurface, opacity: pressed || busy || !name.trim() ? 0.5 : 1 }]}>
              <Text style={[styles.actionText, { color: colors.text }]}>Guardar nombre</Text>
            </Pressable>
            {!current && <Pressable accessibilityRole="button" disabled={busy} onPress={remove} style={styles.action}>
              <Text style={[styles.actionText, { color: chrome.danger }]}>Quitar</Text>
            </Pressable>}
          </View>
        </View>
      ) : (
        <Pressable accessibilityRole="button"
          accessibilityLabel={device.isActive ? `${device.name}, destino seleccionado` : `Enviar reproducción a ${device.name}`}
          accessibilityState={{ disabled: selectDisabled, selected: device.isActive }}
          disabled={selectDisabled} onPress={() => void onAction(device, 'transfer')}
          style={({ pressed }) => [styles.select, { backgroundColor: chrome.mutedSurface, opacity: pressed || !device.online || busy ? 0.55 : 1 }]}
        >
          <Ionicons name={device.isActive ? 'checkmark-circle-outline' : 'arrow-redo-outline'} size={20} color={colors.text} />
          <Text style={[styles.actionText, { color: colors.text }]}>{device.isActive ? 'Seleccionado' : current ? 'Escuchar en este dispositivo' : 'Enviar aquí'}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function PlaybackDevices({ managing = true }: { managing?: boolean }) {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const { deviceId, devices } = useDeviceStore();
  const token = useAuthStore(state => state.token);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const inFlight = useRef(false);
  const sortedDevices = [...devices].sort((a, b) =>
    Number(b.deviceId === deviceId) - Number(a.deviceId === deviceId) || Number(b.online) - Number(a.online));

  async function update(device: PlaybackDevice, action: DeviceAction, name?: string): Promise<boolean> {
    if (!token || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const path = `/v1/devices/${encodeURIComponent(device.deviceId)}`;
      const result = await deviceRequest(token, action === 'transfer' ? `${path}/transfer` : path,
        action === 'rename' ? { name } : action === 'transfer' ? { withPlayback: true } : undefined,
        undefined, action === 'rename' ? 'PATCH' : action === 'delete' ? 'DELETE' : 'POST');
      if (action === 'transfer' && result.commandId) {
        const confirmation = await waitForDeviceCommand(token, result.commandId);
        setFeedback(confirmation.status === 'completed'
          ? { tone: 'success', message: `${device.name} confirmó la transferencia.` }
          : confirmation.status === 'pending'
            ? { tone: 'warning', message: 'Transferencia enviada. El reproductor todavía no la confirma.' }
            : { tone: 'error', message: confirmation.result?.error || 'La transferencia no se pudo completar.' });
      } else {
        setFeedback({ tone: 'success', message: action === 'rename' ? 'Nombre guardado.'
          : action === 'delete' ? 'Reproductor eliminado de la lista.' : `Destino seleccionado: ${device.name}.` });
      }
      if (useAuthStore.getState().token === token) {
        const refreshed = await deviceRequest(token, '/v1/devices').catch(() => null);
        if (refreshed && useAuthStore.getState().token === token) useDeviceStore.setState({ devices: refreshed.devices });
      }
      return true;
    } catch (error) {
      setFeedback({ tone: 'error', message: error instanceof Error ? error.message : 'No se pudo completar la acción.' });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (!token || !sortedDevices.length) return (
    <View style={[styles.empty, { backgroundColor: chrome.mutedSurface }]}>
      <Ionicons name="radio-outline" size={28} color={theme.colors.textSecondary} />
      <Text style={[styles.name, { color: theme.colors.text }]}>{token ? 'Todavía no hay reproductores' : 'Conecta tus dispositivos'}</Text>
      <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
        {token ? 'Abre Subsonic Player en modo nube con la misma cuenta para verlo aquí.' : 'Inicia sesión en modo nube para enviar música entre tus equipos.'}
      </Text>
    </View>
  );
  return (
    <View style={styles.list}>
      {sortedDevices.map(device => <DeviceRow key={device.deviceId} device={device} current={device.deviceId === deviceId}
        managing={managing} busy={busy} onAction={update} />)}
      {busy && <View accessibilityLiveRegion="polite" style={styles.busy}>
        <ActivityIndicator color={theme.colors.textSecondary} />
        <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>Esperando confirmación…</Text>
      </View>}
      {feedback && <InlineNotice tone={feedback.tone}>{feedback.message}</InlineNotice>}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 12 },
  card: { borderWidth: 1, borderRadius: 20, padding: 16 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  icon: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: 16, lineHeight: 23, fontWeight: '700' },
  meta: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  selected: { fontSize: 12, lineHeight: 18, fontWeight: '600', marginTop: 4 },
  song: { fontSize: 13, lineHeight: 19, marginTop: 12 },
  iconButton: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  editing: { marginTop: 16 },
  fieldLabel: { fontSize: 14, marginBottom: 8 },
  input: { minHeight: 48, fontSize: 16, borderWidth: 1, padding: 12, borderRadius: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  action: { minHeight: 48, padding: 12, borderRadius: 12, justifyContent: 'center' },
  actionText: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  select: { minHeight: 48, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, marginTop: 16 },
  empty: { alignItems: 'center', padding: 24, borderRadius: 20, gap: 10 },
  emptyText: { fontSize: 14, lineHeight: 21, textAlign: 'center' },
  busy: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 8 },
});
