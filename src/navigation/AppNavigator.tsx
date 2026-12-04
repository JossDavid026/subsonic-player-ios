import React from 'react';
import { isTelevision } from '../services/television';
import { MobileNavigator } from './MobileNavigator';
import { TVNavigator } from './TVNavigator';
import { RecapAvailabilityProvider } from '../features/recap/RecapAvailability';

export const AppNavigator: React.FC = () => {
  return <RecapAvailabilityProvider>
    {isTelevision ? <TVNavigator /> : <MobileNavigator />}
  </RecapAvailabilityProvider>;
};

export default AppNavigator;
