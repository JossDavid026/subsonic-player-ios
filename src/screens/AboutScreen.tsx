import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { AppLogo } from '../components/AppLogo';
import { ScreenHeader } from '../components/ScreenHeader';
import type { RootStackParamList } from '../navigation/MobileNavigator';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';

export function AboutScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'About'>) {
  const theme = useThemeStore(state => state.currentTheme);
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.screen, { backgroundColor: getThemeChrome(theme).sheetSurface }]}>
    <ScreenHeader title="Acerca de" onBack={navigation.goBack} />
    <View style={styles.logo}><AppLogo maxWidth={320} /></View>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  logo: { flex: 1, justifyContent: 'center', alignItems: 'center' },
});
