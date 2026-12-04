import { NativeModules, Platform } from 'react-native';

export const isTelevision = Platform?.isTV === true || NativeModules?.TVAccountSession?.isTVRelease === true;

export function isTVStreamUrl(url: unknown): url is string {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
}
