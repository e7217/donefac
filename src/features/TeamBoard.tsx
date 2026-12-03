'use client';

import { ArrowRightLeft, Link2, ListChecks, RefreshCw, Search, SquareChartGantt } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ISSUE_BULK_EDIT_LIMIT, isIssueViewGitlabFilter, STATUS, type FeatureProps, type Issue, type StatusCategory, type TeamBoardFilters, type WorkflowStatus, type WorkspaceSnapshot } from '../../shared/types';
import { summarizeIssueGitlabLinks } from '../../shared/issue-gitlab-view';
import { createTeamIssueSearchMatcher, matchesGitlabFilter, orderProjectIssues } from '../../shared/issue-view';
import { allowedNextStatuses, projectWorkflow, statusMeta, STATUS_CATEGORY_LABELS } from '../../shared/workflow-helpers';
import { dateLabel } from '../lib/api';
import type { OpenIssueForReview } from '../lib/issue-review';
import { useWorkspaceRefresh, type WorkspaceRefresh } from '../lib/workspace-refresh';
import { IssueTypeIcon, StatusDot } from './Issues';
import { IssueBulkEdit, IssueBulkSelectVisible, useIssueBulkEdit } from './IssueBulkEdit';
import { ISSUE_GITLAB_FILTER_LABELS, IssueGitlabSummary } from './IssueGitlabSummary';
import { IssueStatusDialog, type IssueStatusEdit } from './IssueStatusDialog';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Toggle } from '@/src/components/ui/toggle';

const filterLabel = 'grid min-w-0 gap-1 text-sm text-fg-secondary';
const cardMeta = 'flex min-w-0 items-center gap-1 text-xs text-fg-secondary';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand';

type Props = FeatureProps & {
  filters: TeamBoardFilters;
  onFiltersChange: (filters: TeamBoardFilters) => void;
  onOpenGantt: () => void;
  onOpenBoardIssue: (id: string, trigger: { opener: HTMLElement; fallback: HTMLElement | null }) => void;
  onOpenIssueForReview?: OpenIssueForReview;
  refreshBoard: WorkspaceRefresh;
  issueOverlayOpen: boolean;
};
type StatusEdit = IssueStatusEdit & { opener: HTMLElement };
type BoardEntry = { issue: Issue; status: WorkflowStatus; projectKey: string; projectName: string };

const CATEGORIES = Object.keys(STATUS_CATEGORY_LABELS) as StatusCategory[];
const DRAG_TYPE = 'application/x-donefac-team-board-issue';
const HEADING = '전체 프로젝트 보드';
const refreshMessages = {
  updated: '팀 보드를 새로고침했습니다.',
  skipped: '팀 보드 새로고침을 건너뛰었습니다.',
  failed: '팀 보드를 새로고침하지 못했습니다. 다시 시도해 주세요.',
} as const;

function destinations(data: WorkspaceSnapshot, issue: Issue, category?: StatusCategory) {
  return allowedNextStatuses(data, issue).filter(status => status.id !== issue.status && (category === undefined || status.category === category));
}

