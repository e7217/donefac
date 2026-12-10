import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.js';
import { Store } from '../../server/store.js';
import {
  DUE_DATE_CLEANUP_ACTION, foldLegacyDueDate, migrateLegacySavedView, migrateLegacyWorkflow, SYSTEM_ACTIVITY_ACTOR_ID,
} from '../../server/due-date-removal.js';
import type { Activity, Issue, ProjectWorkflow, SavedView } from '../../shared/types.js';
import { defaultWorkflow } from '../../shared/workflow-helpers.js';

type LegacyIssue = Issue & { dueDate?: unknown };
const base = {
  id: 'issue-1', key: 'NEO-1', projectId: 'project-neo', title: '정리', description: '', type: '작업', status: 'todo',
  priority: 'medium', assigneeId: null, collaboratorIds: [], parentId: null, labels: [], startDate: null, endDate: null,
  estimate: null, cycle: null, module: null, release: null, version: 3, createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z', completedAt: null,
} satisfies Issue;
const legacy = (values: Partial<LegacyIssue>): Issue => ({ ...base, ...values }) as Issue;

test('a due date without an end date becomes the end date', () => {
  const { issue, changed, note } = foldLegacyDueDate(legacy({ startDate: '2026-12-01', dueDate: '2026-12-09' }));
  assert.equal(changed, true);
  assert.equal(issue.endDate, '2026-12-09');
  assert.equal(issue.startDate, '2026-12-01');
  assert.equal(Object.hasOwn(issue, 'dueDate'), false);
  assert.equal(note, '목표 마감일 2026-12-09 → 종료일로 옮김');
});

test('a different due date is dropped in favour of the end date and kept in the history note', () => {
  const { issue, note } = foldLegacyDueDate(legacy({ endDate: '2026-11-23', dueDate: '2026-12-09' }));
  assert.equal(issue.endDate, '2026-11-23');
  assert.equal(Object.hasOwn(issue, 'dueDate'), false);
  assert.equal(note, '목표 마감일 2026-12-09 정리 (종료일 2026-11-23 유지)');
});

test('an equal or empty due date is removed without a history note', () => {
  for (const dueDate of ['2026-11-23', null]) {
    const { issue, changed, note } = foldLegacyDueDate(legacy({ endDate: '2026-11-23', dueDate }));
    assert.equal(changed, true);
    assert.equal(issue.endDate, '2026-11-23');
    assert.equal(Object.hasOwn(issue, 'dueDate'), false);
    assert.equal(note, null);
  }
});

test('a due date before the start date keeps the start date and leaves the end date empty', () => {
  const { issue, note } = foldLegacyDueDate(legacy({ startDate: '2026-12-10', dueDate: '2026-12-09' }));
  assert.equal(issue.startDate, '2026-12-10');
  assert.equal(issue.endDate, null);
  assert.equal(Object.hasOwn(issue, 'dueDate'), false);
  assert.equal(note, '목표 마감일 2026-12-09 정리 (시작일 2026-12-10보다 빨라 종료일로 옮기지 않음)');
});

test('an issue without the legacy key is left untouched', () => {
  const issue = legacy({ endDate: '2026-11-23' });
  const result = foldLegacyDueDate(issue);
  assert.equal(result.changed, false);
  assert.equal(result.issue, issue);
});

test('saved views and workflows migrate due date conditions to the end date', () => {
  const view = {
    filters: { query: '', status: 'all', assigneeId: 'all', type: 'all', planning: { dates: { mode: 'due_relative', toDays: 7 } } },
    sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'priority', direction: 'desc' }],
  } as unknown as Pick<SavedView, 'filters' | 'sort'>;
  const migrated = migrateLegacySavedView(view);
  assert.equal(migrated.changed, true);
  assert.deepEqual(migrated.view.filters.planning?.dates, { mode: 'end_relative', toDays: 7 });
  assert.deepEqual(migrated.view.sort, [{ field: 'endDate', direction: 'asc' }, { field: 'priority', direction: 'desc' }]);
  const both = migrateLegacySavedView({ ...view, sort: [{ field: 'dueDate', direction: 'asc' }, { field: 'endDate', direction: 'desc' }] } as unknown as typeof view);
  assert.deepEqual(both.view.sort, [{ field: 'endDate', direction: 'desc' }]);
  assert.equal(migrateLegacySavedView(migrated.view).changed, false);

  const workflow = {
    fieldRules: [{ issueType: '*', statusId: 'done', requiredFields: ['dueDate', 'endDate', 'assigneeId'] }],
    transitions: [{ from: 'todo', to: 'done', issueTypes: [], requiredFields: ['dueDate'] }],
  } as unknown as ProjectWorkflow;
  const next = migrateLegacyWorkflow(workflow);
  assert.equal(next.changed, true);
  assert.deepEqual(next.workflow.fieldRules[0].requiredFields, ['endDate', 'assigneeId']);
  assert.deepEqual(next.workflow.transitions[0].requiredFields, ['endDate']);
  assert.equal(migrateLegacyWorkflow(next.workflow).changed, false);
});

