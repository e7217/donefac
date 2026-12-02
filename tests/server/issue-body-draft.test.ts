import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearIssueBodyDrafts,
  ISSUE_BODY_DRAFT_PREFIX,
  issueBodyDraftKey,
  readIssueBodyDraft,
  settleIssueBodyDraft,
  writeIssueBodyDraft,
  type IssueBodyDraft,
} from '../../src/features/issue-body-draft.js';
import type { Issue } from '../../shared/types.js';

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

const draft: IssueBodyDraft = {
  title: 'Title', description: 'Body', descriptionFormat: 'markdown', baseVersion: 3, requestId: null, savedAt: '2026-01-01T00:00:00.000Z',
};
const saved = (patch: Partial<Issue> = {}) => ({ title: 'Title', description: 'Body', descriptionFormat: 'markdown', ...patch }) as Issue;

test('keeps draft until server version covers it', () => {
  const storage = memoryStorage();
  const key = issueBodyDraftKey('actor-a', 'issue-a', 'gen');
  assert.ok(key.startsWith(ISSUE_BODY_DRAFT_PREFIX));
  assert.equal(writeIssueBodyDraft(storage, key, draft), true);
  assert.deepEqual(readIssueBodyDraft(storage, key), draft);
  settleIssueBodyDraft(storage, key, saved({ description: 'Other' }));
  assert.deepEqual(readIssueBodyDraft(storage, key), draft);
  settleIssueBodyDraft(storage, key, saved({ title: 'Other' }));
  assert.notEqual(readIssueBodyDraft(storage, key), null);
  settleIssueBodyDraft(storage, key, saved({ descriptionFormat: 'plain' }));
  assert.notEqual(readIssueBodyDraft(storage, key), null);
  settleIssueBodyDraft(storage, key, saved());
  assert.equal(storage.getItem(key), null);
});

test('rejects malformed stored values', () => {
  const storage = memoryStorage();
  const key = issueBodyDraftKey('actor-a', 'issue-a', undefined);
  assert.equal(readIssueBodyDraft(storage, key), null);
  for (const raw of ['{', 'null', '[]', '"x"', JSON.stringify({ ...draft, title: 1 }), JSON.stringify({ ...draft, descriptionFormat: 'html' }),
    JSON.stringify({ ...draft, baseVersion: 0 }), JSON.stringify({ ...draft, baseVersion: 1.5 }), JSON.stringify({ ...draft, requestId: 5 }),
    JSON.stringify({ ...draft, savedAt: undefined })]) {
    storage.setItem(key, raw);
    assert.equal(readIssueBodyDraft(storage, key), null, raw);
  }
  storage.setItem(key, JSON.stringify({ ...draft, requestId: 'req-1', extra: 1 }));
  assert.deepEqual(readIssueBodyDraft(storage, key), { ...draft, requestId: 'req-1' });
});

test('write survives quota errors', () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  assert.equal(writeIssueBodyDraft(storage, issueBodyDraftKey('a', 'i', undefined), draft), false);
  storage.getItem = () => { throw new Error('denied'); };
  assert.equal(readIssueBodyDraft(storage, 'k'), null);
  assert.doesNotThrow(() => settleIssueBodyDraft(storage, 'k', saved()));
  assert.doesNotThrow(() => clearIssueBodyDrafts(storage));
});

test('clear by actor removes only that actor\'s drafts', () => {
  const storage = memoryStorage();
  const keys = [
    issueBodyDraftKey('actor-a', 'issue-a', undefined), issueBodyDraftKey('actor-a', 'issue-b', 'gen'),
    issueBodyDraftKey('actor-b', 'issue-a', undefined), issueBodyDraftKey('actor-a2', 'issue-a', undefined),
  ];
  for (const key of keys) writeIssueBodyDraft(storage, key, draft);
  storage.setItem('donefac:actor', 'actor-a');
  clearIssueBodyDrafts(storage, 'actor-a');
  assert.equal(storage.length, 3);
  assert.notEqual(storage.getItem(keys[2]), null);
  assert.notEqual(storage.getItem(keys[3]), null);
  clearIssueBodyDrafts(storage);
  assert.equal(storage.length, 1);
  assert.equal(storage.getItem('donefac:actor'), 'actor-a');
});

test('keeps which fields were edited', () => {
  const storage = memoryStorage();
  const key = issueBodyDraftKey('actor-a', 'issue-a', 'gen');
  const edited = { ...draft, edited: { title: false, body: true } };
  assert.equal(writeIssueBodyDraft(storage, key, edited), true);
  assert.deepEqual(readIssueBodyDraft(storage, key), edited);
  for (const flags of [null, 'yes', { title: true }, { title: 'no', body: true }]) {
    storage.setItem(key, JSON.stringify({ ...draft, edited: flags }));
    assert.equal(readIssueBodyDraft(storage, key), null, JSON.stringify(flags));
  }
});
