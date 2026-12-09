import { useCallback, useSyncExternalStore } from 'react';

/* Whether the document formatting toolbar is shown, like Plane's "Sticky toolbar".
   It is a per-browser view preference, so it lives in localStorage and defaults to off. */
export const DOCUMENT_TOOLBAR_KEY = 'donefac.documents.toolbar.v1';

export function readDocumentToolbar(storage: Storage | null | undefined): boolean {
  try { return storage?.getItem(DOCUMENT_TOOLBAR_KEY) === 'on'; }
  catch { return false; }
}

export function writeDocumentToolbar(storage: Storage | null | undefined, shown: boolean) {
  try { storage?.setItem(DOCUMENT_TOOLBAR_KEY, shown ? 'on' : 'off'); }
  catch { /* Blocked storage keeps the choice for this page only. */ }
}

function browserStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; }
  catch { return null; }
}

const listeners = new Set<() => void>();
let sessionValue: boolean | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  const storageChanged = (event: StorageEvent) => { if (event.key === DOCUMENT_TOOLBAR_KEY) { sessionValue = null; listener(); } };
  window.addEventListener('storage', storageChanged);
  return () => { listeners.delete(listener); window.removeEventListener('storage', storageChanged); };
}
const snapshot = () => sessionValue ?? readDocumentToolbar(browserStorage());

export function useDocumentToolbarPreference() {
  const shown = useSyncExternalStore(subscribe, snapshot, () => false);
  const setShown = useCallback((next: boolean) => {
    sessionValue = next;
    writeDocumentToolbar(browserStorage(), next);
    for (const listener of listeners) listener();
  }, []);
  return [shown, setShown] as const;
}
