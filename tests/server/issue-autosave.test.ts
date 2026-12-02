import test from 'node:test';
import assert from 'node:assert/strict';
import type { Issue } from '../../shared/types.js';
import { ApiError } from '../../src/lib/api.js';
import {
  changedGroups, createIssueSaveQueue, rebaseChange,
  type IssueFieldChange, type IssueFieldGroup,
} from '../../src/features/issue-autosave.js';

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-1', key: 'T-1', projectId: 'p1', title: 'Title', description: 'body', descriptionFormat: 'plain',
    type: 'task', status: 'todo', priority: 'medium', assigneeId: null, reporterId: null,
    collaboratorIds: [], parentId: null, labels: [], startDate: null, endDate: null, dueDate: null,
    estimate: null, cycle: null, module: null, release: null, plannedEffortMinutes: null,
    cycleId: null, moduleId: null, releaseId: null, customFields: {},
    version: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', completedAt: null,
    ...overrides,
  } as Issue;
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function harness(opts: {
  base?: Issue; generation?: string;
  send: (body: Record<string, unknown>, call: number) => Promise<Issue>;
  latest?: () => Promise<Issue>;
}) {
  const base = opts.base ?? makeIssue();
  const bodies: Record<string, unknown>[] = [];
  const saved: Issue[] = [];
  const conflicts: { groups: IssueFieldGroup[]; change: IssueFieldChange }[] = [];
  const uncertain: IssueFieldChange[] = [];
  let ids = 0;
  const queue = createIssueSaveQueue({
    issueId: base.id, actorId: 'u1',
    base: () => base,
    restoreGeneration: () => opts.generation,
    send: async raw => { const body = JSON.parse(raw); bodies.push(body); return opts.send(body, bodies.length); },
    latest: opts.latest ?? (async () => { throw new Error('latest not expected'); }),
    onSaved: issue => saved.push(issue),
    onConflict: (groups, change) => conflicts.push({ groups, change }),
    onUncertain: change => uncertain.push(change),
    newRequestId: () => `req-${++ids}`,
  });
  return { queue, bodies, saved, conflicts, uncertain };
}

test('serializes back-to-back changes using the previous response version', async () => {
  let inFlight = 0; let maxInFlight = 0;
  const h = harness({
    send: async (body, call) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await tick(); inFlight--;
      return makeIssue({ ...(body as object), version: (body.expectedVersion as number) + 1 } as Partial<Issue>);
    },
  });
  const first = h.queue.enqueue({ group: 'priority', patch: { priority: 'high' } });
  const second = h.queue.enqueue({ group: 'assigneeId', patch: { assigneeId: 'u2' } });
  assert.equal(h.queue.pending(), 2);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(h.bodies.length, 2);
  assert.equal(maxInFlight, 1);
  assert.equal(h.bodies[0].expectedVersion, 1);
  assert.equal(h.bodies[1].expectedVersion, 2);
  assert.deepEqual(h.bodies[1], { expectedVersion: 2, assigneeId: 'u2' });
  assert.equal(a.version, 2);
  assert.equal(b.version, 3);
  assert.equal(h.saved.at(-1)?.version, 3);
  assert.equal(h.queue.pending(), 0);
});

test('409 on a different field rebases onto latest and resends', async () => {
  const latestIssue = makeIssue({ title: 'Renamed elsewhere', version: 2 });
  const h = harness({
    send: async (body, call) => {
      if (call === 1) throw new ApiError(409, 'conflict');
      return makeIssue({ title: 'Renamed elsewhere', priority: 'high', version: 3 });
    },
    latest: async () => latestIssue,
  });
  const result = await h.queue.enqueue({ group: 'priority', patch: { priority: 'high' } });
  assert.equal(h.bodies.length, 2);
  assert.equal(h.bodies[1].expectedVersion, 2);
  assert.equal(h.bodies[1].priority, 'high');
  assert.equal('title' in h.bodies[1], false);
  assert.equal(h.conflicts.length, 0);
  assert.equal(result.version, 3);
  assert.equal(h.saved.at(-1)?.version, 3);
});

