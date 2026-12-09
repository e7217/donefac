import { useCallback, useSyncExternalStore } from 'react';

/* Per-browser on/off view preferences of the document screen. They live in localStorage and default to off. */

/** Whether the document formatting toolbar is shown, like Plane's "Sticky toolbar". */
export const DOCUMENT_TOOLBAR_KEY = 'donefac.documents.toolbar.v1';
/** Whether the document body uses the full width of the screen, like Notion's "Full width". */
export const DOCUMENT_FULL_WIDTH_KEY = 'donefac.documents.full-width.v1';

export function readDocumentPreference(storage: Storage | null | undefined, key: string): boolean {
  try { return storage?.getItem(key) === 'on'; }
  catch { return false; }
}

export function writeDocumentPreference(storage: Storage | null | undefined, key: string, on: boolean) {
  try { storage?.setItem(key, on ? 'on' : 'off'); }
  catch { /* Blocked storage keeps the choice for this page only. */ }
}

export const readDocumentToolbar = (storage: Storage | null | undefined) => readDocumentPreference(storage, DOCUMENT_TOOLBAR_KEY);
export const writeDocumentToolbar = (storage: Storage | null | undefined, shown: boolean) => writeDocumentPreference(storage, DOCUMENT_TOOLBAR_KEY, shown);

function browserStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; }
  catch { return null; }
}

function documentPreferenceStore(key: string) {
  const listeners = new Set<() => void>();
  let sessionValue: boolean | null = null;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const storageChanged = (event: StorageEvent) => { if (event.key === key) { sessionValue = null; listener(); } };
    window.addEventListener('storage', storageChanged);
    return () => { listeners.delete(listener); window.removeEventListener('storage', storageChanged); };
  };
  const snapshot = () => sessionValue ?? readDocumentPreference(browserStorage(), key);
  const set = (next: boolean) => {
    sessionValue = next;
    writeDocumentPreference(browserStorage(), key, next);
    for (const listener of listeners) listener();
  };
  return { subscribe, snapshot, set };
}

const toolbarStore = documentPreferenceStore(DOCUMENT_TOOLBAR_KEY);
const fullWidthStore = documentPreferenceStore(DOCUMENT_FULL_WIDTH_KEY);

function useStore(store: ReturnType<typeof documentPreferenceStore>) {
  const on = useSyncExternalStore(store.subscribe, store.snapshot, () => false);
  const set = useCallback((next: boolean) => store.set(next), [store]);
  return [on, set] as const;
}

export const useDocumentToolbarPreference = () => useStore(toolbarStore);
export const useDocumentFullWidthPreference = () => useStore(fullWidthStore);
