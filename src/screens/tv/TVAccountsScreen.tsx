import React, { useCallback, useEffect } from 'react';
import { BackHandler, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { NavigationContainer, DarkTheme, useFocusEffect } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { TVFocusable } from '../../components/TVFocusable';
import { AppLogo } from '../../components/AppLogo';
import { useTVAccountsStore } from '../../store/tvAccountsStore';
import type { TVRoutes, TVScreenProps } from '../../navigation/tvRoutes';
import { TVConnectScreen } from './TVConnectScreen';
import { TVAction, TVFeedback, TVHeading, TVPage, tv, tvStyles } from './TVUI';

type AccountRoutes = Pick<TVRoutes, 'TVAccounts' | 'TVConnect'>;
const Stack = createNativeStackNavigator<AccountRoutes>();
const navTheme = {
    ...DarkTheme,
    colors: { ...DarkTheme.colors, background: 'transparent', primary: tv.accent, text: tv.text },
};
const sleeves = [
    ['#563839', '#C77F67', '#FFF1DD'],
    ['#30443E', '#83BAA0', '#E7FFEC'],
    ['#4D365C', '#BA95CC', '#F7EAFB'],
    ['#303D59', '#7CA5CB', '#E5F1FF'],
];

function AccountAvatar({ name, index }: { name: string; index: number }) {
    const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toLocaleUpperCase();
    const [backgroundColor, borderColor, color] = sleeves[index % sleeves.length];
    return <View style={[styles.avatar, { backgroundColor }]} importantForAccessibility="no-hide-descendants">
        <View style={[styles.outerGroove, { borderColor }]} />
        <View style={[styles.innerGroove, { borderColor }]}>
            <Text style={[styles.initials, { color }]}>{initials || '♪'}</Text>
        </View>
    </View>;
}

function TVAccountsScreen({ navigation }: TVScreenProps<'TVAccounts'>) {
    const { record, busy, canReturn, error, close, select } = useTVAccountsStore();
    const { width } = useWindowDimensions();
    const tileWidth = width < 800 ? 139 : 161;

    useFocusEffect(useCallback(() => {
        const back = BackHandler.addEventListener('hardwareBackPress', () => {
            if (useTVAccountsStore.getState().busy) return true;
            if (!canReturn) return false;
            close();
            return true;
        });
        return () => back.remove();
    }, [canReturn, close]));

    return <TVPage sidebar={false} preferred={record.accounts.length ? `account/${record.activeId}` : 'account/add'}>
        <LinearGradient colors={['#32262F', '#242129', '#1B181F']} style={styles.stage} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}>
            <View style={styles.brand}>
                <View style={styles.mark}><Ionicons name="disc-outline" color={tv.onAccent} size={24} /></View>
                <Text style={styles.brandName}>Disaylix</Text>
            </View>
            <TVHeading title="¿Quién está escuchando?"
                detail={record.accounts.length ? 'Elige tu cuenta para abrir tu música.' : 'Agrega una cuenta para abrir tu música en esta televisión.'} />
            <View style={styles.tiles}>
                {record.accounts.map((account, index) => (
                    <TVFocusable key={account.id} focusKey={`account/${account.id}`} label={`Entrar con ${account.name}`}
                        onPress={() => { if (!busy) void select(account.id); }} style={[styles.tile, { width: tileWidth }]}>
                        <AccountAvatar name={account.name} index={index} />
                        <Text style={styles.name} numberOfLines={1}>{account.name}</Text>
                        <Text style={styles.subtitle} numberOfLines={1}>{account.subtitle}</Text>
                    </TVFocusable>
                ))}
                <TVFocusable focusKey="account/add" label="Agregar cuenta" onPress={() => { if (!busy) navigation.push('TVConnect'); }}
                    style={[styles.tile, styles.addTile, { width: tileWidth }]}>
                    <View style={styles.addIcon}><Ionicons name="add" size={37} color={tv.accent} /></View>
                    <Text style={styles.name}>Agregar cuenta</Text>
                </TVFocusable>
            </View>
            {busy && <TVFeedback title="Abriendo la cuenta…" busy />}
            {!!error && <Text style={tvStyles.error} accessibilityLiveRegion="polite">{error}</Text>}
            {canReturn && <View style={[tvStyles.row, styles.back]}>
                <TVAction label="Volver" icon="arrow-back" focusKey="account/back" onPress={close} />
            </View>}
        </LinearGradient>
    </TVPage>;
}

export function TVAccountGate({ children }: { children: React.ReactNode }) {
    const { ready, inside, initialize, error, busy } = useTVAccountsStore();
    useEffect(() => { void initialize(); }, [initialize]);

    if (inside) return <>{children}</>;
    if (!ready) return <View style={styles.boot}>
        <AppLogo maxWidth={240} />
        <TVFeedback title={error || 'Cargando cuentas…'} busy={!error} />
        {!!error && <TVFocusable label="Reintentar" hasTVPreferredFocus onPress={() => void initialize()} style={styles.retry}>
            <Text style={styles.name}>Reintentar</Text>
        </TVFocusable>}
    </View>;
    return <SafeAreaProvider>
        <View style={styles.root}>
            <NavigationContainer theme={navTheme}>
                <Stack.Navigator screenOptions={{ headerShown: false, animation: 'none',
                    contentStyle: styles.transparent, gestureEnabled: !busy }}>
                    <Stack.Screen name="TVAccounts" component={TVAccountsScreen} />
                    <Stack.Screen name="TVConnect" component={TVConnectScreen} />
                </Stack.Navigator>
            </NavigationContainer>
        </View>
    </SafeAreaProvider>;
}

const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: tv.background },
    transparent: { backgroundColor: 'transparent' },
    boot: { flex: 1, padding: 28, justifyContent: 'center', alignItems: 'center', gap: 12, backgroundColor: tv.background },
    retry: { padding: 13, backgroundColor: tv.panel },
    stage: { minHeight: 410, borderRadius: 19, borderWidth: 1, borderColor: tv.line, padding: 24, gap: 15 },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    mark: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: tv.accent },
    brandName: { color: tv.text, fontFamily: tv.display, fontSize: 24 },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 13 },
    tile: { minHeight: 163, padding: 9, gap: 6, alignItems: 'center', backgroundColor: tv.panel },
    avatar: { width: 99, height: 99, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
    outerGroove: { position: 'absolute', height: 79, width: 79, borderRadius: 40, borderWidth: 1, opacity: 0.65 },
    innerGroove: { width: 62, height: 62, borderRadius: 31, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    initials: { fontFamily: tv.display, fontSize: 28 },
    name: { color: tv.text, fontSize: 18, fontWeight: '700' },
    subtitle: { alignSelf: 'stretch', color: tv.muted, fontSize: 14, textAlign: 'center' },
    addTile: { backgroundColor: '#28252B' },
    addIcon: { width: 99, height: 99, borderRadius: 15, borderWidth: 1, borderColor: tv.line, alignItems: 'center', justifyContent: 'center' },
    back: { marginTop: 1 },
});
