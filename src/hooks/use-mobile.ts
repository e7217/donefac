import * as React from 'react';

/** Matches the existing `max-width: 680px` layout rules: widths below 681px are mobile. */
export const MOBILE_BREAKPOINT = 681;
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

function subscribe(onChange: () => void) {
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Read synchronously so the first client render already uses the right layout. */
export function useIsMobile() {
  return React.useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE_QUERY).matches, () => false);
}
