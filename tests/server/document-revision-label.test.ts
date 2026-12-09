import test from 'node:test';
import assert from 'node:assert/strict';
import { documentRevisionLabel, formatRevisionTime } from '../../shared/document-revision-label.js';

test('revision times are shown in Seoul time', () => {
  assert.equal(formatRevisionTime('2026-12-09T06:12:00Z'), '12월 9일 오후 3:12');
  assert.equal(formatRevisionTime('2026-12-08T15:05:00Z'), '12월 9일 오전 12:05');
});

test('team revisions are labelled by time and Confluence revisions keep their source version', () => {
  assert.equal(documentRevisionLabel({ createdAt: '2026-12-09T06:12:00Z' }), '12월 9일 오후 3:12 버전');
  assert.equal(documentRevisionLabel({ createdAt: '2026-12-09T06:12:00Z', confluenceSourceVersion: 7 }), 'Confluence 원본 버전 7');
});
