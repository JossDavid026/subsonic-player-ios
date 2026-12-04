import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRecapAvailability } from './RecapAvailability';
import { RECAP_RELEASE_DATE, RECAP_RELEASE_TIME, RECAP_YEAR } from './availability';
import { RecapCalendar, RecapCountdown, RecapLaunch } from './RecapLaunch';

export function RecapEntry({ onOpen }: { onOpen: () => void }) {
  const { available, canOpen } = useRecapAvailability();
  const [focused, setFocused] = useState(false);
  const [preview, setPreview] = useState(false);
  const close = () => setPreview(false);
  const open = () => {
    if (!available || !canOpen()) {
      setPreview(true);
      return;
    }
    close();
    onOpen();
  };

  return <>
    <Pressable accessibilityRole="button"
      accessibilityLabel={available ? `Abrir Wrapped ${RECAP_YEAR}` : `Próximamente, Wrapped ${RECAP_YEAR}. Ver cuenta regresiva`}
      accessibilityElementsHidden={preview} aria-hidden={preview}
      importantForAccessibility={preview ? 'no-hide-descendants' : 'auto'}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={open}
      style={({ pressed }) => [styles.entry, focused && styles.focused, pressed && styles.pressed]}>
      <LinearGradient colors={['#231733', '#582842', '#35223D']} start={{ x: 0, y: 1 }} end={{ x: 1, y: 0 }} style={styles.gradient}>
        <View style={styles.top}>
          {available ? <View style={styles.symbol}><Ionicons name="disc-outline" size={31} color="#FFD68F" /></View> : <RecapCalendar />}
          <View style={styles.copy}>
            <Text style={styles.title}>Wrapped {RECAP_YEAR}</Text>
            <Text style={styles.label}>{available ? 'Abrir experiencia' : RECAP_RELEASE_DATE}</Text>
            {!available && <Text style={styles.time}>{RECAP_RELEASE_TIME}</Text>}
          </View>
          <Ionicons name={available ? 'arrow-forward' : 'lock-closed-outline'} size={20} color="#FFD68F" />
        </View>
        {!available && <RecapCountdown />}
      </LinearGradient>
    </Pressable>
    {preview && <Modal visible onRequestClose={close} animationType="none" presentationStyle="fullScreen">
      <RecapLaunch onClose={close} onOpen={open} />
    </Modal>}
  </>;
}

const styles = StyleSheet.create({
  entry: { marginHorizontal: 20, marginBottom: 18, borderRadius: 17, borderWidth: 2, borderColor: '#B98864', overflow: 'hidden' },
  focused: { borderColor: '#FFE6A9' },
  pressed: { opacity: 0.85 },
  gradient: { padding: 12, gap: 11 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  symbol: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E8BE7975', borderRadius: 24 },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 22, fontWeight: '800', color: '#FFF4E6', fontFamily: 'serif' },
  label: { fontSize: 14, fontWeight: '700', color: '#FFD68F' },
  time: { fontSize: 12, color: '#F1DCDE' },
});
