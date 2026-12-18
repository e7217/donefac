'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { ArrowDown, ArrowDownUp, ArrowRightLeft, ArrowUp, CalendarRange, Ellipsis, ListFilter, ListChecks, ListTodo, Loader2, Plus, Search, X } from 'lucide-react';
import { isCalendarDate } from '../../shared/calendar';
import { orderProjectIssues } from '../../shared/issue-view';
import { ISSUE_BULK_EDIT_LIMIT, PRIORITY, type CycleBoardMoveInput, type CycleBoardMoveResult, type FeatureProps, type Issue, type PlanningItem, type WorkflowStatus } from '../../shared/types';
import { allowedNextStatuses, isTerminalStatus, projectWorkflow, statusMeta } from '../../shared/workflow-helpers';
import { api, ApiError } from '../lib/api';
import type { OpenIssueForReview } from '../lib/issue-review';
import { afterAcceptedNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import { CycleProgress } from './CycleProgress';
import { IssueBulkEdit, IssueBulkSelectVisible, useIssueBulkEdit } from './IssueBulkEdit';
import { IssueStatusDialog, type IssueStatusEdit } from './IssueStatusDialog';
import { NewIssueModal } from './NewIssueModal';
import { errorMessage } from './schedule-utils';
import { useNarrowContent } from '../hooks/use-narrow-content';
import { useIssueViewDate } from '../lib/use-issue-view-date';
import { readableFill } from '../../shared/readable-color';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/src/components/ui/dropdown-menu';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';
import './row-quick-actions.css';

export type CycleBoardFilters = { query?: string; statusId?: string; assigneeId?: string | null };

type Props = FeatureProps & {
  initialCycleId?: string | null;
  filters: CycleBoardFilters;
  onFiltersChange: (filters: CycleBoardFilters) => void;
  onChangeCycle: (id: string) => boolean;
  onOpenPlanning: (id: string) => void;
  onOpenIssues: () => void;
  onOpenIssueSchedule?: (id: string, planId?: string) => boolean;
  onOpenIssueForReview?: OpenIssueForReview;
};
type CycleRef = CycleBoardMoveInput['sourceCycle'];
type MoveTarget = Pick<CycleBoardMoveInput, 'anchorId' | 'position'> & { cycleId: string | null };
type Attempt = { input: CycleBoardMoveInput; issueKey: string };
type Hold = { stage: 'conflict' } | { stage: 'uncertain' | 'confirmed'; attempt: Attempt };
type Feedback = { text: string; error?: boolean; created?: Issue };
type DragSource = { issue: Issue; input: Pick<CycleBoardMoveInput,'sourceCycle'|'expectedVersion'> };
type Creation = { cycle: PlanningItem | null; opener: HTMLButtonElement };
type StatusEdit = IssueStatusEdit & { opener: HTMLButtonElement };
const BACKLOG = 'backlog';
const CYCLE_OPTION_PREFIX = 'cycle:';
const DRAG_TYPE = 'application/x-donefac-cycle-board';
const cycleIdOf = (issue: Issue) => issue.cycleId ?? null;
const cycleRef = (cycle: PlanningItem): NonNullable<CycleRef> => ({ id: cycle.id, expectedVersion: cycle.version });
const nameOf = (issue: Issue) => `${issue.key} · ${issue.title}`;
const collator = new Intl.Collator('ko', { numeric: true });

function isDefiniteRejection(cause: unknown, replay: boolean) {
  return cause instanceof ApiError && cause.status >= 400 && cause.status < 500 &&
    ![408, 425, 429, 499].includes(cause.status) && (!replay || ![401, 403].includes(cause.status));
}

export function CycleBoard(props: Props) {
  return <ProjectCycleBoard key={JSON.stringify([props.projectId, props.actorId])} {...props} />;
}

function ProjectCycleBoard({ data, projectId, actorId, openIssue, refresh, notify,
  initialCycleId, filters, onFiltersChange, onChangeCycle, onOpenPlanning, onOpenIssues, onOpenIssueSchedule, onOpenIssueForReview }: Props) {
  const uid = useId();
  const board = useRef<HTMLElement>(null);
  const compact = useNarrowContent(board, 920);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [progressShown, setProgressShown] = useState(false);
  const today = useIssueViewDate(compact);
  const bulkFromMenu = useRef(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [moveIssue, setMoveIssue] = useState<Issue | null>(null);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [statusEdit, setStatusEdit] = useState<StatusEdit | null>(null);
  const [pending, setPending] = useState(false);
  const [hold, setHold] = useState<Hold | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [drop, setDrop] = useState<MoveTarget | null>(null);
  const request = useRef<AbortController | null>(null);
  const draft = useRef(false);
  const held = useRef<Hold | null>(null);
  const moveOpener = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const bulkToggle = useRef<HTMLButtonElement>(null);
  const bulkControls = useRef<HTMLDivElement>(null);
  const rowOpeners = useRef(new Map<string, HTMLButtonElement>());
  const dragSource = useRef<DragSource | null>(null);
  const focusTarget = useRef<string | null>(null);
  const creationFocus = useRef<string | null>(null);
  const statusFocus = useRef<StatusEdit | null>(null);
  const showCreatedButton = useRef<HTMLButtonElement>(null);

  const project = data.projects.find(item => item.id === projectId);
  const order = data.issueOrders?.find(item => item.projectId === projectId);
  const issues = useMemo(() => orderProjectIssues(data.issues.filter(issue => issue.projectId === projectId), order), [data.issues, order, projectId]);
  const users = useMemo(() => new Map(data.users.map(item => [item.id, item])), [data.users]);
  const cycles = useMemo(() => (data.planningItems ?? []).filter(item => item.projectId === projectId &&
    item.kind === 'cycle' && (item.status === 'active' || item.status === 'planned'))
    .sort((left, right) => Number(right.status === 'active') - Number(left.status === 'active') ||
      (left.startDate ?? '9999-99-99').localeCompare(right.startDate ?? '9999-99-99') || collator.compare(left.name, right.name)),
    [data.planningItems, projectId]);
  const cycle = initialCycleId ? cycles.find(item => item.id === initialCycleId) : cycles[0];
  const requestedCycleUnavailable = Boolean(initialCycleId && !cycle);
  const cycleId = cycle?.id;
  const backlog = issues.filter(issue => cycleIdOf(issue) === null);
  const members = cycleId ? issues.filter(issue => cycleIdOf(issue) === cycleId) : [];
  const workflow = projectWorkflow(data, projectId);
  const { query = '', statusId, assigneeId } = filters;
  const terms = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  const hasFieldFilters = Boolean(statusId || assigneeId !== undefined);
  const filtered = terms.length > 0 || hasFieldFilters;
  const matchesFilters = (issue: Issue) => (!statusId || issue.status === statusId) &&
    (assigneeId === undefined || (issue.assigneeId ?? null) === assigneeId) &&
    terms.every(term => nameOf(issue).toLocaleLowerCase().includes(term));
  const lanes = [{ items: backlog, targetCycle: undefined }, ...(cycle ? [{ items: members, targetCycle: cycle }] : [])]
    .map(lane => ({ ...lane, visible: lane.items.filter(matchesFilters) }));
  const visibleIssues = lanes.flatMap(lane => lane.visible);
  const bulk = useIssueBulkEdit({ data, projectId, actorId, refresh, notify }, visibleIssues);
  const writable = Boolean(order && actorId && !pending && !hold && !creation && !statusEdit && !bulk.active);
  const canEditStatus = Boolean(actorId && !pending && !hold && !moveIssue && !creation && !statusEdit && !bulk.active);
  const created = feedback?.created && (issues.find(issue => issue.id === feedback.created?.id) ?? feedback.created);
  const createdMatchesFilters = created && matchesFilters(created);
  const createdInLane = created && (cycleIdOf(created) === null || cycleIdOf(created) === cycleId);
  const hiddenCreated = created && (!createdMatchesFilters || !createdInLane) ? created : null;

  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (request.current) {
        event.preventDefault();
        notify('업무 이동이 끝난 뒤 이동해 주세요.', 'error');
        return;
      }
      const uncertain = held.current?.stage === 'uncertain';
      if (!draft.current && !uncertain) return;
      if (!window.confirm(uncertain
        ? '업무가 이미 이동했을 수 있습니다. 이동 결과 확인을 닫고 나갈까요?'
        : '입력한 스프린트 이동을 버리고 나갈까요?')) {
        event.preventDefault();
        return;
      }
      afterAcceptedNavigation(event, () => {
        draft.current = false;
        held.current = null;
        setMoveIssue(null);
        setHold(null);
        setFeedback(null);
      });
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (request.current || draft.current || held.current?.stage === 'uncertain') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [notify]);

  useEffect(() => () => { request.current?.abort(); }, []);

  useEffect(() => {
    const target = focusTarget.current;
    if (!target || pending) return;
    const issue = issues.find(item => item.id === target);
    const destination = issue?.cycleId;
    if (destination && destination !== cycleId && cycles.some(item => item.id === destination) && onChangeCycle(destination)) return;
    focusTarget.current = null;
    const row = rowOpeners.current.get(target);
    (row ?? searchInput.current)?.focus({ preventScroll: !row });
  }, [cycleId, cycles, feedback, filters, issues, onChangeCycle, pending]);

  useEffect(() => {
    if (creation || !created || creationFocus.current !== created.id) return;
    creationFocus.current = null;
    const target = rowOpeners.current.get(created.id) ?? showCreatedButton.current ?? searchInput.current;
    target?.focus();
  }, [created, creation]);

  useLayoutEffect(() => {
    const selection = statusFocus.current;
    if (statusEdit || !selection) return;
    const frame = requestAnimationFrame(() => {
      statusFocus.current = null;
      const details = rowOpeners.current.get(selection.issue.id);
      const action = details?.closest('li')?.querySelector<HTMLButtonElement>('[data-cycle-board-status-action]');
      const target = [selection.opener, action, details, searchInput.current].find(control =>
        control?.isConnected && !control.disabled && !control.closest('[inert]'));
      target?.focus({ preventScroll: target === selection.opener });
    });
    return () => cancelAnimationFrame(frame);
  }, [statusEdit]);

  function closeCreation() {
    const opener = creation?.opener;
    setCreation(null);
    requestAnimationFrame(() => {
      (opener?.isConnected && !opener.disabled ? opener : searchInput.current)?.focus({ preventScroll: true });
    });
  }

  function completeCreation(issue: Issue) {
    creationFocus.current = issue.id;
    setCreation(null);
    setFeedback({ text: `${issue.key} 업무를 만들었습니다.`, created: issue });
  }

  function revealCreated(issue: Issue) {
    const destination = cycleIdOf(issue);
    if (destination && !cycles.some(item => item.id === destination)) {
      openIssue(issue.id);
      return;
    }
    focusTarget.current = issue.id;
    onFiltersChange({});
    setFeedback({ text: `${issue.key} 업무를 만들었습니다.` });
  }

  function reviewIssue(issue: Issue, opener: HTMLButtonElement) {
    if (!onOpenIssueForReview) { openIssue(issue.id); return; }
    const issueIds = visibleIssues.map(item => item.id);
    onOpenIssueForReview(issue.id, { issueIds, opener, fallback: searchInput.current });
  }

  function closeBulkEdit() {
    if (!bulk.close()) return;
    const target = visibleIssues.length ? bulkToggle.current ?? moreTrigger.current : searchInput.current;
    target?.focus({ preventScroll: true });
  }

  function toggleBulkEdit() {
    if (bulk.active) { closeBulkEdit(); return; }
    setFeedback(null);
    bulk.open();
    requestAnimationFrame(() => {
      const checkbox = bulkControls.current?.querySelector<HTMLInputElement>('input:not(:disabled)');
      (checkbox ?? bulkControls.current)?.focus({ preventScroll: true });
    });
  }

  function openStatusEdit(issue: Issue, current: WorkflowStatus, choices: WorkflowStatus[], opener: HTMLButtonElement) {
    if (!canEditStatus || !choices.length || request.current || dragSource.current ||
        !window.dispatchEvent(new Event('donefac:navigate', { cancelable: true }))) return;
    statusFocus.current = null;
    setStatusEdit({ issue, current, choices, workflowVersion: workflow.version, opener });
  }

  function closeStatusEdit() {
    statusFocus.current = statusEdit;
    setStatusEdit(null);
  }

  function openStatusDetails() {
    if (!statusEdit) return;
    const opener = rowOpeners.current.get(statusEdit.issue.id);
    if (opener) reviewIssue(statusEdit.issue, opener);
    else openIssue(statusEdit.issue.id);
  }

  function keep(value: Hold | null) {
    held.current = value;
    setHold(value);
  }

  function closeMove(restoreFocus: boolean) {
    const opener = moveOpener.current;
    moveOpener.current = null;
    draft.current = false;
    setMoveIssue(null);
    if (restoreFocus) requestAnimationFrame(() => {
      (opener?.isConnected ? opener : searchInput.current)?.focus({ preventScroll: true });
    });
  }

  function begin() {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    return controller;
  }

  function finish(controller: AbortController) {
    if (request.current !== controller || controller.signal.aborted) return;
    request.current = null;
    setPending(false);
  }

  async function reflect(attempt: Attempt, controller: AbortController) {
    try {
      await refresh();
      if (controller.signal.aborted) return;
      keep(null);
      setFeedback({ text: `${attempt.issueKey} 업무 이동을 확인했습니다.` });
      focusTarget.current = attempt.input.issueId;
    } catch {
      if (controller.signal.aborted) return;
      setFeedback({ text: `${attempt.issueKey} 업무는 이동했습니다. 최신 화면을 불러오지 못했습니다.`, error: true });
    }
  }

  async function submit(attempt: Attempt, replay = false) {
    const controller = begin();
    if (!controller) return;
    setFeedback({ text: replay ? '이전 이동 요청의 결과를 확인하는 중입니다.' : `${attempt.issueKey} 업무를 이동하는 중입니다.` });
    try {
      const result = await api<CycleBoardMoveResult>(`/projects/${encodeURIComponent(projectId)}/cycle-board/move`, {
        method: 'POST', headers: { 'X-Actor-Id': actorId }, signal: controller.signal, body: JSON.stringify(attempt.input),
      });
      if (controller.signal.aborted) return;
      if (!result?.order || result.order.projectId !== projectId || typeof result.duplicate !== 'boolean' ||
        result.issue?.id !== attempt.input.issueId || result.issue.projectId !== projectId ||
        (!result.duplicate && cycleIdOf(result.issue) !== (attempt.input.targetCycle?.id ?? null))) {
        throw new Error('이동 응답을 확인할 수 없습니다.');
      }
      keep({ stage: 'confirmed', attempt });
      await reflect(attempt, controller);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (!isDefiniteRejection(cause, replay)) {
        keep({ stage: 'uncertain', attempt });
        setFeedback({ text: '업무 이동 결과를 확인하지 못했습니다. 같은 요청으로 결과를 다시 확인해 주세요.', error: true });
      } else if (cause instanceof ApiError && [404, 409].includes(cause.status)) {
        keep({ stage: 'conflict' });
        setFeedback({ text: `${cause.message} 최신 업무를 불러온 뒤 이동을 다시 선택해 주세요.`, error: true });
      } else {
        keep(null);
        setFeedback({ text: errorMessage(cause), error: true });
      }
    } finally { finish(controller); }
  }

  async function retryRefresh() {
    if (!hold || hold.stage === 'uncertain') return;
    const controller = begin();
    if (!controller) return;
    try {
      if (hold.stage === 'confirmed') {
        await reflect(hold.attempt, controller);
      } else {
        await refresh();
        if (controller.signal.aborted) return;
        keep(null);
        setFeedback({ text: '최신 업무와 스프린트를 불러왔습니다. 이동을 다시 선택하세요.' });
        requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true }));
      }
    } catch {
      if (!controller.signal.aborted) setFeedback({ text: '최신 업무를 불러오지 못했습니다. 다시 시도해 주세요.', error: true });
    } finally { finish(controller); }
  }

  function move(issue: Issue, target: MoveTarget, captured?: DragSource['input']) {
    if (!writable || request.current || !order || target.anchorId === issue.id) return;
    const source = cycles.find(item => item.id === cycleIdOf(issue));
    const destination = cycles.find(item => item.id === target.cycleId);
    if ((cycleIdOf(issue) !== null && !source) || (target.cycleId !== null && !destination)) {
      closeMove(true);
      keep({ stage: 'conflict' });
      setFeedback({ text: '업무 또는 스프린트가 바뀌었습니다. 최신 업무를 불러와 주세요.', error: true });
      return;
    }
    const input: CycleBoardMoveInput = {
      requestId: newRequestId(), issueId: issue.id, expectedVersion: captured?.expectedVersion ?? order.version,
      expectedIssueVersion: issue.version,
      sourceCycle: captured ? captured.sourceCycle : source ? cycleRef(source) : null,
      targetCycle: destination ? cycleRef(destination) : null, anchorId: target.anchorId, position: target.position,
    };
    closeMove(false);
    void submit({ input, issueKey: issue.key });
  }

  function clearDrag() {
    dragSource.current = null;
    setDrop(null);
  }

  function dragStart(event: DragEvent<HTMLElement>, issue: Issue) {
    if (!writable || !order) { event.preventDefault(); return; }
    const source = cycles.find(item => item.id === cycleIdOf(issue));
    dragSource.current = { issue, input: { sourceCycle: source ? cycleRef(source) : null, expectedVersion: order.version } };
    event.dataTransfer.setData(DRAG_TYPE, issue.id);
    event.dataTransfer.effectAllowed = 'move';
  }

  function placement(event: DragEvent<HTMLElement>, targetCycleId: string | null): MoveTarget {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cycle-board-card]') : null;
    const anchorId = row?.dataset.cycleBoardCard;
    if (!row || !anchorId) return { cycleId: targetCycleId, anchorId: null, position: 'after' };
    const rect = row.getBoundingClientRect();
    return { cycleId: targetCycleId, anchorId, position: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' };
  }

  function dragOver(event: DragEvent<HTMLElement>, targetCycleId: string | null) {
    if (!writable || !dragSource.current || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const target = placement(event, targetCycleId);
    setDrop(previous => previous?.anchorId === target.anchorId && previous.position === target.position &&
      previous.cycleId === target.cycleId ? previous : target);
  }

  function dropOn(event: DragEvent<HTMLElement>, targetCycleId: string | null) {
    const source = dragSource.current;
    if (!writable || !source || event.dataTransfer.getData(DRAG_TYPE) !== source.issue.id) return;
    event.preventDefault();
    const target = placement(event, targetCycleId);
    clearDrag();
    move(source.issue, target, source.input);
  }


  if (!project) return <section className={cn('cycle-board', BOARD)}><h1 className={TITLE}>백로그 · 스프린트</h1><p>프로젝트를 선택해 주세요.</p></section>;
  return <><section ref={board} className={cn('cycle-board', compact ? 'min-w-0 px-3 pt-2 pb-6 text-fg-primary sm:px-4' : BOARD)} aria-labelledby={`${uid}-title`} inert={Boolean(creation || statusEdit)}>
    <h1 id={`${uid}-title`} className="sr-only">백로그 · 스프린트</h1>
    <div className="mb-3 flex flex-wrap items-center gap-1.5">
      <div className="min-w-0 flex-1">
        <label className={compact ? 'sr-only' : LABEL} htmlFor={`${uid}-search`}>업무 검색</label>
        <div className="cycle-board-search relative"><Search size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-secondary" />
          <Input id={`${uid}-search`} className={cn(FIELD, 'pl-[34px]')} type="text" ref={searchInput} value={query} maxLength={200}
            placeholder="업무 키 또는 제목" disabled={bulk.locked} onChange={event => onFiltersChange({ ...filters, query: event.currentTarget.value })} /></div>
      </div>
      {compact ? <>
        <Button variant="ghost" size="icon" className="size-11" aria-label="필터" aria-expanded={filtersOpen}
          aria-controls={`${uid}-filters`} onClick={() => setFiltersOpen(value => !value)}>
          <ListFilter aria-hidden="true"/>{hasFieldFilters && <span>{Number(!!statusId) + Number(assigneeId !== undefined)}</span>}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button ref={moreTrigger} variant="ghost" size="icon" className="size-10"
            aria-label="스프린트 동작 더 보기"><Ellipsis aria-hidden="true"/></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={event => {
            if (!bulkFromMenu.current) return;
            bulkFromMenu.current = false;
            event.preventDefault();
            toggleBulkEdit();
          }}>
            <DropdownMenuItem disabled={!actorId || pending || Boolean(hold || moveIssue || creation || statusEdit) || bulk.busy || (!bulk.active && !visibleIssues.length)}
              onSelect={() => { bulkFromMenu.current = true; }}>{bulk.active ? '일괄 편집 닫기' : '일괄 편집'}</DropdownMenuItem>
            {cycle && <DropdownMenuItem onSelect={() => setProgressShown(value => !value)}>
              {progressShown ? '진행 추이 숨기기' : '스프린트 진행 추이'}</DropdownMenuItem>}
            <DropdownMenuItem onSelect={onOpenIssues}>업무 목록</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button className="h-11 min-w-11 px-2" aria-label="업무 만들기" disabled={!actorId || pending || bulk.active || Boolean(hold || moveIssue)}
          onClick={event => { setFeedback(null); setCreation({ cycle: cycle ?? null, opener: event.currentTarget }); }}>
          <Plus aria-hidden="true"/><span className="max-[520px]:sr-only">업무 만들기</span>
        </Button>
      </> : <>
        <Toggle type="button" variant="outline" ref={bulkToggle} pressed={bulk.active}
          disabled={!actorId || pending || Boolean(hold || moveIssue || creation || statusEdit) || bulk.busy || (!bulk.active && !visibleIssues.length)}
          onClick={toggleBulkEdit}><ListChecks aria-hidden="true" />일괄 편집</Toggle>
        <Button type="button" variant="outline" onClick={onOpenIssues}><ListTodo aria-hidden="true" />업무 목록</Button>
      </>}
    </div>
    <div id={`${uid}-filters`} className={cn('mb-3 flex-wrap items-end gap-3 [&>div]:min-w-0', compact && !filtersOpen ? 'hidden' : 'flex')}>
      <div>
        <label className={LABEL} htmlFor={`${uid}-cycle`}>보고 있는 스프린트</label>
        <NativeSelect id={`${uid}-cycle`} wrapperClassName="w-full" className={FIELD} value={cycleId ?? ''} disabled={pending || bulk.locked || !cycles.length}
          onChange={event => { if (event.currentTarget.value) onChangeCycle(event.currentTarget.value); }}>
          {!cycle && <option value="">{cycles.length ? '다른 스프린트 선택' : '선택할 스프린트 없음'}</option>}
          {cycles.map(item => <option key={item.id} value={item.id}>{item.name} · {item.status === 'active' ? '진행 중' : '계획'}</option>)}
        </NativeSelect>
      </div>
      <div className="flex flex-wrap gap-3 [&>div]:min-w-0">
        <div>
          <label className={LABEL} htmlFor={`${uid}-filter-status`}>상태 필터</label>
          <NativeSelect wrapperClassName="w-full" className={FIELD} id={`${uid}-filter-status`} value={statusId ?? ''} disabled={bulk.locked}
            onChange={event => onFiltersChange({ ...filters, statusId: event.currentTarget.value || undefined })}>
            <option value="">모든 상태</option>
            {statusId && !workflow.statuses.some(status => status.id === statusId) &&
              <option value={statusId} disabled>{statusId} (저장된 상태)</option>}
            {workflow.statuses.map(status => <option value={status.id} key={status.id}>{status.label}</option>)}
          </NativeSelect>
        </div>
        <div>
          <label className={LABEL} htmlFor={`${uid}-filter-assignee`}>담당자 필터</label>
          <NativeSelect wrapperClassName="w-full" className={FIELD} id={`${uid}-filter-assignee`} value={assigneeId === null ? 'none' : assigneeId ? `member:${assigneeId}` : ''}
            disabled={bulk.locked} onChange={event => {
              const { value } = event.currentTarget;
              onFiltersChange({ ...filters, assigneeId: value === 'none' ? null : value ? value.slice('member:'.length) : undefined });
            }}>
            <option value="">모든 담당자</option>
            <option value="none">담당자 미지정</option>
            {assigneeId && !users.has(assigneeId) && <option value={`member:${assigneeId}`} disabled>담당자 확인 불가</option>}
            {data.users.map(user => <option value={`member:${user.id}`} key={user.id}>{user.name}</option>)}
          </NativeSelect>
        </div>
      </div>
      {(query || hasFieldFilters) && <Button variant="ghost" className={cn('justify-self-start', TOUCH)} type="button" disabled={bulk.locked}
        onClick={() => { onFiltersChange({}); searchInput.current?.focus({ preventScroll: true }); }}>업무 필터 초기화</Button>}
    </div>
    {(feedback || hold) && <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-border bg-brand-subtle px-3 py-2.5 data-[error=true]:border-danger-border data-[error=true]:bg-danger-subtle data-[error=true]:text-danger-fg" data-error={feedback?.error || undefined}>
      {feedback && <p className="m-0 flex items-center gap-2 text-base [overflow-wrap:anywhere]" role={feedback.error ? 'alert' : 'status'}>{pending && <Loader2 size={15} className="spin" aria-hidden="true" />}{feedback.text}
        {hiddenCreated && (createdInLane
          ? (hasFieldFilters ? ' 현재 조건에서 숨겨져 있습니다.' : ' 현재 검색 조건에서 숨겨져 있습니다.')
          : ' 현재 선택한 스프린트 밖에 있습니다.')}</p>}
      {hiddenCreated && <Button ref={showCreatedButton} variant="outline" className={TOUCH} type="button" disabled={pending}
        onClick={() => revealCreated(hiddenCreated)}>만든 업무 보기</Button>}
      {hold?.stage === 'uncertain' ? <Button className={TOUCH} type="button" disabled={pending}
        onClick={() => void submit(hold.attempt, true)}>이동 결과 다시 확인</Button> : hold && <Button className={TOUCH} type="button" disabled={pending}
        onClick={() => void retryRefresh()}>{hold.stage === 'conflict' ? '최신 업무 불러오기' : '화면에 다시 반영'}</Button>}
    </div>}
    {bulk.active && <>
      <div className="mb-2 flex" ref={bulkControls} tabIndex={-1}>
        <IssueBulkSelectVisible editor={bulk} label="표시된 업무 전체 선택" />
      </div>
      <IssueBulkEdit editor={bulk} statuses={workflow.statuses} users={data.users} onClose={closeBulkEdit}
        selectionNote="현재 백로그와 선택한 스프린트에 표시된 업무를 선택할 수 있습니다." />
    </>}
    {cycle && (!compact || progressShown) && <CycleProgress cycle={cycle} actorId={actorId} data={data} projectId={projectId} openIssue={openIssue} />}
    <div className={cn("grid items-start gap-3.5", compact ? "grid-cols-1" : "grid-cols-2")}>
      {lanes.map(({ items, targetCycle, visible }) => {
          const targetId = targetCycle?.id ?? null;
          const done = items.filter(item => statusMeta(data, projectId, item.status).category === 'done').length;
          const dateRange = targetCycle && [targetCycle.startDate, targetCycle.endDate].some(Boolean)
            ? `${targetCycle.startDate ?? '시작일 미정'} ~ ${targetCycle.endDate ?? '종료일 미정'}` : '일정 미정';
          return <section className={compact ? 'min-w-0 rounded-lg border border-border-default bg-surface-1 data-[drop-lane=true]:border-brand' : LANE} key={targetCycle ? `cycle:${targetCycle.id}` : BACKLOG}
            aria-label={targetCycle ? '선택한 스프린트' : '백로그'}
            data-cycle-id={targetId ?? ''} data-drop-lane={drop?.cycleId === targetId || undefined}
            onDragOver={event => dragOver(event, targetId)} onDrop={event => dropOn(event, targetId)}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null);
            }}>
            {compact ? <div className="flex min-h-11 items-center gap-2 rounded-t-lg bg-layer-1 px-2">
              <h2 className="m-0 min-w-0 truncate text-md">{targetCycle
                ? <Button variant="ghost" className="max-w-full px-1 text-md" title={targetCycle.name} onClick={() => onOpenPlanning(targetCycle.id)}>
                    <span className="truncate">{targetCycle.name}</span>
                  </Button> : '백로그'}</h2>
              <span className="shrink-0 text-sm text-fg-secondary">{filtered ? `${visible.length}/${items.length}` : items.length}개</span>
              {targetCycle && <span className="ms-auto flex shrink-0 items-center gap-2 text-sm text-fg-secondary">
                <span className="h-1 w-14 overflow-hidden rounded-full bg-layer-3 max-[400px]:hidden">
                  <span className="block h-full bg-brand" style={{ width: `${100 * done / (items.length || 1)}%` }}/>
                </span>완료 {done}/{items.length}</span>}
              <Button variant="ghost" size="icon" className={cn("size-11", !targetCycle && "ms-auto")} aria-label={targetCycle ? '스프린트에 업무 만들기' : '백로그에 업무 만들기'}
                disabled={!actorId || pending || bulk.active || Boolean(hold || moveIssue)}
                onClick={event => { setFeedback(null); setCreation({ cycle: targetCycle ?? null, opener: event.currentTarget }); }}>
                <Plus aria-hidden="true"/>
              </Button>
            </div> : <div className={LANE_HEADER}>
              <div className="min-w-0">
                <h2 className={LANE_TITLE}>{targetCycle ? targetCycle.name : '백로그'}</h2>
                <p className={SUBTITLE}>{targetCycle ? <>{targetCycle.status === 'active' ? '진행 중' : '계획'} · {dateRange}</> : '스프린트 미지정'}
                  {' · '}{filtered ? `${visible.length}/${items.length}` : items.length}개{targetCycle && ` · 완료 ${done}개`}</p>
              </div>
              <div className="flex flex-[0_1_auto] flex-wrap justify-end gap-1 max-[720px]:justify-start">
                {targetCycle && <Button variant="ghost" className={TOUCH} type="button" onClick={() => onOpenPlanning(targetCycle.id)}>스프린트 상세</Button>}
                <Button className={TOUCH} type="button" aria-haspopup="dialog" disabled={!actorId || pending || bulk.active || Boolean(hold || moveIssue)}
                  onClick={event => {
                    setFeedback(null);
                    setCreation({ cycle: targetCycle ?? null, opener: event.currentTarget });
                  }}><Plus aria-hidden="true" />{targetCycle ? '스프린트에 업무 만들기' : '백로그에 업무 만들기'}</Button>
              </div>
            </div>}
            {visible.length ? <ol className={cn('m-0 grid list-none p-0', !compact && 'gap-[7px]')}>{visible.map((issue, index) => {
              const status = statusMeta(data, projectId, issue.status);
              const choices = actorId && !bulk.active ? allowedNextStatuses(data, issue).filter(option => option.id !== issue.status) : [];
              const statusLabelId = `${uid}-status-${issue.id}`;
              const owner = issue.assigneeId ? users.get(issue.assigneeId) : null;
              const before = visible[index - 1];
              const after = visible[index + 1];
              const inDrop = drop?.anchorId === issue.id && drop.cycleId === targetId ? drop.position : undefined;
              const startDate = isCalendarDate(issue.startDate) ? issue.startDate : null;
              const endDate = isCalendarDate(issue.endDate) ? issue.endDate : null;
              const scheduleAction = startDate && endDate ? '간트에서 일정 보기' : '간트에서 날짜 입력';
              const statusLabel = <><i aria-hidden="true" className="size-[7px] flex-none rounded-full" style={{ background: status.color }} /><span id={statusLabelId}>{status.label}</span></>;
              const selected = bulk.active && bulk.selectedIds.has(issue.id);
              return <li key={issue.id} className={cn(ROW, 'min-w-0', compact && 'rounded-none border-x-0 border-t-0 py-0 last:border-b-0')} data-issue-id={issue.id} data-cycle-board-card={issue.id}
                data-drop-position={inDrop} data-bulk-selected={selected || undefined} draggable={writable}
                onDragStart={event => dragStart(event, issue)} onDragEnd={clearDrag}>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2 max-[720px]:flex-wrap">
                    <button ref={button => { if (button) rowOpeners.current.set(issue.id, button); else rowOpeners.current.delete(issue.id); }}
                      type="button" className={cn('group flex min-w-0 flex-1 gap-x-[5px] rounded-xs px-0.5 py-0.5 text-start text-base text-fg-secondary',
                        compact ? 'min-h-11 items-center' : 'items-baseline')} aria-label={nameOf(issue)} title={issue.title} data-issue-review-id={issue.id}
                      onClick={event => reviewIssue(issue, event.currentTarget)}>
                      <span className="shrink-0">{issue.key}</span><span aria-hidden="true">·</span><strong className="min-w-0 truncate font-semibold text-fg-primary group-hover:underline max-[720px]:whitespace-normal">{issue.title}</strong>
                    </button>
                    {bulk.active ? <label className="flex flex-none cursor-pointer items-center justify-center p-1 max-[720px]:size-11">
                      <Checkbox aria-label={`${issue.key} 업무 선택`} checked={selected}
                        disabled={bulk.locked || (!selected && bulk.selectedCount >= ISSUE_BULK_EDIT_LIMIT)} onCheckedChange={() => bulk.toggle(issue)} />
                    </label> : compact ? <SprintRowMenu issue={issue}
                      schedule={onOpenIssueSchedule && !pending && !bulk.locked ? () => onOpenIssueSchedule(issue.id, targetCycle?.id) : undefined}
                      scheduleLabel={scheduleAction}
                      above={writable && before ? () => move(issue, { cycleId: targetId, anchorId: before.id, position: 'before' }) : undefined}
                      below={writable && after ? () => move(issue, { cycleId: targetId, anchorId: after.id, position: 'after' }) : undefined}
                      assign={writable && (targetId !== null || cycles.length) ? opener => { moveOpener.current = opener; setMoveIssue(issue); } : undefined}
                    /> : <div className={ROW_QUICK_ACTIONS}>
                      {onOpenIssueSchedule && <Button variant="ghost" size="icon" className={ROW_ACTION} type="button" disabled={pending || bulk.locked}
                        aria-label={`${issue.key} ${scheduleAction}`} title={scheduleAction} onClick={() => {
                          if (targetCycle) onOpenIssueSchedule(issue.id, targetCycle.id);
                          else onOpenIssueSchedule(issue.id);
                        }}><CalendarRange aria-hidden="true" /></Button>}
                      <Button variant="ghost" size="icon" className={ROW_ACTION} type="button" aria-label={`${issue.key} 위로 이동`} title="위로 이동"
                        aria-disabled={!writable || !before} onClick={() => { if (before) move(issue, { cycleId: targetId, anchorId: before.id, position: 'before' }); }}>
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className={ROW_ACTION} type="button" aria-label={`${issue.key} 아래로 이동`} title="아래로 이동"
                        aria-disabled={!writable || !after} onClick={() => { if (after) move(issue, { cycleId: targetId, anchorId: after.id, position: 'after' }); }}>
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" className={cn(ROW_ACTION, 'text-sm')} type="button" disabled={!writable || (targetId === null && !cycles.length)}
                        aria-label={`${issue.key} 스프린트 이동`} onClick={event => {
                          moveOpener.current = event.currentTarget;
                          setMoveIssue(issue);
                        }}>스프린트 이동</Button>
                    </div>}
                  </div>
                  <div className={cn(META, compact && 'mt-0 min-h-9 [&>span]:items-center', '[&>span]:inline-flex [&>span]:flex-wrap [&>span]:items-baseline [&>span]:gap-[3px] min-[721px]:[&>span]:whitespace-nowrap')}>
                    {choices.length > 0 ? <Button type="button" variant="ghost" size="sm" className={compact ? 'min-h-11 max-w-[40%] overflow-hidden bg-layer-1 px-1.5 text-sm [&>span]:truncate' : 'h-6 px-1.5 text-sm text-fg-secondary'} data-cycle-board-status-action=""
                      aria-label={`${issue.key} 상태 변경`} aria-describedby={statusLabelId} aria-haspopup="dialog" disabled={!canEditStatus}
                      onClick={event => openStatusEdit(issue, status, choices, event.currentTarget)}>
                      {statusLabel}<ArrowRightLeft className="size-[13px]" aria-hidden="true" />
                    </Button> : <span>{statusLabel}</span>}
                    {compact ? <>
                      <span className="min-w-0 flex-1 overflow-hidden">
                        {owner && <span className="issue-avatar" style={{background: readableFill(owner.color)}}>{owner.name[0]}</span>}
                        <span className="min-w-0 truncate">{owner?.name ?? '미지정'}</span>
                      </span>
                      <span className={cn('ms-auto', today && endDate && endDate < today && !isTerminalStatus(data, projectId, issue.status) && 'text-danger-fg')}>
                        <CalendarRange className="size-3" aria-hidden="true"/>
                        {startDate ? <time className="sr-only" dateTime={startDate}>{startDate}</time>
                          : <span className={endDate ? '' : 'sr-only'}>시작일 미정</span>}
                        {endDate ? <time dateTime={endDate} title={endDate}>{endDate.slice(5).replace('-', '.')}</time>
                          : <span>종료일 미정</span>}
                      </span>
                    </> : <>
                    <span>우선순위 {PRIORITY[issue.priority]}</span>
                    <span>{owner?.name ?? (issue.assigneeId ? '담당자 확인 불가' : '담당자 미지정')}</span>
                    <span className="tabular-nums">{startDate ? <time dateTime={startDate}>{startDate}</time> : <span>시작일 미정</span>}
                      <span aria-hidden="true">→</span><span className="sr-only">부터</span>
                      {endDate ? <time dateTime={endDate}>{endDate}</time> : <span>종료일 미정</span>}</span></>}
                  </div>
                </div>
              </li>;
            })}</ol> : <p className={EMPTY}>{filtered ? '현재 조건에 맞는 업무가 없습니다.' : '아직 배정된 업무가 없습니다.'}</p>}
          </section>;
        })}
      {!cycle && <section className={LANE} aria-label="선택한 스프린트">
        <div className={LANE_HEADER}><h2 className={LANE_TITLE}>스프린트</h2></div>
        <p className={EMPTY} role={requestedCycleUnavailable ? 'status' : undefined}>{requestedCycleUnavailable
          ? '선택한 스프린트에 업무를 등록할 수 없습니다. 다른 스프린트를 선택해 주세요.'
          : '계획 또는 진행 중인 스프린트가 없습니다.'}</p>
      </section>}
    </div>
    {moveIssue && <CycleAssignmentDialog issue={moveIssue} cycles={cycles} onClose={() => closeMove(true)}
      onDraft={value => { draft.current = value; }}
      onMove={id => move(moveIssue, { cycleId: id, anchorId: null, position: 'after' })} />}
  </section>
    {creation && <NewIssueModal data={data} projectId={projectId} actorId={actorId} refresh={refresh} notify={notify} openIssue={openIssue}
      cycleBoardCreation={{ cycle: creation.cycle, onCreated: completeCreation }} onClose={closeCreation} />}
    {statusEdit && <IssueStatusDialog edit={statusEdit} actorId={actorId} latest={data} refresh={refresh} notify={notify}
      onClose={closeStatusEdit} onOpenDetails={openStatusDetails} />}
  </>;
}

