import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand/react';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { PlaybackDevice } from '../api/devices';

export type RemoteAvailabilityMode = 'foreground' | 'playback' | 'always';

export type RemoteCommandResult = {
  command: string;
  at: number;
  ok: boolean;
  error?: string;
};

type DeviceState = {
  deviceId: string | null;
  connected: boolean;
  error: string | null;
  devices: PlaybackDevice[];
  availabilityMode: RemoteAvailabilityMode;
  backgroundServiceActive: boolean;
  hydrated: boolean;
  lastHeartbeatAt: number | null;
  lastCommand: RemoteCommandResult | null;
  setAvailabilityMode: (mode: RemoteAvailabilityMode) => void;
  markHydrated: () => void;
};

export const selectPlaybackOutput = (state: DeviceState) => state.devices.find(device => device.isActive);

// persist also runs for diagnostics; only a changed preference reaches storage.
let savedPreferences: string | undefined = JSON.stringify({ state: { availabilityMode: 'foreground' }, version: 0 });
const preferenceStorage = {
  async getItem(name: string) {
    const value = await AsyncStorage.getItem(name);
    if (value !== null) savedPreferences = value;
    return value;
  },
  async setItem(name: string, value: string) {
    if (value === savedPreferences) return;
    savedPreferences = value;
    try { await AsyncStorage.setItem(name, value); }
    catch (error) {
      if (savedPreferences === value) savedPreferences = undefined;
      throw error;
    }
  },
  async removeItem(name: string) {
    savedPreferences = undefined;
    await AsyncStorage.removeItem(name);
  },
};

export const useDeviceStore = create<DeviceState>()(persist(
  (set) => ({
    deviceId: null,
    connected: false,
    error: null,
    devices: [],
    availabilityMode: 'foreground',
    backgroundServiceActive: false,
    hydrated: false,
    lastHeartbeatAt: null,
    lastCommand: null,
    setAvailabilityMode: (availabilityMode) => set({ availabilityMode }),
    markHydrated: () => set({ hydrated: true }),
  }),
  {
    name: 'remote-playback-preferences',
    storage: createJSONStorage(() => preferenceStorage),
    partialize: (state) => ({ availabilityMode: state.availabilityMode }),
    onRehydrateStorage: () => (state) => state?.markHydrated(),
  },
));
