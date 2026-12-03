import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_PREFERENCES,
  dragSidebarWidth,
  isSidebarShortcut,
  keyboardSidebarWidth,
  parseSidebarPreferences,
  readSidebarPreferences,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_STORAGE_KEY,
  sidebarShortcutBlocked,
  writeSidebarPreferences,
  type SidebarModalRoot,
  type SidebarShortcutEvent,
} from '../../src/lib/sidebar-preferences.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

const throwingStorage = {
  getItem: () => { throw new Error('blocked'); },
  setItem: () => { throw new Error('quota'); },
};

test('sidebar width is clamped to 200-360px and rounded, with non-numbers falling back to the default', () => {
  assert.equal(clampSidebarWidth(120), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(200), 200);
  assert.equal(clampSidebarWidth(287.6), 288);
  assert.equal(clampSidebarWidth(360), 360);
  assert.equal(clampSidebarWidth(900), SIDEBAR_MAX_WIDTH);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(clampSidebarWidth(Number.POSITIVE_INFINITY), SIDEBAR_DEFAULT_WIDTH);
});

test('stored sidebar preferences are validated field by field', () => {
  assert.deepEqual(parseSidebarPreferences(null), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(parseSidebarPreferences('not json'), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(parseSidebarPreferences('[true, 300]'), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(parseSidebarPreferences('null'), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(parseSidebarPreferences('{"collapsed":true,"width":300}'), { collapsed: true, width: 300 });
  assert.deepEqual(parseSidebarPreferences('{"collapsed":"yes","width":9000}'), { collapsed: false, width: SIDEBAR_MAX_WIDTH });
  assert.deepEqual(parseSidebarPreferences('{"collapsed":true,"width":"wide"}'), { collapsed: true, width: SIDEBAR_DEFAULT_WIDTH });
  assert.deepEqual(parseSidebarPreferences('{"width":10}'), { collapsed: false, width: SIDEBAR_MIN_WIDTH });
});

test('sidebar preferences round-trip through storage under the versioned key', () => {
  const storage = memoryStorage();
  assert.equal(writeSidebarPreferences(storage, { collapsed: true, width: 415 }), true);
  assert.equal(storage.values.get(SIDEBAR_STORAGE_KEY), '{"collapsed":true,"width":360}');
  assert.deepEqual(readSidebarPreferences(storage), { collapsed: true, width: 360 });
  assert.equal(SIDEBAR_STORAGE_KEY, 'donefac.sidebar.v1');
});

test('unavailable storage never breaks the sidebar', () => {
  assert.deepEqual(readSidebarPreferences(undefined), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(readSidebarPreferences(throwingStorage), DEFAULT_SIDEBAR_PREFERENCES);
  assert.equal(writeSidebarPreferences(null, DEFAULT_SIDEBAR_PREFERENCES), false);
  assert.equal(writeSidebarPreferences(throwingStorage, DEFAULT_SIDEBAR_PREFERENCES), false);
  const fresh = readSidebarPreferences(undefined);
  fresh.width = 1;
  assert.equal(DEFAULT_SIDEBAR_PREFERENCES.width, SIDEBAR_DEFAULT_WIDTH, 'callers get a copy of the defaults');
});

test('dragging and keyboard resizing stay inside the width limits', () => {
  assert.equal(dragSidebarWidth(242, 242, 300), 300);
  assert.equal(dragSidebarWidth(242, 242, 20), SIDEBAR_MIN_WIDTH);
  assert.equal(dragSidebarWidth(242, 242, 900), SIDEBAR_MAX_WIDTH);
  assert.equal(keyboardSidebarWidth(242, 'ArrowRight'), 250);
  assert.equal(keyboardSidebarWidth(242, 'ArrowLeft'), 234);
  assert.equal(keyboardSidebarWidth(204, 'ArrowLeft'), SIDEBAR_MIN_WIDTH);
  assert.equal(keyboardSidebarWidth(356, 'ArrowRight'), SIDEBAR_MAX_WIDTH);
  assert.equal(keyboardSidebarWidth(242, 'Home'), SIDEBAR_MIN_WIDTH);
  assert.equal(keyboardSidebarWidth(242, 'End'), SIDEBAR_MAX_WIDTH);
  assert.equal(keyboardSidebarWidth(242, 'Enter'), null);
  assert.equal(keyboardSidebarWidth(242, 'ArrowUp'), null);
});

function target(matches: string[] = [], isContentEditable = false) {
  return { isContentEditable, closest: (selector: string) => matches.some(value => selector.split(/,\s*/u).includes(value)) ? {} : null };
}
function shortcut(overrides: Partial<SidebarShortcutEvent> = {}): SidebarShortcutEvent {
  return { key: 'b', ctrlKey: true, metaKey: false, target: target(), ...overrides };
}

test('Ctrl/Cmd+B toggles the sidebar outside text entry only', () => {
  assert.equal(isSidebarShortcut(shortcut()), true);
  assert.equal(isSidebarShortcut(shortcut({ ctrlKey: false, metaKey: true, key: 'B' })), true);
  assert.equal(isSidebarShortcut(shortcut({ target: null })), true);
  assert.equal(isSidebarShortcut(shortcut({ ctrlKey: false })), false, 'plain b');
  assert.equal(isSidebarShortcut(shortcut({ key: 'k' })), false);
  assert.equal(isSidebarShortcut(shortcut({ shiftKey: true })), false);
  assert.equal(isSidebarShortcut(shortcut({ altKey: true })), false);
  assert.equal(isSidebarShortcut(shortcut({ defaultPrevented: true })), false, 'already handled, e.g. editor bold');
  assert.equal(isSidebarShortcut(shortcut({ isComposing: true })), false, 'IME composition');
  for (const selector of ['input', 'textarea', 'select', '.ProseMirror', '[contenteditable]:not([contenteditable="false"])']) {
    assert.equal(isSidebarShortcut(shortcut({ target: target([selector]) })), false, selector);
  }
  assert.equal(isSidebarShortcut(shortcut({ target: target([], true) })), false, 'contenteditable host');
});

/** A fake document: `single` answers querySelector by selector, `layers` are the elements querySelectorAll returns. */
function modalRoot({ single = {}, layers = [], modalPseudo = 'supported' }: {
  single?: Record<string, boolean>;
  layers?: { mobileSidebar?: boolean }[];
  modalPseudo?: 'supported' | 'unsupported';
} = {}): SidebarModalRoot {
  return {
    querySelector: selector => {
      if (selector === 'dialog:modal' && modalPseudo === 'unsupported') throw new SyntaxError('unsupported');
      return single[selector] ? {} : null;
    },
    querySelectorAll: () => layers.map(layer => ({ matches: (selector: string) => Boolean(layer.mobileSidebar) && selector.includes('data-mobile') })),
  };
}

test('Ctrl/Cmd+B is blocked while a modal layer is open or the sidebar is inert', () => {
  assert.equal(sidebarShortcutBlocked(modalRoot()), false, 'nothing open');
  assert.equal(sidebarShortcutBlocked(modalRoot({ single: { 'dialog:modal': true } })), true, 'native modal dialog');
  assert.equal(sidebarShortcutBlocked(modalRoot({ modalPseudo: 'unsupported', single: { 'dialog[open]': true } })), true, 'fallback without :modal');
  assert.equal(sidebarShortcutBlocked(modalRoot({ layers: [{}] })), true, 'Radix or aria-modal dialog');
  assert.equal(sidebarShortcutBlocked(modalRoot({ layers: [{ mobileSidebar: true }] })), false, 'the mobile sidebar sheet itself');
  assert.equal(sidebarShortcutBlocked(modalRoot({ layers: [{ mobileSidebar: true }, {}] })), true, 'a dialog over the mobile sheet');
  assert.equal(sidebarShortcutBlocked(modalRoot({ single: { '[data-slot="sidebar"][inert], [inert] [data-slot="sidebar"]': true } })), true, 'inert sidebar');
});
