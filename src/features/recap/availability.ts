export const RECAP_YEAR = 2026;
// 09:00 in America/Mexico_City on December 5, 2026.
export const RECAP_RELEASE_AT = Date.UTC(RECAP_YEAR, 11, 5, 15);
export const RECAP_RELEASE_DATE = 'Sábado 5 de diciembre';
export const RECAP_RELEASE_TIME = '9:00 a. m. · CDMX y Edomex';
export type RecapClock = () => Date;

export const deviceClock: RecapClock = () => new Date();

export function recapRelease(now: Date) {
  return now.getTime() >= RECAP_RELEASE_AT;
}

export function nextRecapCheck(now: Date) {
  const remaining = RECAP_RELEASE_AT - now.getTime();
  // Recheck clock and timezone changes while the app is in the foreground.
  return remaining > 0 ? Math.min(15_000, remaining) : 15_000;
}

export function recapTimeLeft(now: Date) {
  const remaining = RECAP_RELEASE_AT - now.getTime();
  const seconds = Number.isFinite(remaining) ? Math.max(0, Math.ceil(remaining / 1000)) : 0;
  return {
    days: Math.floor(seconds / 86_400),
    hours: Math.floor(seconds / 3600) % 24,
    minutes: Math.floor(seconds / 60) % 60,
    seconds: seconds % 60,
  };
}
