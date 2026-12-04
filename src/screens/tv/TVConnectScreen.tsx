import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import QRCode from 'react-native-qrcode-svg';
import { authApi } from '../../api/auth';
import { subsonicApi } from '../../api/subsonic';
import { TvPairingService } from '../../services/TvPairingService';
import { useIsFocused, usePreventRemove } from '@react-navigation/native';
import { ServerConfigService } from '../../services/ServerConfigService';
import { useTVAccountsStore, type TVLinkedAccount } from '../../store/tvAccountsStore';
import { useConfigStore } from '../../store/configStore';
import { useLibraryStore } from '../../store/libraryStore';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, tv, tvStyles } from './TVUI';

type PairingStatus = 'starting' | 'waiting' | 'approved' | 'denied' | 'expired' | 'error';
const pairingCopy: Record<PairingStatus, string> = {
    starting: 'Generando el código…',
    waiting: 'Confirma la vinculación en tu celular.',
    approved: 'Vinculación aprobada. Cargando tu cuenta…',
    denied: 'La vinculación se rechazó desde el celular.',
    expired: 'El código caducó.',
    error: 'No se pudo vincular la cuenta.',
};

function ConnectionField({ label, ...props }: TextInputProps & { label: string }) {
    const [focused, setFocused] = useState(false);
    return <View>
        <Text style={tvStyles.fieldLabel}>{label}</Text>
        <TextInput {...props} accessibilityLabel={label} style={[tvStyles.input, focused && styles.focused]}
            placeholderTextColor={tv.muted} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            autoCapitalize="none" autoCorrect={false} />
    </View>;
}

