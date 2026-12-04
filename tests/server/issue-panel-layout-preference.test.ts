import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampIssuePanelWidth,
  dragIssuePanelWidth,
  dragIssuePropertiesWidth,
  ISSUE_PANEL_LAYOUT_KEY,
  ISSUE_PANEL_MIN_WIDTH,
  ISSUE_PROPERTIES_MAX_WIDTH,
  ISSUE_PROPERTIES_MIN_WIDTH,
  keyboardLayoutWidth,
  readIssuePanelLayout,
  writeIssuePanelLayout,
} from '../../src/features/issue-panel-layout-preference.js';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: index => Array.from(values.keys())[index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
}

const failing: Storage = {
  length: 0,
  key: () => null,
  getItem: () => { throw new Error('blocked'); },
  setItem: () => { throw new Error('blocked'); },
  removeItem: () => { throw new Error('blocked'); },
  clear: () => { throw new Error('blocked'); },
};

test('defaults to the built-in layout', () => {
  assert.deepEqual(readIssuePanelLayout(memoryStorage()), { panelWidth: null, propertiesWidth: null });
  assert.deepEqual(readIssuePanelLayout(undefined), { panelWidth: null, propertiesWidth: null });
  assert.deepEqual(readIssuePanelLayout(failing), { panelWidth: null, propertiesWidth: null });
});

test('round-trips widths and removes the key when both are reset', () => {
  const storage = memoryStorage();
  writeIssuePanelLayout(storage, { panelWidth: 900, propertiesWidth: 300 });
  assert.deepEqual(readIssuePanelLayout(storage), { panelWidth: 900, propertiesWidth: 300 });
  writeIssuePanelLayout(storage, { panelWidth: null, propertiesWidth: null });
  assert.equal(storage.getItem(ISSUE_PANEL_LAYOUT_KEY), null);
  assert.doesNotThrow(() => writeIssuePanelLayout(failing, { panelWidth: 900, propertiesWidth: null }));
});

test('ignores malformed stored values and clamps the properties width', () => {
  const storage = memoryStorage();
  storage.setItem(ISSUE_PANEL_LAYOUT_KEY, '{not json');
  assert.deepEqual(readIssuePanelLayout(storage), { panelWidth: null, propertiesWidth: null });
  storage.setItem(ISSUE_PANEL_LAYOUT_KEY, JSON.stringify({ panelWidth: 'wide', propertiesWidth: 9999 }));
  assert.deepEqual(readIssuePanelLayout(storage), { panelWidth: null, propertiesWidth: ISSUE_PROPERTIES_MAX_WIDTH });
});

test('dragging a left edge leftwards widens and stays within bounds', () => {
  assert.equal(dragIssuePanelWidth(1000, 500, 400, 1600), 1100);
  assert.equal(dragIssuePanelWidth(1000, 500, 2000, 1600), ISSUE_PANEL_MIN_WIDTH);
  assert.equal(dragIssuePanelWidth(1000, 500, -2000, 1600), 1600 - 48);
  assert.equal(clampIssuePanelWidth(900, 500), ISSUE_PANEL_MIN_WIDTH);
  assert.equal(dragIssuePropertiesWidth(260, 800, 760), 300);
  assert.equal(dragIssuePropertiesWidth(260, 800, 1200), ISSUE_PROPERTIES_MIN_WIDTH);
});

test('arrow keys move the edge the way it looks', () => {
  assert.equal(keyboardLayoutWidth(300, 'ArrowLeft', 220, 440), 316);
  assert.equal(keyboardLayoutWidth(300, 'ArrowRight', 220, 440), 284);
  assert.equal(keyboardLayoutWidth(300, 'Home', 220, 440), 220);
  assert.equal(keyboardLayoutWidth(300, 'End', 220, 440), 440);
  assert.equal(keyboardLayoutWidth(300, 'a', 220, 440), null);
});
