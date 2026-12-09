import assert from 'node:assert/strict';
import test from 'node:test';
import { DOCUMENT_TOOLBAR_KEY, readDocumentToolbar, writeDocumentToolbar } from '../../src/features/document-toolbar-preference.js';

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

test('the sticky document toolbar is off by default, like Plane', () => {
  assert.equal(readDocumentToolbar(memoryStorage()), false);
  assert.equal(readDocumentToolbar(undefined), false);
  assert.equal(readDocumentToolbar(failing), false);
});

test('the toolbar choice is stored as a view preference', () => {
  const storage = memoryStorage();
  writeDocumentToolbar(storage, true);
  assert.equal(storage.getItem(DOCUMENT_TOOLBAR_KEY), 'on');
  assert.equal(readDocumentToolbar(storage), true);
  writeDocumentToolbar(storage, false);
  assert.equal(storage.getItem(DOCUMENT_TOOLBAR_KEY), 'off');
  assert.equal(readDocumentToolbar(storage), false);
});

test('unknown stored values and blocked storage fall back to off', () => {
  const storage = memoryStorage();
  storage.setItem(DOCUMENT_TOOLBAR_KEY, 'yes');
  assert.equal(readDocumentToolbar(storage), false);
  assert.doesNotThrow(() => writeDocumentToolbar(failing, true));
  assert.doesNotThrow(() => writeDocumentToolbar(undefined, true));
});
