'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CalendarRange, Check, Loader2, Plus, RefreshCw, X } from 'lucide-react';
import { CalendarError, createCalendarMath, defaultWorkCalendar, isCalendarDate, MAX_CALENDAR_DATE, MAX_WORKING_DURATION_DAYS } from '../../shared/calendar';
import {
  DEPENDENCY_LABELS, DEPENDENCY_TYPES, dependencyBound, dependencyGuardFields, isDependencyLag,
  MAX_DEPENDENCY_LAG_DAYS, SCHEDULE_DATE_LABELS,
} from '../../shared/schedule-dependencies';
import { suggestMissingScheduleDates, type MissingScheduleLink } from '../../shared/schedule-missing-dates';
import {
  MAX_SCHEDULE_BULK_LINK_ISSUES, MAX_SCHEDULE_ROW_DEPENDENCY_EDITS,
  type Dependency, type DependencyType, type FeatureProps, type Issue, type Project, type ScheduleBulkDateChanges,
  type SchedulePasteApplyResult, type SchedulePastePreview, type ScheduleRowDependencyEdit, type ScheduleRowEditInput,
  type ScheduleUndoScope, type WorkCalendar, type WorkspaceSnapshot,
} from '../../shared/types';
import { issueSearchAliasLabel, searchIssueCandidates } from '../../shared/workspace-search';
import { ApiError, api } from '../lib/api';
import type { TeamFollowUpChoice } from './GanttTeamFollowUpChooser';
import { scheduleUndoHeaders } from './schedule-undo';
import { errorMessage, todayDate } from './schedule-utils';
import type { TeamIncomingBlocker } from './team-follow-up-choices';
import { WorkingDayRangePicker } from './WorkingDayRangePicker';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cn } from '@/src/lib/utils';
import { candidateAlias, candidateButton } from './GanttBulkLinksDialog';
import { ScheduleDialog, scheduleDialog as sd } from './ScheduleDialog';

type DateSnapshot = Pick<Issue, 'version' | 'startDate' | 'endDate' | 'dueDate'>;
type RelatedDateDraft = { source: DateSnapshot; changes: ScheduleBulkDateChanges };
type Props = Pick<FeatureProps, 'actorId' | 'notify' | 'refresh'> & {
  issue: Issue;
  issues: readonly Issue[];
  workspaceProjects?: readonly Pick<Project, 'id' | 'name'>[];
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  dependencies: readonly Dependency[];
  incomingTeamBlockers?: readonly TeamIncomingBlocker[];
  relatedIncomingTeamBlockers?: ReadonlyMap<string, readonly TeamIncomingBlocker[]>;
  outgoingTeamBlockers?: readonly TeamFollowUpChoice[];
  calendar?: WorkCalendar;
  focusDate?: DateField;
  initialDates?: ScheduleBulkDateChanges;
  initialDateDraft?: DateSnapshot;
  datesFromGantt?: boolean;
  relatedDateDrafts?: ReadonlyMap<string, RelatedDateDraft>;
  initialRelatedDateId?: string;
  initialLink?: GanttRowLinkDraft;
  undoScope?: ScheduleUndoScope;
  onClose: () => void;
  onDraftChange: (id: string, dirty: boolean, pending?: boolean) => void;
  onApplied: (result: SchedulePasteApplyResult, reviewedAnchorVersion: number, reviewedRelatedIssues: readonly ScheduleRowEditInput['issue'][]) => Promise<void>;
};
type DateField = keyof ScheduleBulkDateChanges;
type LinkAction = 'none' | 'add' | 'update' | 'remove';
type Direction = 'predecessor' | 'successor';
type Pending = 'preview' | 'apply' | 'recover' | 'reload' | 'reflect';
type ReviewedRows = { anchorVersion: number; relatedIssues: readonly ScheduleRowEditInput['issue'][] };
type Review = ReviewedRows & { input: string; result: SchedulePastePreview; editGroups: number[] };
type AppliedReview = ReviewedRows & { result: SchedulePasteApplyResult };
type LinkDraft = {
  id: number;
  action: LinkAction;
  direction: Direction;
  query: string;
  relatedId: string;
  dependencyId: string;
  targetDirection?: Direction;
  type?: DependencyType;
  lag?: string;
};
type LinkDraftChanges = Partial<Omit<LinkDraft, 'id'>>;
export type GanttRowLinkDraft = (
  { action: 'add'; direction: Direction; relatedId?: string } | { action: 'update'; dependencyId: string }
) & { type?: DependencyType; lag?: string };
type ExistingLink = { dependency: Dependency; other: Issue; role: Direction };
type ProjectedLink = Pick<ExistingLink, 'other' | 'role'> & Pick<Dependency, 'type' | 'lagDays'>;
type DraftResolution = {
  selected?: ExistingLink;
  related?: Issue;
  edit?: ScheduleRowDependencyEdit;
  target?: string;
  predecessor?: Issue;
  type: DependencyType;
  lag: string;
  lagDays: number;
  duplicateExisting: boolean;
  valid: boolean;
};

export const GANTT_ROW_SCHEDULE_DRAFT = 'gantt-row-schedule-edit';
const dates = [
  { field: 'startDate', label: '시작일', from: 'fromStart', to: 'toStart' },
  { field: 'endDate', label: '종료일', from: 'fromEnd', to: 'toEnd' },
  { field: 'dueDate', label: '목표 마감일', from: 'fromDue', to: 'toDue' },
] as const;
const scheduleEndpoints = ['startDate', 'endDate'] as const;
const maxRelatedDates = MAX_SCHEDULE_BULK_LINK_ISSUES - 1;
const pendingLabels: Record<Pending, string> = {
  preview: '일정과 연결을 검토하는 중입니다.',
  apply: '검토한 변경을 적용하는 중입니다.',
  recover: '이전 적용 요청의 결과를 확인하는 중입니다.',
  reload: '최신 업무와 연결을 불러오는 중입니다.',
  reflect: '적용한 일정을 화면에 반영하는 중입니다.',
};
const issueText = (issue: Issue) => `${issue.key} · ${issue.title}`;
const versionedIssue = (issue: Issue) => ({ id: issue.id, expectedVersion: issue.version });
const ruleText = (rule: Pick<Dependency, 'type' | 'lagDays'> | null) =>
  rule ? `${DEPENDENCY_LABELS[rule.type]} (${rule.type}), ${rule.lagDays}근무일` : '연결 없음';
const hasChanges = (result: SchedulePastePreview) => Boolean(result.changes.length || result.dependencyChanges?.length);
const currentTime = () => Date.now();
const defaultLinkDraft: Omit<LinkDraft, 'id'> = {
  action: 'none', direction: 'predecessor', query: '', relatedId: '', dependencyId: '',
  targetDirection: undefined, type: undefined, lag: undefined,
};
const linkDraft = (id: number): LinkDraft => ({ ...defaultLinkDraft, id });
const oppositeDirection = (direction: Direction): Direction => direction === 'predecessor' ? 'successor' : 'predecessor';

