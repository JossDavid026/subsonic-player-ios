import { create } from 'zustand/react';
import NetInfo, { NetInfoState } from '@react-native-community/netinfo';

interface NetworkStore {
    isConnected: boolean;
    isInternetReachable: boolean | null;
    isOffline: boolean; // Convenience: !isConnected || isInternetReachable === false
    connectionType: string;
    isCellular: boolean;
    isWifi: boolean;
    isConnectionExpensive: boolean;
    isPoorConnection: boolean;
    networkQuality: 'good' | 'fair' | 'poor';
    startListening: () => () => void;
}

function getNetworkQuality(state: NetInfoState): 'good' | 'fair' | 'poor' {
    const details: any = state.details || {};
    const type = String(state.type || 'unknown');
    const gen = details.cellularGeneration;
    const strength = typeof details.strength === 'number' ? details.strength : null;
    const downlink = typeof details.downlink === 'number' ? details.downlink : null;
    const isReachable = state.isInternetReachable !== false;
    if (!isReachable) return 'poor';

    if (type === 'cellular') {
        if (gen === '2g' || gen === '3g') return 'poor';
        if (gen === '4g' || gen === '5g') return 'fair';
        return 'fair';
    }

    if (type === 'wifi' || type === 'ethernet') {
        if (strength !== null) {
            if (strength < 35) return 'poor';
            if (strength < 55) return 'fair';
            return 'good';
        }
        if (downlink !== null) {
            if (downlink < 1.5) return 'poor';
            if (downlink < 6) return 'fair';
            return 'good';
        }
    }

    return 'fair';
}

function getIsPoorConnection(state: NetInfoState): boolean {
    return getNetworkQuality(state) === 'poor';
}

export const useNetworkStore = create<NetworkStore>((set, get) => ({
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
    connectionType: 'unknown',
    isCellular: false,
    isWifi: false,
    isConnectionExpensive: false,
    isPoorConnection: false,
    networkQuality: 'good',

    startListening: () => {
        const unsubscribe = NetInfo.addEventListener((state: NetInfoState) => {
            const isConnected = state.isConnected ?? false;
            const isInternetReachable = state.isInternetReachable;
            // Consider offline if not connected OR internet is explicitly not reachable
            const isOffline = !isConnected || isInternetReachable === false;
            const connectionType = String(state.type || 'unknown');
            const isCellular = connectionType === 'cellular';
            const isWifi = connectionType === 'wifi' || connectionType === 'ethernet';
            const isConnectionExpensive = Boolean((state.details as any)?.isConnectionExpensive);
            const isPoorConnection = getIsPoorConnection(state);
            const networkQuality = getNetworkQuality(state);

            set({
                isConnected,
                isInternetReachable,
                isOffline,
                connectionType,
                isCellular,
                isWifi,
                isConnectionExpensive,
                isPoorConnection,
                networkQuality,
            });
        });

        // Also fetch initial state
        NetInfo.fetch().then((state: NetInfoState) => {
            const isConnected = state.isConnected ?? false;
            const isInternetReachable = state.isInternetReachable;
            const isOffline = !isConnected || isInternetReachable === false;
            const connectionType = String(state.type || 'unknown');
            const isCellular = connectionType === 'cellular';
            const isWifi = connectionType === 'wifi' || connectionType === 'ethernet';
            const isConnectionExpensive = Boolean((state.details as any)?.isConnectionExpensive);
            const isPoorConnection = getIsPoorConnection(state);
            const networkQuality = getNetworkQuality(state);
            set({
                isConnected,
                isInternetReachable,
                isOffline,
                connectionType,
                isCellular,
                isWifi,
                isConnectionExpensive,
                isPoorConnection,
                networkQuality,
            });
        });

        return unsubscribe;
    },
}));

export default useNetworkStore;
