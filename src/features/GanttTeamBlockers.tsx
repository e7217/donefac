'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type PointerEventHandler } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, Link2, Plus, RefreshCw, X } from 'lucide-react';
import type { ScheduleDependencyEndpoint } from '../../shared/schedule-dependencies';
import type { FeatureProps, Issue, IssueRelation, TeamScheduleBlocker, WorkspaceSnapshot } from '../../shared/types';
import { isTerminalStatus } from '../../shared/workflow-helpers';
import { issueSearchAliasLabel, searchIssueCandidates } from '../../shared/workspace-search';
import { ApiError, api } from '../lib/api';
import type { TeamFollowUpChoice } from './GanttTeamFollowUpChooser';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';

const blockerActions = 'flex flex-wrap items-center gap-1.5';
const blockerStatus = 'mt-2 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]';

const ROWS_PER_PAGE = 8;
const ISSUE_MATCH_LIMIT = 40;

type ChartPair = { sourceId: string; targetId: string; opener: HTMLButtonElement };

type Props = Pick<FeatureProps, 'data' | 'openIssue' | 'refresh' | 'notify'> & {
  id: string;
  visibleIssueIds: ReadonlySet<string>;
  selectedIssueIds: readonly string[];
  busy: boolean;
  onClose: () => void;
  onDraftChange: (dirty: boolean, pending: boolean) => void;
  onLocateIssueDate: (id: string, endpoint: ScheduleDependencyEndpoint) => boolean;
  onReviewSchedule: (relation: TeamScheduleBlocker, source: Issue, target: Issue, opener: HTMLButtonElement) => void;
  onReviewTogether: (source: Issue, choices: readonly TeamFollowUpChoice[], opener: HTMLButtonElement) => void;
  createdBlockedIssue: Pick<Issue, 'id' | 'key'> | null;
  onCreateBlockedIssue: (source: Issue, opener: HTMLButtonElement) => void;
  onPointerDown: PointerEventHandler<HTMLButtonElement>;
  chartPair?: ChartPair;
  onChartPairSettled?: () => void;
  hasDateDraft: (issue: Issue) => boolean;
  onReviewDates: (source: Issue, target: Issue, opener: HTMLButtonElement) => void;
};

interface Draft {
  sourceId: string;
  targetId: string;
  sourceQuery: string;
  targetQuery: string;
  initialTargetId: string;
  chartPair?: ChartPair;
}

