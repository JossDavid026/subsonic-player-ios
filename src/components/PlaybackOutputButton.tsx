import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../store/themeStore';
import { useDeviceStore } from '../store/deviceStore';
import { getThemeChrome } from '../theme/chrome';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { PlaybackDevices, iconForDevice } from './PlaybackDevices';
import { TvRemotePanel } from './TvRemotePanel';

export function PlaybackOutputButton() {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const selected = useDeviceStore(state => state.devices.find(device => device.isActive));
  const [visible, setVisible] = useState(false);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Elegir dónde escuchar"
        onPress={() => setVisible(true)}
        style={({ pressed }) => [styles.trigger, { backgroundColor: pressed ? chrome.pressedSurface : chrome.mutedSurface }]}>
        <Ionicons name={selected ? iconForDevice(selected.type) : 'volume-medium-outline'} size={18} color={theme.colors.textSecondary} />
        <Text style={[styles.label, { color: theme.colors.textSecondary }]} numberOfLines={2}>
          {selected ? `Destino: ${selected.name}` : 'Elegir dónde escuchar'}
        </Text>
        <Ionicons name="chevron-down" size={16} color={theme.colors.textSecondary} />
      </Pressable>
      <Modal visible={visible} transparent animationType={reducedMotion ? 'none' : 'fade'} onRequestClose={() => setVisible(false)}>
        <View style={[styles.backdrop, { backgroundColor: chrome.scrim, paddingLeft: insets.left, paddingRight: insets.right }]}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cerrar selector de salida" onPress={() => setVisible(false)} />
          <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: chrome.sheetSurface, paddingBottom: Math.max(16, insets.bottom) }]}>
            <View style={styles.header}>
              <View style={styles.copy}>
                <Text accessibilityRole="header" style={[styles.title, { color: theme.colors.text }]}>Dónde escuchar</Text>
                <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>Envía la canción al equipo que elijas.</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Cerrar" onPress={() => setVisible(false)} style={styles.close}>
                <Ionicons name="close" size={24} color={theme.colors.text} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
              {visible && <TvRemotePanel />}
              <PlaybackDevices managing={false} />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: { alignSelf: 'flex-start', minHeight: 48, flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12, borderRadius: 14, marginTop: 12, maxWidth: '100%' },
  label: { fontSize: 13, lineHeight: 19, flexShrink: 1 },
  backdrop: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  sheet: { width: '100%', maxWidth: 640, maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 20 },
  copy: { flex: 1 },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 14, lineHeight: 21, marginTop: 6 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 20, paddingBottom: 12 },
});
