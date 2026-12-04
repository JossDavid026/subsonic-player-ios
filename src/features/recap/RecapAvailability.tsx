import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { deviceClock, nextRecapCheck, recapRelease, type RecapClock } from './availability';

const RecapAvailability = createContext<{ available: boolean; canOpen: () => boolean; clock: RecapClock }>({
  available: false,
  canOpen: () => false,
  clock: deviceClock,
});

export function RecapAvailabilityProvider({ children, clock = deviceClock }: {
  children: React.ReactNode;
  clock?: RecapClock;
}) {
  const canOpen = useCallback(() => recapRelease(clock()), [clock]);
  const [available, setAvailable] = useState(canOpen);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (active: boolean) => {
      clearTimeout(timer);
      const now = clock();
      setAvailable(recapRelease(now));
      if (active) timer = setTimeout(() => update(true), nextRecapCheck(now));
    };
    update(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
    const listener = AppState.addEventListener('change', state => update(state === 'active'));
    return () => {
      clearTimeout(timer);
      listener.remove();
    };
  }, [clock]);

  return <RecapAvailability.Provider value={{ available: available && canOpen(), canOpen, clock }}>
    {children}
  </RecapAvailability.Provider>;
}

export const useRecapAvailability = () => useContext(RecapAvailability);
