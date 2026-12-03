/**
 * Sidebar view settings (collapsed state and width) kept in browser storage.
 * They are per-browser view preferences, not workspace data, so a missing or
 * broken entry silently falls back to the defaults.
 */
export const SIDEBAR_STORAGE_KEY = 'donefac.sidebar.v1';
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 360;
export const SIDEBAR_DEFAULT_WIDTH = 242;
export const SIDEBAR_ICON_WIDTH = 48;
/** Width change for one ArrowLeft/ArrowRight press on the resize handle. */
export const SIDEBAR_KEYBOARD_STEP = 8;
/** Pointer travel (px) below which a press on the resize handle counts as a click. */
export const SIDEBAR_DRAG_THRESHOLD = 3;

export type SidebarPreferences = { collapsed: boolean; width: number };

export const DEFAULT_SIDEBAR_PREFERENCES: Readonly<SidebarPreferences> = { collapsed: false, width: SIDEBAR_DEFAULT_WIDTH };

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

export function parseSidebarPreferences(raw: string | null | undefined): SidebarPreferences {
  if (!raw) return { ...DEFAULT_SIDEBAR_PREFERENCES };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { ...DEFAULT_SIDEBAR_PREFERENCES }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_SIDEBAR_PREFERENCES };
  const { collapsed, width } = value as Record<string, unknown>;
  return {
    collapsed: typeof collapsed === 'boolean' ? collapsed : DEFAULT_SIDEBAR_PREFERENCES.collapsed,
    width: typeof width === 'number' ? clampSidebarWidth(width) : DEFAULT_SIDEBAR_PREFERENCES.width,
  };
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

/** Storage can be missing or throw (private mode, blocked site data): fall back to the defaults. */
export function readSidebarPreferences(storage: ReadableStorage | null | undefined): SidebarPreferences {
  if (!storage) return { ...DEFAULT_SIDEBAR_PREFERENCES };
  try { return parseSidebarPreferences(storage.getItem(SIDEBAR_STORAGE_KEY)); }
  catch { return { ...DEFAULT_SIDEBAR_PREFERENCES }; }
}

/** Returns false when the preference could not be stored; the sidebar keeps working without it. */
export function writeSidebarPreferences(storage: WritableStorage | null | undefined, preferences: SidebarPreferences): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({ collapsed: preferences.collapsed, width: clampSidebarWidth(preferences.width) }));
    return true;
  } catch { return false; }
}

/** Width after dragging the handle from `startX` to `currentX`. */
export function dragSidebarWidth(startWidth: number, startX: number, currentX: number): number {
  return clampSidebarWidth(startWidth + (currentX - startX));
}

/** Width for a resize-handle key, or null when the key does not resize. */
export function keyboardSidebarWidth(width: number, key: string): number | null {
  switch (key) {
    case 'ArrowLeft': return clampSidebarWidth(width - SIDEBAR_KEYBOARD_STEP);
    case 'ArrowRight': return clampSidebarWidth(width + SIDEBAR_KEYBOARD_STEP);
    case 'Home': return SIDEBAR_MIN_WIDTH;
    case 'End': return SIDEBAR_MAX_WIDTH;
    default: return null;
  }
}

type ShortcutTarget = { closest?: (selector: string) => unknown; isContentEditable?: boolean } | null;
export type SidebarShortcutEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target: ShortcutTarget | EventTarget | null;
};

/**
 * Text entry keeps Mod+B: inputs and every rich-text editor (TipTap uses it for bold).
 * `[contenteditable]` also covers `contenteditable="false"` islands inside an editor via `.ProseMirror`.
 */
const TEXT_ENTRY_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .ProseMirror';

/** Ctrl/⌘+B toggles the sidebar unless the key press belongs to text entry or was already handled. */
export function isSidebarShortcut(event: SidebarShortcutEvent): boolean {
  if (event.key.toLowerCase() !== 'b' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  if (event.defaultPrevented || event.isComposing) return false;
  const target = event.target as ShortcutTarget;
  if (target?.isContentEditable) return false;
  if (target && typeof target.closest === 'function' && target.closest(TEXT_ENTRY_SELECTOR)) return false;
  return true;
}

/** Open modal layers: native modal <dialog>, ARIA modal dialogs (legacy overlays, the issue panel) and Radix dialogs. */
const MODAL_LAYER_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [data-slot="dialog-content"]';
/** The mobile sidebar sheet is itself a dialog; Ctrl/⌘+B still closes it. */
const MOBILE_SIDEBAR_SELECTOR = '[data-sidebar="sidebar"][data-mobile="true"]';
/** A sidebar made inert by an open layer (the issue panel) must not change behind it. */
const INERT_SIDEBAR_SELECTOR = '[data-slot="sidebar"][inert], [inert] [data-slot="sidebar"]';

export type SidebarModalRoot = {
  querySelector: (selector: string) => unknown;
  querySelectorAll: (selector: string) => ArrayLike<{ matches: (selector: string) => boolean }>;
};

/**
 * Ctrl/⌘+B must not collapse the sidebar (and save that state) while a modal layer is open or the
 * sidebar is inert: the layout behind the modal would change without the user seeing why.
 */
export function sidebarShortcutBlocked(root: SidebarModalRoot): boolean {
  let nativeModal: unknown;
  try { nativeModal = root.querySelector('dialog:modal'); } catch { nativeModal = root.querySelector('dialog[open]'); }
  if (nativeModal) return true;
  if (Array.from(root.querySelectorAll(MODAL_LAYER_SELECTOR)).some(element => !element.matches(MOBILE_SIDEBAR_SELECTOR))) return true;
  return Boolean(root.querySelector(INERT_SIDEBAR_SELECTOR));
}