test('409 on the same field reports conflict and does not resend', async () => {
  const h = harness({
    send: async () => { throw new ApiError(409, 'conflict'); },
    latest: async () => makeIssue({ description: 'someone else', version: 2 }),
  });
  const change: IssueFieldChange = { group: 'body', patch: { description: 'mine', descriptionFormat: 'plain' } };
  await assert.rejects(h.queue.enqueue(change));
  assert.equal(h.bodies.length, 1);
  assert.equal(h.conflicts.length, 1);
  assert.deepEqual(h.conflicts[0].groups, ['body']);
  assert.equal(h.conflicts[0].change, change);
  assert.equal(h.queue.pending(), 0);
});

test('a conflicted change is dropped and the next queued change still sends', async () => {
  const h = harness({
    send: async (body, call) => {
      if (call === 1) throw new ApiError(409, 'conflict');
      return makeIssue({ version: 3, priority: 'low' });
    },
    latest: async () => makeIssue({ title: 'changed', version: 2 }),
  });
  const first = h.queue.enqueue({ group: 'title', patch: { title: 'mine' } });
  const second = h.queue.enqueue({ group: 'priority', patch: { priority: 'low' } });
  await assert.rejects(first);
  await second;
  assert.equal(h.bodies.length, 2);
  assert.equal(h.bodies[1].expectedVersion, 2);
  assert.equal(h.conflicts.length, 1);
});

test('custom fields conflict per key, lists as a whole', () => {
  const base = makeIssue({ customFields: { a: 1, b: 1 } as Issue['customFields'] });
  const latest = makeIssue({ customFields: { a: 2, b: 1 } as Issue['customFields'], version: 2 });
  assert.deepEqual([...changedGroups(base, latest)], ['custom:a']);
  assert.deepEqual(rebaseChange(base, latest, { group: 'custom:b', patch: { customFields: { b: 5 } } }), { kind: 'rebased', change: { group: 'custom:b', patch: { customFields: { a: 2, b: 5 } } } });
  assert.deepEqual(rebaseChange(base, latest, { group: 'custom:a', patch: { customFields: { a: 5 } } }), { kind: 'conflict', groups: ['custom:a'] });

  const withLabel = makeIssue({ labels: ['x'], version: 2 });
  assert.deepEqual(rebaseChange(makeIssue(), withLabel, { group: 'labels', patch: { labels: ['y'] } }), { kind: 'conflict', groups: ['labels'] });
  const withCollab = makeIssue({ collaboratorIds: ['u9'], version: 2 });
  assert.deepEqual(rebaseChange(makeIssue(), withCollab, { group: 'collaboratorIds', patch: { collaboratorIds: ['u3'] } }), { kind: 'conflict', groups: ['collaboratorIds'] });
});

test('changedGroups maps paired fields to one group', () => {
  const base = makeIssue();
  assert.deepEqual([...changedGroups(base, makeIssue({ descriptionFormat: 'markdown' }))], ['body']);
  assert.deepEqual([...changedGroups(base, makeIssue({ status: 'done' }))], ['typeStatus']);
  assert.deepEqual([...changedGroups(base, makeIssue({ type: 'bug' }))], ['typeStatus']);
  assert.deepEqual([...changedGroups(base, makeIssue({ endDate: '2026-02-01' }))], ['dates']);
  assert.deepEqual([...changedGroups(base, makeIssue({ cycleId: 'c1' }))], ['cycleId']);
  assert.deepEqual([...changedGroups(base, makeIssue({ version: 5 }))], []);
});

test('lost response is retried with the same requestId', async () => {
  const h = harness({
    generation: 'g1',
    send: async (body, call) => {
      if (call === 1) throw new TypeError('network');
      return makeIssue({ priority: 'high', version: 2 });
    },
  });
  const change: IssueFieldChange = { group: 'priority', patch: { priority: 'high' } };
  const pendingResult = h.queue.enqueue(change);
  await tick(); await tick();
  assert.equal(h.uncertain.length, 1);
  assert.equal(h.uncertain[0], change);
  assert.equal(h.bodies[0].requestId, 'req-1');
  assert.equal(h.bodies[0].expectedRestoreGeneration, 'g1');
  const retried = await h.queue.retry();
  assert.equal(retried?.version, 2);
  assert.deepEqual(h.bodies[1], h.bodies[0]);
  assert.equal((await pendingResult).version, 2);
  assert.equal(h.queue.pending(), 0);
  assert.equal(await h.queue.retry(), null);
});