function SprintRowMenu({ issue, schedule, scheduleLabel, above, below, assign }: {
  issue: Issue; schedule?: () => void; scheduleLabel: string; above?: () => void; below?: () => void;
  assign?: (opener: HTMLButtonElement) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button ref={trigger} variant="ghost" size="icon" className="size-11" aria-label={`${issue.key} 업무 동작`}><Ellipsis aria-hidden="true"/></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem disabled={!assign} onSelect={() => { if (trigger.current) assign?.(trigger.current); }}>스프린트 이동</DropdownMenuItem>
      <DropdownMenuItem disabled={!above} onSelect={above}>위로 이동</DropdownMenuItem>
      <DropdownMenuItem disabled={!below} onSelect={below}>아래로 이동</DropdownMenuItem>
      <DropdownMenuItem disabled={!schedule} onSelect={schedule}>{scheduleLabel}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function CycleAssignmentDialog({ issue, cycles, onClose, onDraft, onMove }: {
  issue: Issue;
  cycles: readonly PlanningItem[];
  onClose: () => void;
  onDraft: (value: boolean) => void;
  onMove: (id: string | null) => void;
}) {
  const uid = useId();
  const select = useRef<HTMLSelectElement>(null);
  const [destination, setDestination] = useState('');
  const source = cycleIdOf(issue);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (destination) onMove(destination === BACKLOG ? null : destination.slice(CYCLE_OPTION_PREFIX.length));
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} className="w-[min(420px,calc(100vw-26px))] max-w-none gap-0 rounded-3xl p-[18px] sm:max-w-none max-h-[calc(100dvh-26px)]"
      onOpenAutoFocus={event => { event.preventDefault(); select.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
      <div className="mb-[15px] flex justify-between gap-2.5">
        <DialogHeader className="pr-0"><DialogTitle className="text-xl">스프린트 이동</DialogTitle>
          <DialogDescription className={SUBTITLE}>{nameOf(issue)}</DialogDescription></DialogHeader>
        <Button type="button" variant="ghost" size="icon" className="max-[720px]:size-11" aria-label="스프린트 이동 닫기" onClick={onClose}><X className="size-[18px]" aria-hidden="true" /></Button>
      </div>
      <form onSubmit={submit}>
        <label className={LABEL} htmlFor={`${uid}-destination`}>이동할 스프린트</label>
        <NativeSelect id={`${uid}-destination`} wrapperClassName="w-full" className={FIELD} ref={select} value={destination}
          onChange={event => { setDestination(event.currentTarget.value); onDraft(Boolean(event.currentTarget.value)); }}>
          <option value="">이동할 곳 선택</option>
          {source !== null && <option value={BACKLOG}>백로그</option>}
          {cycles.filter(cycle => cycle.id !== source).map(cycle => <option key={cycle.id} value={`${CYCLE_OPTION_PREFIX}${cycle.id}`}>{cycle.name}</option>)}
        </NativeSelect>
        <div className="mt-3 flex justify-end">
          <Button type="submit" className={TOUCH} disabled={!destination}><ArrowDownUp aria-hidden="true" /> 이동 적용</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

const BOARD = 'min-w-0 px-7 pt-[30px] pb-11 text-fg-primary max-[720px]:px-[13px] max-[720px]:pt-[19px] max-[720px]:pb-[34px]';
const TITLE = 'm-0 text-3xl leading-[1.3] text-fg-primary max-[720px]:text-2xl';
const SUBTITLE = 'mt-1 mb-0 text-base [overflow-wrap:anywhere] text-fg-secondary';
const LABEL = 'mb-1 block text-sm font-semibold';
/* 44px touch targets and a 16px font (keeps iOS from zooming focused inputs) on narrow screens. */
const TOUCH = 'max-[720px]:min-h-11';
const FIELD = 'min-w-0 max-[720px]:min-h-11 max-[720px]:text-lg';
const LANE = 'min-w-0 rounded-xl border border-border-default bg-surface-2 p-3 data-[drop-lane=true]:border-brand';
const LANE_HEADER = 'flex flex-wrap items-center justify-between gap-3 pt-0.5 pb-2.5 max-[720px]:flex-wrap';
const LANE_TITLE = 'm-0 text-lg [overflow-wrap:anywhere] text-fg-primary';
const EMPTY = 'mt-2 mb-0.5 rounded-lg border border-dashed border-border-default p-3 text-base text-fg-secondary';
/* Two compact lines like a Plane board card: title with hover actions, then properties (DESIGN.md 목록 행). */
const ROW = 'row-quick-scope relative flex items-center gap-3 rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1.5 ' +
  'data-[bulk-selected=true]:border-brand-border data-[bulk-selected=true]:bg-selected data-[drop-position=after]:shadow-[0_3px_var(--brand)] data-[drop-position=before]:shadow-[0_-3px_var(--brand)]';
const META = 'mt-0.5 flex flex-wrap items-center gap-x-[7px] gap-y-1 text-sm text-fg-secondary';
/* Mouse users get the actions as an overlay on hover/focus so they take no row height; touch and narrow screens keep them inline. */
const ROW_QUICK_ACTIONS = 'row-quick-actions flex flex-none items-center gap-0.5 rounded-md bg-surface-1 max-[720px]:w-full max-[720px]:flex-wrap max-[720px]:justify-end ' +
  'pointer-fine:min-[721px]:absolute pointer-fine:min-[721px]:top-1 pointer-fine:min-[721px]:right-1.5 pointer-fine:min-[721px]:shadow-xs';
const ROW_ACTION = 'h-7 min-w-7 px-1.5 aria-disabled:cursor-default aria-disabled:opacity-50 max-[720px]:min-h-11 max-[720px]:min-w-11';
