import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { NativeModules } from 'react-native';
import { create } from 'zustand/react';
import type { AuthUser } from '../api/auth';
import { SubsonicAPI } from '../api/subsonicClient';
import {
    PRIMARY_TV_ACCOUNT, prepareTVStorageScope, tvAccountKey, tvAccountSecureKey, writeTVAccounts,
    type TVAccountsRecord, type TVAccountSummary,
} from '../services/tvAccountStorage';
import { ServerConfigService } from '../services/ServerConfigService';
import { randomHex } from '../utils/secureRandom';
import type { ServerConfig } from '../types';

const CONFIG_KEY = 'subsonic_server_config';
const MODE_KEY = 'subsonic_app_mode';
const TOKEN_KEY = 'auth_token';
const USER_KEY = 'auth_user';
const emptyRecord: TVAccountsRecord = { activeId: PRIMARY_TV_ACCOUNT, accounts: [] };

export interface TVLinkedAccount {
    token: string;
    user: AuthUser;
}

interface TVAccountsState {
    record: TVAccountsRecord;
    ready: boolean;
    inside: boolean;
    canReturn: boolean;
    busy: boolean;
    error: string;
    initialize: () => Promise<void>;
    open: () => void;
    close: () => void;
    select: (id: string) => Promise<void>;
    add: (config: ServerConfig, name?: string, linked?: TVLinkedAccount) => Promise<void>;
}

function connectionIdentity(config: ServerConfig) {
    return `${config.url.replace(/\/+$/, '')}\n${config.username}`;
}

async function migratePrimaryAccount(): Promise<TVAccountsRecord> {
    const [configJson, userJson, token, mode] = await Promise.all([
        SecureStore.getItemAsync(CONFIG_KEY), AsyncStorage.getItem(USER_KEY), SecureStore.getItemAsync(TOKEN_KEY), AsyncStorage.getItem(MODE_KEY),
    ]);
    const user = token && userJson ? JSON.parse(userJson) as AuthUser : null;
    if (!configJson && !user && mode !== 'local') return emptyRecord;
    const config = configJson ? JSON.parse(configJson) as ServerConfig : null;
    const summary = {
        id: PRIMARY_TV_ACCOUNT,
        name: user?.name?.trim() || config?.username || user?.email || 'Colección local',
        subtitle: user?.email || (config ? 'Servidor Subsonic' : 'Música de esta televisión'),
        userId: user?.id,
    };
    const record = { activeId: PRIMARY_TV_ACCOUNT, accounts: [summary] };
    await writeTVAccounts(record);
    return record;
}

async function existingAccount(accounts: TVAccountSummary[], config: ServerConfig, linked?: TVLinkedAccount) {
    const matches = accounts.filter(account => linked ? account.userId === linked.user.id : !account.userId);
    for (const account of matches) {
        const raw = await SecureStore.getItemAsync(tvAccountSecureKey(CONFIG_KEY, account.id));
        if (raw && connectionIdentity(JSON.parse(raw) as ServerConfig) === connectionIdentity(config)) return account;
    }
    return undefined;
}

async function saveCredentials(id: string, config: ServerConfig, linked?: TVLinkedAccount) {
    const serverKey = tvAccountSecureKey(CONFIG_KEY, id);
    const userKey = tvAccountKey(USER_KEY, id);
    const tokenKey = tvAccountSecureKey(TOKEN_KEY, id);
    const modeKey = tvAccountKey(MODE_KEY, id);
    const before = await Promise.all([
        SecureStore.getItemAsync(serverKey), AsyncStorage.getItem(userKey),
        SecureStore.getItemAsync(tokenKey), AsyncStorage.getItem(modeKey),
    ]);
    try {
        await SecureStore.setItemAsync(serverKey, JSON.stringify(config));
        if (linked) {
            await SecureStore.setItemAsync(tokenKey, linked.token);
            await AsyncStorage.setItem(userKey, JSON.stringify(linked.user));
        }
        await AsyncStorage.setItem(modeKey, 'cloud');
    } catch (error) {
        await Promise.allSettled([
            before[0] === null ? SecureStore.deleteItemAsync(serverKey) : SecureStore.setItemAsync(serverKey, before[0]),
            before[1] === null ? AsyncStorage.removeItem(userKey) : AsyncStorage.setItem(userKey, before[1]),
            before[2] === null ? SecureStore.deleteItemAsync(tokenKey) : SecureStore.setItemAsync(tokenKey, before[2]),
            before[3] === null ? AsyncStorage.removeItem(modeKey) : AsyncStorage.setItem(modeKey, before[3]),
        ]);
        throw error;
    }
}