test('uncertain failure pauses later changes until retry', async () => {
  const h = harness({
    send: async (body, call) => {
      if (call === 1) throw new ApiError(503, 'unavailable');
      return makeIssue({ version: (body.expectedVersion as number) + 1 });
    },
  });
  const first = h.queue.enqueue({ group: 'priority', patch: { priority: 'high' } });
  const second = h.queue.enqueue({ group: 'estimate', patch: { estimate: 3 } });
  await tick(); await tick();
  assert.equal(h.bodies.length, 1);
  assert.equal(h.queue.pending(), 2);
  assert.equal(h.bodies[0].requestId, undefined);
  await h.queue.retry();
  await Promise.all([first, second]);
  assert.equal(h.bodies.length, 3);
  assert.equal(h.bodies[2].expectedVersion, 2);
});

test('definite 4xx failure rejects the change and continues', async () => {
  const h = harness({
    send: async (body, call) => {
      if (call === 1) throw new ApiError(400, 'bad');
      return makeIssue({ version: 2 });
    },
  });
  const first = h.queue.enqueue({ group: 'priority', patch: { priority: 'bogus' } });
  const second = h.queue.enqueue({ group: 'estimate', patch: { estimate: 3 } });
  await assert.rejects(first, (err: unknown) => err instanceof ApiError && err.status === 400);
  await second;
  assert.equal(h.uncertain.length, 0);
  assert.equal(h.bodies[1].expectedVersion, 1);
});

test('typeStatus change carrying customFields conflicts when its own custom key changed elsewhere', () => {
  const base = makeIssue({ customFields: { x: 1, y: 1 } as Issue['customFields'] });
  const latest = makeIssue({ customFields: { x: 2, y: 1 } as Issue['customFields'], version: 2 });
  const change: IssueFieldChange = { group: 'typeStatus', patch: { status: 'done', customFields: { x: 9, y: 1 } } };
  assert.deepEqual(rebaseChange(base, latest, change), { kind: 'conflict', groups: ['custom:x'] });
});

test('typeStatus rebase keeps keys the user did not touch at their latest value', async () => {
  const base = makeIssue({ customFields: { x: 1, y: 1 } as Issue['customFields'] });
  const latest = makeIssue({ customFields: { x: 1, y: 2 } as Issue['customFields'], version: 2 });
  const h = harness({
    base,
    send: async (body, call) => {
      if (call === 1) throw new ApiError(409, 'conflict');
      return makeIssue({ version: 3 });
    },
    latest: async () => latest,
  });
  await h.queue.enqueue({ group: 'typeStatus', patch: { status: 'done', customFields: { x: 5, y: 1 } } });
  assert.equal(h.conflicts.length, 0);
  assert.equal(h.bodies[1].expectedVersion, 2);
  assert.deepEqual(h.bodies[1].customFields, { x: 5, y: 2 });
  assert.equal(h.bodies[1].status, 'done');
});

test('typeStatus rebase with unchanged customFields does not revert another user\'s custom change', () => {
  const base = makeIssue({ customFields: { x: 1, y: 1 } as Issue['customFields'] });
  const latest = makeIssue({ customFields: { x: 1, y: 2 } as Issue['customFields'], version: 2 });
  const result = rebaseChange(base, latest, { group: 'typeStatus', patch: { status: 'done', customFields: { x: 1, y: 1 } } });
  assert.deepEqual(result, { kind: 'rebased', change: { group: 'typeStatus', patch: { status: 'done', customFields: { x: 1, y: 2 } } } });
});

test('typeStatus rebase without customFields in the patch is left alone; custom group without map does not throw', () => {
  const base = makeIssue(); const latest = makeIssue({ title: 'x', version: 2 });
  assert.deepEqual(rebaseChange(base, latest, { group: 'typeStatus', patch: { status: 'done' } }),
    { kind: 'rebased', change: { group: 'typeStatus', patch: { status: 'done' } } });
  assert.deepEqual(rebaseChange(base, latest, { group: 'custom:k', patch: {} }),
    { kind: 'rebased', change: { group: 'custom:k', patch: {} } });
});

