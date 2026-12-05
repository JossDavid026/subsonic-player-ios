import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { useConfigStore } from '../../store/configStore';
import { useDeviceStore } from '../../store/deviceStore';
import { useTVAccountsStore } from '../../store/tvAccountsStore';
import { AppLogo } from '../../components/AppLogo';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVHeading, TVPage, tv, tvStyles } from './TVUI';

const remoteModes = [
    { id: 'foreground', label: 'App abierta' }, { id: 'playback', label: 'Durante reproducción' },
    { id: 'always', label: 'Siempre disponible' },
] as const;

export function TVSettingsScreen({ navigation }: TVScreenProps<'TVSettings'>) {
    const user = useAuthStore(state => state.user);
    const config = useConfigStore(state => state.serverConfig);
    const theme = useThemeStore();
    const activeAccount = useTVAccountsStore(state => state.record.accounts.find(account => account.id === state.record.activeId));
    const remote = useDeviceStore(state => state.availabilityMode);
    return <TVPage preferred="settings/accounts">
        <TVHeading title="Ajustes" detail="Cuenta, sonido y preferencias de la televisión." />
        <View style={styles.group}>
            <Text style={tvStyles.sectionTitle}>Conexión</Text>
            {!!config && <Text style={tvStyles.body} numberOfLines={1}>{config.url}</Text>}
            <Text style={tvStyles.body} numberOfLines={1}>{activeAccount?.name ?? user?.email ?? 'Cuenta sin vincular'}</Text>
            <View style={tvStyles.row}>
                <TVAction label="Cambiar cuenta" icon="people-outline" focusKey="settings/accounts"
                    onPress={() => useTVAccountsStore.getState().open()} />
                <TVAction label="Conexión y cuenta" icon="server-outline" focusKey="settings/connection"
                    onPress={() => navigation.push('TVConnect', { edit: true })} />
                <TVAction label="Sonido" icon="options-outline" focusKey="settings/sound" onPress={() => navigation.push('TVSound')} />
                <TVAction label="Mi resumen" icon="stats-chart-outline" focusKey="settings/recap" onPress={() => navigation.push('TVRecap')} />
                {user && <TVAction label="Escuchar juntos" icon="people-outline" focusKey="settings/jam"
                    onPress={() => navigation.push('TVJam')} />}
            </View>
        </View>
        <View style={styles.group}>
            <Text style={tvStyles.sectionTitle}>Apariencia</Text>
            <View style={tvStyles.row}>
                {theme.installedThemes.map(item => <TVAction key={item.id} focusKey={`theme/${item.id}`}
                    label={item.name} selected={item.id === theme.currentTheme.id} onPress={() => theme.setTheme(item.id)} />)}
            </View>
        </View>
        {user && <View style={styles.group}>
            <Text style={tvStyles.sectionTitle}>Control remoto</Text>
            <Text style={tvStyles.body}>Elige cuándo la televisión puede recibir órdenes desde tu cuenta.</Text>
            <View style={tvStyles.row}>{remoteModes.map(item => <TVAction key={item.id} label={item.label}
                selected={remote === item.id} focusKey={`remote/${item.id}`}
                onPress={() => useDeviceStore.getState().setAvailabilityMode(item.id)} />)}</View>
        </View>}
        <View style={tvStyles.row}>
            <TVAction label="Acerca de" icon="information-circle-outline" focusKey="settings/about"
                onPress={() => navigation.push('TVAbout')} />
        </View>
    </TVPage>;
}

export function TVAboutScreen({ navigation }: TVScreenProps<'TVAbout'>) {
    return <TVPage sidebar={false} preferred="back">
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <TVHeading title="Acerca de" />
        <View style={styles.logo}><AppLogo maxWidth={320} /></View>
    </TVPage>;
}

const styles = StyleSheet.create({
    group: { backgroundColor: tv.panel, padding: 15, borderRadius: 12, marginBottom: 11, gap: 9 },
    logo: { alignItems: 'center' },
});