export function TVConnectScreen({ navigation, route }: TVScreenProps<'TVConnect'>) {
    const existing = useConfigStore(state => state.serverConfig);
    const editing = Boolean(route.params?.edit && existing);
    const focused = useIsFocused();
    const accountBusy = useTVAccountsStore(state => state.busy);
    usePreventRemove(accountBusy, () => {});
    const [method, setMethod] = useState<'link' | 'manual'>(editing ? 'manual' : 'link');
    const [pairingCode, setPairingCode] = useState('');
    const [status, setStatus] = useState<PairingStatus>('starting');
    const [attempt, setAttempt] = useState(0);
    const [linked, setLinked] = useState<TVLinkedAccount>();
    const [name, setName] = useState('');
    const [url, setUrl] = useState(editing ? existing?.url ?? '' : '');
    const [username, setUsername] = useState(editing ? existing?.username ?? '' : '');
    const [password, setPassword] = useState('');
    const [legacy, setLegacy] = useState(editing ? Boolean(existing?.useLegacyAuth) : false);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (method !== 'link' || editing || !focused) return;
        let current = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopWaiting: (() => void) | undefined;
        setPairingCode('');
        setStatus('starting');
        const delay = (milliseconds: number) => new Promise<void>(resolve => {
            stopWaiting = resolve;
            timer = setTimeout(resolve, milliseconds);
        });
        const pair = async () => {
            try {
                const offer = await authApi.startTvPairing(Platform.OS === 'android' ? 'Televisión Android' : 'Televisión');
                if (!current) return;
                setPairingCode(offer.userCode);
                setStatus('waiting');
                const expires = Date.now() + offer.expiresInSeconds * 1000;
                while (current && Date.now() < expires) {
                    await delay(Math.min(expires - Date.now(), Math.max(2, offer.intervalSeconds) * 1000));
                    if (!current || Date.now() >= expires) break;
                    const result = await authApi.pollTvPairing(offer.deviceCode);
                    if (!current) return;
                    if (result.status === 'pending') continue;
                    if (result.status === 'approved') {
                        setStatus('approved');
                        const linked = { user: result.user, token: result.token };
                        const remote = await authApi.getNavidromeCredentials(result.token).catch(() => null);
                        if (!current) return;
                        setLinked(linked);
                        if (remote?.credentials) {
                            try {
                                await useTVAccountsStore.getState().add(remote.credentials, undefined, linked);
                                return;
                            } catch (failure) {
                                if (current) setError(failure instanceof Error ? failure.message : 'Revisa la conexión de tu servidor.');
                            }
                        }
                        if (current) setMethod('manual');
                        return;
                    }
                    setStatus(result.status === 'denied' ? 'denied' : 'expired');
                    return;
                }
                if (current) setStatus('expired');
            } catch {
                if (current) setStatus('error');
            }
        };
        void pair();
        return () => { current = false; clearTimeout(timer); stopWaiting?.(); };
    }, [method, attempt, editing, focused]);

    const save = async () => {
        if (saving || accountBusy) return;
        const address = url.trim();
        const login = username.trim();
        const sameConnection = editing && address.replace(/\/+$/, '') === existing?.url.replace(/\/+$/, '') && login === existing.username;
        const secret = password || (sameConnection ? existing?.password : '') || '';
        const validation = ServerConfigService.validate({ url: address, username: login, password: secret, useLegacyAuth: legacy });
        if (!validation.config) { setError(validation.error || 'Completa la dirección, el usuario y la contraseña.'); return; }
        const config = validation.config;
        if (editing && (config.url !== existing?.url || config.username !== existing?.username)) {
            setError('Agrega una cuenta desde Ajustes para usar otro servidor o usuario.');
            return;
        }
        Keyboard.dismiss();
        setSaving(true);
        setError('');
        if (!editing) {
            try { await useTVAccountsStore.getState().add(config, name, linked); }
            catch (failure) { setError(failure instanceof Error ? failure.message : 'No se pudo agregar la cuenta.'); }
            finally { setSaving(false); }
            return;
        }
        const success = await useConfigStore.getState().saveConfig(config);
        setSaving(false);
        if (!success) {
            if (existing && useConfigStore.getState().serverConfig === existing) subsonicApi.setConfig(existing);
            setError('No se pudo conectar. Revisa la dirección, el usuario y la contraseña.');
            return;
        }
        if (editing && navigation.canGoBack()) {
            const library = useLibraryStore.getState();
            library.setAlbums([]);
            library.setArtists([]);
            library.setPlaylists([]);
            void Promise.all([library.fetchAlbums(), library.fetchArtists(), library.fetchPlaylists()]);
            navigation.goBack();
        }
    };
    const retry = status === 'denied' || status === 'expired' || status === 'error';

    return <TVPage sidebar={false} preferred={`connect/${method}`}>
        {navigation.canGoBack() && <View style={[tvStyles.row, styles.back]}><TVBack onPress={() => { if (!accountBusy && !saving) navigation.goBack(); }} /></View>}
        <TVHeading title={editing ? 'Conexión y cuenta' : 'Agregar cuenta'}
            detail={editing ? 'Actualiza la contraseña o el método de autenticación de esta cuenta.'
                : 'Vincula una cuenta de Subsonic Player o conecta tu servidor directamente.'} />
        {!editing && <View style={tvStyles.row}>
            <TVAction label="Vincular con el celular" icon="phone-portrait-outline" focusKey="connect/link"
                selected={method === 'link'} onPress={() => { if (!accountBusy) setMethod('link'); }} />
            <TVAction label="Conectar manualmente" icon="server-outline" focusKey="connect/manual"
                selected={method === 'manual'} onPress={() => { if (!accountBusy) setMethod('manual'); }} />
        </View>}
        {method === 'link' ? <View style={styles.linkPanel}>
            <View style={styles.instructions}>
                <Text style={tvStyles.sectionTitle}>Escanea el código</Text>
                <Text style={tvStyles.body}>En el celular, abre Subsonic Player y entra a Ajustes → Dispositivos. Escanea el código o introdúcelo a mano.</Text>
                {pairingCode && <Text accessibilityLabel={`Código de vinculación, ${pairingCode}`} style={styles.code}>
                    {TvPairingService.formatCodeForDisplay(pairingCode)}
                </Text>}
                <Text accessibilityLiveRegion="polite" style={retry ? tvStyles.error : tvStyles.body}>{pairingCopy[status]}</Text>
                {retry && <TVAction label="Generar otro código" icon="refresh-outline" focusKey="connect/retry" onPress={() => setAttempt(value => value + 1)} />}
            </View>
            {pairingCode && <View style={styles.qr}><QRCode value={TvPairingService.encodeOffer(pairingCode)} size={154} /></View>}
        </View> : <View style={styles.form}>
            {linked && <Text style={tvStyles.body}>Cuenta vinculada · {linked.user.name || linked.user.email}</Text>}
            {!editing && !linked && <ConnectionField label="Nombre del perfil (opcional)" value={name} onChangeText={setName}
                placeholder="Ej. Sofía" maxLength={64} />}
            <ConnectionField label="Dirección del servidor" value={url} onChangeText={setUrl} editable={!editing}
                keyboardType="url" placeholder="https://musica.ejemplo.com" returnKeyType="next" />
            <View style={styles.formRow}>
                <View style={styles.field}><ConnectionField label="Usuario" value={username} onChangeText={setUsername} editable={!editing} /></View>
                <View style={styles.field}><ConnectionField label="Contraseña" value={password} onChangeText={setPassword}
                    secureTextEntry placeholder={editing ? '••••••••' : undefined} returnKeyType="go" onSubmitEditing={() => void save()} /></View>
            </View>
            <View style={tvStyles.row}>
                <TVAction label={saving || accountBusy ? 'Conectando…' : editing ? 'Guardar conexión' : 'Guardar cuenta y entrar'} icon="arrow-forward" filled focusKey="connect/save" onPress={() => void save()} />
                <TVAction label="Autenticación antigua" icon="key-outline" selected={legacy} focusKey="connect/legacy" onPress={() => setLegacy(value => !value)} />
            </View>
            {!!error && <TVFeedback title={error} />}
        </View>}
    </TVPage>;
}

const styles = StyleSheet.create({
    back: { marginBottom: 14 },
    linkPanel: { flexDirection: 'row', alignItems: 'center', gap: 21, padding: 20, marginTop: 16,
        borderRadius: 15, backgroundColor: tv.panel, borderWidth: 1, borderColor: tv.line, maxWidth: 760 },
    instructions: { flex: 1, gap: 10, alignItems: 'flex-start' },
    qr: { backgroundColor: '#FFFFFF', borderRadius: 8, padding: 12 },
    code: { color: tv.accent, fontSize: 31, letterSpacing: 3, fontWeight: '800' },
    form: { maxWidth: 760, padding: 17, borderRadius: 15, backgroundColor: tv.rail, marginTop: 16, gap: 13 },
    formRow: { flexDirection: 'row', gap: 12 },
    field: { flex: 1 },
    focused: { borderColor: tv.accent },
});