export default function TeamBoard(props: Props) {
  const { data, filters, onFiltersChange, onOpenGantt, onOpenBoardIssue, onOpenIssueForReview, refresh, notify, refreshBoard, issueOverlayOpen } = props;
  const heading = useId();
  const board = useRef<HTMLDivElement>(null);
  const bulkToggle = useRef<HTMLButtonElement>(null);
  const bulkControls = useRef<HTMLDivElement>(null);
  const focusedCard = useRef<{ control: HTMLElement; issueId: string; selector: string } | null>(null);
  const closedStatusFocus = useRef<{ issueId: string; opener: HTMLElement } | null>(null);
  const drag = useRef<{ entry: BoardEntry; opener: HTMLElement } | null>(null);
  const chooserOpen = useRef(false);
  const [dropTarget, setDropTarget] = useState<StatusCategory | null>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<StatusEdit | null>(null);
  const [copyFallback, setCopyFallback] = useState<{ filterKey: string; url: string } | null>(null);
  const filterKey = JSON.stringify([filters.projectId, filters.memberId === null, filters.memberId, filters.query, filters.gitlab]);
  const shareUrl = copyFallback?.filterKey === filterKey ? copyFallback.url : null;
  const members = useMemo(() => new Map(data.users.map(user => [user.id, user])), [data.users]);
  const links = useMemo(() => summarizeIssueGitlabLinks(data.gitlabLinks), [data.gitlabLinks]);
  const { columns, visibleIssues } = useMemo(() => {
    const groups = new Map<StatusCategory, BoardEntry[]>(CATEGORIES.map(category => [category, []]));
    const scoped = new Map<string, Issue[]>();
    for (const issue of data.issues) {
      if (filters.projectId && issue.projectId !== filters.projectId || filters.memberId !== undefined && issue.assigneeId !== filters.memberId) continue;
      if (filters.gitlab && !matchesGitlabFilter(filters.gitlab, links.get(issue.id))) continue;
      const projectIssues = scoped.get(issue.projectId);
      if (projectIssues) projectIssues.push(issue);
      else scoped.set(issue.projectId, [issue]);
    }
    const orders = new Map(data.issueOrders?.map(order => [order.projectId, order]));
    const matchSearch = createTeamIssueSearchMatcher(filters.query);
    for (const project of data.projects) {
      const projectIssues = scoped.get(project.id);
      if (!projectIssues?.length) continue;
      const statuses = new Map(projectWorkflow(data, project.id).statuses.map(status => [status.id, status]));
      for (const issue of orderProjectIssues(projectIssues, orders.get(project.id))) {
        const status = statuses.get(issue.status) ?? statusMeta(data, project.id, issue.status);
        if (!matchSearch(data, issue, project, status.label)) continue;
        groups.get(status.category)?.push({ issue, status, projectKey: project.key, projectName: project.name });
      }
    }
    return { columns: groups, visibleIssues: [...groups.values()].flatMap(entries => entries.map(({ issue }) => issue)) };
  }, [data, filters.projectId, filters.memberId, filters.query, filters.gitlab, links]);
  const bulk = useIssueBulkEdit(props, visibleIssues, undefined, { team: true });
  const refreshPaused = issueOverlayOpen || Boolean(editing) || dragging || bulk.active;
  const hasLocalInteraction = useCallback(() => Boolean(chooserOpen.current || drag.current), []);
  const { requestMode, feedback, manualRefresh } = useWorkspaceRefresh(refreshBoard, refreshPaused, hasLocalInteraction);
  useLayoutEffect(() => {
    const focused = focusedCard.current;
    if (closedStatusFocus.current || !focused || focused.control.isConnected || refreshPaused || document.activeElement !== document.body) return;
    const card = board.current?.querySelector(`[data-issue-id="${CSS.escape(focused.issueId)}"]`);
    const control = card?.querySelector<HTMLButtonElement>(focused.selector);
    const open = card?.querySelector<HTMLButtonElement>('[data-team-board-open-action]');
    const target = control && !control.disabled ? control : open ?? board.current;
    focusedCard.current = null;
    target?.focus({ preventScroll: true });
    if (target && target !== board.current) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [data, filterKey, refreshPaused]);
  useLayoutEffect(() => {
    const closed = closedStatusFocus.current;
    if (editing || !closed) return;
    const frame = requestAnimationFrame(() => {
      closedStatusFocus.current = null;
      const { issueId, opener } = closed;
      const card = board.current?.querySelector(`[data-issue-id="${CSS.escape(issueId)}"]`);
      const action = card?.querySelector<HTMLButtonElement>('[data-team-board-status-action]');
      const details = card?.querySelector<HTMLButtonElement>('[data-team-board-open-action]');
      const target = [opener, action, details, board.current].find(control =>
        control?.isConnected && !control.closest('[inert]') && !control.matches(':disabled'));
      target?.focus({ preventScroll: true });
      if (target && target !== opener && target !== board.current) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  function closeBulkEdit() {
    if (bulk.close()) bulkToggle.current?.focus({ preventScroll: true });
  }

  function toggleBulkEdit() {
    if (bulk.active) { closeBulkEdit(); return; }
    bulk.open();
    requestAnimationFrame(() => {
      const first = bulkControls.current?.querySelector<HTMLInputElement>('input:not(:disabled)');
      (first ?? bulkControls.current)?.focus({ preventScroll: true });
    });
  }

  function openStatus(entry: BoardEntry, opener: HTMLElement, category?: StatusCategory) {
    const choices = destinations(data, entry.issue, category);
    if (!choices.length || editing || bulk.active) return;
    closedStatusFocus.current = null;
    chooserOpen.current = true;
    setEditing({ issue: entry.issue, current: entry.status, choices, workflowVersion: projectWorkflow(data, entry.issue.projectId).version, opener });
  }

  function closeStatus() {
    if (!editing) return;
    const { issue, opener } = editing;
    closedStatusFocus.current = { issueId: issue.id, opener };
    chooserOpen.current = false;
    setEditing(null);
  }

  function openEditedIssue() {
    if (!editing) return;
    const opener = board.current?.querySelector<HTMLButtonElement>(`[data-issue-id="${CSS.escape(editing.issue.id)}"] [data-team-board-open-action]`);
    onOpenBoardIssue(editing.issue.id, { opener: opener ?? editing.opener, fallback: board.current });
  }

  function openCardIssue(id: string, opener: HTMLElement) {
    const fallback = board.current;
    if (!onOpenIssueForReview) { onOpenBoardIssue(id, { opener, fallback }); return; }
    const issueIds = visibleIssues.map(issue => issue.id);
    onOpenIssueForReview(id, { issueIds, opener, fallback });
  }

  function startDrag(event: DragEvent<HTMLElement>, entry: BoardEntry) {
    if (editing || bulk.active || !destinations(data, entry.issue).some(status => status.category !== entry.status.category)) {
      event.preventDefault();
      return;
    }
    const opener = event.currentTarget.querySelector<HTMLButtonElement>('[data-team-board-status-action]') ?? event.currentTarget;
    drag.current = { entry, opener };
    setDragging(true);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DRAG_TYPE, entry.issue.id);
  }

  function endDrag() {
    drag.current = null;
    setDragging(false);
    setDropTarget(null);
  }

  function canDrop(event: DragEvent<HTMLElement>, category: StatusCategory) {
    const source = drag.current;
    return source && !editing && !bulk.active && event.dataTransfer.types.includes(DRAG_TYPE) && source.entry.status.category !== category &&
      destinations(data, source.entry.issue, category).length > 0;
  }

  function drop(event: DragEvent<HTMLElement>, category: StatusCategory) {
    const source = drag.current;
    const valid = canDrop(event, category);
    endDrag();
    if (!valid || !source || event.dataTransfer.getData(DRAG_TYPE) !== source.entry.issue.id) return;
    event.preventDefault();
    openStatus(source.entry, source.opener, category);
  }

  async function copyLink() {
    const url = new URL(window.location.href);
    const [path, query = ''] = url.hash.split('?');
    const params = new URLSearchParams(query);
    params.delete('issue');
    params.delete('documentPreview');
    url.hash = `${path}${params.size ? `?${params}` : ''}`;
    setCopyFallback(null);
    try { await navigator.clipboard.writeText(url.href); notify('보드 링크를 복사했습니다.'); }
    catch { setCopyFallback({ filterKey, url: url.href }); }
  }

  return <div className="page min-w-0 max-w-full!">
    <header className="mb-4 flex flex-wrap items-center justify-between gap-6 max-[700px]:gap-3">
      <h1 id={heading} className="m-0 text-3xl font-bold tracking-[-1.2px] text-fg-primary max-[700px]:text-2xl">{HEADING}</h1>
      <div className="flex flex-wrap gap-1.5">
        <Toggle ref={bulkToggle} type="button" variant="outline" pressed={bulk.active}
          disabled={bulk.busy || Boolean(editing) || dragging} onClick={toggleBulkEdit}>
          <ListChecks aria-hidden="true" />보드 일괄 편집
        </Toggle>
        <Button type="button" variant="outline" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          aria-disabled={refreshPaused || requestMode !== null} aria-busy={requestMode === 'manual'} onClick={manualRefresh}>
          <RefreshCw className={requestMode === 'manual' ? 'animate-spin' : undefined} aria-hidden="true" />팀 보드 새로고침
        </Button>
        <Button type="button" variant="outline" disabled={bulk.locked || Boolean(editing) || dragging || issueOverlayOpen} onClick={onOpenGantt}>
          <SquareChartGantt aria-hidden="true" />현재 조건으로 간트 열기
        </Button>
        <Button type="button" variant="outline" onClick={() => void copyLink()}><Link2 aria-hidden="true" />보드 링크 복사</Button>
      </div>
    </header>
    <div className="grid grid-cols-[repeat(3,minmax(0,190px))_minmax(0,340px)] items-end gap-2.5 max-[760px]:grid-cols-2">
      <label className={filterLabel}>프로젝트
        <NativeSelect wrapperClassName="w-full" aria-label="프로젝트 필터" value={filters.projectId ?? ''} disabled={bulk.locked}
          onChange={event => onFiltersChange({ ...filters, projectId: event.currentTarget.value || undefined })}>
          <option value="">전체 프로젝트</option>
          {data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </NativeSelect>
      </label>
      <label className={filterLabel}>담당자
        <NativeSelect wrapperClassName="w-full" aria-label="담당자 필터" value={filters.memberId === null ? 'unassigned' : filters.memberId === undefined ? '' : `member:${filters.memberId}`} disabled={bulk.locked}
          onChange={event => {
            const value = event.currentTarget.value;
            onFiltersChange({ ...filters, memberId: value === 'unassigned' ? null : value ? value.slice('member:'.length) : undefined });
          }}>
          <option value="">전체 담당자</option>
          <option value="unassigned">미지정</option>
          {data.users.map(user => <option key={user.id} value={`member:${user.id}`}>{user.name}</option>)}
        </NativeSelect>
      </label>
      <label className={`${filterLabel} max-[560px]:col-span-full`}>GitLab 조건
        <NativeSelect wrapperClassName="w-full" aria-label="GitLab 조건" value={filters.gitlab ?? ''} disabled={bulk.locked}
          onChange={event => {
            const value = event.currentTarget.value;
            onFiltersChange({ ...filters, gitlab: isIssueViewGitlabFilter(value) ? value : undefined });
          }}>
          <option value="">GitLab 전체</option>
          {Object.entries(ISSUE_GITLAB_FILTER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </NativeSelect>
      </label>
      <label className={`${filterLabel} max-[560px]:col-span-full`}>업무 검색
        <span className="relative">
          <Search size={15} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" />
          <Input type="search" className="ps-8" value={filters.query ?? ''} maxLength={200} aria-label="보드 업무 검색" disabled={bulk.locked}
            onChange={event => onFiltersChange({ ...filters, query: event.currentTarget.value || undefined })} />
        </span>
      </label>
    </div>
    {shareUrl && <label className={`${filterLabel} mt-2.5 max-w-[540px]`}>보드 공유 링크
      <Input readOnly value={shareUrl} onFocus={event => event.currentTarget.select()} />
    </label>}
    {feedback && <p className={`my-2.5 text-sm ${feedback === 'failed' ? 'text-danger-fg' : 'text-fg-secondary'}`}
      role={feedback === 'failed' ? 'alert' : 'status'}>{refreshMessages[feedback]}</p>}
    <p className="my-2.5 text-sm text-fg-tertiary" role="status">표시된 업무 {visibleIssues.length.toLocaleString('ko-KR')}개</p>
    {bulk.active && <>
      <div className="flex min-h-[38px] w-fit items-center gap-1.5 text-base text-fg-primary" ref={bulkControls} tabIndex={-1}>
        <IssueBulkSelectVisible editor={bulk} label="표시된 업무 전체 선택" />
      </div>
      <IssueBulkEdit editor={bulk} statuses={[]} users={data.users} onClose={closeBulkEdit} />
    </>}
    <div ref={board} className="grid max-w-full min-w-0 grid-cols-[repeat(6,minmax(190px,1fr))] items-stretch gap-2.5 overflow-x-auto px-0.5 pt-0.5 pb-3 max-[560px]:grid-cols-1" role="region" aria-labelledby={heading} tabIndex={0}
      onFocusCapture={event => {
        const control = event.target;
        const issueId = control.closest<HTMLElement>('[data-issue-id]')?.dataset.issueId;
        focusedCard.current = issueId ? { control, issueId, selector: control.hasAttribute('data-team-board-status-action')
          ? '[data-team-board-status-action]' : '[data-team-board-open-action]' } : null;
      }} onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && (event.relatedTarget || event.target.isConnected)) focusedCard.current = null;
      }}>
      {CATEGORIES.map(category => {
        const entries = columns.get(category) ?? [];
        return <section key={category} aria-label={STATUS_CATEGORY_LABELS[category]}
          data-status-category={category} data-drop-target={dropTarget === category ? '' : undefined}
          onDragOver={event => { if (canDrop(event, category)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(category); } }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropTarget(value => value === category ? null : value); }}
          onDrop={event => drop(event, category)}
          className="min-h-[150px] min-w-0 rounded-lg border border-border-subtle bg-surface-2 p-2 data-[drop-target]:border-brand data-[drop-target]:bg-selected max-[560px]:min-h-[66px]">
          <header className="mx-px mb-2 flex min-h-6 items-center gap-1.5 text-fg-primary"><StatusDot color={STATUS[category].color} /><h2 className="m-0 flex-1 text-base">{STATUS_CATEGORY_LABELS[category]}</h2><span className="text-xs tabular-nums">{entries.length}</span></header>
          {entries.length ? <ul role="list" className="m-0 grid list-none gap-[7px] p-0">
            {entries.map(entry => {
              const { issue, status, projectKey, projectName } = entry;
              const owner = issue.assigneeId ? members.get(issue.assigneeId) : undefined;
              const choices = destinations(data, issue);
              const dateText = issue.dueDate ? `마감 ${dateLabel(issue.dueDate)}` : issue.endDate ? `종료 ${dateLabel(issue.endDate)}` : '';
              const selected = bulk.active && bulk.selectedIds.has(issue.id);
              return <li key={issue.id} className="team-board-card min-w-0 rounded-md border border-border-subtle bg-surface-1 px-[7px] py-[3px] data-[bulk-selected=true]:border-brand data-[bulk-selected=true]:bg-selected data-[bulk-selected=true]:ring-1 data-[bulk-selected=true]:ring-inset data-[bulk-selected=true]:ring-brand" data-issue-id={issue.id}
                data-bulk-selected={selected || undefined} draggable={!bulk.active && choices.some(choice => choice.category !== status.category)}
                onDragStart={event => startDrag(event, entry)} onDragEnd={endDrag}>
                <button type="button" className={`grid w-full min-w-0 cursor-pointer gap-1 border-0 bg-transparent px-[3px] py-[7px] text-start [overflow-wrap:anywhere] text-fg-primary [&:hover>strong]:underline ${focusRing}`} aria-label={`${issue.key} 업무 열기`} data-team-board-open-action=""
                  disabled={bulk.locked} onClick={event => openCardIssue(issue.id, event.currentTarget)}>
                  <span className={cardMeta}><IssueTypeIcon type={issue.type} data={data} projectId={issue.projectId} />{issue.key}</span>
                  <strong>{issue.title}</strong>
                  <span className="grid gap-[3px]">
                    <span className={cardMeta} data-board-project={issue.projectId}>{projectKey} · {projectName}</span>
                    <span className={cardMeta} data-board-status={status.id}><StatusDot color={status.color} />{status.label}</span>
                  </span>
                </button>
                <IssueGitlabSummary summary={links.get(issue.id)} />
                <div className={`team-board-card-footer ${cardMeta} flex-wrap justify-between py-[3px]`}>
                  <span className="[overflow-wrap:anywhere]">{owner?.name ?? '미지정'}{dateText && ` · ${dateText}`}</span>
                  {bulk.active ? <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 px-1 text-sm text-fg-primary max-[560px]:min-h-11">
                    <Checkbox aria-label={`${issue.key} 업무 선택`} checked={selected}
                      disabled={bulk.locked || (!selected && bulk.selectedCount >= ISSUE_BULK_EDIT_LIMIT)} onCheckedChange={() => bulk.toggle(issue)} />
                    선택
                  </label> : <Button type="button" variant="ghost" size="sm" className="px-1 max-[560px]:min-h-11" aria-label={`${issue.key} 상태 변경`} data-team-board-status-action=""
                    disabled={!choices.length} onClick={event => openStatus(entry, event.currentTarget)}><ArrowRightLeft aria-hidden="true" />상태 변경</Button>}
                </div>
              </li>;
            })}
          </ul> : <p className="my-1.5 p-2 text-center text-sm text-fg-tertiary">업무 없음</p>}
        </section>;
      })}
    </div>
    {editing && <IssueStatusDialog edit={editing} actorId={props.actorId} latest={data} refresh={refresh} notify={notify} onClose={closeStatus} onOpenDetails={openEditedIssue} />}
  </div>;
}
