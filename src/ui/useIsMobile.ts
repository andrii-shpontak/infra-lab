import { useSyncExternalStore } from 'react';

const QUERY = '(width < 48rem)';

const subscribe = (notify: () => void): (() => void) => {
  const media = window.matchMedia(QUERY);
  media.addEventListener('change', notify);
  return () => {
    media.removeEventListener('change', notify);
  };
};

export const isMobileViewport = (): boolean => window.matchMedia(QUERY).matches;

/** Mirrors Tailwind's `max-md` breakpoint, for layouts whose structure (not just styling) differs. */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, isMobileViewport);
}
