import AsyncStorage from '@react-native-async-storage/async-storage';

export const PRIMARY_TV_ACCOUNT = 'primary';
export const TV_ACCOUNTS_KEY = '@tv_accounts_v1';
const NAMESPACE = '@tv-account:';

export interface TVAccountSummary {
    id: string;
    name: string;
    subtitle: string;
    userId?: string;
}

export interface TVAccountsRecord {
    activeId: string;
    accounts: TVAccountSummary[];
    enterOnReload?: boolean;
}

let activeId = PRIMARY_TV_ACCOUNT;
let scopeLoad: Promise<TVAccountsRecord | null> | undefined;

export function validTVAccountId(id: unknown): id is string {
    return typeof id === 'string' && (id === PRIMARY_TV_ACCOUNT || /^[0-9a-f]{24}$/.test(id));
}

export function tvAccountKey(key: string, id = activeId): string {
    return id === PRIMARY_TV_ACCOUNT ? key : `${NAMESPACE}${id}:${key}`;
}

export function tvAccountSecureKey(key: string, id = activeId): string {
    return id === PRIMARY_TV_ACCOUNT ? key : `tv.${id}.${key}`;
}

export function tvAccountDirectory(name: string): string {
    return activeId === PRIMARY_TV_ACCOUNT ? name : `${name}.tv.${activeId}`;
}

export async function readTVAccounts(): Promise<TVAccountsRecord | null> {
    const raw = await AsyncStorage.getItem(TV_ACCOUNTS_KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<TVAccountsRecord>;
    if (!Array.isArray(value.accounts) || !validTVAccountId(value.activeId) ||
        !value.accounts.every(account => account && validTVAccountId(account.id) &&
            typeof account.name === 'string' && typeof account.subtitle === 'string') ||
        new Set(value.accounts.map(account => account.id)).size !== value.accounts.length ||
        (value.accounts.length > 0 && !value.accounts.some(account => account.id === value.activeId))) {
        throw new Error('No se pudieron leer las cuentas de esta televisión.');
    }
    return { accounts: value.accounts, activeId: value.activeId, enterOnReload: value.enterOnReload === true };
}

export function prepareTVStorageScope(): Promise<TVAccountsRecord | null> {
    // A running React context always finishes outstanding writes in its own namespace.
    if (!scopeLoad) {
        scopeLoad = readTVAccounts().then(value => {
            activeId = value?.activeId ?? PRIMARY_TV_ACCOUNT;
            return value;
        }).catch(error => {
            scopeLoad = undefined;
            throw error;
        });
    }
    return scopeLoad;
}

export function writeTVAccounts(value: TVAccountsRecord) {
    return AsyncStorage.setItem(TV_ACCOUNTS_KEY, JSON.stringify(value));
}

export const accountStorage = {
    getItem: (key: string) => AsyncStorage.getItem(tvAccountKey(key)),
    setItem: (key: string, value: string) => AsyncStorage.setItem(tvAccountKey(key), value),
    removeItem: (key: string) => AsyncStorage.removeItem(tvAccountKey(key)),
    multiRemove: (keys: readonly string[]) => AsyncStorage.multiRemove(keys.map(key => tvAccountKey(key))),
    async getAllKeys(): Promise<readonly string[]> {
        const id = activeId;
        const keys = await AsyncStorage.getAllKeys();
        if (id === PRIMARY_TV_ACCOUNT) return keys.filter(key => !key.startsWith(NAMESPACE) && key !== TV_ACCOUNTS_KEY);
        const prefix = tvAccountKey('', id);
        return keys.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
    },
};