export function GanttTeamBlockers({
  id, data, visibleIssueIds, selectedIssueIds, busy, openIssue, refresh, notify,
  onClose, onDraftChange, onLocateIssueDate, onReviewSchedule, onReviewTogether, createdBlockedIssue, onCreateBlockedIssue, onPointerDown,
  chartPair, onChartPairSettled, hasDateDraft, onReviewDates,
}: Props) {
  const heading = useId();
  const formHeading = useId();
  const [relations, setRelations] = useState<TeamScheduleBlocker[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(0);
  const [revealedBlockedIssueId, setRevealedBlockedIssueId] = useState<string>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openedChartPair, setOpenedChartPair] = useState<ChartPair>();
  if (chartPair && chartPair !== openedChartPair) {
    setOpenedChartPair(chartPair);
    setSaveError('');
    setDraft({ chartPair, sourceId: chartPair.sourceId, targetId: chartPair.targetId, initialTargetId: chartPair.targetId, sourceQuery: '', targetQuery: '' });
  }
  const getRequest = useRef<AbortController | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const refreshRequest = useRef<AbortController | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formTitle = useRef<HTMLHeadingElement>(null);
  const sourceSearch = useRef<HTMLInputElement>(null);
  const restoreFormFocus = useRef<{ opener?: HTMLButtonElement } | null>(null);
  const { issues, projects, workflows, issueSchemas } = data;

  const projectNames = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects]);
  const activeIssues = useMemo(() => issues.filter(issue => projectNames.has(issue.projectId) &&
    !isTerminalStatus({ workflows, issueSchemas }, issue.projectId, issue.status)), [issues, projectNames, workflows, issueSchemas]);
  const activeById = useMemo(() => new Map(activeIssues.map(issue => [issue.id, issue])), [activeIssues]);
  const activeRows = useMemo(() => relations.flatMap(relation => {
    const source = activeById.get(relation.sourceIssueId);
    const target = activeById.get(relation.targetIssueId);
    return source && target && source.projectId !== target.projectId ? [{ relation, source, target }] : [];
  }), [relations, activeById]);
  const reviewChoices = useMemo(() => {
    const bySource = new Map<string, TeamFollowUpChoice[]>();
    for (const { source, relation, target } of activeRows) {
      const choices = bySource.get(source.id);
      if (choices) choices.push({ relation, target });
      else bySource.set(source.id, [{ relation, target }]);
    }
    for (const choices of bySource.values()) choices.sort((a, b) => a.target.key.localeCompare(b.target.key, 'ko', { numeric: true }));
    return bySource;
  }, [activeRows]);
  const rows = useMemo(() => activeRows.filter(({ source, target }) => visibleIssueIds.has(source.id) || visibleIssueIds.has(target.id))
    .sort((a, b) => (a.target.startDate ?? a.target.endDate ?? '9999-12-31').localeCompare(b.target.startDate ?? b.target.endDate ?? '9999-12-31') ||
    a.target.key.localeCompare(b.target.key, 'ko', { numeric: true }) || a.source.key.localeCompare(b.source.key, 'ko', { numeric: true }) ||
    a.relation.id.localeCompare(b.relation.id)), [activeRows, visibleIssueIds]);
  const lastPage = Math.max(0, Math.ceil(rows.length / ROWS_PER_PAGE) - 1);
  const createdIndex = createdBlockedIssue ? rows.findIndex(({ target }) => target.id === createdBlockedIssue.id) : -1;
  if (createdBlockedIssue && createdIndex >= 0 && createdBlockedIssue.id !== revealedBlockedIssueId) {
    setRevealedBlockedIssueId(createdBlockedIssue.id);
    setPage(Math.floor(createdIndex / ROWS_PER_PAGE));
  }
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * ROWS_PER_PAGE;
  const pageRows = rows.slice(offset, offset + ROWS_PER_PAGE);

  const source = draft && activeById.get(draft.sourceId);
  const target = draft && activeById.get(draft.targetId);
  const selectedSource = selectedIssueIds.length === 1 && visibleIssueIds.has(selectedIssueIds[0])
    ? activeById.get(selectedIssueIds[0]) : undefined;
  const dirty = Boolean(draft && (draft.sourceId !== (draft.chartPair?.sourceId ?? '') || draft.targetId !== draft.initialTargetId ||
    draft.sourceQuery.trim() || draft.targetQuery.trim()));
  const duplicate = Boolean(source && target && relations.some(relation => relation.origin !== 'jira' &&
    relation.sourceIssueId === source.id && relation.targetIssueId === target.id));
  const invalidPair = Boolean(source && target && source.projectId === target.projectId);
  const unavailable = Boolean(draft && ((draft.sourceId && !source) || (draft.targetId && !target)));
  const disabled = busy || saving;
  const draftOpen = draft !== null;
  const reviewedChartPair = draft?.chartPair;
  const duplicateForDates = source && target && relations.some(relation => relation.sourceIssueId === source.id && relation.targetIssueId === target.id);
  const datesToReview = source && target && (hasDateDraft(source) || hasDateDraft(target));

  const load = useCallback(async () => {
    getRequest.current?.abort();
    const request = new AbortController();
    getRequest.current = request;
    setLoading(true);
    try {
      const updated = await api<TeamScheduleBlocker[]>('/schedule/team-blockers', { signal: request.signal });
      if (!request.signal.aborted) {
        setRelations(updated);
        setLoadError('');
        return updated;
      }
    } catch (cause) {
      if (!request.signal.aborted) setLoadError(errorMessage(cause));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const reload = () => { if (!saveRequest.current && !refreshRequest.current) void load(); };
    const timer = setTimeout(reload, 0);
    window.addEventListener('donefac:trash-changed', reload);
    window.addEventListener('donefac:workspace-imported', reload);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('donefac:trash-changed', reload);
      window.removeEventListener('donefac:workspace-imported', reload);
    };
  }, [issues, load]);

  useEffect(() => () => {
    getRequest.current?.abort();
    saveRequest.current?.abort();
    refreshRequest.current?.abort();
  }, []);

  useLayoutEffect(() => {
    onDraftChange(dirty, saving);
    return () => onDraftChange(false, false);
  }, [dirty, saving, onDraftChange]);

  useLayoutEffect(() => {
    if (!draftOpen) return;
    if (reviewedChartPair) {
      formTitle.current?.focus({ preventScroll: true });
      formTitle.current?.scrollIntoView({ block: 'nearest' });
    } else {
      sourceSearch.current?.focus();
    }
  }, [draftOpen, reviewedChartPair]);

  useLayoutEffect(() => {
    if (draftOpen || disabled || !restoreFormFocus.current) return;
    const { opener } = restoreFormFocus.current;
    restoreFormFocus.current = null;
    const target = opener?.isConnected && !opener.disabled ? opener : addButton.current;
    target?.focus({ preventScroll: !opener });
  }, [draftOpen, disabled]);

  function startDraft() {
    const selected = selectedIssueIds.length === 1 ? selectedIssueIds[0] : '';
    const initialTargetId = visibleIssueIds.has(selected) && activeById.has(selected) ? selected : '';
    setSaveError('');
    setDraft({ sourceId: '', targetId: initialTargetId, sourceQuery: '', targetQuery: '', initialTargetId });
  }

  function changeDraft(values: Partial<Draft>) {
    setDraft(previous => previous && { ...previous, ...values });
    setSaveError('');
  }

  function cancelDraft() {
    if (dirty && !window.confirm('입력한 차단 관계를 취소하시겠습니까?')) return;
    restoreFormFocus.current = { opener: reviewedChartPair?.opener };
    setDraft(null);
    setSaveError('');
    if (reviewedChartPair) onChartPairSettled?.();
  }

  async function refreshList() {
    if (refreshRequest.current || saveRequest.current) return;
    const request = new AbortController();
    refreshRequest.current = request;
    setRefreshing(true);
    try {
      await refresh();
    } catch (cause) {
      if (!request.signal.aborted) notify(`업무 목록을 새로고침하지 못했습니다. ${errorMessage(cause)}`, 'error');
    } finally {
      if (!request.signal.aborted) {
        await load();
        if (!request.signal.aborted) setRefreshing(false);
      }
      refreshRequest.current = null;
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!source || !target || invalidPair || duplicate || disabled || loading || refreshing || saveRequest.current) return;
    const request = new AbortController();
    saveRequest.current = request;
    getRequest.current?.abort();
    onDraftChange(dirty, true);
    setSaving(true);
    setSaveError('');
    try {
      let relation: TeamScheduleBlocker | undefined;
      try {
        const { id, sourceIssueId, targetIssueId, version } = await api<IssueRelation>('/schedule/team-blockers', {
          method: 'POST', signal: request.signal,
          body: JSON.stringify({ sourceIssueId: source.id, targetIssueId: target.id,
            expectedSourceVersion: source.version, expectedTargetVersion: target.version }),
        });
        relation = { id, sourceIssueId, targetIssueId, version };
      } catch (cause) {
        if (request.signal.aborted) return;
        const current = await load();
        if (request.signal.aborted) return;
        relation = current?.find(row => row.origin !== 'jira' && row.sourceIssueId === source.id && row.targetIssueId === target.id);
        if (!relation) {
          if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
            await refresh().catch(() => {});
          }
          if (!request.signal.aborted) setSaveError(errorMessage(cause));
          return;
        }
      }
      if (request.signal.aborted) return;
      const saved = relation;
      setRelations(previous => [...previous.filter(row => row.id !== saved.id &&
        !(row.origin === 'jira' && row.sourceIssueId === saved.sourceIssueId && row.targetIssueId === saved.targetIssueId)), saved]);
      setPage(0);
      restoreFormFocus.current = { opener: reviewedChartPair?.opener };
      setDraft(null);
      const outsideView = !visibleIssueIds.has(source.id) && !visibleIssueIds.has(target.id);
      notify(`${source.key} → ${target.key} 차단 관계를 저장했습니다.${outsideView ? ' 두 업무가 모두 현재 보기 범위 밖에 있습니다.' : ''}`);
      try {
        await refresh();
      } catch (cause) {
        if (!request.signal.aborted) notify(`업무 목록을 새로고침하지 못했습니다. ${errorMessage(cause)}`, 'error');
      }
      if (!request.signal.aborted) {
        await load();
        if (!request.signal.aborted && reviewedChartPair) onChartPairSettled?.();
      }
    } finally {
      if (!request.signal.aborted) {
        saveRequest.current = null;
        setSaving(false);
      }
    }
  }

  return <Card id={id} role="region" className="gantt-team-blockers my-4 block p-3.5" aria-labelledby={heading}>
    <header className="flex flex-wrap items-center justify-between gap-1.5">
      <h2 id={heading} className="m-0 flex items-center gap-1.5 text-lg"><Link2 size={17} aria-hidden="true" />프로젝트 간 차단</h2>
      <div className={blockerActions}>
        <Button ref={addButton} type="button" variant="ghost" aria-expanded={draftOpen}
          aria-controls={draftOpen ? `${formHeading}-form` : undefined} disabled={disabled || draftOpen} onClick={startDraft}>
          <Plus size={15} aria-hidden="true" />차단 관계 추가
        </Button>
        {!draftOpen && <Button type="button" variant="ghost" aria-haspopup="dialog" disabled={disabled || !selectedSource}
          aria-describedby={selectedSource ? undefined : `${heading}-create-hint`}
          data-gantt-focus-control="" onPointerDown={onPointerDown}
          onClick={event => { if (selectedSource) onCreateBlockedIssue(selectedSource, event.currentTarget); }}>
          <Plus size={15} aria-hidden="true" />새 차단 대상 업무
        </Button>}
        <Button type="button" variant="ghost" size="icon" aria-label="차단 관계 새로고침"
          disabled={disabled || refreshing} onClick={() => void refreshList()}>
          <RefreshCw size={16} aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon" aria-label="프로젝트 간 차단 닫기" onClick={onClose} disabled={saving}>
          <X size={17} aria-hidden="true" />
        </Button>
      </div>
    </header>
    {!draftOpen && !selectedSource && <p id={`${heading}-create-hint`} className={blockerStatus}>
      새 업무에 연결할 원인 업무를 간트에서 하나 선택하세요.
    </p>}
    {draft && <form id={`${formHeading}-form`} className="mt-2.5 min-w-0 rounded-md border border-border-subtle bg-layer-1 p-2.5 [&_p]:mt-2 [&_p]:mb-0 [&_p]:text-sm [&_p]:text-fg-secondary [&_p]:[overflow-wrap:anywhere] [&_p[role=alert]]:text-danger-fg" aria-labelledby={formHeading} onSubmit={event => void save(event)}>
      <h3 id={formHeading} ref={formTitle} tabIndex={reviewedChartPair ? -1 : undefined} className="mt-0 mb-2 text-base">프로젝트 간 차단 관계 추가</h3>
      <fieldset className="m-0 grid min-w-0 grid-cols-2 gap-2.5 border-0 p-0 max-[550px]:grid-cols-1" disabled={disabled}>
        <IssuePicker label="차단하는 업무" searchLabel="원인 업무 검색" searchRef={sourceSearch}
          selectedId={draft.sourceId} query={draft.sourceQuery} excludedProjectId={target?.projectId}
          issues={activeIssues} issueAliases={data.issueAliases} projectNames={projectNames} onSelect={sourceId => changeDraft({ sourceId })}
          onQuery={sourceQuery => changeDraft({ sourceQuery })} />
        <IssuePicker label="차단되는 업무" searchLabel="차단 대상 업무 검색"
          selectedId={draft.targetId} query={draft.targetQuery} excludedProjectId={source?.projectId}
          issues={activeIssues} issueAliases={data.issueAliases} projectNames={projectNames} onSelect={targetId => changeDraft({ targetId })}
          onQuery={targetQuery => changeDraft({ targetQuery })} />
      </fieldset>
      {reviewedChartPair && <p>
        {source && target && <><strong>{source.key} → {target.key}</strong> · </>}
        일정 검토는 완료 후 시작(FS) · 0근무일을 기준으로 합니다.
      </p>}
      {invalidPair && <p role="status">서로 다른 프로젝트의 업무를 선택해 주세요.</p>}
      {unavailable && <p role="status">현재 진행 가능한 업무를 선택해 주세요.</p>}
      {duplicate && <p role="status">이미 같은 방향의 차단 관계가 있습니다.</p>}
      {saveError && <p role="alert">{saveError}</p>}
      <div className={`${blockerActions} mt-2.5`}>
        {source && target && !invalidPair &&
          <Button type="button" variant={datesToReview ? 'default' : 'outline'} aria-haspopup="dialog"
            disabled={disabled || loading || refreshing || Boolean(duplicateForDates)}
            onClick={event => onReviewDates(source, target, event.currentTarget)}>날짜와 차단 관계 검토</Button>}
        <Button type="submit" variant={datesToReview ? 'outline' : 'default'} disabled={disabled || loading || refreshing || !source || !target || invalidPair || duplicate}>
          {saving ? '차단 관계 저장 중' : '차단 관계 저장'}
        </Button>
        {source && target && !invalidPair && <Button type="button" variant="outline" disabled={disabled || refreshing}
          onClick={() => changeDraft({ sourceId: target.id, targetId: source.id, sourceQuery: '', targetQuery: '' })}>
          차단 방향 바꾸기
        </Button>}
        {source && <Button type="button" variant="outline" aria-haspopup="dialog" disabled={disabled || refreshing}
          data-gantt-focus-control="" onPointerDown={onPointerDown}
          onClick={event => onCreateBlockedIssue(source, event.currentTarget)}>
          <Plus size={15} aria-hidden="true" />새 차단 대상 업무
        </Button>}
        <Button type="button" variant="ghost" onClick={cancelDraft} disabled={disabled}>차단 관계 입력 취소</Button>
      </div>
    </form>}
    {(loading || refreshing) && <p className={blockerStatus} role="status">차단 관계를 불러오는 중입니다.</p>}
    {loadError && <p className={`${blockerStatus} text-danger-fg`} role="alert">차단 관계를 불러오지 못했습니다. {loadError}</p>}
    {createdBlockedIssue && createdIndex < 0 && !loading && !refreshing && <div className={`${blockerActions} ${blockerStatus}`}>
      <span>새 업무가 현재 차단 목록에 표시되지 않습니다.</span>
      <Button type="button" variant="ghost" disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown}
        onClick={() => openIssue(createdBlockedIssue.id)}>{createdBlockedIssue.key} 업무 열기</Button>
    </div>}
    {rows.length > 0 ? <>
      <ul className="mt-2.5 mb-0 grid list-none gap-1.5 p-0" role="list" aria-label="프로젝트 간 차단 관계 목록">
        {pageRows.map(({ relation, source, target }, index) => {
          const choices = reviewChoices.get(source.id);
          const showTogether = choices && choices.length > 1 && pageRows.findIndex(row => row.source.id === source.id) === index;
          return <li key={relation.id} data-team-blocker-id={relation.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-md border border-border-subtle p-2.5 max-[550px]:grid-cols-1">
            <BlockerEndpoint issue={source} project={projectNames.get(source.projectId)} label="차단하는 업무"
              disabled={disabled} openIssue={openIssue} onLocateIssueDate={onLocateIssueDate} onPointerDown={onPointerDown} />
            <ArrowRight className="text-fg-secondary max-[550px]:rotate-90" size={16} aria-hidden="true" />
            <BlockerEndpoint issue={target} project={projectNames.get(target.projectId)} label="차단되는 업무"
              disabled={disabled} openIssue={openIssue} onLocateIssueDate={onLocateIssueDate} onPointerDown={onPointerDown} />
            <div className={`${blockerActions} col-span-full justify-self-start`}>
              <Button type="button" variant="outline" aria-haspopup="dialog"
                aria-label={`${source.key} → ${target.key} 프로젝트 간 일정 검토`} disabled={disabled || refreshing}
                aria-describedby={relation.origin === 'jira' ? `${heading}-${relation.id}-origin` : undefined}
                data-gantt-focus-control="" onPointerDown={onPointerDown}
                onClick={event => onReviewSchedule(relation, source, target, event.currentTarget)}>
                <CalendarDays size={15} aria-hidden="true" />프로젝트 간 일정 검토
              </Button>
              {showTogether && <Button type="button" variant="outline" aria-haspopup="dialog"
                aria-label={`${source.key} 후행 일정 함께 검토`} disabled={disabled || refreshing}
                data-gantt-focus-control="" data-team-follow-up-source={source.id} onPointerDown={onPointerDown}
                onClick={event => onReviewTogether(source, choices, event.currentTarget)}>후행 일정 함께 검토</Button>}
              {relation.origin === 'jira' && <small id={`${heading}-${relation.id}-origin`} className="text-xs text-fg-secondary [overflow-wrap:anywhere]">Jira 이관 관계</small>}
            </div>
          </li>;
        })}
      </ul>
      {lastPage > 0 && <nav className={`${blockerActions} mt-1.5 justify-end text-sm`} aria-label="차단 관계 페이지">
        <span aria-live="polite">{offset + 1}–{Math.min(offset + ROWS_PER_PAGE, rows.length)} / {rows.length}</span>
        <Button type="button" variant="ghost" size="icon" aria-label="차단 관계 이전 페이지" disabled={currentPage === 0}
          onClick={() => setPage(currentPage - 1)}><ArrowLeft size={16} aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon" aria-label="차단 관계 다음 페이지" disabled={currentPage === lastPage}
          onClick={() => setPage(currentPage + 1)}><ArrowRight size={16} aria-hidden="true" /></Button>
      </nav>}
    </> : !loading && !refreshing && !loadError && <p className={blockerStatus} role="status">현재 보기에 활성 차단 관계가 없습니다.</p>}
  </Card>;
}