test('startup removes stored due dates once, records dropped values and migrates views and workflows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'donefac-due-date-'));
  try {
    createApp({ identity: 'trusted-header', dataDir: dir, deadlineReminderWorker: false }).close();
    const store = new Store(dir);
    const [first, second, third] = store.all<Issue>('issues').sort((a, b) => a.id.localeCompare(b.id));
    const write = (issue: Issue, values: Record<string, unknown>) => store.db.prepare('UPDATE issues SET json=? WHERE id=?')
      .run(JSON.stringify({ ...issue, ...values }), issue.id);
    write(first, { startDate: null, endDate: null, dueDate: '2026-12-09' });
    write(second, { startDate: '2026-11-01', endDate: '2026-11-23', dueDate: '2026-12-09' });
    write(third, { endDate: '2026-11-23', dueDate: '2026-11-23' });
    const now = new Date().toISOString();
    const legacyView = { id: 'view-legacy', projectId: first.projectId, name: '레거시 마감', authorId: 'user-min', layout: 'list',
      filters: { query: '', status: 'all', assigneeId: 'all', type: 'all', planning: { dates: { mode: 'due_missing' } } },
      sort: [{ field: 'dueDate', direction: 'asc' }], version: 1, createdAt: now, updatedAt: now };
    store.db.prepare('INSERT INTO saved_views(id,project_id,name,json) VALUES(?,?,?,?)')
      .run(legacyView.id, legacyView.projectId, legacyView.name, JSON.stringify(legacyView));
    const workflow = defaultWorkflow(first.projectId);
    store.put('workflows', { ...workflow, fieldRules: [{ issueType: '*', statusId: workflow.initialStatusId, requiredFields: ['dueDate'] }] });
    store.db.close();

    createApp({ identity: 'trusted-header', dataDir: dir, deadlineReminderWorker: false }).close();
    const reopened = new Store(dir);
    const issue = (id: string) => reopened.get<LegacyIssue>('issues', id)!;
    assert.equal(issue(first.id).endDate, '2026-12-09');
    assert.equal(issue(second.id).endDate, '2026-11-23');
    assert.equal(issue(third.id).endDate, '2026-11-23');
    for (const { id, version, updatedAt } of [first, second, third]) {
      assert.equal(Object.hasOwn(issue(id), 'dueDate'), false);
      assert.equal(issue(id).version, version + 1);
      assert.equal(issue(id).updatedAt, updatedAt);
    }
    const notes = () => reopened.all<Activity>('activities').filter(activity => activity.action === DUE_DATE_CLEANUP_ACTION);
    assert.deepEqual(notes().map(({ resourceId, actorId, detail }) => ({ resourceId, actorId, detail })).sort((a, b) => a.resourceId.localeCompare(b.resourceId)), [
      { resourceId: first.id, actorId: SYSTEM_ACTIVITY_ACTOR_ID, detail: '목표 마감일 2026-12-09 → 종료일로 옮김' },
      { resourceId: second.id, actorId: SYSTEM_ACTIVITY_ACTOR_ID, detail: '목표 마감일 2026-12-09 정리 (종료일 2026-11-23 유지)' },
    ].sort((a, b) => a.resourceId.localeCompare(b.resourceId)));
    const view = JSON.parse((reopened.db.prepare('SELECT json FROM saved_views WHERE id=?').get('view-legacy') as { json: string }).json) as SavedView;
    assert.deepEqual(view.filters.planning?.dates, { mode: 'end_missing' });
    assert.deepEqual(view.sort, [{ field: 'endDate', direction: 'asc' }]);
    assert.equal(view.version, 2);
    {
      const migrated = JSON.parse((reopened.db.prepare('SELECT json FROM workflows WHERE id=?').get(first.projectId) as { json: string }).json) as ProjectWorkflow;
      assert.deepEqual(migrated.fieldRules[0].requiredFields, ['endDate']);
      assert.equal(migrated.version, workflow.version + 1);
    }
    reopened.db.close();

    createApp({ identity: 'trusted-header', dataDir: dir, deadlineReminderWorker: false }).close();
    const again = new Store(dir);
    assert.equal(again.get<Issue>('issues', first.id)!.version, first.version + 1);
    assert.equal(again.all<Activity>('activities').filter(activity => activity.action === DUE_DATE_CLEANUP_ACTION).length, 2);
    assert.equal((JSON.parse((again.db.prepare('SELECT json FROM saved_views WHERE id=?').get('view-legacy') as { json: string }).json) as SavedView).version, 2);
    again.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the API refuses a target due date value and ignores an empty one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'donefac-due-date-api-'));
  const runtime = createApp({ identity: 'trusted-header', dataDir: dir, deadlineReminderWorker: false });
  const server = runtime.app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind');
    const post = (body: unknown) => fetch(`http://127.0.0.1:${address.port}/api/issues`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Actor-Id': 'user-min' }, body: JSON.stringify(body),
    });
    const refused = await post({ projectId: 'project-neo', title: '마감 있음', dueDate: '2026-12-09' });
    assert.equal(refused.status, 400);
    assert.match((await refused.json() as { error: string }).error, /종료일/);
    const created = await post({ projectId: 'project-neo', title: '빈 마감', dueDate: null, endDate: '2026-12-09' });
    assert.equal(created.status, 201);
    const issue = await created.json() as LegacyIssue;
    assert.equal(issue.endDate, '2026-12-09');
    assert.equal(Object.hasOwn(issue, 'dueDate'), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
