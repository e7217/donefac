import assert from 'node:assert/strict';
import test from 'node:test';
import { formatScheduleRange, scheduleTimingLabel, summarizeProjectOverview } from '../../shared/project-overview.js';
import type { Issue, WorkflowStatus } from '../../shared/types.js';
import { defaultWorkflow } from '../../shared/workflow-helpers.js';

const today = '2026-01-28';
const createdAt = '2026-01-01T00:00:00Z';
const customStatuses: WorkflowStatus[] = [
  { id: 'doing', label: '진행 중', category: 'in_progress', color: '#456789' },
  { id: 'verifying', label: '검증 중', category: 'review', color: '#456789' },
  { id: 'shipped', label: '출시됨', category: 'done', color: '#456789' },
  { id: 'withdrawn', label: '철회됨', category: 'cancelled', color: '#456789' },
];

function issue(key: string, extra: Partial<Issue> = {}): Issue {
  return {
    id: `issue-${key}`, key, projectId: 'app', title: key, description: '', type: '작업', status: 'doing', priority: 'medium',
    assigneeId: null, collaboratorIds: [], parentId: null, labels: [], startDate: null, endDate: null, dueDate: null, estimate: null,
    cycle: null, module: null, release: null, version: 1, createdAt, updatedAt: createdAt, completedAt: null, ...extra,
  };
}

const summarize = (issues: Issue[]) => summarizeProjectOverview({
  issues, workflows: [{ ...defaultWorkflow('app'), statuses: customStatuses }],
}, 'app', today);

test('counts open, overdue and unscheduled work with the team overview queue rules', () => {
  const result = summarize([
    issue('APP-1', { startDate: '2026-01-10', endDate: '2026-01-20' }),
    issue('APP-2', { status: 'verifying', endDate: '2026-02-10', dueDate: '2026-01-27' }),
    issue('APP-3', { startDate: '2026-01-25', endDate: '2026-02-03' }),
    issue('APP-4', { status: 'shipped', endDate: '2026-01-01' }),
    issue('APP-5', { status: 'withdrawn', dueDate: '2026-01-02' }),
    issue('APP-6'),
    issue('OTHER-1', { projectId: 'other', endDate: '2026-01-01' }),
  ]);
  assert.deepEqual({ ...result, schedule: undefined }, {
    total: 6, completed: 1, open: 4, overdue: 2, unscheduled: 2, hasDates: true, schedule: undefined,
  });
  // The due date wins over the end date, so APP-2 is overdue although its bar ends later.
  assert.deepEqual(result.schedule.map(item => [item.issue.key, item.deadline, item.daysLeft]), [
    ['APP-1', '2026-01-20', -8], ['APP-2', '2026-01-27', -1], ['APP-3', '2026-02-03', 6],
  ]);
});

test('reports dated projects whose dated work is all closed, and lists start-only work after deadlines', () => {
  const closedOnly = summarize([issue('APP-1', { status: 'shipped', startDate: '2026-01-01', endDate: '2026-01-05' }), issue('APP-2')]);
  assert.equal(closedOnly.hasDates, true);
  assert.deepEqual(closedOnly.schedule, []);
  assert.equal(summarize([issue('APP-1'), issue('APP-2', { status: 'shipped' })]).hasDates, false);
  assert.equal(summarize([]).hasDates, false);

  const startOnly = summarize([issue('APP-9', { startDate: '2026-01-29' }), issue('APP-10', { endDate: '2026-03-01' })]);
  assert.deepEqual(startOnly.schedule.map(item => [item.issue.key, item.deadline]), [['APP-10', '2026-03-01'], ['APP-9', null]]);
  assert.equal(startOnly.unscheduled, 2);
  assert.equal(startOnly.overdue, 0);
});

test('orders equal deadlines by issue key numerically and ignores malformed dates', () => {
  const result = summarize([
    issue('APP-10', { endDate: '2026-02-01' }), issue('APP-9', { endDate: '2026-02-01' }),
    issue('APP-11', { endDate: '2026-02-30', startDate: 'soon' }),
  ]);
  assert.deepEqual(result.schedule.map(item => item.issue.key), ['APP-9', 'APP-10']);
  assert.equal(result.hasDates, true);
  // End-only work counts as unscheduled, as in the team overview queue.
  assert.equal(result.unscheduled, 3);
});

test('describes timing in words and formats compact ranges', () => {
  assert.equal(scheduleTimingLabel(-3), '3일 지남');
  assert.equal(scheduleTimingLabel(0), '오늘 마감');
  assert.equal(scheduleTimingLabel(5), '5일 남음');
  assert.equal(scheduleTimingLabel(null), '마감 미정');
  assert.equal(formatScheduleRange({ startDate: '2026-01-05', endDate: '2026-02-13', deadline: '2026-02-13' }), '1.5 – 2.13');
  assert.equal(formatScheduleRange({ startDate: '2026-01-05', endDate: '2026-01-05', deadline: '2026-01-05' }), '1.5');
  assert.equal(formatScheduleRange({ startDate: '2026-01-05', endDate: null, deadline: null }), '1.5 시작');
  assert.equal(formatScheduleRange({ startDate: null, endDate: '2026-11-30', deadline: '2026-11-30' }), '11.30 종료');
  assert.equal(formatScheduleRange({ startDate: null, endDate: null, deadline: '2026-12-01' }), '마감 12.1');
});
