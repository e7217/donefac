/** Per-browser view preference: whether the issue detail properties column starts collapsed. */
export const ISSUE_PROPERTIES_COLLAPSED_KEY = 'donefac:issue-properties-collapsed';

export function readPropertiesCollapsed(storage: Storage | undefined): boolean {
  try {
    return storage?.getItem(ISSUE_PROPERTIES_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writePropertiesCollapsed(storage: Storage | undefined, collapsed: boolean): void {
  try {
    storage?.setItem(ISSUE_PROPERTIES_COLLAPSED_KEY, collapsed ? 'true' : 'false');
  } catch {
    // A blocked storage only loses the view preference.
  }
}
