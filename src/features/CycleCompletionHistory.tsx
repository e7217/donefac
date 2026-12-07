'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, FileText, History, Link2, RefreshCw, SquareChartGantt } from 'lucide-react';
import type { CycleCompletionRecord, CycleCompletionRecordsPage, FeatureProps, Issue, PlanningItem } from '../../shared/types';
import { isCalendarDate } from '../../shared/calendar';
import { cycleCompletionRecordHash } from '../../shared/cycle-completion-address';
import { api } from '../lib/api';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cn } from '@/src/lib/utils';

type RecordProps = Pick<FeatureProps, 'projectId' | 'actorId' | 'openIssue' | 'refresh'> & {
  onOpenCycleRetrospective: (id: string, recordId: string) => void;
  onOpenCarryoverSchedule: (id: string, recordId: string) => void;
  issues: FeatureProps['data']['issues'];
};
type HistoryProps = RecordProps & { cycle?: Pick<PlanningItem, 'id' | 'version'> };
type RequestResult<T> = { key: string; data: T } | { key: string; error: string };
type RecordedIssue = CycleCompletionRecord['issues'][number];
type Disposition = RecordedIssue['disposition'];
type RecordView = CycleCompletionRecord & { retrospectiveDocumentId?: string };

const RECORD_PAGE_SIZE = 12;
const ISSUE_PAGE_SIZE = 25;
const GROUP_NAMES: Record<Disposition, string> = { done: '완료 업무', cancelled: '취소 업무', carry: '이월 업무' };
const DISPOSITIONS = ['done', 'cancelled', 'carry'] as const satisfies readonly Disposition[];
const timestamp = (value: string) => new Date(value).toLocaleString('ko-KR');
const size = (value: number) => `${value.toLocaleString('ko-KR')}건`;

function useHistoryRequest<T>(path: string, key: string, actorId: string) {
  const [response, setResponse] = useState<RequestResult<T> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void api<T>(path, { signal: controller.signal, headers: { 'X-Actor-Id': actorId } }).then(data => {
      if (!controller.signal.aborted) setResponse({ key, data });
    }).catch(cause => {
      if (!controller.signal.aborted) setResponse({ key, error: errorMessage(cause) });
    });
    return () => controller.abort();
  }, [actorId, key, path]);
  return response?.key === key ? response : null;
}

export function CycleCompletionHistory(props: HistoryProps) {
  const headingId = useId();
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const close = () => setExpanded(false);
    window.addEventListener('donefac:workspace-imported', close);
    return () => window.removeEventListener('donefac:workspace-imported', close);
  }, []);

  return <section className={HISTORY} aria-labelledby={headingId}>
    <h3 id={headingId} className="m-0">
      <Button variant="ghost" className="group h-auto w-full justify-start px-3 py-2.5" type="button" aria-expanded={expanded} aria-controls={bodyId}
        onClick={() => setExpanded(open => !open)}>
        <History aria-hidden="true" />스프린트 완료 기록<ChevronDown className="ml-auto size-3.5 group-aria-expanded:rotate-180" aria-hidden="true" />
      </Button>
    </h3>
    <div id={bodyId} hidden={!expanded}>
      {expanded && <HistoryBody key={`${props.projectId}:${props.actorId}:${props.cycle?.id ?? ''}`} {...props} />}
    </div>
  </section>;
}

export function CycleCompletionRecordView({ id, onClose, ...props }: RecordProps & { id: string; onClose: () => void }) {
  const headingId = useId();
  return <section className="max-w-[900px]" aria-labelledby={headingId}>
    <div className="mb-[29px] flex flex-wrap items-center justify-between gap-2">
      <h1 id={headingId} className="my-[7px] text-3xl leading-[1.4] font-bold tracking-[-1.2px] text-fg-primary max-[800px]:text-2xl">스프린트 완료 기록</h1>
      <Button variant="outline" type="button" onClick={onClose}><ArrowLeft aria-hidden="true" />스프린트 계획으로</Button>
    </div>
    <div className={HISTORY}><div className={cn(BODY, 'border-t-0')}>
      <CompletionRecord {...props} id={id} direct />
    </div></div>
  </section>;
}