function IssuePicker({ label, searchLabel, searchRef, selectedId, query, excludedProjectId, issues, issueAliases, projectNames, onSelect, onQuery }: {
  label: string;
  searchLabel: string;
  searchRef?: React.Ref<HTMLInputElement>;
  selectedId: string;
  query: string;
  excludedProjectId?: string;
  issues: readonly Issue[];
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  projectNames: ReadonlyMap<string, string>;
  onSelect: (value: string) => void;
  onQuery: (value: string) => void;
}) {
  const selected = issues.find(issue => issue.id === selectedId);
  const matches = searchIssueCandidates({ issueAliases },
    issues.filter(issue => issue.id === selectedId || issue.projectId !== excludedProjectId), query,
    issue => `${issue.key} ${issue.title} ${projectNames.get(issue.projectId) ?? ''}`);
  const available = matches.filter(({ issue }) => issue.id !== selectedId);
  const selectedMatch = selected && (matches.find(({ issue }) => issue.id === selectedId) ?? { issue: selected, matchedAliases: [] });
  const shown = selectedMatch ? [selectedMatch, ...available.slice(0, ISSUE_MATCH_LIMIT - 1)] : available.slice(0, ISSUE_MATCH_LIMIT);
  return <div className="grid min-w-0 content-start gap-1.5">
    <label className="grid min-w-0 gap-1 text-sm">{searchLabel}<Input ref={searchRef} type="search" value={query} onChange={event => onQuery(event.target.value)} /></label>
    <label className="grid min-w-0 gap-1 text-sm">{label}<NativeSelect wrapperClassName="w-full" value={selectedId} onChange={event => onSelect(event.target.value)} required>
      <NativeSelectOption value="">업무 선택</NativeSelectOption>
      {selectedId && !selected && <NativeSelectOption value={selectedId} disabled>현재 선택할 수 없는 업무</NativeSelectOption>}
      {shown.map(({ issue, matchedAliases }) => <NativeSelectOption key={issue.id} value={issue.id}>
        {issue.key} · {issue.title} · {projectNames.get(issue.projectId)}
        {matchedAliases.length > 0 && ` · ${matchedAliases.map(issueSearchAliasLabel).join(' · ')}`}
      </NativeSelectOption>)}
    </NativeSelect></label>
    {available.length > ISSUE_MATCH_LIMIT - Number(Boolean(selected)) && <small className="text-xs text-fg-secondary [overflow-wrap:anywhere]">업무 키, 이전 키, 제목 또는 프로젝트 이름으로 검색하세요.</small>}
  </div>;
}

function BlockerEndpoint({ issue, project, label, disabled, openIssue, onLocateIssueDate, onPointerDown }: {
  issue: Issue;
  project: string | undefined;
  label: string;
  disabled: boolean;
} & Pick<Props, 'openIssue' | 'onLocateIssueDate' | 'onPointerDown'>) {
  const endpoint = issue.startDate && !issue.endDate ? 'endDate' : 'startDate';
  return <div className="min-w-0">
    <small className="text-xs text-fg-secondary [overflow-wrap:anywhere]">{label} · {project}</small>
    <div className="flex flex-nowrap items-center gap-1.5">
      <Button type="button" variant="ghost" className="block min-w-0 truncate px-1.5 text-left" aria-label={`${issue.key} 업무 열기`}
        title={issue.title} disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown}
        onClick={() => openIssue(issue.id)}><strong>{issue.key}</strong> {issue.title}</Button>
      <Button type="button" variant="ghost" size="icon" aria-label={`${issue.key} 간트 날짜로 이동`} disabled={disabled}
        data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={() => onLocateIssueDate(issue.id, endpoint)}>
        <CalendarDays size={15} aria-hidden="true" />
      </Button>
    </div>
  </div>;
}