function resolveDraft(draft: LinkDraft, anchor: Issue, projectIssues: ReadonlyMap<string, Issue>, links: readonly ExistingLink[]): DraftResolution {
  const { action, direction, relatedId, dependencyId, targetDirection } = draft;
  const selected = links.find(({ dependency }) => dependency.id === dependencyId);
  const related = projectIssues.get(relatedId);
  const type = draft.type ?? selected?.dependency.type ?? 'FS';
  const lag = draft.lag ?? String(selected?.dependency.lagDays ?? 0);
  const lagDays = lag.trim() ? Number(lag) : NaN;
  const duplicateExisting = action === 'add' && links.some(link => link.other.id === relatedId && link.role === direction);
  const resolution: DraftResolution = { selected, related, type, lag, lagDays, duplicateExisting, valid: action === 'none' };

  if (action === 'add' && related) {
    resolution.target = JSON.stringify(direction === 'predecessor' ? [related.id, anchor.id] : [anchor.id, related.id]);
    resolution.valid = !duplicateExisting && isDependencyLag(lagDays);
    if (resolution.valid) {
      resolution.edit = { action, relatedIssue: versionedIssue(related), direction, type, lagDays };
      if (direction === 'predecessor') resolution.predecessor = related;
    }
  } else if (selected && (action === 'update' || action === 'remove')) {
    const { dependency } = selected;
    resolution.target = JSON.stringify([dependency.predecessorId, dependency.successorId]);
    resolution.valid = action === 'remove' || isDependencyLag(lagDays);
    const existing = { id: dependency.id, expectedVersion: dependency.version ?? 1, relatedIssue: versionedIssue(selected.other) };
    if (action === 'remove') resolution.edit = { action, ...existing };
    else if (resolution.valid) {
      const role = targetDirection ?? selected.role;
      const reverse = role !== selected.role;
      if (role === 'predecessor') resolution.predecessor = selected.other;
      if (reverse || type !== dependency.type || lagDays !== dependency.lagDays) {
        resolution.edit = { action, ...existing, type, lagDays, ...(reverse ? { reverse: true } : {}) };
      }
    }
  }
  return resolution;
}

function projectLinks(links: readonly ExistingLink[], edits: readonly ScheduleRowDependencyEdit[],
  projectIssues: ReadonlyMap<string, Issue>): ProjectedLink[] {
  const byId = new Map(links.map(({ dependency: { id, type, lagDays }, role, other }) => [id, { type, lagDays, role, other }]));
  const added: ProjectedLink[] = [];
  for (const edit of edits) {
    if (edit.action === 'add') {
      const other = projectIssues.get(edit.relatedIssue.id);
      if (other) added.push({ role: edit.direction, type: edit.type, lagDays: edit.lagDays, other });
    } else if (edit.action === 'remove') byId.delete(edit.id);
    else {
      const link = byId.get(edit.id);
      if (link) byId.set(edit.id, { ...link, type: edit.type, lagDays: edit.lagDays,
        role: edit.reverse ? oppositeDirection(link.role) : link.role });
    }
  }
  return [...byId.values(), ...added];
}

function definiteRejection(cause: unknown, recovering: boolean) {
  return cause instanceof ApiError && cause.status >= 400 && cause.status < 500 &&
    ![408, 425, 429, 499].includes(cause.status) &&
    (!recovering || (cause.status !== 401 && cause.status !== 403));
}

const incomingBlockerVersions = ({ relation, source }: TeamIncomingBlocker) =>
  [relation.id, relation.origin, relation.version, source.id, source.projectId, source.version, source.endDate];