function HistoryBody({ cycle, ...props }: HistoryProps) {
  const { projectId, actorId } = props;
  const [scope, setScope] = useState<'cycle' | 'project'>(cycle ? 'cycle' : 'project');
  const [cursors, setCursors] = useState<string[]>([]);
  const [recordId, setRecordId] = useState<string | null>(null);
  const [listRetry, setListRetry] = useState(0);
  const path = `/projects/${encodeURIComponent(projectId)}/cycle-completion-records`;
  const query = new URLSearchParams({ limit: String(RECORD_PAGE_SIZE) });
  if (scope === 'cycle' && cycle) query.set('cycleId', cycle.id);
  const cursor = cursors.at(-1);
  if (cursor) query.set('cursor', cursor);
  const listPath = `${path}?${query}`;
  const listKey = JSON.stringify([listPath, cycle?.version, listRetry]);
  const list = useHistoryRequest<CycleCompletionRecordsPage>(listPath, listKey, actorId);
  const page = list && 'data' in list ? list.data : null;
  const selected = page?.items.find(item => item.id === recordId) ?? page?.items[0];

  function changePage(next: string[]) {
    setCursors(next);
    setRecordId(null);
  }

  return <div className={BODY} aria-busy={!list}>
    <div className="flex flex-wrap gap-2">
      {cycle && <label className={CONTROL}>완료 기록 범위
        <NativeSelect wrapperClassName="w-full" className="text-ellipsis" value={scope} onChange={event => {
          setScope(event.currentTarget.value === 'project' ? 'project' : 'cycle');
          changePage([]);
        }}>
          <option value="cycle">이 스프린트</option>
          <option value="project">프로젝트 전체</option>
        </NativeSelect>
      </label>}
      {page && selected && <label className={CONTROL}>완료 기록 선택
        <NativeSelect wrapperClassName="w-full" className="text-ellipsis" value={selected.id} onChange={event => setRecordId(event.currentTarget.value)}>
          {page.items.map(item => <option value={item.id} key={item.id}>{timestamp(item.completedAt)} · {item.cycle.name}</option>)}
        </NativeSelect>
      </label>}
    </div>
    {!list && <p role="status">완료 기록을 불러오는 중입니다.</p>}
    {list && 'error' in list && <HistoryError message={list.error} onRetry={() => setListRetry(attempt => attempt + 1)} />}
    {page && !selected && <p role="status">{scope === 'cycle' ? '이 스프린트에 저장된 완료 기록이 없습니다.' : '이 프로젝트에 저장된 완료 기록이 없습니다.'}</p>}
    {page && (cursors.length > 0 || page.nextCursor) && <div className={PAGINATION}>
      <Button variant="ghost" size="sm" type="button" disabled={!cursors.length} onClick={() => changePage(cursors.slice(0, -1))}>
        <ArrowLeft aria-hidden="true" />더 최근 기록
      </Button>
      <Button variant="ghost" size="sm" type="button" disabled={!page.nextCursor} onClick={() => {
        if (page.nextCursor) changePage([...cursors, page.nextCursor]);
      }}>
        더 이전 기록<ArrowRight aria-hidden="true" />
      </Button>
    </div>}
    {selected && <CompletionRecord {...props} id={selected.id} />}
  </div>;
}

function CompletionRecord({ id, direct = false, projectId, actorId, issues, openIssue, refresh, onOpenCycleRetrospective, onOpenCarryoverSchedule }:
  RecordProps & { id: string; direct?: boolean }) {
  const [retry, setRetry] = useState(0);
  const path = `/projects/${encodeURIComponent(projectId)}/cycle-completion-records/${encodeURIComponent(id)}`;
  const record = useHistoryRequest<RecordView>(path, JSON.stringify([path, actorId, retry]), actorId);
  const liveIssues = useMemo(() => new Map(issues.filter(issue => issue.projectId === projectId).map(issue => [issue.id, issue])), [issues, projectId]);
  if (!record) return <p role="status">당시 업무를 불러오는 중입니다.</p>;
  if ('error' in record) return <HistoryError message={record.error} onRetry={() => setRetry(attempt => attempt + 1)} />;
  return <RecordDetails key={`${projectId}:${actorId}:${id}`} record={record.data} actorId={actorId} liveIssues={liveIssues} openIssue={openIssue}
    refresh={refresh} openRetrospective={documentId => onOpenCycleRetrospective(documentId, id)}
    openCarryoverSchedule={issueId => onOpenCarryoverSchedule(issueId, id)} recordPath={path} direct={direct} />;
}

function HistoryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div>
    <p className={FORM_ERROR} role="alert">{message}</p>
    <Button variant="ghost" className="mt-1" type="button" onClick={onRetry}><RefreshCw aria-hidden="true" />기록 다시 읽기</Button>
  </div>;
}

