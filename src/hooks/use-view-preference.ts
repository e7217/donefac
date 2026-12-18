import { useCallback, useSyncExternalStore } from 'react';

export function readViewPreference(storage: Storage | null | undefined, key: string): boolean {
  try { return storage?.getItem(key) === 'on'; }
  catch { return false; }
}

export function writeViewPreference(storage: Storage | null | undefined, key: string, on: boolean) {
  try { storage?.setItem(key, on ? 'on' : 'off'); }
  catch { /* Blocked storage keeps the choice for this page only. */ }
}

function browserStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; }
  catch { return null; }
}

function viewPreferenceStore(key: string) {
  const listeners = new Set<() => void>();
  let sessionValue: boolean | null = null;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const storageChanged = (event: StorageEvent) => { if (event.key === key) { sessionValue = null; listener(); } };
    window.addEventListener('storage', storageChanged);
    return () => { listeners.delete(listener); window.removeEventListener('storage', storageChanged); };
  };
  const snapshot = () => sessionValue ?? readViewPreference(browserStorage(), key);
  const set = (next: boolean) => {
    sessionValue = next;
    writeViewPreference(browserStorage(), key, next);
    for (const listener of listeners) listener();
  };
  return { subscribe, snapshot, set };
}

function useStore(store: ReturnType<typeof viewPreferenceStore>) {
  const on = useSyncExternalStore(store.subscribe, store.snapshot, () => false);
  const set = useCallback((next: boolean) => store.set(next), [store]);
  return [on, set] as const;
}

export function createViewPreference(key: string) {
  const store = viewPreferenceStore(key);
  return function useViewPreference() { return useStore(store); };
}
