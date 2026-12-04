import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Easing, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { RECAP_RELEASE_AT, RECAP_RELEASE_DATE, RECAP_RELEASE_TIME, RECAP_YEAR, recapTimeLeft } from './availability';
import { useRecapAvailability } from './RecapAvailability';

const gold = '#FFD68F';
const paper = '#FFF4E6';

function useCountdown() {
  const { clock } = useRecapAvailability();
  const [left, setLeft] = useState(() => recapTimeLeft(clock()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (active: boolean) => {
      clearTimeout(timer);
      const now = clock();
      setLeft(recapTimeLeft(now));
      const remaining = RECAP_RELEASE_AT - now.getTime();
      if (active && remaining > 0) timer = setTimeout(() => update(true), remaining % 1000 || 1000);
    };
    update(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
    const listener = AppState.addEventListener('change', state => update(state === 'active'));
    return () => {
      clearTimeout(timer);
      listener.remove();
    };
  }, [clock]);
  return left;
}

export function RecapCountdown({ expanded = false }: { expanded?: boolean }) {
  const { days, hours, minutes, seconds } = useCountdown();
  const units = [[days, 'Días'], [hours, 'Horas'], [minutes, 'Min'], [seconds, 'Seg']] as const;
  const description = `Faltan ${days} días, ${hours} horas, ${minutes} minutos y ${seconds} segundos`;
  return <View accessible accessibilityLabel={description} style={styles.counter}>
    {units.map(([value, unit], index) => <View key={unit} style={[styles.unit, expanded && styles.unitExpanded, index === 3 && styles.secondUnit]}>
      <Text adjustsFontSizeToFit numberOfLines={1} minimumFontScale={0.5}
        style={[styles.digit, expanded && styles.digitExpanded, index === 3 && styles.secondDigit]}>{String(value).padStart(2, '0')}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit style={styles.unitLabel}>{unit}</Text>
    </View>)}
  </View>;
}

export function RecapCalendar({ expanded = false }: { expanded?: boolean }) {
  return <View style={[styles.calendar, expanded && styles.calendarExpanded]} accessible={false}
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <View style={styles.calendarCap}><Text style={styles.calendarMonth}>DIC</Text></View>
    <Text style={[styles.calendarDay, expanded && styles.calendarDayExpanded]} allowFontScaling={false}>05</Text>
  </View>;
}

export function RecapLaunch({ onClose, onOpen }: { onClose: () => void; onOpen?: () => void }) {
  const { available, canOpen } = useRecapAvailability();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const reveal = useRef(new Animated.Value(1)).current;
  const [focused, setFocused] = useState(false);
  const launchReady = available && Boolean(onOpen);

  useEffect(() => {
    if (reducedMotion) {
      reveal.setValue(1);
      return;
    }
    reveal.setValue(0);
    const animation = Animated.timing(reveal, { toValue: 1, duration: 390, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [reducedMotion, reveal]);

  return <LinearGradient colors={['#35182F', '#1B1329', '#100D1A']} style={styles.backdrop}>
    <ScrollView contentContainerStyle={[styles.dialog, { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 }]}>
      <Animated.View style={[styles.ticket, { opacity: reveal, transform: [{ translateY: reveal.interpolate({
        inputRange: [0, 1], outputRange: [16, 0],
      }) }] }]} accessibilityViewIsModal>
        <View style={styles.ticketTop}>
          <RecapCalendar expanded />
          <View style={styles.ticketTitle}>
            <Text style={styles.brand}>SUBSONIC WRAPPED {RECAP_YEAR}</Text>
            <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}
              style={styles.heading}>{available ? 'Llegó el momento' : 'Próximamente'}</Text>
          </View>
        </View>
        <View style={styles.perforation} />
        <Text style={styles.intro}>{available ? 'Tu año en música ya está listo.' : 'Se acerca el momento de volver a vivir tu año en música.'}</Text>
        {!available && <RecapCountdown expanded />}
        <View style={styles.dateBlock}>
          <Ionicons name="calendar-outline" color={gold} size={21} />
          <View style={styles.dateCopy}>
            <Text style={styles.date}>{RECAP_RELEASE_DATE}</Text>
            <Text style={styles.time}>{RECAP_RELEASE_TIME}</Text>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={launchReady ? 'Abrir Wrapped' : 'Volver'}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onPress={() => { if (launchReady && canOpen()) onOpen?.(); else onClose(); }}
          style={({ pressed }) => [styles.action, focused && styles.actionFocused, pressed && { opacity: 0.78 }]}>
          <Text style={styles.actionLabel}>{launchReady ? 'Abrir Wrapped' : 'Volver'}</Text>
          <Ionicons name={launchReady ? 'arrow-forward' : 'chevron-back'} color="#211021" size={19} />
        </Pressable>
      </Animated.View>
    </ScrollView>
  </LinearGradient>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1 },
  dialog: { flexGrow: 1, paddingHorizontal: 16, justifyContent: 'center', alignItems: 'center' },
  ticket: { width: '100%', maxWidth: 510, padding: 18, borderRadius: 20, gap: 19, borderWidth: 1,
    borderColor: '#CF9D68', backgroundColor: '#241629' },
  ticketTop: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  ticketTitle: { flex: 1, minWidth: 0, gap: 5 },
  brand: { color: gold, fontSize: 11, letterSpacing: 1.5, fontWeight: '900' },
  heading: { color: paper, fontFamily: 'serif', fontSize: 35, fontWeight: '700' },
  perforation: { borderBottomWidth: 1, borderStyle: 'dashed', borderRadius: 1, borderColor: '#C48E68A0' },
  intro: { color: '#F1DBDE', fontSize: 16, lineHeight: 23 },
  calendar: { width: 61, borderRadius: 11, overflow: 'hidden', alignItems: 'center', backgroundColor: '#F9D5A1' },
  calendarExpanded: { width: 68 },
  calendarCap: { alignSelf: 'stretch', paddingVertical: 3, alignItems: 'center', backgroundColor: '#872A4B' },
  calendarMonth: { color: '#FFF4E6', fontSize: 11, fontWeight: '900', letterSpacing: 2.4 },
  calendarDay: { color: '#3B1635', fontSize: 35, fontFamily: 'serif', fontWeight: '700', paddingBottom: 3 },
  calendarDayExpanded: { fontSize: 40 },
  counter: { flexDirection: 'row', gap: 6 },
  unit: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: '#BC8D743B', borderRadius: 9, paddingHorizontal: 2,
    minHeight: 49, paddingVertical: 5, alignItems: 'center', justifyContent: 'center', backgroundColor: '#140D1D9C' },
  unitExpanded: { minHeight: 70 },
  secondUnit: { borderColor: '#E5B577', backgroundColor: '#73304E80' },
  digit: { color: paper, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'], textAlign: 'center' },
  digitExpanded: { fontSize: 35 },
  secondDigit: { color: gold },
  unitLabel: { color: '#F0D6D0', fontSize: 10, fontWeight: '700', textAlign: 'center' },
  dateBlock: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dateCopy: { flex: 1 },
  date: { color: paper, fontSize: 15, fontWeight: '800' },
  time: { color: gold, fontSize: 13, marginTop: 2 },
  action: { minHeight: 52, padding: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    borderWidth: 2, borderColor: gold, borderRadius: 10, backgroundColor: gold },
  actionFocused: { borderColor: '#FFFFFF' },
  actionLabel: { color: '#211021', fontWeight: '900', fontSize: 16, flexShrink: 1 },
});
