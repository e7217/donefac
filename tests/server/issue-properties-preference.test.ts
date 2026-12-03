import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ISSUE_PROPERTIES_COLLAPSED_KEY,
  readPropertiesCollapsed,
  writePropertiesCollapsed,
} from '../../src/features/issue-properties-preference.js';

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

test('defaults to expanded', () => {
  assert.equal(ISSUE_PROPERTIES_COLLAPSED_KEY, 'donefac:issue-properties-collapsed');
  assert.equal(readPropertiesCollapsed(memoryStorage()), false);
  assert.equal(readPropertiesCollapsed(undefined), false);
});

test('round-trips the collapsed preference', () => {
  const storage = memoryStorage();
  writePropertiesCollapsed(storage, true);
  assert.equal(storage.getItem(ISSUE_PROPERTIES_COLLAPSED_KEY), 'true');
  assert.equal(readPropertiesCollapsed(storage), true);
  writePropertiesCollapsed(storage, false);
  assert.equal(readPropertiesCollapsed(storage), false);
});

test('ignores unknown stored values', () => {
  const storage = memoryStorage();
  storage.setItem(ISSUE_PROPERTIES_COLLAPSED_KEY, 'yes');
  assert.equal(readPropertiesCollapsed(storage), false);
});

test('falls back to default when storage throws', () => {
  assert.equal(readPropertiesCollapsed(failing), false);
  assert.doesNotThrow(() => writePropertiesCollapsed(failing, true));
  assert.doesNotThrow(() => writePropertiesCollapsed(undefined, true));
});
