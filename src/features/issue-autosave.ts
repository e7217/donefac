import type { Issue } from '../../shared/types';
import { ApiError } from '../lib/api';

export type IssueFieldGroup = 'title' | 'body' | 'typeStatus' | 'priority' | 'assigneeId' | 'reporterId' | 'collaboratorIds' |
  'dates' | 'estimate' | 'plannedEffortMinutes' | 'parentId' | 'cycleId' | 'moduleId' | 'releaseId' | 'labels' | `custom:${string}`;

/** `body` carries {description, descriptionFormat}; `typeStatus` {type?, status?, customFields?}; `dates` {startDate?, endDate?, dueDate?, schedulePreviewId?}. */
export interface IssueFieldChange { group: IssueFieldGroup; patch: Record<string, unknown> }

export interface IssueSaveQueue {
  enqueue(change: IssueFieldChange): Promise<Issue>;
  pending(): number;
  retry(): Promise<Issue | null>;
  dispose(): void;
}

export class IssueSaveConflictError extends Error {
  constructor(public groups: IssueFieldGroup[]) { super('다른 변경과 충돌해 저장하지 않았습니다.'); }
}

/** A 409 that rejects a GitLab status proposal, not the issue version: resending it on a newer copy cannot succeed. */
function isStaleProposal(err: ApiError) {
  const details = err.details as { reason?: unknown } | null | undefined;
  return typeof details === 'object' && details !== null && details.reason === 'gitlab_status_suggestion_stale';
}

const sameValue = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
const sortedList = (value: unknown) => Array.isArray(value) ? [...value].sort() : value;

export function changedGroups(base: Issue, latest: Issue): Set<IssueFieldGroup> {
  const groups = new Set<IssueFieldGroup>();
  const differs = (...fields: (keyof Issue)[]) => fields.some(field => !sameValue(base[field], latest[field]));
  if (differs('title')) groups.add('title');
  if (!sameValue(base.description, latest.description) ||
      (base.descriptionFormat ?? 'plain') !== (latest.descriptionFormat ?? 'plain')) groups.add('body');
  if (differs('type', 'status')) groups.add('typeStatus');
  if (differs('priority')) groups.add('priority');
  if (differs('assigneeId')) groups.add('assigneeId');
  if (differs('reporterId')) groups.add('reporterId');
  if (!sameValue(sortedList(base.collaboratorIds), sortedList(latest.collaboratorIds))) groups.add('collaboratorIds');
  if (differs('startDate', 'endDate', 'dueDate')) groups.add('dates');
  if (differs('estimate')) groups.add('estimate');
  if (differs('plannedEffortMinutes')) groups.add('plannedEffortMinutes');
  if (differs('parentId')) groups.add('parentId');
  if (differs('cycleId')) groups.add('cycleId');
  if (differs('moduleId')) groups.add('moduleId');
  if (differs('releaseId')) groups.add('releaseId');
  if (!sameValue(sortedList(base.labels), sortedList(latest.labels))) groups.add('labels');
  const before = base.customFields ?? {}; const after = latest.customFields ?? {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!sameValue(sortedList(before[key]), sortedList(after[key]))) groups.add(`custom:${key}`);
  }
  return groups;
}

type CustomFields = NonNullable<Issue['customFields']>;

/** Keys of a patch's full `customFields` map that differ from base (changed, added or removed). */
function ownCustomKeys(base: Issue, change: IssueFieldChange): string[] {
  const { patch, group } = change;
  if (group.startsWith('custom:')) return [group.slice('custom:'.length)];
  const mine = patch.customFields;
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return [];
  const before = base.customFields ?? {}; const after = mine as CustomFields;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => !sameValue(sortedList(before[key]), sortedList(after[key])));
}

export function rebaseChange(base: Issue, latest: Issue, change: IssueFieldChange):
  { kind: 'rebased'; change: IssueFieldChange } | { kind: 'conflict'; groups: IssueFieldGroup[] } {
  const changed = changedGroups(base, latest);
  const touched: IssueFieldGroup[] = [change.group];
  const ownKeys = ownCustomKeys(base, change);
  for (const key of ownKeys) if (!touched.includes(`custom:${key}`)) touched.push(`custom:${key}`);
  const conflicts = touched.filter(candidate => changed.has(candidate));
  if (conflicts.length) return { kind: 'conflict', groups: conflicts };
  const mine = change.patch.customFields;
  const hasMap = !!mine && typeof mine === 'object' && !Array.isArray(mine);
  if (!hasMap) return { kind: 'rebased', change };
  // customFields is replaced wholesale by the server, so keep every key the user did not change at its latest value.
  const merged: CustomFields = { ...(latest.customFields ?? {}) };
  const own = mine as CustomFields;
  for (const key of ownKeys) { if (key in own) merged[key] = own[key]; else delete merged[key]; }
  return { kind: 'rebased', change: { ...change, patch: { ...change.patch, customFields: merged } } };
}