export function GanttRowScheduleEdit({
  issue, issues, workspaceProjects, issueAliases, dependencies, incomingTeamBlockers = [], relatedIncomingTeamBlockers, outgoingTeamBlockers = [], calendar, focusDate, initialDates, initialDateDraft, actorId, undoScope,
  relatedDateDrafts, initialRelatedDateId, initialLink, notify, refresh, onClose, onDraftChange, onApplied, datesFromGantt,
}: Props) {
  const uid = useId();
  const [editedDates, setEditedDates] = useState<ScheduleBulkDateChanges>(() => initialDates ?? {});
  const [suggestionOverrides, setSuggestionOverrides] = useState<ScheduleBulkDateChanges>({});
  const [suggestionDuration, setSuggestionDuration] = useState('3');
  const [drafts, setDrafts] = useState<LinkDraft[]>(() => [{ ...linkDraft(1), ...initialLink }]);
  const [relatedDateChoices, setRelatedDateChoices] = useState(() => new Set(initialRelatedDateId ? [initialRelatedDateId] : []));
  const [savedRelatedDates, setSavedRelatedDates] = useState<ReadonlyMap<string, ReadonlySet<DateField>>>(() => new Map());
  const [rescheduleSuccessors, setRescheduleSuccessors] = useState(false);
  const [includeTeamBlockers, setIncludeTeamBlockers] = useState(false);
  const nextDraftId = useRef(2);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [retryId, setRetryId] = useState<string | null>(null);
  const [applied, setApplied] = useState<AppliedReview | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [clock, setClock] = useState(currentTime);
  const modal = useRef<HTMLDivElement>(null);
  const initialDateInput = useRef<HTMLInputElement>(null);
  const suggestionDurationInput = useRef<HTMLInputElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const recoverButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<'review' | 'error' | 'recover' | null>(null);
  const request = useRef<AbortController | null>(null);
  const dirtyRef = useRef(false);

  const projectIssues = useMemo(() => new Map(issues.filter(value => value.projectId === issue.projectId)
    .map(value => [value.id, value])), [issue.projectId, issues]);
  const currentIssue = projectIssues.get(issue.id);
  const anchor = currentIssue && currentIssue.version >= issue.version ? currentIssue : issue;
  const links = useMemo<ExistingLink[]>(() => dependencies.flatMap(dependency => {
    const role = dependency.predecessorId === issue.id ? 'successor' : dependency.successorId === issue.id ? 'predecessor' : null;
    if (!role) return [];
    const other = projectIssues.get(role === 'successor' ? dependency.successorId : dependency.predecessorId);
    return other ? [{ dependency, other, role }] : [];
  }), [dependencies, issue.id, projectIssues]);
  const editLocked = Boolean(pending || retryId || applied);
  const datesChanged = initialDateDraft === undefined ? Object.keys(editedDates).length > 0
    : dates.some(({ field }) => editedDates[field] !== initialDates?.[field]);
  const changes: ScheduleBulkDateChanges = {};
  const nextDates = { startDate: anchor.startDate, endDate: anchor.endDate, dueDate: anchor.dueDate, ...editedDates };
  const transferredDatesStale = initialDateDraft !== undefined && anchor.version !== initialDateDraft.version;
  for (const { field } of dates) {
    const value = nextDates[field];
    if (value !== anchor[field]) changes[field] = value;
  }

  const resolvedDrafts = drafts.map(draft => resolveDraft(draft, anchor, projectIssues, links));
  const targetCounts = new Map<string, number>();
  const edits: ScheduleRowDependencyEdit[] = [];
  const editGroups: number[] = [];
  for (const [index, { edit, target }] of resolvedDrafts.entries()) {
    if (target) targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
    if (edit) { edits.push(edit); editGroups.push(index + 1); }
  }
  const duplicateDraft = ({ target }: DraftResolution) => target !== undefined && (targetCounts.get(target) ?? 0) > 1;
  const projectedLinks = projectLinks(links, edits, projectIssues);
  const remainingPeers = new Set(projectedLinks.map(({ other }) => other.id));
  const peers = new Map(links.map(({ other }) => [other.id, other]));
  for (const { related } of resolvedDrafts) if (related) peers.set(related.id, related);
  const relatedDateOptions = [...peers.values()].flatMap(peer => {
    const draft = relatedDateDrafts?.get(peer.id);
    return draft ? [{ peer, draft }] : [];
  });
  const selectableDates = relatedDateOptions.filter(({ peer }) => remainingPeers.has(peer.id));
  const selectedDates = selectableDates.filter(({ peer }) => relatedDateChoices.has(peer.id)).map(({ peer, draft }) => {
    const changes = { ...draft.changes };
    for (const field of savedRelatedDates.get(peer.id) ?? []) if (Object.hasOwn(changes, field)) changes[field] = peer[field];
    return { peer, changes };
  });
  const relatedChanges = new Map(selectedDates.map(({ peer, changes }) => [peer.id, changes]));
  const relatedDateEdits = selectedDates.map(({ peer, changes }) => ({ issue: versionedIssue(peer), changes }));
  const unreviewedKeys = relatedDateOptions.filter(({ peer }) => !relatedChanges.has(peer.id)).map(({ peer }) => peer.key);
  const dirty = !applied && Boolean(datesChanged || drafts.some(draft => draft.action !== 'none') || relatedDateEdits.length || review || retryId);
  function projectedRelatedIssue(other: Issue) {
    const dates = relatedChanges.get(other.id);
    return dates ? { ...other, ...dates } : other;
  }
  const suggestionApplied = Object.keys(suggestionOverrides).length > 0;
  const payload: ScheduleRowEditInput = { projectId: issue.projectId, issue: versionedIssue(anchor), changes,
    ...(edits.length === 1 ? { dependency: edits[0] } : edits.length > 1 ? { dependencies: edits } : {}),
    ...(relatedDateEdits.length > 1 ? { relatedDateEdits } : relatedDateEdits[0] ? { relatedDates: relatedDateEdits[0] } : {}),
    ...(rescheduleSuccessors ? { rescheduleSuccessors } : {}),
    ...(rescheduleSuccessors && includeTeamBlockers ? { includeTeamBlockers: true } : {}),
    ...(suggestionApplied ? { reviewIncomingTeamBlockers: true } : {}) };
  const input = JSON.stringify({
    payload, editGroups, calendarVersion: calendar?.version ?? 1,
    links: links.map(link => [dependencyGuardFields(link.dependency), link.other.version]),
    incoming: changes.startDate !== undefined || suggestionApplied || rescheduleSuccessors ? incomingTeamBlockers.map(incomingBlockerVersions) : undefined,
    relatedIncoming: suggestionApplied ? selectedDates.map(({ peer }) => relatedIncomingTeamBlockers?.get(peer.id)?.map(incomingBlockerVersions)) : undefined,
    outgoing: changes.endDate !== undefined || rescheduleSuccessors ? outgoingTeamBlockers.map(({ relation, target }) =>
      [relation.id, relation.origin, relation.version, target.id, target.projectId, target.version, target.startDate]) : undefined,
  });
  const linksValid = resolvedDrafts.every(draft => draft.valid && !duplicateDraft(draft));
  const relatedDatesChanged = selectedDates.some(({ peer, changes }) => dates.some(({ field }) =>
    Object.hasOwn(changes, field) && changes[field] !== peer[field]));
  const canPreview = Boolean(currentIssue && actorId && linksValid && selectedDates.length <= maxRelatedDates &&
    (Object.keys(changes).length || edits.length || relatedDatesChanged) &&
    [changes, ...relatedChanges.values()].every(edit => Object.values(edit).every(value => value === null || isCalendarDate(value))));
  const result = review?.result;
  const otherProjectNames = new Map(workspaceProjects?.filter(project => project.id !== issue.projectId).map(project => [project.id, project.name]));
  const expiry = result?.expiresAt ? Date.parse(result.expiresAt) : NaN;
  const reviewStale = review && (input !== review.input || expiry <= clock);
  const applyId = !editLocked && !reloadNeeded && review && !reviewStale && Number.isFinite(expiry) &&
    !review.result.errors.length && hasChanges(review.result) ? review.result.previewId : null;
  function reviewGroup(line: number | null) {
    const group = line === null ? undefined : review?.editGroups[line - 1];
    return drafts.length > 1 && group !== undefined ? `연결 변경 ${group}` : null;
  }

  const calendarMath = useMemo(() => createCalendarMath(calendar ?? defaultWorkCalendar(issue.projectId)), [calendar, issue.projectId]);
  const showMissingDateSuggestion = (!nextDates.startDate || !nextDates.endDate) &&
    (links.length > 0 || incomingTeamBlockers.length > 0 || resolvedDrafts.some(({ edit }) => edit?.action === 'add'));
  const earliestDates: Partial<Record<keyof typeof SCHEDULE_DATE_LABELS, string>> = {};
  for (const resolved of resolvedDrafts) {
    if (!resolved.predecessor || duplicateDraft(resolved)) continue;
    try {
      const candidate = dependencyBound({ type: resolved.type, lagDays: resolved.lagDays }, projectedRelatedIssue(resolved.predecessor), calendarMath);
      if (candidate && candidate.date > (nextDates[candidate.endpoint] ?? '') && candidate.date > (earliestDates[candidate.endpoint] ?? '')) {
        earliestDates[candidate.endpoint] = candidate.date;
      }
    } catch (cause) {
      if (!(cause instanceof CalendarError)) throw cause;
    }
  }

  useEffect(() => {
    dirtyRef.current = dirty;
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, dirty, Boolean(pending));
  }, [dirty, onDraftChange, pending]);
  function focusInitialControl() {
    const initialSearch = initialLink?.action === 'add' && !initialLink.relatedId &&
      modal.current?.querySelector<HTMLInputElement>('input[data-row-link-search]');
    if (initialSearch) { initialSearch.focus(); return; }
    initialDateInput.current?.focus({ preventScroll: focusDate === undefined });
  }
  /* The portalled content mounts after this effect's first run, so onOpenAutoFocus moves the initial focus; this
     effect covers a later change of the requested date or link. */
  useEffect(focusInitialControl, [focusDate, initialLink]);
  useEffect(() => () => {
    request.current?.abort();
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, false, false);
  }, [onDraftChange]);
  useEffect(() => {
    if (!result?.previewId) return;
    const timer = setInterval(() => setClock(currentTime()), 5_000);
    return () => clearInterval(timer);
  }, [result?.previewId]);
  useEffect(() => {
    if (pending) {
      modal.current?.focus({ preventScroll: true });
      return;
    }
    if (!focusAfter.current || document.activeElement !== modal.current) return;
    const target = focusAfter.current === 'review' ? reviewHeading : focusAfter.current === 'recover' ? recoverButton : errorNotice;
    focusAfter.current = null;
    target.current?.focus();
  }, [pending]);

  function close() {
    if (request.current) { notify('일정 요청 결과를 확인한 뒤 닫아 주세요.', 'error'); return; }
    if (dirtyRef.current && !window.confirm(retryId
      ? '일정과 연결이 이미 변경됐을 수 있습니다. 적용 결과 확인을 닫을까요?'
      : initialDateDraft !== undefined ? '이 편집 창에서 바꾼 내용과 검토 결과를 버리고 닫을까요?'
        : '입력한 날짜와 연결, 검토 결과를 버리고 닫을까요?')) return;
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, false, false);
    onClose();
  }

  function invalidate() {
    setReview(null);
    setError('');
    setNotice('');
    dirtyRef.current = true;
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, true, false);
  }

  function changeDate(field: DateField, value: string) {
    setEditedDates(previous => ({ ...previous, [field]: value || null }));
    releaseSuggestedDate(field);
    invalidate();
  }

  function releaseSuggestedDate(field: DateField) {
    setSuggestionOverrides(previous => {
      if (!Object.hasOwn(previous, field)) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function adoptSavedDate(field: DateField) {
    document.getElementById(`${uid}-${field}`)?.focus({ preventScroll: true });
    setEditedDates(previous => {
      const next = { ...previous };
      delete next[field];
      return next;
    });
    releaseSuggestedDate(field);
    invalidate();
  }

  function toggleSavedRelatedDate(issueId: string, field: DateField) {
    setSavedRelatedDates(previous => {
      const next = new Map(previous);
      const fields = new Set(next.get(issueId));
      if (fields.has(field)) fields.delete(field);
      else fields.add(field);
      if (fields.size) next.set(issueId, fields);
      else next.delete(issueId);
      return next;
    });
    invalidate();
  }

  function useSuggestedDates(range: { startDate: string; endDate: string }) {
    const next = { ...editedDates };
    const overrides = { ...suggestionOverrides };
    for (const field of scheduleEndpoints) {
      if (nextDates[field]) continue;
      overrides[field] = editedDates[field];
      next[field] = range[field];
    }
    setSuggestionOverrides(overrides);
    setEditedDates(next);
    invalidate();
    requestAnimationFrame(() => previewButton.current?.focus());
  }

  function recalculateSuggestedDates() {
    const next = { ...editedDates };
    for (const field of scheduleEndpoints) {
      if (!Object.hasOwn(suggestionOverrides, field)) continue;
      const previous = suggestionOverrides[field];
      if (previous === undefined) delete next[field];
      else next[field] = previous;
    }
    setEditedDates(next);
    setSuggestionOverrides({});
    invalidate();
    requestAnimationFrame(() => (suggestionDurationInput.current ?? initialDateInput.current)?.focus());
  }

  function changeDraft(id: number, changes: LinkDraftChanges) {
    setDrafts(previous => previous.map(draft => draft.id === id ? { ...draft, ...changes } : draft));
    invalidate();
  }

  function focusDraft(id: number) {
    requestAnimationFrame(() => modal.current?.querySelector<HTMLElement>(`[data-link-draft="${id}"]`)?.focus());
  }

  function appendDraft() {
    if (drafts.length >= MAX_SCHEDULE_ROW_DEPENDENCY_EDITS) return;
    const draft = linkDraft(nextDraftId.current++);
    setDrafts(previous => [...previous, draft]);
    invalidate();
    focusDraft(draft.id);
  }

  function removeDraft(index: number) {
    const focus = drafts[index + 1] ?? drafts[index - 1];
    if (!focus) return;
    const id = drafts[index].id;
    setDrafts(previous => previous.filter(draft => draft.id !== id));
    invalidate();
    focusDraft(focus.id);
  }

  function begin(kind: Pending) {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    focusAfter.current = null;
    setPending(kind);
    setError('');
    setNotice('');
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, dirtyRef.current, true);
    return controller;
  }

  function finish(controller: AbortController) {
    if (request.current !== controller || controller.signal.aborted) return;
    request.current = null;
    setPending(null);
    onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, dirtyRef.current, false);
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPreview || editLocked || reloadNeeded) return;
    const controller = begin('preview');
    if (!controller) return;
    setReview(null);
    try {
      const result = await api<SchedulePastePreview>('/schedule/row-edit/preview', {
        method: 'POST', headers: { 'X-Actor-Id': actorId }, body: JSON.stringify(payload), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReview({ input, result, editGroups, anchorVersion: payload.issue.expectedVersion, relatedIssues: relatedDateEdits.map(edit => edit.issue) });
      setClock(currentTime());
      focusAfter.current = 'review';
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(`${errorMessage(cause)} 날짜와 연결 입력을 유지했습니다.`);
      if (cause instanceof ApiError && [404, 409].includes(cause.status)) setReloadNeeded(true);
      focusAfter.current = 'error';
    } finally { finish(controller); }
  }

  async function reloadTargets() {
    const controller = begin('reload');
    if (!controller) return;
    setReview(null);
    try {
      await refresh();
      if (controller.signal.aborted) return;
      setReloadNeeded(false);
      setNotice('입력한 날짜와 연결을 유지했습니다. 최신 업무 기준으로 다시 미리보기를 만들어 주세요.');
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(`${errorMessage(cause)} 날짜와 연결 입력을 유지했습니다.`);
      focusAfter.current = 'error';
    } finally { finish(controller); }
  }

  async function reflect(appliedReview: AppliedReview, controller: AbortController) {
    try { await onApplied(appliedReview.result, appliedReview.anchorVersion, appliedReview.relatedIssues); }
    catch (cause) {
      if (controller.signal.aborted) return;
      setError(`일정과 연결은 적용되었습니다. ${errorMessage(cause)} 화면에 다시 반영할 수 있습니다.`);
      focusAfter.current = 'error';
    }
  }

  async function apply(previewId: string, recovering: boolean) {
    const current = currentTime();
    if (review?.result.previewId !== previewId || (recovering ? retryId !== previewId : applyId !== previewId || current >= expiry)) {
      setClock(current);
      return;
    }
    const controller = begin(recovering ? 'recover' : 'apply');
    if (!controller) return;
    try {
      const recorded = await api<SchedulePasteApplyResult>('/schedule/row-edit/apply', {
        method: 'POST', headers: scheduleUndoHeaders(undoScope, actorId),
        body: JSON.stringify({ previewId }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!recorded || typeof recorded.undoId !== 'string' || !recorded.undoId ||
        !Array.isArray(recorded.updated) || !Array.isArray(recorded.warnings) ||
        !(recorded.updated.length || recorded.dependencyChanges)) throw new Error('일정 적용 응답을 확인할 수 없습니다.');
      setRetryId(null);
      const appliedReview = { result: recorded, anchorVersion: review.anchorVersion, relatedIssues: review.relatedIssues };
      setApplied(appliedReview);
      dirtyRef.current = false;
      onDraftChange(GANTT_ROW_SCHEDULE_DRAFT, false, true);
      await reflect(appliedReview, controller);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const rejected = definiteRejection(cause, recovering);
      setRetryId(rejected ? null : previewId);
      if (rejected) {
        setReview(null);
        if (cause instanceof ApiError && [404, 409, 410].includes(cause.status)) setReloadNeeded(true);
      }
      setError(rejected
        ? `${errorMessage(cause)} 날짜와 연결 입력을 유지했습니다. 다시 미리보기를 만들어 주세요.`
        : '적용 여부를 확인하지 못했습니다. 같은 요청으로 적용 결과를 다시 확인해 주세요.');
      focusAfter.current = rejected ? 'error' : 'recover';
    } finally { finish(controller); }
  }

  async function retryReflection() {
    if (!applied) return;
    const controller = begin('reflect');
    if (!controller) return;
    try { await reflect(applied, controller); }
    finally { finish(controller); }
  }

  return <ScheduleDialog ref={modal} onDismiss={close} className="w-[720px] max-h-[92dvh] [overflow-wrap:anywhere]"
    aria-describedby={`${uid}-issue`} aria-busy={Boolean(pending)}
    onOpenAutoFocus={event => { event.preventDefault(); focusInitialControl(); }}>
      <header className={sd.header}>
        <div><DialogTitle className={sd.title}><CalendarRange size={20} aria-hidden="true" />업무 일정과 연결 편집</DialogTitle>
          <p id={`${uid}-issue`} className="mt-1 mb-0 text-base text-fg-secondary">{issueText(anchor)}</p></div>
        <Button variant="ghost" size="icon" aria-label="일정과 연결 편집 닫기" type="button" disabled={Boolean(pending)}
          onClick={close}><X size={20} aria-hidden="true" /></Button>
      </header>
      {!currentIssue && <p className={cn(sd.error, 'mx-6 mt-4 max-[480px]:mx-4')} role="alert">현재 프로젝트에서 업무를 찾을 수 없습니다.</p>}
      {currentIssue && transferredDatesStale &&
        <p className={cn(sd.warning, 'mx-6 mt-4 max-[480px]:mx-4')} role="status">업무가 변경됐습니다. 미리보기에서 저장된 날짜와 입력한 날짜를 비교해 주세요.</p>}
      <form className={sd.body} onSubmit={preview}>
        <fieldset disabled={editLocked || !currentIssue} className={rowEdit.fields}>
          <legend className={rowEdit.legend}>날짜</legend>
          {datesFromGantt && <p className={rowEdit.hint}>간트에 입력한 날짜 초안을 불러왔습니다.</p>}
          <div className={rowEdit.columns}>
            {dates.map(({ field, label }) => {
              const conflicting = transferredDatesStale && Object.hasOwn(initialDates ?? {}, field) &&
                anchor[field] !== initialDateDraft[field] && nextDates[field] !== anchor[field];
              return <div className={rowEdit.control} key={field}>
                <label htmlFor={`${uid}-${field}`} className={rowEdit.label}>{label}</label>
                <div className="flex items-center gap-1">
                  <Input id={`${uid}-${field}`} className={rowEdit.input} type="date" ref={field === (focusDate ?? 'startDate') ? initialDateInput : undefined}
                    value={nextDates[field] ?? ''} max={MAX_CALENDAR_DATE} aria-describedby={conflicting ? `${uid}-saved-${field}` : undefined}
                    onChange={event => changeDate(field, event.currentTarget.value)} />
                  {nextDates[field] && <Button variant="ghost" size="icon" className="mt-1 flex-none max-[480px]:size-11" aria-label={`${label} 비우기`} title={`${label} 비우기`}
                    type="button" onClick={() => changeDate(field, '')}><X size={15} aria-hidden="true" /></Button>}
                </div>
                {conflicting && <div className={rowEdit.conflict}>
                  <span id={`${uid}-saved-${field}`}>현재 저장값 <strong>{anchor[field] ?? '미정'}</strong></span>
                  <Button variant="ghost" size="sm" type="button" aria-label={`${label} 저장값 사용`}
                    onClick={() => adoptSavedDate(field)}>저장값 사용</Button>
                </div>}
              </div>;
            })}
          </div>
          {incomingTeamBlockers.length > 0 && <details className={rowEdit.box}>
            <summary className={rowEdit.summary}>프로젝트 간 선행 업무 {incomingTeamBlockers.length}개</summary>
            <ul className={rowEdit.existingList}>{incomingTeamBlockers.map(({ relation, source }) => <li key={relation.id} className={rowEdit.existingItem}>
              <strong>{issueText(source)}</strong>
              <span className="text-sm text-fg-secondary">종료일 {source.endDate ?? '미정'} · {ruleText({ type: 'FS', lagDays: 0 })}{relation.origin === 'jira' && ' · Jira 이관 관계'}</span>
            </li>)}</ul>
          </details>}
          {showMissingDateSuggestion && <MissingDateSuggestion
            startDate={nextDates.startDate} endDate={nextDates.endDate} calendarMath={calendarMath}
            links={linksValid ? [
              ...projectedLinks.map(link => ({ ...link, other: projectedRelatedIssue(link.other) })),
              ...incomingTeamBlockers.map(({ source }): MissingScheduleLink => ({ role: 'predecessor', type: 'FS', lagDays: 0, other: source })),
            ] : null}
            duration={suggestionDuration} durationInput={suggestionDurationInput} onDurationChange={setSuggestionDuration}
            disabled={editLocked || !currentIssue || reloadNeeded} onUse={useSuggestedDates} />}
          {suggestionApplied && <div className={rowEdit.actions}>
            <Button variant="outline" className={rowEdit.button} type="button" disabled={reloadNeeded} onClick={recalculateSuggestedDates}>제안 날짜 다시 계산</Button>
          </div>}
          <WorkingDayRangePicker calendarMath={calendarMath} startDate={nextDates.startDate ?? null} endDate={nextDates.endDate ?? null}
            disabled={editLocked || !currentIssue} onApply={range => {
              setEditedDates(previous => ({ ...previous, ...range }));
              setSuggestionOverrides({});
              invalidate();
            }} />
        </fieldset>
        {selectableDates.length > 0 && <fieldset disabled={editLocked || !currentIssue} className={rowEdit.fields}>
          <legend className={rowEdit.legend}>연결 업무의 날짜</legend>
          {selectableDates.map(({ peer, draft }) => {
            const included = relatedChanges.has(peer.id);
            return <div key={peer.id} className={rowEdit.box}>
              <div className={rowEdit.diffTitle}><strong>{issueText(peer)}</strong></div>
              <dl className="m-0">{dates.filter(({ field }) => Object.hasOwn(draft.changes, field)).map(({ field, label }) => {
                const saved = peer[field] ?? '미정';
                const entered = draft.changes[field] ?? '미정';
                const useSaved = savedRelatedDates.get(peer.id)?.has(field) === true;
                const showChoice = peer[field] !== draft.changes[field] &&
                  (useSaved || peer.version !== draft.source.version && peer[field] !== draft.source[field]);
                const action = useSaved ? '간트 입력 사용' : '저장값 사용';
                return <div key={field} className={rowEdit.diffRow}><dt className={rowEdit.diffTerm}>{label}</dt><dd className={rowEdit.diffValue}>
                  {showChoice ? <div className={rowEdit.conflict}>
                    <span>동료가 저장한 값 {useSaved ? <strong>{saved}</strong> : saved}</span>
                    <span>간트 입력 {useSaved ? entered : <strong>{entered}</strong>}</span>
                    {included && <Button variant="ghost" size="sm" type="button" aria-label={`${peer.key} ${label} ${action}`}
                      onClick={() => toggleSavedRelatedDate(peer.id, field)}>{action}</Button>}
                  </div> : <>{saved} → <strong>{entered}</strong></>}
                </dd></div>;
              })}</dl>
              <label className={rowEdit.toggle}>
                <Checkbox checked={included} disabled={!included && selectedDates.length >= maxRelatedDates} onCheckedChange={value => {
                  const checked = value === true;
                  setRelatedDateChoices(previous => {
                    const next = new Set(previous);
                    if (checked) next.add(peer.id);
                    else next.delete(peer.id);
                    return next;
                  });
                  invalidate();
                }} />{selectableDates.length === 1 ? '이 업무의 날짜도 저장' : `${peer.key} 날짜도 저장`}
              </label>
            </div>;
          })}
          {selectedDates.length >= maxRelatedDates && <p className={rowEdit.hint}>연결 업무의 날짜는 {maxRelatedDates}개까지 함께 저장할 수 있습니다.</p>}
        </fieldset>}
        <fieldset disabled={editLocked || !currentIssue} className={rowEdit.fields}>
          <legend className={rowEdit.legend}>선후행 연결</legend>
          {unreviewedKeys.length > 0 && <p className={rowEdit.hint} role="status">
            {unreviewedKeys.join(', ')}의 날짜 입력은 간트에 남습니다. 연결 미리보기에는 해당 업무의 저장된 날짜를 사용합니다.
          </p>}
          {links.length > 0 && <details className={rowEdit.box}>
            <summary className={rowEdit.summary}>현재 연결 {links.length}개</summary>
            <ul className={rowEdit.existingList}>{links.map(({ dependency, other, role }) => <li key={dependency.id} className={rowEdit.existingItem}>
              <strong>{issueText(other)}</strong><span className="text-sm text-fg-secondary">{role === 'predecessor' ? '선행 업무' : '후행 업무'} · {ruleText(dependency)}</span>
            </li>)}</ul>
          </details>}
          <div className="group/drafts data-[multiple=true]:grid data-[multiple=true]:gap-2" data-multiple={drafts.length > 1 || undefined}>
            {drafts.map((draft, index) => <GanttRowDependencyFields key={draft.id} draft={draft} name={`연결 변경 ${index + 1}`}
              anchorId={anchor.id} projectIssues={projectIssues} issueAliases={issueAliases} links={links} resolved={resolvedDrafts[index]}
              duplicateDraft={duplicateDraft(resolvedDrafts[index])} onChange={changes => changeDraft(draft.id, changes)}
              onRemove={drafts.length > 1 ? () => removeDraft(index) : undefined} />)}
          </div>
          <Button variant="outline" className={cn(rowEdit.button, 'mt-2')} type="button" onClick={appendDraft} disabled={drafts.length >= MAX_SCHEDULE_ROW_DEPENDENCY_EDITS}>
            <Plus size={15} aria-hidden="true" />연결 변경 추가
          </Button>
          {drafts.length >= MAX_SCHEDULE_ROW_DEPENDENCY_EDITS && <p className={rowEdit.hint}>한 번에 연결 변경 {MAX_SCHEDULE_ROW_DEPENDENCY_EDITS}개까지 검토할 수 있습니다.</p>}
          {scheduleEndpoints.map(endpoint => {
            const date = earliestDates[endpoint];
            if (!date) return null;
            return <div key={endpoint} className={cn('gantt-row-edit-suggestion', rowEdit.box, rowEdit.spread)}>
              <span>{SCHEDULE_DATE_LABELS[endpoint]} 제안 <strong>{date}</strong></span>
              <Button variant="outline" className={rowEdit.button} type="button" onClick={() => changeDate(endpoint, date)}>
                {drafts.length === 1 ? '가장 이른 날짜 사용' : `가장 이른 ${SCHEDULE_DATE_LABELS[endpoint]} 사용`}
              </Button>
            </div>;
          })}
          <div className="mt-4 border-t border-border-subtle">
            <label className={rowEdit.toggle}>
              <Checkbox checked={rescheduleSuccessors} aria-describedby={`${uid}-reschedule-help`}
                onCheckedChange={value => {
                  const checked = value === true;
                  setRescheduleSuccessors(checked);
                  if (!checked) setIncludeTeamBlockers(false);
                  invalidate();
                }} />
              후행 일정 함께 검토
            </label>
            <p id={`${uid}-reschedule-help`} className={cn(rowEdit.hint, 'mt-0')}>
              {relatedDateEdits.length ? '함께 저장하는 업무의 입력 날짜를 유지합니다. ' : '선택한 업무는 위 날짜를 유지합니다. '}
              변경할 연결을 기준으로 후행 업무의 근무일 기간을 유지하며 일정을 필요한 만큼 늦춥니다.
            </p>
            {rescheduleSuccessors && (workspaceProjects?.length ?? 0) > 1 && <label className={rowEdit.toggle}>
              <Checkbox checked={includeTeamBlockers}
                onCheckedChange={value => {
                  setIncludeTeamBlockers(value === true);
                  invalidate();
                }} />
              프로젝트 간 차단 포함
            </label>}
          </div>
        </fieldset>
        <div className={rowEdit.actions}>
          <Button ref={previewButton} className={rowEdit.button} type="submit" disabled={editLocked || !canPreview || reloadNeeded}>변경 미리보기</Button>
          <Button variant="outline" className={rowEdit.button} type="button" disabled={editLocked} onClick={() => void reloadTargets()}>
            <RefreshCw size={15} aria-hidden="true" />최신 업무 불러오기
          </Button>
        </div>
      </form>
      {(pending || error || notice || result || applied) && <div className={cn(sd.body, 'border-t border-border-subtle')}>
        {pending && <p className={sd.pending} role="status"><Loader2 className="animate-spin" size={17} aria-hidden="true" />{pendingLabels[pending]}</p>}
        {error && <p className={sd.error} role="alert" tabIndex={-1} ref={errorNotice}>{error}</p>}
        {notice && <p className={sd.success} role="status">{notice}</p>}
        {applied && <p className={sd.success} role="status">적용한 일정과 연결은 간트에서 되돌릴 수 있습니다.</p>}
        {result && <section aria-label="일정과 연결 미리보기">
          <h3 tabIndex={-1} ref={reviewHeading} className={cn(sd.sectionTitle, 'mb-2')}>일정과 연결 미리보기</h3>
          {result.errors.length > 0 && <ul className={cn(sd.error, 'ps-7 [&>li]:my-1.5')} role="alert">{result.errors.map((entry, index) => {
            const group = reviewGroup(entry.line);
            return <li key={index}>{group && `${group} · `}{entry.key && `${entry.key} · `}{entry.message}</li>;
          })}</ul>}
          {!result.errors.length && !hasChanges(result) && <p className={sd.success} role="status">적용할 변경이 없습니다.</p>}
          {reviewStale && !retryId && !applied && <p className={sd.warning} role="status">일정 조건이 바뀌었거나 미리보기가 만료되었습니다. 다시 검토해 주세요.</p>}
          {result.changes.map(change => <div className={rowEdit.box} key={change.id}>
            {(rescheduleSuccessors || Boolean(review?.relatedIssues.length)) && <header className={rowEdit.diffTitle}>
              <h4 className="m-0 text-md font-semibold">{change.key} · {change.title}</h4>
              {change.projectId && otherProjectNames.has(change.projectId) && <small className="text-sm text-fg-secondary">{otherProjectNames.get(change.projectId)}</small>}
              <small className="text-sm text-fg-secondary">{change.id === anchor.id ? '선택한 업무'
                : review?.relatedIssues.some(issue => issue.id === change.id) ? '연결 업무' : '후행 업무'}</small>
            </header>}
            <dl className="m-0">{dates.filter(({ from, to }) => (change[from] ?? null) !== (change[to] ?? null)).map(({ field, label, from, to }) =>
              <div key={field} className={cn(rowEdit.diffRow, 'max-[480px]:grid-cols-1 max-[480px]:gap-0')}><dt className={rowEdit.diffTerm}>{label}</dt>
                <dd className={rowEdit.diffValue}>{change[from] ?? '미정'} → <strong>{change[to] ?? '미정'}</strong></dd></div>)}</dl>
          </div>)}
          {result.dependencyChanges?.map(change => <div className={cn(rowEdit.box, 'text-base [&_h4]:m-0 [&_p]:m-0')} key={change.line}>
            {reviewGroup(change.line) && <small className="text-sm text-fg-secondary">{reviewGroup(change.line)}</small>}
            <h4 className="font-semibold">{change.predecessorKey} → {change.successorKey}</h4>
            {change.beforeDirection && <p>이전 방향 {change.beforeDirection.predecessorKey} → {change.beforeDirection.successorKey}</p>}
            <p>{ruleText(change.before)} → <strong>{ruleText(change.after)}</strong></p>
          </div>)}
          {result.warnings.length > 0 && <div className={sd.warning}>
            <h4 className="mb-2 text-md font-semibold">일정 경고</h4><ul className="mt-2 mb-0 pl-5 [&>li]:my-1.5">{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </div>}
        </section>}
      </div>}
      <footer className={sd.footer}>
        <Button variant="ghost" className={rowEdit.button} type="button" disabled={Boolean(pending)} onClick={close}>닫기</Button>
        {applied ? <Button className={rowEdit.button} type="button" disabled={Boolean(pending)} onClick={() => void retryReflection()}>
          화면에 다시 반영
        </Button> : retryId ? <Button ref={recoverButton} className={rowEdit.button} type="button" disabled={Boolean(pending)}
          onClick={() => void apply(retryId, true)}>적용 결과 다시 확인</Button> :
          <Button className={rowEdit.button} type="button" disabled={!applyId}
            onClick={() => { if (applyId) void apply(applyId, false); }}><Check size={15} aria-hidden="true" />일정과 연결 적용</Button>}
      </footer>
  </ScheduleDialog>;
}

/* Utility classes for the row schedule editor. Controls grow to 44px touch targets (and 16px text) at 480px and below. */
const rowEdit = {
  fields: 'm-0 mb-3.5 min-w-0 border-0 border-t border-border-subtle p-0 pt-2',
  legend: 'pe-2 text-md font-semibold',
  columns: 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.4rem),1fr))] gap-x-2.5 gap-y-1.5',
  control: 'mb-2 min-w-0',
  label: 'block text-sm font-semibold',
  input: 'mt-1 max-[480px]:h-11 max-[480px]:text-lg',
  select: 'max-[480px]:h-11 max-[480px]:text-lg',
  button: 'max-[480px]:min-h-11',
  hint: 'my-2.5 text-sm text-fg-secondary',
  conflict: 'mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-warning-fg',
  box: 'my-2 rounded-md border border-border-subtle bg-layer-1 px-3 py-2',
  summary: 'cursor-pointer text-base text-fg-secondary',
  existingList: 'mt-2 mb-0 max-h-44 list-none overflow-auto px-0',
  existingItem: 'my-1.5 grid text-base',
  diffTitle: 'flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5 pb-1',
  diffRow: 'grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-1',
  diffTerm: 'text-sm text-fg-secondary',
  diffValue: 'm-0 text-base',
  toggle: 'm-0 flex min-h-11 w-fit items-center gap-2 text-sm font-semibold',
  actions: 'flex flex-wrap items-center gap-x-2.5 gap-y-2',
  spread: 'flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 text-base',
} as const;

