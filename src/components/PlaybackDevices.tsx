import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Alert } from 'react-native';
import { useThemeStore } from '../store';
import { useDeviceStore } from '../store/deviceStore';
import { useAuthStore } from '../store/authStore';
import { deviceRequest, type PlaybackDevice } from '../api/devices';

function DeviceRow({ device }: { device: PlaybackDevice }) {
  const colors = useThemeStore().currentTheme.colors;
  const [name, setName] = useState(device.name);
  const [busy, setBusy] = useState(false);
  async function update(action: 'rename' | 'transfer' | 'delete') {
    const token = useAuthStore.getState().token;
    if (!token) return;
    setBusy(true);
    try {
      const path = `/v1/devices/${encodeURIComponent(device.deviceId)}`;
      await deviceRequest(token, action === 'transfer' ? `${path}/transfer` : path,
        action === 'rename' ? { name } : action === 'transfer' ? { withPlayback: true } : undefined,
        undefined, action === 'rename' ? 'PATCH' : action === 'delete' ? 'DELETE' : 'POST');
      const { devices } = await deviceRequest(token, '/v1/devices');
      useDeviceStore.setState({ devices });
    } catch (error) { Alert.alert('Dispositivos', (error as Error).message); }
    finally { setBusy(false); }
  }
  return <View style={{ paddingVertical: 12, gap: 8 }}>
    <TextInput accessibilityLabel="Nombre del reproductor" value={name} onChangeText={setName}
      maxLength={80} style={{ color: colors.text, borderBottomWidth: 1, borderColor: colors.textSecondary, padding: 8 }} />
    <Text style={{ color: colors.textSecondary }}>{device.online ? 'Disponible' : 'Sin conexión'}{device.isActive ? ' · Activo' : ''}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      <TouchableOpacity accessibilityRole="button" disabled={busy || !name.trim()} onPress={() => void update('rename')} style={{ padding: 10 }}>
        <Text style={{ color: colors.primary }}>Guardar nombre</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" disabled={busy || !device.online} onPress={() => void update('transfer')} style={{ padding: 10 }}>
        <Text style={{ color: device.online ? colors.primary : colors.textSecondary }}>Reproducir aquí</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => void update('delete')} style={{ padding: 10 }}>
        <Text style={{ color: colors.textSecondary }}>Quitar</Text>
      </TouchableOpacity>
    </View>
  </View>;
}

export function PlaybackDevices() {
  const colors = useThemeStore().currentTheme.colors;
  const { connected, devices, error } = useDeviceStore();
  return <View style={{ paddingVertical: 16 }}>
    <Text style={{ color: colors.text, fontSize: 20, fontWeight: '600' }}>Reproductores</Text>
    <Text style={{ color: colors.textSecondary, marginVertical: 8 }}>
      {connected ? 'Control remoto conectado.' : 'Abre la biblioteca en modo nube para conectar este reproductor.'}
      {' '}Mantén la aplicación abierta para recibir música de Jarvis.
    </Text>
    {error && <Text accessibilityRole="alert" style={{ color: colors.textSecondary }}>{error}</Text>}
    {devices.map(device => <DeviceRow key={device.deviceId} device={device} />)}
  </View>;
}
