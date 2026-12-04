import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** Tracks the platform preference so decorative motion can stop immediately. */
export function useReducedMotion(): boolean {
  // Default to the least animated state until the platform preference arrives.
  const [reducedMotion, setReducedMotion] = useState(true);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReducedMotion(enabled);
    }).catch(() => undefined);

    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return reducedMotion;
}
