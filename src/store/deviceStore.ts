import { create } from 'zustand/react';
import type { PlaybackDevice } from '../api/devices';

export const useDeviceStore = create<{
  deviceId: string | null; connected: boolean; error: string | null; devices: PlaybackDevice[];
}>(() => ({ deviceId: null, connected: false, error: null, devices: [] }));
