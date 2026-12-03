import type { Issue, IssueDescriptionFormat } from '../../shared/types';

export const ISSUE_BODY_DRAFT_PREFIX = 'donefac:issue-body-draft:1:';

export interface IssueBodyDraft {
  title: string;
  description: string;
  descriptionFormat: IssueDescriptionFormat;
  baseVersion: number;
  requestId: string | null;
  savedAt: string;
  /** Which fields the person edited; the others only copy the server text the draft started from. */
  edited?: { title: boolean; body: boolean };
}

export function issueBodyDraftKey(actorId: string, issueId: string, restoreGeneration: string | undefined): string {
  return ISSUE_BODY_DRAFT_PREFIX + JSON.stringify([actorId, issueId, restoreGeneration ?? null]);
}

export function readIssueBodyDraft(storage: Storage, key: string): IssueBodyDraft | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Partial<Record<keyof IssueBodyDraft, unknown>>;
    if (typeof v.title !== 'string' || typeof v.description !== 'string' ||
        (v.descriptionFormat !== 'plain' && v.descriptionFormat !== 'markdown') ||
        typeof v.baseVersion !== 'number' || !Number.isSafeInteger(v.baseVersion) || v.baseVersion < 1 ||
        (v.requestId !== null && typeof v.requestId !== 'string') || typeof v.savedAt !== 'string') return null;
    const edited = v.edited as { title?: unknown; body?: unknown } | null | undefined;
    if (edited !== undefined && (!edited || typeof edited !== 'object' || typeof edited.title !== 'boolean' || typeof edited.body !== 'boolean')) return null;
    return { title: v.title, description: v.description, descriptionFormat: v.descriptionFormat,
      baseVersion: v.baseVersion, requestId: v.requestId, savedAt: v.savedAt,
      ...(edited ? { edited: { title: edited.title as boolean, body: edited.body as boolean } } : {}) };
  } catch { return null; }
}

export function writeIssueBodyDraft(storage: Storage, key: string, draft: IssueBodyDraft): boolean {
  try {
    storage.setItem(key, JSON.stringify(draft));
    return true;
  } catch { return false; }
}

/** Removes the draft once the server copy already holds the same title, description and format. */
export function settleIssueBodyDraft(storage: Storage, key: string, saved: Issue): void {
  try {
    const draft = readIssueBodyDraft(storage, key);
    if (draft && draft.title === saved.title && draft.description === saved.description &&
        draft.descriptionFormat === (saved.descriptionFormat ?? 'plain')) storage.removeItem(key);
  } catch { /* A draft that cannot be settled stays for the next attempt. */ }
}

export function clearIssueBodyDrafts(storage: Storage, actorId?: string): void {
  try {
    const prefix = actorId === undefined ? ISSUE_BODY_DRAFT_PREFIX : `${ISSUE_BODY_DRAFT_PREFIX}[${JSON.stringify(actorId)},`;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch { /* Unavailable storage has nothing to clear. */ }
}