function RecordDetails({ record, liveIssues, openIssue, openRetrospective, openCarryoverSchedule, refresh, actorId, recordPath, direct }:
  Pick<RecordProps, 'openIssue' | 'refresh' | 'actorId'> & { record: RecordView; liveIssues: ReadonlyMap<string, Issue>; recordPath: string;
    direct: boolean; openRetrospective: (id: string) => void; openCarryoverSchedule: (id: string) => void }) {
  const groups = useMemo(() => {
    const result: Record<Disposition, RecordedIssue[]> = { done: [], cancelled: [], carry: [] };
    for (const issue of record.issues) result[issue.disposition].push(issue);
    return result;
  }, [record.issues]);
  const { cycle, completedAt, actorName, destination, counts } = record;
  const Title = direct ? 'h2' : 'h4';
  return <article className={cn('grid min-w-0 gap-[7px] [&>p+p]:text-fg-tertiary', direct ? '' : 'border-t border-border-subtle pt-2.5')} aria-label="선택한 스프린트 완료 기록">
    <Title className="m-0 text-lg">{cycle.name}</Title>
    <div className="flex flex-wrap items-start gap-1.5">
      <RetrospectiveAction savedDocumentId={record.retrospectiveDocumentId} path={`${recordPath}/retrospective`}
        actorId={actorId} refresh={refresh} openDocument={openRetrospective} />
      {!direct && <Button asChild variant="outline" className="hover:no-underline"><a href={cycleCompletionRecordHash(record.projectId, record.id)}>
        <Link2 aria-hidden="true" />이 완료 기록 열기
      </a></Button>}
    </div>
    <p><time dateTime={completedAt}>{timestamp(completedAt)}</time> · {actorName}</p>
    {(cycle.startDate || cycle.endDate || cycle.targetDate) && <p className="flex flex-wrap gap-x-[9px] gap-y-0.5">
      {(cycle.startDate || cycle.endDate) && <span>당시 일정 {cycle.startDate ?? '미정'} ~ {cycle.endDate ?? '미정'}</span>}
      {cycle.targetDate && <span>목표일 {cycle.targetDate}</span>}
    </p>}
    <p>이월 대상 <strong>{destination?.name ?? '백로그 (스프린트 미지정)'}</strong></p>
    <ul className="m-0 flex list-none flex-wrap gap-x-1.5 gap-y-1 p-0" aria-label="당시 업무 집계">
      {DISPOSITIONS.map(disposition => <li key={disposition} data-disposition={disposition}
        className="rounded-sm border border-border-subtle bg-surface-1 px-[7px] py-[3px] data-[disposition=carry]:bg-warning-subtle data-[disposition=carry]:text-warning-fg data-[disposition=done]:bg-success-subtle">{GROUP_NAMES[disposition]} {size(counts[disposition])}</li>)}
    </ul>
    {DISPOSITIONS.map(disposition => groups[disposition].length > 0 && <RecordedIssueGroup key={disposition}
      name={GROUP_NAMES[disposition]} issues={groups[disposition]} liveIssues={liveIssues} openIssue={openIssue}
      openSchedule={disposition === 'carry' ? openCarryoverSchedule : undefined} />)}
    {!record.issues.length && <p>완료 당시 연결된 업무가 없었습니다.</p>}
  </article>;
}

