import { isCalendarDate } from '../shared/calendar.js';
import { LEGACY_DATE_FILTER_MODES } from '../shared/issue-view.js';
import type { Activity, Issue, ProjectWorkflow, SavedView } from '../shared/types.js';
import type { Store } from './store.js';
import { migrateLegacyRequiredFields } from './workflows.js';

/**
 * Issue #9 removed the issue target due date (목표 마감일, `dueDate`). Issues keep only a start and an end date.
 * These helpers fold stored due dates into the end date once, on startup and on backup import, and are idempotent:
 * a record without the legacy key is left untouched.
 */

/** Actor of activities the server records on its own. The issue history shows it as "시스템". */
export const SYSTEM_ACTIVITY_ACTOR_ID = 'system';
export const DUE_DATE_CLEANUP_ACTION = '목표 마감일 정리';

type LegacyIssue = Issue & { dueDate?: unknown };
export interface DueDateCleanup { issue: Issue; changed: boolean; note: string | null }

/** Folds a legacy `dueDate` into `endDate` and returns the note to keep in the issue history when a value was dropped. */
export function foldLegacyDueDate(input: Issue): DueDateCleanup {
  const legacy = input as LegacyIssue;
  if (!Object.hasOwn(legacy, 'dueDate')) return { issue: input, changed: false, note: null };
  const { dueDate, ...rest } = legacy;
  const issue: Issue = rest;
  if (dueDate === null || dueDate === undefined || dueDate === '') return { issue, changed: true, note: null };
  if (!isCalendarDate(dueDate)) return { issue, changed: true, note: `목표 마감일 ${String(dueDate)} 정리 (올바른 날짜가 아님)` };
  if (issue.endDate === dueDate) return { issue, changed: true, note: null };
  if (issue.endDate) return { issue, changed: true, note: `목표 마감일 ${dueDate} 정리 (종료일 ${issue.endDate} 유지)` };
  // Moving the due date into an empty end date would put it before the start date. Keep the start date the
  // person entered, leave the end date empty, and keep the due date only in the history.
  if (issue.startDate && issue.startDate > dueDate) {
    return { issue, changed: true, note: `목표 마감일 ${dueDate} 정리 (시작일 ${issue.startDate}보다 빨라 종료일로 옮기지 않음)` };
  }
  return { issue: { ...issue, endDate: dueDate }, changed: true, note: `목표 마감일 ${dueDate} → 종료일로 옮김` };
}

export function dueDateCleanupActivity(issueId: string, note: string, id: string, createdAt: string): Activity {
  return { id, resourceType: 'issue', resourceId: issueId, actorId: SYSTEM_ACTIVITY_ACTOR_ID, action: DUE_DATE_CLEANUP_ACTION, detail: note, createdAt };
}

/** Rewrites due date conditions and sorting in a stored saved view as end date ones. */
export function migrateLegacySavedView<T extends Pick<SavedView, 'filters' | 'sort'>>(view: T): { view: T; changed: boolean } {
  let changed = false;
  let next = view;
  const dates = view.filters?.planning?.dates as { mode?: unknown } | undefined;
  const mode = typeof dates?.mode === 'string' && Object.hasOwn(LEGACY_DATE_FILTER_MODES, dates.mode) ? LEGACY_DATE_FILTER_MODES[dates.mode] : null;
  if (mode && view.filters.planning?.dates) {
    next = { ...next, filters: { ...next.filters, planning: { ...next.filters.planning, dates: { ...view.filters.planning.dates, mode } } } } as T;
    changed = true;
  }
  const sort = view.sort as { field: string; direction: 'asc' | 'desc' }[] | undefined;
  if (sort?.some(rule => rule.field === 'dueDate')) {
    const explicitEnd = sort.some(rule => rule.field === 'endDate');
    const rules = sort.flatMap(rule => rule.field !== 'dueDate' ? [rule] : explicitEnd ? [] : [{ ...rule, field: 'endDate' }]);
    next = { ...next, sort: rules.length ? rules : undefined } as T;
    if (!rules.length) delete (next as { sort?: unknown }).sort;
    changed = true;
  }
  return { view: next, changed };
}

/** Rewrites `dueDate` required fields in a stored workflow as `endDate`. */
export function migrateLegacyWorkflow(workflow: ProjectWorkflow): { workflow: ProjectWorkflow; changed: boolean } {
  let changed = false;
  const migrate = <T extends { requiredFields?: unknown }>(entry: T): T => {
    if (!Array.isArray(entry.requiredFields) || !entry.requiredFields.includes('dueDate')) return entry;
    changed = true;
    return { ...entry, requiredFields: [...new Set(migrateLegacyRequiredFields(entry.requiredFields) as string[])] };
  };
  const next = { ...workflow, fieldRules: (workflow.fieldRules ?? []).map(migrate), transitions: (workflow.transitions ?? []).map(migrate) };
  return { workflow: changed ? next : workflow, changed };
}

/**
 * One-time startup cleanup for data stored before #9. Issues get a new version so editors holding the old
 * version reload before saving, while `updatedAt` stays as it was because no person edited the issue.
 */
export function removeStoredDueDates(store: Store, newId: () => string, now: () => string): { issues: number; notes: number; savedViews: number; workflows: number } {
  const result = { issues: 0, notes: 0, savedViews: 0, workflows: 0 };
  store.transaction(() => {
    const rows = store.db.prepare(`SELECT json FROM issues WHERE json_type(json,'$.dueDate') IS NOT NULL`).all() as { json: string }[];
    const at = now();
    for (const row of rows) {
      const stored = JSON.parse(row.json) as Issue;
      const { issue, changed, note } = foldLegacyDueDate(stored);
      if (!changed) continue;
      store.put('issues', { ...issue, version: stored.version + 1 });
      result.issues++;
      if (note) { store.put('activities', dueDateCleanupActivity(issue.id, note, newId(), at)); result.notes++; }
    }
    for (const view of store.all<SavedView>('saved_views')) {
      const migrated = migrateLegacySavedView(view);
      if (!migrated.changed) continue;
      store.db.prepare('UPDATE saved_views SET json=? WHERE id=?').run(JSON.stringify({ ...migrated.view, version: view.version + 1 }), view.id);
      result.savedViews++;
    }
    for (const workflow of store.all<ProjectWorkflow & { projectId: string }>('workflows')) {
      const migrated = migrateLegacyWorkflow(workflow);
      if (!migrated.changed) continue;
      store.put('workflows', { ...migrated.workflow, version: workflow.version + 1 });
      result.workflows++;
    }
  });
  return result;
}