export interface IssueSaveQueueOptions {
  issueId: string;
  actorId: string;
  base: () => Issue;
  restoreGeneration: () => string | undefined;
  send: (body: string) => Promise<Issue>;
  latest: () => Promise<Issue>;
  onSaved: (issue: Issue) => void;
  onConflict: (groups: IssueFieldGroup[], change: IssueFieldChange) => void;
  onUncertain: (change: IssueFieldChange) => void;
  newRequestId: () => string;
}

interface Job {
  change: IssueFieldChange;
  resolve: (issue: Issue) => void;
  reject: (error: unknown) => void;
  promise: Promise<Issue>;
  /** Set once a send may have reached the server, so a retry resends the identical request. */
  body?: string;
  rebased: boolean;
  /** Patch to send; replaced by the rebased patch after a 409. */
  patch: Record<string, unknown>;
}

const isUncertain = (err: unknown) => !(err instanceof ApiError) || err.status >= 500;

export function createIssueSaveQueue(options: IssueSaveQueueOptions): IssueSaveQueue {
  const jobs: Job[] = [];
  let known: Issue | null = null;
  let running = false;
  let paused: Job | null = null;
  let disposed = false;

  const confirmed = () => known ??= options.base();

  function buildBody(job: Job) {
    const generation = options.restoreGeneration();
    return JSON.stringify({
      expectedVersion: confirmed().version, ...job.patch,
      ...(generation ? { requestId: options.newRequestId(), expectedRestoreGeneration: generation } : {}),
    });
  }
  const finish = (job: Job) => { const index = jobs.indexOf(job); if (index >= 0) jobs.splice(index, 1); };

  /**
   * The confirmed copy moved to a server copy this queue did not save (after a 409). Every change still
   * waiting was made against `previous`, so it is rebased onto `latest` or dropped as a conflict, the same
   * as if it had met the 409 itself; otherwise it would be sent with the new version and overwrite unchecked.
   */
  function recheckWaiting(previous: Issue, latest: Issue, current: Job) {
    for (const waiting of [...jobs]) {
      if (waiting === current) continue;
      const verdict = rebaseChange(previous, latest, { group: waiting.change.group, patch: waiting.patch });
      if (verdict.kind === 'conflict') {
        finish(waiting);
        options.onConflict(verdict.groups, waiting.change);
        waiting.reject(new IssueSaveConflictError(verdict.groups));
      } else {
        waiting.patch = verdict.change.patch;
        waiting.body = undefined;
      }
    }
  }

  async function attempt(job: Job): Promise<void> {
    const body = job.body ?? buildBody(job);
    job.body = body;
    let saved: Issue;
    try {
      saved = await options.send(body);
    } catch (err) {
      if (disposed) { finish(job); job.reject(err); return; }
      if (err instanceof ApiError && err.status === 409 && !job.rebased && !isStaleProposal(err)) {
        let latest: Issue;
        try { latest = await options.latest(); } catch (latestError) { finish(job); job.reject(latestError); return; }
        const previous = confirmed();
        // Rebase what would be sent: an earlier rebase may already have moved the patch onto a newer copy.
        const verdict = rebaseChange(previous, latest, { group: job.change.group, patch: job.patch });
        known = latest;
        if (verdict.kind === 'conflict') {
          finish(job);
          options.onConflict(verdict.groups, job.change);
          job.reject(new IssueSaveConflictError(verdict.groups));
          // The waiting changes were made against `previous` too; check them against what someone else changed.
          recheckWaiting(previous, latest, job);
          return;
        }
        recheckWaiting(previous, latest, job);
        job.rebased = true; job.body = undefined; job.patch = verdict.change.patch;
        return attempt(job);
      }
      if (isUncertain(err)) { paused = job; options.onUncertain(job.change); return; }
      finish(job); job.reject(err);
      return;
    }
    known = saved;
    finish(job);
    options.onSaved(saved);
    job.resolve(saved);
  }

  async function run() {
    if (running) return;
    running = true;
    try {
      while (jobs.length && !paused && !disposed) await attempt(jobs[0]);
    } finally { running = false; }
  }

  return {
    enqueue(change) {
      let resolve!: Job['resolve']; let reject!: Job['reject'];
      const promise = new Promise<Issue>((res, rej) => { resolve = res; reject = rej; });
      if (disposed) { reject(new Error('저장 대기열이 닫혔습니다.')); return promise; }
      jobs.push({ change, resolve, reject, promise, rebased: false, patch: change.patch });
      void run();
      return promise;
    },
    pending: () => jobs.length,
    retry() {
      const job = paused;
      if (!job || disposed) return Promise.resolve(null);
      paused = null;
      void run();
      return job.promise;
    },
    dispose() {
      disposed = true; paused = null;
      for (const job of jobs.splice(0)) job.reject(new Error('저장 대기열이 닫혔습니다.'));
    },
  };
}