test('a change waiting behind a 409 is checked against the latest copy, not sent over it', async () => {
  // Title and body are queued together; the title meets a 409 and latest also carries a colleague's body.
  for (const titleConflicts of [false, true]) {
    const latestIssue = makeIssue({ description: 'peer body', version: 2, ...(titleConflicts ? { title: 'peer title' } : {}) });
    const h = harness({
      send: async (body, call) => {
        if (call === 1) throw new ApiError(409, 'conflict');
        return makeIssue({ ...latestIssue, ...(body as object), version: (body.expectedVersion as number) + 1 } as Partial<Issue>);
      },
      latest: async () => latestIssue,
    });
    const title = h.queue.enqueue({ group: 'title', patch: { title: 'my title' } });
    const bodyChange: IssueFieldChange = { group: 'body', patch: { description: 'my body', descriptionFormat: 'markdown' } };
    const body = h.queue.enqueue(bodyChange);
    if (titleConflicts) await assert.rejects(title); else await title;
    await assert.rejects(body);
    assert.equal(h.bodies.some(sent => sent.description === 'my body'), false);
    assert.deepEqual(h.conflicts.map(conflict => conflict.groups), [...(titleConflicts ? [['title']] : []), ['body']]);
    assert.equal(h.conflicts.at(-1)?.change, bodyChange);
    assert.equal(h.queue.pending(), 0);
  }
});

test('a waiting change on another field is rebased after an earlier 409 and still sends', async () => {
  const latestIssue = makeIssue({ description: 'peer body', version: 2 });
  const h = harness({
    send: async (body, call) => {
      if (call === 1) throw new ApiError(409, 'conflict');
      return makeIssue({ ...latestIssue, ...(body as object), version: (body.expectedVersion as number) + 1 } as Partial<Issue>);
    },
    latest: async () => latestIssue,
  });
  const title = h.queue.enqueue({ group: 'title', patch: { title: 'my title' } });
  const priority = h.queue.enqueue({ group: 'priority', patch: { priority: 'high' } });
  await title; await priority;
  assert.deepEqual(h.bodies.map(sent => sent.expectedVersion), [1, 2, 3]);
  assert.equal(h.conflicts.length, 0);
});

test('a 409 that rejects a stale GitLab status proposal is not resent on the latest copy', async () => {
  const stale = new ApiError(409, 'GitLab에서 상태를 다시 확인해 주세요.', { reason: 'gitlab_status_suggestion_stale' });
  const h = harness({
    send: async () => { throw stale; },
    latest: async () => { throw new Error('latest not expected'); },
  });
  await assert.rejects(h.queue.enqueue({ group: 'typeStatus', patch: { status: 'done', gitlabStatusSuggestionToken: 't1' } }), error => error === stale);
  assert.equal(h.bodies.length, 1);
  assert.deepEqual(h.conflicts, []);
  assert.equal(h.queue.pending(), 0);
});

test('a second 409 rebases the already-rebased patch, so an earlier outside custom edit is kept', async () => {
  const base = makeIssue({ customFields: { x: 'old', y: 'old' } });
  const firstOutside = makeIssue({ customFields: { x: 'colleague', y: 'old' }, version: 2 });
  const savedPriority = makeIssue({ priority: 'high', customFields: { x: 'colleague', y: 'old' }, version: 3 });
  const secondOutside = makeIssue({ priority: 'high', title: 'Renamed', customFields: { x: 'colleague', y: 'old' }, version: 4 });
  const latests = [firstOutside, secondOutside];
  const h = harness({
    base,
    send: async (body, call) => {
      if (call === 1 || call === 3) throw new ApiError(409, 'conflict');
      if (call === 2) return savedPriority;
      return makeIssue({ ...secondOutside, ...(body as object), version: 5 } as Partial<Issue>);
    },
    latest: async () => latests.shift()!,
  });
  const first = h.queue.enqueue({ group: 'priority', patch: { priority: 'high' } });
  const second = h.queue.enqueue({ group: 'typeStatus', patch: { status: 'done', customFields: { x: 'old', y: 'mine' } } });
  await Promise.all([first, second]);
  assert.equal(h.bodies.length, 4);
  assert.deepEqual(h.bodies[3].customFields, { x: 'colleague', y: 'mine' });
  assert.equal(h.conflicts.length, 0);
});