let opening: Promise<void> | undefined;

export const useTVAccountsStore = create<TVAccountsState>((set, get) => {
    const reloadWith = async (record: TVAccountsRecord, activeId: string) => {
        const bridge = NativeModules.TVAccountSession as { reload?: () => Promise<void> } | undefined;
        if (!bridge?.reload) throw new Error('Actualiza Subsonic para cambiar de cuenta.');

        const { usePlayerStore } = await import('./playerStore');
        const { flushPendingDownloadWrites } = await import('./downloadStore');
        const { useListeningStatsStore } = await import('./listeningStatsStore');
        const { cacheIndex } = await import('../services/cacheIndex');
        const { syncRemotePlaybackAvailability } = await import('../services/RemotePlaybackAvailability');
        const player = usePlayerStore.getState();
        let savedSelection = false;
        try {
            await syncRemotePlaybackAvailability('foreground', false, false);
            await player.prepareForTVAccountSwitch();
            await Promise.all([flushPendingDownloadWrites(), useListeningStatsStore.getState().flush(), cacheIndex.flush()]);
            await writeTVAccounts({ accounts: record.accounts, activeId, enterOnReload: true });
            savedSelection = true;
            await bridge.reload();
        } catch (error) {
            player.cancelTVAccountSwitch();
            if (savedSelection) await writeTVAccounts(record);
            throw error;
        }
    };

    return {
        record: emptyRecord, ready: false, inside: false, canReturn: false, busy: false, error: '',
        initialize: async () => {
            if (get().ready) return;
            if (opening) return opening;
            set({ error: '' });
            opening = (async () => {
                try {
                    const record = await prepareTVStorageScope() ?? await migratePrimaryAccount();
                    const enter = Boolean(record.enterOnReload && record.accounts.length);
                    const current = { activeId: record.activeId, accounts: record.accounts };
                    if (record.enterOnReload) await writeTVAccounts(current);
                    set({ record: current, ready: true, inside: enter, canReturn: enter });
                } catch {
                    set({ error: 'No se pudieron abrir las cuentas guardadas.' });
                }
            })().finally(() => { opening = undefined; });
            return opening;
        },
        open: () => set({ inside: false, canReturn: true, error: '' }),
        close: () => {
            if (get().canReturn && !get().busy) set({ inside: true, error: '' });
        },
        select: async (id) => {
            const { record, busy } = get();
            if (busy || !record.accounts.some(account => account.id === id)) return;
            if (id === record.activeId) {
                set({ inside: true, canReturn: true, error: '' });
                return;
            }
            set({ busy: true, error: '' });
            try {
                await reloadWith(record, id);
            } catch {
                set({ busy: false, error: 'No se pudo cambiar de cuenta. Inténtalo de nuevo.' });
            }
        },
        add: async (config, name, linked) => {
            const { record, busy } = get();
            if (busy) throw new Error('Espera a que termine el cambio de cuenta.');
            set({ busy: true, error: '' });
            try {
                const validation = ServerConfigService.validate(config);
                if (!validation.config) throw new Error(validation.error || 'Revisa la dirección del servidor.');
                config = validation.config;
                const probe = new SubsonicAPI();
                probe.setConfig(config);
                if (!await probe.ping()) throw new Error('No se pudo conectar. Revisa la dirección, el usuario y la contraseña.');

                const existing = await existingAccount(record.accounts, config, linked);
                const id = existing?.id ?? (record.accounts.length ? randomHex(12) : PRIMARY_TV_ACCOUNT);
                if (!existing && record.accounts.some(account => account.id === id)) throw new Error('Vuelve a intentar guardar la cuenta.');
                const account: TVAccountSummary = {
                    id,
                    name: (linked?.user.name || name?.trim() || config.username).slice(0, 64),
                    subtitle: linked?.user.email || new URL(config.url).host,
                    userId: linked?.user.id,
                };
                await saveCredentials(id, config, linked);
                const accounts = existing ? record.accounts.map(item => item.id === id ? account : item) : [...record.accounts, account];
                const updated = { activeId: record.activeId, accounts };
                if (!record.accounts.length) {
                    await writeTVAccounts(updated);
                    set({ record: updated, inside: true, canReturn: true, busy: false });
                } else {
                    // Store the new account before scheduling the reload so it is available on retry.
                    await writeTVAccounts(updated);
                    set({ record: updated });
                    await reloadWith(updated, id);
                }
            } catch (error) {
                set({ busy: false });
                throw error;
            }
        },
    };
});