function MissingDateSuggestion({ startDate, endDate, calendarMath, links, duration, durationInput, onDurationChange, disabled, onUse }: {
  startDate: string | null;
  endDate: string | null;
  calendarMath: ReturnType<typeof createCalendarMath>;
  links: MissingScheduleLink[] | null;
  duration: string;
  durationInput: React.Ref<HTMLInputElement>;
  onDurationChange: (value: string) => void;
  disabled: boolean;
  onUse: (dates: { startDate: string; endDate: string }) => void;
}) {
  const uid = useId();
  const workingDays = /^\d+$/u.test(duration.trim()) ? Number(duration) : NaN;
  const validDuration = Number.isSafeInteger(workingDays) && workingDays >= 1 && workingDays <= MAX_WORKING_DURATION_DAYS;
  const suggestion = links && validDuration
    ? suggestMissingScheduleDates({ startDate, endDate, notBefore: todayDate(), workingDays, links, calendarMath })
    : null;
  const range = suggestion?.dates;
  return <section className={cn(rowEdit.box, 'text-base text-fg-secondary [&_p]:mt-1.5 [&_p]:mb-0')} aria-labelledby={`${uid}-heading`}>
    <h3 id={`${uid}-heading`} className="mb-1.5 text-base font-semibold">선후행 연결로 날짜 제안</h3>
    <div className="flex flex-wrap items-end gap-x-2.5 gap-y-1.5">
      <label className={rowEdit.label}>제안 근무일 수<Input ref={durationInput} className={rowEdit.input} type="text" inputMode="numeric" value={duration}
        disabled={disabled} aria-invalid={!validDuration || undefined} onChange={event => onDurationChange(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} /></label>
      <Button variant="outline" className={rowEdit.button} type="button" disabled={disabled || !range} onClick={() => { if (range) onUse(range); }}>
        제안 날짜 입력
      </Button>
    </div>
    <div aria-live="polite">
      {range && <p><output aria-label="제안 날짜 범위"><strong>{range.startDate}</strong> ~ <strong>{range.endDate}</strong></output></p>}
      {!validDuration && <p>근무일 수는 1~3,650 사이의 정수로 입력해 주세요.</p>}
      {links === null && <p>선후행 연결 입력을 확인한 뒤 날짜를 제안할 수 있습니다.</p>}
      {suggestion?.pendingKeys.length ? <p>날짜 확인이 필요한 연결 · {suggestion.pendingKeys.join(', ')}</p> : null}
      {suggestion?.conflicts.length ? <ul className="mt-1.5 mb-0 ps-5">{suggestion.conflicts.map(message => <li key={message}>{message}</li>)}</ul> : null}
    </div>
  </section>;
}

function GanttRowDependencyFields({ draft, name, anchorId, projectIssues, issueAliases, links, resolved, duplicateDraft, onChange, onRemove }: {
  draft: LinkDraft;
  name: string;
  anchorId: string;
  projectIssues: ReadonlyMap<string, Issue>;
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  links: readonly ExistingLink[];
  resolved: DraftResolution;
  duplicateDraft: boolean;
  onChange: (changes: LinkDraftChanges) => void;
  onRemove?: () => void;
}) {
  const uid = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const directionSelect = useRef<HTMLSelectElement>(null);
  const resultsList = useRef<HTMLUListElement>(null);
  const { action, direction, query, relatedId, dependencyId, targetDirection } = draft;
  const { related, selected, type, lag, duplicateExisting } = resolved;
  const candidates = useMemo(() => {
    if (action !== 'add' || related) return [];
    const available = [...projectIssues.values()].filter(item => item.id !== anchorId)
      .sort((left, right) => left.key.localeCompare(right.key, 'ko', { numeric: true }));
    return searchIssueCandidates({ issueAliases }, available, query, issueText);
  }, [action, anchorId, issueAliases, query, projectIssues, related]);
  const exactMatches = candidates.filter(candidate => candidate.rank < 2);
  const ambiguousAlias = (exactMatches.length > 1 && exactMatches.some(candidate => candidate.rank === 1)) ||
    (!exactMatches.length && candidates.length > 1 && candidates.some(candidate => candidate.matchedAliases.length > 0));

  function chooseLink(id: string) {
    onChange({ dependencyId: id, targetDirection: undefined, type: undefined, lag: undefined });
  }

  function chooseRelated(item: Issue) {
    onChange({ relatedId: item.id });
    requestAnimationFrame(() => directionSelect.current?.focus({ preventScroll: true }));
  }

  function handleCandidateKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    const buttons = Array.from(resultsList.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' && buttons[index + 1]) {
      event.preventDefault();
      buttons[index + 1].focus();
    } else if (event.key === 'ArrowUp' && index >= 0) {
      event.preventDefault();
      (buttons[index - 1] ?? searchInput.current)?.focus();
    } else if (event.key === 'Enter' && event.target === searchInput.current) {
      event.preventDefault();
      if (ambiguousAlias) buttons[0]?.focus();
      else if (candidates[0]) chooseRelated(candidates[0].issue);
    }
  }

  return <div className="group-data-[multiple=true]/drafts:min-w-0 group-data-[multiple=true]/drafts:rounded-md group-data-[multiple=true]/drafts:border group-data-[multiple=true]/drafts:border-border-subtle group-data-[multiple=true]/drafts:px-2.5 group-data-[multiple=true]/drafts:py-2"
    role="group" aria-label={name}>
    {onRemove && <div className="mb-1 flex items-center justify-between gap-1.5 text-base text-fg-secondary">
      <strong>{name}</strong>
      <Button variant="ghost" size="sm" className={rowEdit.button} type="button" aria-label={`${name} 빼기`} onClick={onRemove}>
        <X size={14} aria-hidden="true" />빼기
      </Button>
    </div>}
    <div className={rowEdit.control}>
      <label htmlFor={`${uid}-action`} className={rowEdit.label}>선후행 연결 작업</label>
      <NativeSelect id={`${uid}-action`} wrapperClassName={selectWrapper} className={rowEdit.select} data-link-draft={draft.id} value={action}
        onChange={event => onChange({ ...defaultLinkDraft, action: event.currentTarget.value as LinkAction })}>
        <option value="none">변경 없음</option><option value="add">연결 추가</option>
        <option value="update" disabled={!links.length}>연결 수정</option><option value="remove" disabled={!links.length}>연결 해제</option>
      </NativeSelect>
    </div>
    {action === 'add' && (related ? <div className={cn(rowEdit.box, rowEdit.spread)}>
      <span>{issueText(related)}</span>
      <Button variant="ghost" className={rowEdit.button} type="button" onClick={() => {
        onChange({ relatedId: '' });
        requestAnimationFrame(() => searchInput.current?.focus());
      }}>다시 검색</Button>
    </div> : <div onKeyDown={handleCandidateKeys}>
      <div className={rowEdit.control}>
        <label htmlFor={`${uid}-search`} className={rowEdit.label}>연결할 업무 검색</label>
        <Input id={`${uid}-search`} className={rowEdit.input} type="text" ref={searchInput} data-row-link-search="" aria-controls={`${uid}-results`}
          value={query} placeholder="업무 키, 이전 키 또는 제목" onChange={event => onChange({ query: event.currentTarget.value })} />
      </div>
      {relatedId && <p className={rowEdit.hint} role="status">선택한 업무가 목록에서 사라졌습니다. 연결할 업무를 다시 선택하세요.</p>}
      <ul className="mt-0 mb-2.5 max-h-44 list-none overflow-auto rounded-md border border-border-subtle p-1 empty:mt-2 empty:mb-0 empty:border-0 empty:p-0"
        id={`${uid}-results`} ref={resultsList} aria-label="연결할 업무 검색 결과">
        {candidates.slice(0, 12).map(({ issue, matchedAliases }) => <li key={issue.id}>
          <Button type="button" variant="ghost" className={cn(candidateButton, 'border-0', rowEdit.button)} onClick={() => chooseRelated(issue)}><span>{issueText(issue)}
            {matchedAliases.length > 0 && <small className={candidateAlias}>{matchedAliases.map(issueSearchAliasLabel).join(' · ')}</small>}
          </span></Button>
        </li>)}
      </ul>
      {ambiguousAlias && <p className={rowEdit.hint} role="status">검색에 일치하는 업무가 여러 개입니다. 현재 키와 제목을 확인해 선택하세요.</p>}
      {!candidates.length && <p className={rowEdit.hint}>같은 프로젝트에 일치하는 업무가 없습니다.</p>}
      {candidates.length > 12 && <p className={rowEdit.hint}>검색 조건으로 업무를 더 좁힐 수 있습니다.</p>}
    </div>)}
    {action === 'add' && <div className={rowEdit.control}>
      <label htmlFor={`${uid}-direction`} className={rowEdit.label}>연결 방향</label>
      <NativeSelect id={`${uid}-direction`} wrapperClassName={selectWrapper} className={rowEdit.select} value={direction} ref={directionSelect}
        onChange={event => onChange({ direction: event.currentTarget.value as Direction })}>
        <option value="predecessor">선택한 업무가 선행</option><option value="successor">선택한 업무가 후행</option>
      </NativeSelect>
    </div>}
    {duplicateExisting && <p className={rowEdit.hint} role="status">같은 방향의 연결이 있습니다. 연결 수정에서 해당 연결을 선택할 수 있습니다.</p>}
    {duplicateDraft && <p className={rowEdit.hint} role="status">같은 연결을 여러 번 변경할 수 없습니다.</p>}
    {(action === 'update' || action === 'remove') && <div className={rowEdit.control}>
      <label htmlFor={`${uid}-dependency`} className={rowEdit.label}>편집할 연결</label>
      <NativeSelect id={`${uid}-dependency`} wrapperClassName={selectWrapper} className={rowEdit.select} value={dependencyId} onChange={event => chooseLink(event.currentTarget.value)}>
        <option value="">연결 선택</option>
        {dependencyId && !selected && <option value={dependencyId} disabled>현재 목록에서 사라진 연결</option>}
        {links.map(({ dependency, other, role }) => <option key={dependency.id} value={dependency.id}>
          {issueText(other)} · {role === 'predecessor' ? '선행' : '후행'}
        </option>)}
      </NativeSelect>
    </div>}
    {action === 'update' && selected && <div className={rowEdit.control}>
      <label htmlFor={`${uid}-direction`} className={rowEdit.label}>연결 방향</label>
      <NativeSelect id={`${uid}-direction`} wrapperClassName={selectWrapper} className={rowEdit.select} value={targetDirection ?? selected.role}
        onChange={event => onChange({ targetDirection: event.currentTarget.value as Direction })}>
        <option value="predecessor">상대 업무가 선행</option>
        <option value="successor">상대 업무가 후행</option>
      </NativeSelect>
    </div>}
    {(action === 'add' || action === 'update' && selected) && <div className={rowEdit.columns}>
      <div className={rowEdit.control}>
        <label htmlFor={`${uid}-type`} className={rowEdit.label}>연결 유형</label>
        <NativeSelect id={`${uid}-type`} wrapperClassName={selectWrapper} className={rowEdit.select} value={type} onChange={event => onChange({ type: event.currentTarget.value as DependencyType })}>
          {DEPENDENCY_TYPES.map(value => <option key={value} value={value}>{DEPENDENCY_LABELS[value]} ({value})</option>)}
        </NativeSelect>
      </div>
      <div className={rowEdit.control}>
        <label htmlFor={`${uid}-lag`} className={rowEdit.label}>간격 (근무일)</label>
        <Input id={`${uid}-lag`} className={rowEdit.input} type="number" step={1} min={-MAX_DEPENDENCY_LAG_DAYS} max={MAX_DEPENDENCY_LAG_DAYS}
          value={lag} onChange={event => onChange({ lag: event.currentTarget.value })} />
      </div>
    </div>}
  </div>;
}

const selectWrapper = 'mt-1 w-full';
