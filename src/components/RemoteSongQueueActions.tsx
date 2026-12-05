import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DeviceRequestError, deviceRequest, waitForDeviceCommand } from '../api/devices';
import { isTelevision } from '../services/television';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { selectPlaybackOutput, useDeviceStore } from '../store/deviceStore';
import { useThemeStore } from '../store/themeStore';
import type { Song } from '../types';
import { InlineNotice } from './InlineNotice';

const actions = [
  { command: 'playNext', icon: 'play-forward', label: 'Reproducir siguiente en la TV' },
  { command: 'enqueue', icon: 'list', label: 'Agregar a la cola de la TV' },
] as const;

type Props = { song: Song; onComplete: () => void };

export function RemoteSongQueueActions({ song, onComplete }: Props) {
  const token = useAuthStore(state => state.token);
  const cloudReady = useConfigStore(state => state.appMode === 'cloud' && state.isConfigured);
  const output = useDeviceStore(selectPlaybackOutput);

  if (!token || !cloudReady || output?.type !== 'tv' || isTelevision || song.id.startsWith('local-') ||
      (Platform.OS !== 'android' && Platform.OS !== 'ios')) return null;

  return <TvQueueActions key={JSON.stringify([token, output.deviceId, song.id])} token={token}
    targetId={output.deviceId} song={song} onComplete={onComplete} />;
}

function TvQueueActions({ token, targetId, song, onComplete }: Props & { token: string; targetId: string }) {
  const { colors } = useThemeStore(state => state.currentTheme);
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const sending = useRef<AbortController | null>(null);

  useEffect(() => () => sending.current?.abort(), []);

  async function send(command: typeof actions[number]['command']) {
    const devices = useDeviceStore.getState();
    if (sending.current || useAuthStore.getState().token !== token || selectPlaybackOutput(devices)?.deviceId !== targetId) return;

    const request = new AbortController();
    sending.current = request;
    setWaiting(true);
    setMessage(null);
    try {
      const { id } = await deviceRequest(token, `/v1/devices/${encodeURIComponent(targetId)}/command`,
        { command, payload: { songs: [song] } }, devices.deviceId ?? undefined, 'POST', 8000, request.signal);
      const result = await waitForDeviceCommand(token, id, 8000, request.signal);
      if (request.signal.aborted || useAuthStore.getState().token !== token) return;

      if (result.status === 'completed') onComplete();
      else if (result.status === 'pending') setMessage('La TV aún no confirmó la orden. Revisa su cola antes de repetirla.');
      else if (result.status === 'expired') setMessage('La orden caducó.');
      else setMessage(result.result?.error || 'La TV no pudo actualizar su cola.');
    } catch (error) {
      if (request.signal.aborted) return;
      setMessage(error instanceof DeviceRequestError && error.code === 'device_offline'
        ? 'La TV está sin conexión. Abre Disaylix en la televisión y vuelve a intentarlo.'
        : 'No se pudo confirmar la orden. Revisa la cola de la TV antes de repetirla.');
    } finally {
      sending.current = null;
      if (!request.signal.aborted) setWaiting(false);
    }
  }

  return (
    <>
      {actions.map(({ command, icon, label }) => (
        <TouchableOpacity key={command} accessibilityRole="button" accessibilityState={{ disabled: waiting }}
          disabled={waiting} style={[styles.option, waiting && styles.waiting]} onPress={() => void send(command)}>
          <Ionicons name={icon} size={24} color={colors.textSecondary} accessible={false} />
          <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        </TouchableOpacity>
      ))}
      {waiting && <InlineNotice>Esperando confirmación de la TV…</InlineNotice>}
      {message && <InlineNotice tone="warning">{message}</InlineNotice>}
    </>
  );
}

const styles = StyleSheet.create({
  option: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, minHeight: 48, gap: 16 },
  label: { fontSize: 16, flexShrink: 1 },
  waiting: { opacity: 0.55 },
});
