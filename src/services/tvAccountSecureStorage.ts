import * as SecureStore from 'expo-secure-store';
import type { AuthUser } from '../api/auth';
import { accountStorage, prepareTVStorageScope, tvAccountSecureKey } from './tvAccountStorage';

export const accountSecureStorage = {
    getItemAsync: (key: string) => SecureStore.getItemAsync(tvAccountSecureKey(key)),
    setItemAsync: (key: string, value: string) => SecureStore.setItemAsync(tvAccountSecureKey(key), value),
    deleteItemAsync: (key: string) => SecureStore.deleteItemAsync(tvAccountSecureKey(key)),
};

export async function readTVListeningSession(): Promise<{ user: AuthUser | null; token: string | null }> {
    const record = await prepareTVStorageScope();
    const [rawUser, token] = await Promise.all([
        accountStorage.getItem('auth_user'),
        accountSecureStorage.getItemAsync('auth_token'),
    ]);
    const user = rawUser ? JSON.parse(rawUser) as AuthUser | null : null;
    const linkedId = record?.accounts.find(account => account.id === record.activeId)?.userId;
    if (!user?.id || !user.email?.trim() || (linkedId && user.id !== linkedId)) return { user: null, token: null };
    return { user, token };
}