function RetrospectiveAction({ savedDocumentId, path, actorId, refresh, openDocument }:
  Pick<RecordProps, 'actorId' | 'refresh'> & { savedDocumentId?: string; path: string; openDocument: (id: string) => void }) {
  const [createdId, setCreatedId] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const documentId = savedDocumentId ?? createdId;
  useEffect(() => () => request.current?.abort(), []);

  async function act() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      if (documentId) {
        await refresh();
        if (!controller.signal.aborted) openDocument(documentId);
      } else {
        const result = await api<{ id: string }>(path, { method: 'POST', body: '{}', signal: controller.signal,
          headers: { 'X-Actor-Id': actorId } });
        if (typeof result?.id !== 'string' || !result.id) throw new Error('회고 문서를 확인하지 못했습니다.');
        if (!controller.signal.aborted) setCreatedId(result.id);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  return <div>
    <Button variant="outline" type="button" disabled={busy} aria-busy={busy} onClick={() => void act()}>
      <FileText aria-hidden="true" />{documentId ? '회고 문서 열기' : '회고 문서 만들기'}
    </Button>
    {error && <p className={FORM_ERROR} role="alert">{error}</p>}
  </div>;
}

function RecordedIssueGroup({ name, issues, liveIssues, openIssue, openSchedule }: {
  name: string; issues: RecordedIssue[]; liveIssues: ReadonlyMap<string, Issue>; openIssue: RecordProps['openIssue']; openSchedule?: (id: string) => void;
}) {
  const heading = useId();
  const [page, setPage] = useState(0);
  const offset = page * ISSUE_PAGE_SIZE;
  return <section aria-labelledby={heading}>
    <h5 id={heading} className="mt-1.5 mb-1 text-sm">{name}</h5>
    <ul className="m-0 list-none p-0">
      {issues.slice(offset, offset + ISSUE_PAGE_SIZE).map(issue => {
        const current = liveIssues.get(issue.id);
        return <li key={issue.id} className="grid grid-cols-[minmax(0,1fr)_minmax(50px,auto)] items-start gap-x-[7px] gap-y-[3px] border-t border-border-subtle py-1.5">
          <div>
            {current ? <button className="group flex min-h-[26px] max-w-full flex-wrap items-baseline gap-x-[5px] gap-y-0.5 text-left text-fg-primary" type="button" aria-label={`${issue.key} ${issue.title}`} onClick={() => openIssue(issue.id)}>
              <span className="issue-key">{issue.key}</span><strong className="min-w-0 underline-offset-2 group-hover:underline group-focus-visible:underline">{issue.title}</strong>
            </button> : <p className="flex flex-wrap items-baseline gap-x-[5px] gap-y-0.5">
              <span className="issue-key">{issue.key}</span><strong>{issue.title}</strong><small className="text-fg-tertiary">현재 업무 없음</small>
            </p>}
            <small className="block text-fg-tertiary">당시 담당 {issue.assigneeName ?? '미지정'}</small>
          </div>
          <span className="max-w-[12ch] pt-[3px] text-right text-fg-tertiary">{issue.statusLabel}</span>
          {current && openSchedule && <CarryoverSchedule issue={current} openSchedule={openSchedule} />}
        </li>;
      })}
    </ul>
    {issues.length > ISSUE_PAGE_SIZE && <div className={PAGINATION}>
      <span aria-live="polite">{offset + 1}–{Math.min(offset + ISSUE_PAGE_SIZE, issues.length)} / {issues.length.toLocaleString('ko-KR')}</span>
      <Button variant="ghost" size="icon" type="button" aria-label={`${name} 이전 페이지`} disabled={page === 0} onClick={() => setPage(page - 1)}>
        <ArrowLeft aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="icon" type="button" aria-label={`${name} 다음 페이지`} disabled={offset + ISSUE_PAGE_SIZE >= issues.length} onClick={() => setPage(page + 1)}>
        <ArrowRight aria-hidden="true" />
      </Button>
    </div>}
  </section>;
}

function CarryoverSchedule({ issue, openSchedule }: { issue: Issue; openSchedule: (id: string) => void }) {
  const start = isCalendarDate(issue.startDate) ? issue.startDate : null;
  const end = isCalendarDate(issue.endDate) ? issue.endDate : null;
  const label = start && end ? '간트에서 일정 열기' : '간트에서 일정 입력';
  return <div className="col-span-full flex flex-wrap items-center justify-between gap-x-2.5 gap-y-0.5 text-fg-tertiary">
    <p>현재 일정 · 시작일 {start ?? '미정'} · 종료일 {end ?? '미정'}</p>
    <Button variant="ghost" size="sm" type="button" aria-label={`${issue.key} ${label}`} onClick={() => openSchedule(issue.id)}>
      <SquareChartGantt aria-hidden="true" />{label}
    </Button>
  </div>;
}

const HISTORY = 'mb-4 min-w-0 rounded-lg border border-border-subtle bg-surface-1 text-fg-primary';
const BODY = 'grid gap-2.5 border-t border-border-subtle p-3 text-sm leading-normal [overflow-wrap:anywhere] [&_p]:m-0';
const CONTROL = 'flex min-w-0 flex-[1_1_170px] flex-col gap-[3px] font-semibold';
const PAGINATION = 'flex flex-wrap items-center gap-x-1.5 gap-y-1';
const FORM_ERROR = 'rounded-md border border-danger-border bg-danger-subtle px-[13px] py-[11px] text-sm leading-[1.65] text-danger-fg';
