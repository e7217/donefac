'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BarChart3, CalendarDays, FileText, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import type {
  DeliveryBlockerDraftScope,
  FeatureProps,
  ProjectReport,
  ReportDay,
  ReportIssueMetric,
  ReportQuery,
  ReportSnapshot,
  ReportSnapshotSummary,
  StatusCategory,
} from '../../shared/types';
import { projectIssueTypes } from '../../shared/issue-schema';
import { isCalendarDate } from '../../shared/calendar';
import { api } from '../lib/api';
import { DEFAULT_DECISION_FOLLOW_UP_SCOPE, type DecisionFollowUpScope } from '../lib/decision-follow-up-route';
import type { FieldBreakdownScope } from '../lib/field-breakdown-route';
import { afterAcceptedNavigation, isReportPreservedByNavigation } from '../lib/navigation';
import { WorklogReport } from './WorklogReport';
import { FieldBreakdownReport } from './FieldBreakdownReport';
import { DeliveryBlockersReport } from './DeliveryBlockersReport';
import { DecisionFollowUpsReport } from './DecisionFollowUpsReport';
import { reportDuration, StatusDurationReport } from './ReportStatusDuration';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/src/components/ui/tabs';
import { cn } from '@/src/lib/utils';
import { REPORT_CARD, REPORT_ERROR, REPORT_H2, REPORT_ISSUE_LINK, REPORT_MISSING_ISSUE, REPORT_NO_ROWS, REPORT_PAGE, REPORT_PAGINATION,
  REPORT_ROW, REPORT_STATUS, REPORT_SWATCH, REPORT_TABLE, REPORT_TD, REPORT_TH } from './report-styles';
import './reports.css';

type Props = FeatureProps & {
  snapshotId?: string | null;
  initialBlockerScope?: DeliveryBlockerDraftScope | null;
  onChangeBlockerScope: (scope: DeliveryBlockerDraftScope | null) => boolean;
  onOpenReleasePlan: (id: string) => boolean;
  onOpenReleaseGantt: (id: string) => boolean;
  onOpenIssueSchedule: (id: string) => boolean;
  decisionFollowUpScope: DecisionFollowUpScope | null;
  onChangeDecisionFollowUpScope: (scope: DecisionFollowUpScope | null) => boolean;
  fieldBreakdownScope: FieldBreakdownScope | null;
  onChangeFieldBreakdownScope: (scope: FieldBreakdownScope | null) => boolean;
  onPublishFieldBreakdownScope: (scope: FieldBreakdownScope) => boolean;
  onOpenSavedIssueView?: (id: string) => void;
  issueOverlayOpen: boolean;
};
const CATEGORIES: StatusCategory[] = ['backlog', 'todo', 'in_progress', 'review', 'done', 'cancelled'];
const META: Record<StatusCategory, { label: string; color: string }> = {
  backlog: { label: '백로그', color: 'color-mix(in srgb, var(--chart-7) 80%, var(--bg-surface-1))' },
  todo: { label: '할 일', color: 'var(--chart-7)' },
  in_progress: { label: '진행', color: 'var(--chart-2)' },
  review: { label: '검토', color: 'var(--chart-3)' },
  done: { label: '완료', color: 'var(--chart-1)' },
  cancelled: { label: '취소', color: 'color-mix(in srgb, var(--chart-7) 45%, var(--bg-surface-1))' },
};
const COVERAGE = { complete: '관측', partial: '일부 관측', unobserved: '미관측' };
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '보고서를 불러오지 못했습니다.';
function localDay(now: Date) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function defaultQuery(projectId: string): ReportQuery {
  const today = new Date(),
    monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  return {
    projectId,
    startDate: localDay(monday),
    endDate: localDay(today),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    issueType: null,
    assigneeId: null,
  };
}
const defaultTitle = (query: ReportQuery) => `주간 공유 · ${query.startDate}–${query.endDate}`;
const sameQuery = (a: ReportQuery, b: ReportQuery) => JSON.stringify(a) === JSON.stringify(b);
function queryError(query: ReportQuery): string {
  if (!isCalendarDate(query.startDate) || !isCalendarDate(query.endDate))
    return '올바른 시작일과 종료일을 입력하세요.';
  const count =
    (Date.parse(`${query.endDate}T00:00:00Z`) - Date.parse(`${query.startDate}T00:00:00Z`)) /
      86_400_000 +
    1;
  if (count < 1 || count > 92) return '기간은 시작일을 포함해 1~92일로 지정하세요.';
  try {
    new Intl.DateTimeFormat('ko-KR', { timeZone: query.timeZone }).format();
  } catch {
    return '올바른 IANA 시간대를 입력하세요. 예: Asia/Seoul';
  }
  return '';
}
function time(value: string | null, zone?: string) {
  if (!value) return '관측 없음';
  try {
    return new Date(value).toLocaleString('ko-KR', zone ? { timeZone: zone } : undefined);
  } catch {
    return value;
  }
}
function summary(snapshot: ReportSnapshot): ReportSnapshotSummary {
  const { report, ...rest } = snapshot;
  return { ...rest, query: report.query };
}
function remember(cache: Map<string, ReportSnapshot>, value: ReportSnapshot) {
  cache.delete(value.id);
  cache.set(value.id, value);
  while (cache.size > 6) cache.delete(cache.keys().next().value!);
}

export function Reports(props: Props) {
  return <ProjectReports key={JSON.stringify([props.projectId, props.actorId])} {...props} />;
}
function ProjectReports(props: Props) {
  const { data, projectId, actorId, notify } = props;
  const [initial] = useState(() => defaultQuery(projectId)),
    [query, setQuery] = useState<ReportQuery>(initial),
    [baselineQuery, setBaselineQuery] = useState<ReportQuery>(initial);
  const [title, setTitle] = useState<string | null>(null),
    [baselineTitle, setBaselineTitle] = useState<string | null>(null);
  const [report, setReport] = useState<ProjectReport | null>(null),
    [reportLoading, setReportLoading] = useState(false),
    [reportError, setReportError] = useState('');
  const [snapshots, setSnapshots] = useState<ReportSnapshotSummary[]>([]),
    [listLoading, setListLoading] = useState(true),
    [listError, setListError] = useState('');
  const [selected, setSelected] = useState<ReportSnapshot | null>(null),
    [detailLoading, setDetailLoading] = useState(false),
    [detailError, setDetailError] = useState('');
  const [standardView, setView] = useState<'live' | 'saved' | 'worklogs'>(props.snapshotId ? 'saved' : 'live'),
    [snapshotSearch, setSnapshotSearch] = useState(''),
    [snapshotOffset, setSnapshotOffset] = useState(0);
  const view = props.decisionFollowUpScope ? 'decisions' : props.fieldBreakdownScope ? 'fields' : props.initialBlockerScope ? 'blockers' : standardView;
  const [creating, setCreating] = useState(false),
    [createError, setCreateError] = useState('');
  const active = useRef(true),
    busyRef = useRef(false),
    dirtyRef = useRef(false),
    reportRequest = useRef<AbortController | null>(null),
    detailRequest = useRef<AbortController | null>(null),
    listSequence = useRef(0),
    cache = useRef(new Map<string, ReportSnapshot>());
  const dirty = !sameQuery(query, baselineQuery) || title !== baselineTitle,
    validation = queryError(query),
    requestedTitle = title ?? defaultTitle(query);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  const validProject = data.projects.some((item) => item.id === projectId);
  const resetDraft = useCallback(() => {
    setQuery(structuredClone(baselineQuery));
    setTitle(baselineTitle);
    setCreateError('');
    dirtyRef.current = false;
  }, [baselineQuery, baselineTitle]);
  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (busyRef.current) {
        event.preventDefault();
        notify('공유 초안 저장 결과를 확인한 뒤 이동해 주세요.', 'error');
      } else if (dirtyRef.current && !isReportPreservedByNavigation(event)) {
        if (!window.confirm('입력 중인 보고서 조건과 공유 초안 제목을 버리고 이동할까요?'))
          event.preventDefault();
        else afterAcceptedNavigation(event, resetDraft);
      }
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (busyRef.current || dirtyRef.current) {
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
  }, [notify, resetDraft]);
  const loadReport = useCallback(
    async (input: ReportQuery) => {
      reportRequest.current?.abort();
      const controller = new AbortController();
      reportRequest.current = controller;
      setReportLoading(true);
      setReportError('');
      const params = new URLSearchParams({
        startDate: input.startDate,
        endDate: input.endDate,
        timeZone: input.timeZone,
      });
      if (input.issueType !== null) params.set('issueType', input.issueType);
      if (input.assigneeId !== null) params.set('assigneeId', input.assigneeId);
      try {
        const result = await api<ProjectReport>(
          `/projects/${encodeURIComponent(projectId)}/report?${params}`,
          { signal: controller.signal, headers: { 'X-Actor-Id': actorId } },
        );
        if (active.current && !controller.signal.aborted) {
          setReport(result);
          setBaselineQuery(structuredClone(input));
        }
      } catch (cause) {
        if (active.current && !controller.signal.aborted)
          setReportError(`${errorMessage(cause)} 이전 조회 결과와 입력은 유지됩니다.`);
      } finally {
        if (active.current && !controller.signal.aborted) setReportLoading(false);
      }
    },
    [projectId, actorId],
  );
  const loadList = useCallback(async () => {
    const sequence = ++listSequence.current;
    setListLoading(true);
    try {
      const values = await api<ReportSnapshotSummary[]>(
        `/projects/${encodeURIComponent(projectId)}/report-snapshots`,
      );
      if (active.current && sequence === listSequence.current) {
        setSnapshots(values);
        setListError('');
      }
    } catch (cause) {
      if (active.current && sequence === listSequence.current) setListError(errorMessage(cause));
    } finally {
      if (active.current && sequence === listSequence.current) setListLoading(false);
    }
  }, [projectId]);
  const loadSnapshot = useCallback(
    async (id: string) => {
      detailRequest.current?.abort();
      const controller = new AbortController();
      detailRequest.current = controller;
      setView('saved');
      setDetailError('');
      const existing = cache.current.get(id);
      if (existing) {
        remember(cache.current, existing);
        setSelected(existing);
        setDetailLoading(false);
        return;
      }
      setDetailLoading(true);
      try {
        const value = await api<ReportSnapshot>(
          `/projects/${encodeURIComponent(projectId)}/report-snapshots/${encodeURIComponent(id)}`,
          { signal: controller.signal },
        );
        if (active.current && !controller.signal.aborted) {
          remember(cache.current, value);
          setSelected(value);
        }
      } catch (cause) {
        if (active.current && !controller.signal.aborted)
          setDetailError(`${errorMessage(cause)} 이전 저장 보고서가 있으면 그대로 유지합니다.`);
      } finally {
        if (active.current && !controller.signal.aborted) setDetailLoading(false);
      }
    },
    [projectId],
  );
  useEffect(() => {
    active.current = true;
    const timer = setTimeout(() => {
      if (validProject) {
        void loadList();
        if (!props.snapshotId) void loadReport(initial);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      active.current = false;
      reportRequest.current?.abort();
      detailRequest.current?.abort();
    };
  }, [initial, loadList, loadReport, validProject, props.snapshotId]);
  useEffect(() => {
    if (!props.snapshotId || !validProject) return;
    const timer = setTimeout(() => void loadSnapshot(props.snapshotId!), 0);
    return () => clearTimeout(timer);
  }, [props.snapshotId, loadSnapshot, validProject]);
  async function create(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || validation || !requestedTitle.trim()) return;
    busyRef.current = true;
    setCreating(true);
    setCreateError('');
    detailRequest.current?.abort();
    setDetailLoading(false);
    setDetailError('');
    listSequence.current++;
    setListLoading(false);
    try {
      const value = await api<ReportSnapshot>(
        `/projects/${encodeURIComponent(projectId)}/report-snapshots`,
        {
          method: 'POST',
          headers: { 'X-Actor-Id': actorId },
          body: JSON.stringify({ query, title: requestedTitle.trim() }),
        },
      );
      if (!active.current) return;
      remember(cache.current, value);
      setSnapshots((previous) => [summary(value), ...previous.filter((item) => item.id !== value.id)]);
      setSelected(value);
      setView('saved');
      setReport(value.report);
      setQuery(structuredClone(value.report.query));
      setBaselineQuery(structuredClone(value.report.query));
      setBaselineTitle(title);
      dirtyRef.current = false;
      notify('보고서를 고정해 공유용 문서 초안을 만들었습니다.');
      try {
        await props.refresh();
      } catch {
        notify('초안은 저장했습니다. 문서 목록을 다시 새로고침하세요.', 'error');
      }
    } catch (cause) {
      if (active.current)
        setCreateError(`${errorMessage(cause)} 제목·조회 조건과 기존 결과는 유지됩니다.`);
    } finally {
      busyRef.current = false;
      if (active.current) setCreating(false);
    }
  }
  function submitQuery(event: FormEvent) {
    event.preventDefault();
    if (!validation && !busyRef.current) void loadReport(structuredClone(query));
  }
  if (!validProject)
    return (
      <div className={REPORT_PAGE}>
        <h1>보고서</h1>
        <p>프로젝트를 선택하면 업무 현황과 관측한 기간 지표를 확인할 수 있습니다.</p>
      </div>
    );
  const types = projectIssueTypes(data, projectId, { includeArchived: true }),
    visibleSnapshots = snapshots.filter((value) =>
      `${value.title} ${value.query.startDate} ${value.query.endDate}`
        .toLocaleLowerCase()
        .includes(snapshotSearch.toLocaleLowerCase()),
    ),
    listStart = Math.min(
      snapshotOffset,
      Math.max(0, Math.floor((visibleSnapshots.length - 1) / 25) * 25),
    );
  function showView(next: typeof view) {
    if (next === view) return;
    if (next === 'decisions') {
      props.onChangeDecisionFollowUpScope(DEFAULT_DECISION_FOLLOW_UP_SCOPE);
      return;
    }
    if (next === 'fields') {
      props.onChangeFieldBreakdownScope({});
      return;
    }
    if (next === 'blockers') {
      props.onChangeBlockerScope({});
      return;
    }
    if (view === 'decisions') {
      if (!props.onChangeDecisionFollowUpScope(null)) return;
    } else if (view === 'fields') {
      if (!props.onChangeFieldBreakdownScope(null)) return;
    } else if (view === 'blockers') {
      if (!props.onChangeBlockerScope(null)) return;
    } else if ((view === 'worklogs' || next === 'worklogs') &&
        !window.dispatchEvent(new Event('donefac:navigate', {cancelable:true}))) return;
    setView(next);
  }
  // Panels stay outside the Tabs root, so each trigger keeps its own id and aria-controls for the section below.
  const tab = (value: typeof view, label: ReactNode) => <TabsTrigger value={value} id={`report-${value}-tab`}
    aria-controls={`report-${value}-panel`} disabled={creating} className="h-10">
    {label}
  </TabsTrigger>;
  return (
    <div className={REPORT_PAGE}>
      <header className="mb-[1.3rem]">
        <div>
          <h1 className="my-[0.3rem] flex items-center gap-[0.65rem] text-3xl">
            <BarChart3 size={25} />
            보고서
          </h1>
          <p className="my-2 text-base text-fg-secondary">현재 업무와 관측한 흐름을 확인하고 팀 공유 초안으로 남기세요.</p>
        </div>
      </header>
      {/* Manual activation: showView may ask to leave unsaved work, so focus alone must not switch views. */}
      <Tabs value={view} onValueChange={next => showView(next as typeof view)} activationMode="manual" className="mb-5">
        <TabsList aria-label="보고서 보기" className="flex w-full flex-wrap justify-start">
          {tab('live', '현재 조회')}
          {tab('saved', <>저장한 보고서 <span className="text-sm">{snapshots.length}</span></>)}
          {tab('worklogs', '작업 시간')}
          {tab('fields', '필드 집계')}
          {tab('blockers', '진행 차단')}
          {tab('decisions', '결정 후속 업무')}
        </TabsList>
      </Tabs>
      {view === 'live' ? (
        <section role="tabpanel" id="report-live-panel" aria-labelledby="report-live-tab">
          <form className={cn(REPORT_CARD, 'p-[1.4rem] max-[780px]:p-4')} aria-label="보고서 조회 조건" onSubmit={submitQuery}>
            <fieldset className={FIELDSET} disabled={creating || reportLoading}>
              <div className="mb-4 flex items-center justify-between gap-4 max-[780px]:flex-col max-[780px]:items-start max-[780px]:gap-[0.35rem]">
                <h2 className={cn(REPORT_H2, 'flex items-center gap-2')}>
                  <SlidersHorizontal size={18} />
                  조회 조건
                </h2>
                <span className="text-sm text-fg-secondary">최대 92일 · 양 끝 날짜 포함</span>
              </div>
              <div className="grid grid-cols-[repeat(2,minmax(130px,1fr))_minmax(155px,1.3fr)_repeat(2,minmax(130px,1fr))] gap-[0.85rem] max-[1150px]:grid-cols-3 max-[780px]:grid-cols-2">
                <label className={LABEL}>
                  시작일
                  <Input
                    type="date"
                    className={FIELD}
                    aria-label="보고서 시작일"
                    value={query.startDate}
                    onChange={(event) => setQuery({ ...query, startDate: event.target.value })}
                  />
                </label>
                <label className={LABEL}>
                  종료일
                  <Input
                    type="date"
                    className={FIELD}
                    aria-label="보고서 종료일"
                    value={query.endDate}
                    onChange={(event) => setQuery({ ...query, endDate: event.target.value })}
                  />
                </label>
                <label className={cn(LABEL, 'max-[780px]:col-span-full')}>
                  집계 시간대
                  <Input
                    className={FIELD}
                    aria-label="보고서 시간대"
                    value={query.timeZone}
                    maxLength={100}
                    list="report-timezones"
                    onChange={(event) => setQuery({ ...query, timeZone: event.target.value })}
                  />
                  <datalist id="report-timezones">
                    <option value="Asia/Seoul" />
                    <option value="UTC" />
                    <option value="America/New_York" />
                    <option value="Europe/London" />
                  </datalist>
                </label>
                <label className={LABEL}>
                  업무 유형
                  <NativeSelect
                    wrapperClassName={SELECT_WRAPPER}
                    aria-label="보고서 업무 유형"
                    value={query.issueType ?? ''}
                    onChange={(event) => setQuery({ ...query, issueType: event.target.value || null })}
                  >
                    <option value="">모든 유형</option>
                    {query.issueType && !types.some((item) => item.id === query.issueType) && (
                      <option value={query.issueType}>{query.issueType} · 현재 양식에 없음</option>
                    )}
                    {types.map((type) => (
                      <option value={type.id} key={type.id}>
                        {type.name}
                        {type.archived ? ' · 보관됨' : ''}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className={LABEL}>
                  담당자
                  <NativeSelect
                    wrapperClassName={SELECT_WRAPPER}
                    aria-label="보고서 담당자"
                    value={query.assigneeId ?? ''}
                    onChange={(event) => setQuery({ ...query, assigneeId: event.target.value || null })}
                  >
                    <option value="">모든 담당자</option>
                    {query.assigneeId && !data.users.some((user) => user.id === query.assigneeId) && (
                      <option value={query.assigneeId}>{query.assigneeId} · 현재 목록에 없음</option>
                    )}
                    {data.users.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              </div>
              <div className="mt-4 flex items-center justify-between gap-4 max-[780px]:flex-col max-[780px]:items-start">
                <span className="text-sm text-warning-fg">
                  {validation ||
                    (!sameQuery(query, report?.query || initial) && report
                      ? '조건이 변경되었습니다. 조회하면 아래 결과를 갱신합니다.'
                      : '')}
                </span>
                <Button className="shrink-0" type="submit" disabled={Boolean(validation)}>
                  <RefreshCw />
                  {reportLoading ? '조회 중…' : '보고서 조회'}
                </Button>
              </div>
            </fieldset>
          </form>
          {reportError && (
            <p className={REPORT_ERROR} role="alert">
              {reportError}
            </p>
          )}
          {reportLoading && !report && <p role="status">업무와 관측 기록을 집계하는 중…</p>}
          {report && (
            <ReportBody report={report} data={data} openIssue={props.openIssue} frozen={false} />
          )}
          <form className={cn(REPORT_CARD, 'mt-[1.3rem] p-[1.4rem] max-[780px]:p-4')} aria-label="공유 보고서 초안 만들기" onSubmit={create}>
            <fieldset className={FIELDSET} disabled={creating || reportLoading}>
              <div>
                <h2 className={cn(REPORT_H2, 'flex items-center gap-2')}>
                  <FileText size={19} />팀 공유 초안
                </h2>
                <p className="mt-2 mb-4 text-base text-fg-secondary">
                  저장할 때 서버가 현재 입력한 조건으로 다시 집계하고, 고정한 보고서와 문서 초안을 함께
                  만듭니다.
                </p>
              </div>
              <label className={cn(LABEL, 'mb-[0.9rem] block max-w-[650px]')}>
                공유 초안 제목
                <Input
                  className={FIELD}
                  aria-label="공유 보고서 제목"
                  value={requestedTitle}
                  maxLength={200}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                />
              </label>
              {createError && (
                <p role="alert" className={REPORT_ERROR}>
                  {createError}
                </p>
              )}
              <Button
                disabled={!requestedTitle.trim() || Boolean(validation)}
                type="submit"
              >
                <FileText />
                {creating ? '공유 초안 저장 중…' : '공유 초안 저장'}
              </Button>
            </fieldset>
          </form>
        </section>
      ) : view === 'worklogs' ? (
        <section role="tabpanel" id="report-worklogs-panel" aria-labelledby="report-worklogs-tab">
          <WorklogReport {...props} />
        </section>
      ) : view === 'fields' ? (
        <section role="tabpanel" id="report-fields-panel" aria-labelledby="report-fields-tab">
          <FieldBreakdownReport {...props} linkedScope={props.fieldBreakdownScope} onPublishScope={props.onPublishFieldBreakdownScope}
            onOpenScope={props.onChangeFieldBreakdownScope}
            onOpenSavedIssueView={props.onOpenSavedIssueView} />
        </section>
      ) : view === 'blockers' ? (
        <section role="tabpanel" id="report-blockers-panel" aria-labelledby="report-blockers-tab">
          <DeliveryBlockersReport {...props} initialScope={props.initialBlockerScope ?? undefined} onChangeScope={props.onChangeBlockerScope}
            onOpenReleasePlan={props.onOpenReleasePlan} onOpenReleaseGantt={props.onOpenReleaseGantt} />
        </section>
      ) : props.decisionFollowUpScope ? (
        <section role="tabpanel" id="report-decisions-panel" aria-labelledby="report-decisions-tab">
          <DecisionFollowUpsReport {...props} scope={props.decisionFollowUpScope} onScopeChange={props.onChangeDecisionFollowUpScope} />
        </section>
      ) : (
        <section role="tabpanel" id="report-saved-panel" aria-labelledby="report-saved-tab">
          <div className="grid grid-cols-[285px_minmax(0,1fr)] items-start gap-[1.2rem] max-[1150px]:grid-cols-[240px_minmax(0,1fr)] max-[780px]:grid-cols-1">
            <aside className={cn(REPORT_CARD, 'p-4 max-[780px]:max-h-[450px] max-[780px]:overflow-auto [&>p]:text-sm')} aria-label="저장한 보고서 목록">
              <header className="flex items-center justify-between gap-2">
                <h2 className={REPORT_H2}>저장한 보고서</h2>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={listLoading || creating}
                  onClick={() => void loadList()}
                  aria-label="저장한 보고서 새로고침"
                >
                  <RefreshCw />
                </Button>
              </header>
              <label className="relative mt-[0.35rem] mb-[0.7rem] block">
                <Search size={16} className="pointer-events-none absolute top-1/2 left-[0.7rem] -translate-y-1/2 text-fg-tertiary" />
                <Input
                  className="pl-8"
                  aria-label="저장한 보고서 검색"
                  value={snapshotSearch}
                  onChange={(event) => {
                    setSnapshotSearch(event.target.value);
                    setSnapshotOffset(0);
                  }}
                  placeholder="제목·기간 검색"
                  disabled={creating}
                />
              </label>
              {listError && (
                <p role="alert" className={REPORT_ERROR}>
                  {listError} 기존 목록은 유지됩니다.
                </p>
              )}
              {listLoading && <p role="status">저장 목록을 불러오는 중…</p>}
              {visibleSnapshots.slice(listStart, listStart + 25).map((value) => (
                <button
                  className={cn('my-[0.4rem] flex w-full flex-col gap-1 rounded-lg border border-border-default bg-layer-1 p-[0.8rem] text-left text-base text-fg-primary [&>:is(span,small)]:text-sm [&>:is(span,small)]:text-fg-secondary',
                    value.id === selected?.id && 'border-brand bg-selected')}
                  key={value.id}
                  onClick={() => void loadSnapshot(value.id)}
                  disabled={creating}
                >
                  <strong>{value.title}</strong>
                  <span>
                    {value.query.startDate} – {value.query.endDate}
                  </span>
                  <small>{time(value.createdAt)}</small>
                </button>
              ))}
              {!listLoading && !visibleSnapshots.length && (
                <p>아직 조건에 맞는 저장 보고서가 없습니다.</p>
              )}
              {visibleSnapshots.length > 25 && (
                <div className={REPORT_PAGINATION}>
                  <span>
                    {listStart + 1}–{Math.min(listStart + 25, visibleSnapshots.length)} /{' '}
                    {visibleSnapshots.length}
                  </span>
                  <Button
                    variant="ghost"
                    disabled={listStart === 0}
                    onClick={() => setSnapshotOffset(Math.max(0, listStart - 25))}
                  >
                    이전
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={listStart + 25 >= visibleSnapshots.length}
                    onClick={() => setSnapshotOffset(listStart + 25)}
                  >
                    다음
                  </Button>
                </div>
              )}
            </aside>
            <div className="min-w-0">
              {detailLoading && <p role="status">저장한 보고서를 불러오는 중…</p>}
              {detailError && (
                <p className={REPORT_ERROR} role="alert">
                  {detailError}
                </p>
              )}
              {selected ? (
                <>
                  <header className={cn(REPORT_CARD, 'p-[1.4rem] max-[780px]:p-4')}>
                    <span className="rounded-sm bg-brand-subtle px-[0.55rem] py-1 text-xs font-semibold text-brand-fg">저장한 시점의 보고서</span>
                    <h2 className="mt-[0.65rem] mb-[0.3rem] text-xl leading-[1.4] [overflow-wrap:anywhere]">{selected.title}</h2>
                    <p className="mt-[0.3rem] mb-[0.8rem] text-sm text-fg-secondary">
                      {time(selected.createdAt)} 저장 ·{' '}
                      {data.users.find((user) => user.id === selected.actorId)?.name || selected.actorId}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={
                          creating ||
                          !data.documents.some((document) => document.id === selected.documentId)
                        }
                        onClick={() => props.openDocument(selected.documentId)}
                      >
                        <FileText />
                        공유 문서 초안 열기
                      </Button>
                      <Button asChild variant="ghost" className="hover:no-underline">
                        <a href={`#/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(selected.id)}`}>
                          보고서 고정 링크
                        </a>
                      </Button>
                    </div>
                    {!data.documents.some((document) => document.id === selected.documentId) && (
                      <small className="mt-[0.7rem] block text-sm">공유 문서가 현재 목록에 없습니다. 보고서는 그대로 보존됩니다.</small>
                    )}
                  </header>
                  <ReportBody
                    key={selected.id}
                    report={selected.report}
                    data={data}
                    openIssue={props.openIssue}
                    frozen
                  />
                </>
              ) : (
                !detailLoading && (
                  <div className={cn(REPORT_CARD, 'px-4 py-12 text-center text-fg-secondary')}>
                    <CalendarDays size={30} className="mx-auto text-fg-placeholder" />
                    <h2 className={REPORT_H2}>저장한 보고서를 선택하세요</h2>
                    <p className="text-base">저장 이후 업무가 바뀌어도 당시 집계와 조건을 확인할 수 있습니다.</p>
                  </div>
                )
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

const FIELDSET = 'm-0 min-w-0 border-0 p-0';
const LABEL = 'text-sm';
const FIELD = 'mt-[0.35rem]';
const SELECT_WRAPPER = 'mt-[0.35rem] w-full';

function ReportBody({
  report,
  data,
  openIssue,
  frozen,
}: {
  report: ProjectReport;
  data: FeatureProps['data'];
  openIssue: FeatureProps['openIssue'];
  frozen: boolean;
}) {
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState('all'),
    [offset, setOffset] = useState(0),
    [showTable, setShowTable] = useState(false);
  const rows = report.issues.filter(
      (row) =>
        (filter === 'all' ||
          (filter === 'completed' && row.completed > 0) ||
          (filter === 'reopened' && row.reopened > 0) ||
          (filter === 'deleted' && row.deleted)) &&
        `${row.issue.key} ${row.issue.title} ${row.issue.statusLabel}`
          .toLocaleLowerCase()
          .includes(search.toLocaleLowerCase()),
    ),
    start = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / 50) * 50));
  const partial = report.days.filter((day) => day.coverage === 'partial').length,
    unknown = report.days.filter((day) => day.coverage === 'unobserved').length;
  return (
    <section aria-label={frozen ? '저장 보고서 집계' : '현재 보고서 집계'}>
      <header className={cn(SECTION_ROW, 'my-[1.3rem] items-start')}>
        <div>
          <strong className="block text-base">
            {report.query.startDate} – {report.query.endDate}
          </strong>
          <span className="mt-1 block text-sm text-fg-secondary">
            {report.query.timeZone} · 유형 {report.query.issueType || '전체'} · 담당자{' '}
            {report.query.assigneeId
              ? data.users.find((user) => user.id === report.query.assigneeId)?.name ||
                report.query.assigneeId
              : '전체'}
          </span>
        </div>
        <span className="block text-sm text-fg-secondary">
          {frozen ? '고정 집계' : '표시 중인 집계'} · {time(report.generatedAt, report.query.timeZone)}
        </span>
      </header>
      <div className={cn(SECTION_ROW, 'mt-[1.4rem] mb-[0.8rem]')}>
        <h2 className={REPORT_H2}>현재 현황</h2>
        <span className="text-sm text-fg-secondary">{time(report.generatedAt, report.query.timeZone)} 기준</span>
      </div>
      <div className={STAT_GRID}>
        <Stat label="현재 업무" value={report.current.total} />
        <Stat label="진행 중" value={report.current.state.in_progress} />
        <Stat label="기한 초과" value={report.current.overdue} />
        <Stat label="다가오는 기한" value={report.current.dueSoon} detail="오늘부터 7일 후까지" />
      </div>
      <p className={METHOD}>
        기한 초과·다가오는 기한은 미완료 업무의 목표 마감일을 우선하며, 없으면 종료일을 사용합니다.
      </p>
      <div className={INLINE_LIST} aria-label="현재 상태 분포">
        {CATEGORIES.map((category) => (
          <span key={category} className="inline-flex items-center gap-[0.35rem]">
            <i className={REPORT_SWATCH} style={{ background: META[category].color }} />
            {META[category].label} <strong className="ml-0.5">{report.current.state[category]}</strong>
          </span>
        ))}
      </div>
      <div className={cn(SECTION_ROW, 'mt-[1.4rem] mb-[0.8rem]')}>
        <h2 className={REPORT_H2}>선택 기간의 관측 기록</h2>
        <span className="text-sm text-fg-secondary">관측 시점 담당자·유형으로 집계</span>
      </div>
      <p className="mt-[0.8rem] mb-4 border-l-[3px] border-brand-border bg-brand-subtle px-4 py-[0.9rem] text-base">
        관측 완료 {report.days.length - partial - unknown}일 · 일부 관측 {partial}일 · 미관측 {unknown}
        일. 일별 상태는 관측한 시점까지 표시합니다.
        {report.observedThrough &&
          ` 마지막 관측 ${time(report.observedThrough, report.query.timeZone)}.`}
      </p>
      <div className={STAT_GRID}>
        <Stat label="생성" value={report.period.created} />
        <Stat label="완료한 업무" value={report.period.completedIssues} />
        <Stat label="재오픈 전이" value={report.period.reopened} />
        <Stat
          label="관측 진행→완료 중앙값"
          value={reportDuration(report.period.medianCycleHours)}
          detail={`실제 관측 ${report.period.cycleSamples}개 표본`}
        />
      </div>
      <div className={cn(INLINE_LIST, '[&>span]:border-r [&>span]:border-border-default [&>span]:pr-4 [&>span:last-child]:border-0')}>
        <span>완료 전이 {report.period.completionTransitions}</span>
        <span>같은 업무의 추가 완료 {report.period.repeatedCompletions}</span>
        <span>삭제 {report.period.deleted}</span>
        <span>워크플로 재분류 {report.period.reclassified}</span>
      </div>
      <p className={METHOD}>
        진행→완료 시간은 같은 관측 구간의 실제 진입·완료를 모두 확인한 표본만 사용합니다. 최초 상태에서
        시간을 역산하지 않습니다.
      </p>
      <DailyCharts days={report.days} />
      <details
        className={cn(REPORT_CARD, 'my-4 px-[1.2rem] py-4')}
        onToggle={(event) => setShowTable(event.currentTarget.open)}
      >
        <summary className="cursor-pointer text-base font-semibold">일별 수치 표로 보기</summary>
        {showTable && (
          <Table aria-label="일별 보고서 수치" containerClassName="overflow-auto" className={REPORT_TABLE}>
            <TableHeader>
              <TableRow className={REPORT_ROW}>
                <TableHead className={REPORT_TH}>날짜</TableHead>
                <TableHead className={REPORT_TH}>관측</TableHead>
                {CATEGORIES.map((category) => (
                  <TableHead className={REPORT_TH} key={category}>{META[category].label}</TableHead>
                ))}
                <TableHead className={REPORT_TH}>생성</TableHead>
                <TableHead className={REPORT_TH}>완료 전이</TableHead>
                <TableHead className={REPORT_TH}>재오픈</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.days.map((day) => (
                <TableRow className={REPORT_ROW} key={day.date}>
                  <TableHead scope="row" className={REPORT_TH}>{day.date}</TableHead>
                  <TableCell className={REPORT_TD}>{COVERAGE[day.coverage]}</TableCell>
                  {CATEGORIES.map((category) => (
                    <TableCell className={REPORT_TD} key={category}>{day.state === null ? '값 없음' : day.state[category]}</TableCell>
                  ))}
                  <TableCell className={REPORT_TD}>{day.coverage === 'unobserved' ? '값 없음' : day.created}</TableCell>
                  <TableCell className={REPORT_TD}>{day.coverage === 'unobserved' ? '값 없음' : day.completed}</TableCell>
                  <TableCell className={REPORT_TD}>{day.coverage === 'unobserved' ? '값 없음' : day.reopened}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </details>
      {report.statusDuration ? <StatusDurationReport key={`${frozen ? report.generatedAt : ''}:${JSON.stringify(report.query)}`}
        data={data} report={report.statusDuration} projectId={report.query.projectId} frozen={frozen}
        openIssue={openIssue} formatTime={value => time(value, report.query.timeZone)} />
        : frozen && <p className={METHOD}>이 보관본에는 상태별 체류 시간 기록이 없습니다.</p>}
      <section className={cn(REPORT_CARD, 'my-[1.2rem] p-[1.3rem] max-[780px]:p-4')} aria-label="보고서 업무 상세">
        <header className="flex justify-between gap-4">
          <div>
            <h2 className={REPORT_H2}>업무별 관측 내역</h2>
            <p className="mt-[0.45rem] mb-[0.8rem] text-base text-fg-secondary">
              기간에 관측된 업무와 현재 조건에 맞는 업무를 함께 표시합니다. 상태·제목은 해당 관측 내역을
              따릅니다.
            </p>
          </div>
          <span className="text-sm whitespace-nowrap">{rows.length.toLocaleString()}개</span>
        </header>
        <div className="mt-2 mb-4 flex gap-[0.8rem] max-[780px]:flex-col">
          <Input
            className="flex-1"
            aria-label="보고서 업무 검색"
            placeholder="업무 번호·제목·상태 검색"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
          <NativeSelect
            wrapperClassName="w-full max-w-[180px] max-[780px]:max-w-none"
            aria-label="보고서 업무 관측 필터"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setOffset(0);
            }}
          >
            <option value="all">모든 업무</option>
            <option value="completed">완료 관측</option>
            <option value="reopened">재오픈 관측</option>
            <option value="deleted">삭제된 업무</option>
          </NativeSelect>
        </div>
        <div className="min-w-0 overflow-auto">
          <Table className={REPORT_TABLE} containerClassName="overflow-visible">
            <TableHeader>
              <TableRow className={REPORT_ROW}>
                <TableHead className={REPORT_TH}>업무</TableHead>
                <TableHead className={REPORT_TH}>관측 상태</TableHead>
                <TableHead className={REPORT_TH}>완료 / 재오픈</TableHead>
                <TableHead className={REPORT_TH}>마지막 관측 완료</TableHead>
                <TableHead className={REPORT_TH}>해당 완료의 진행→완료</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(start, start + 50).map((row) => (
                <IssueRow
                  key={row.issue.issueId}
                  row={row}
                  data={data}
                  openIssue={openIssue}
                  timeZone={report.query.timeZone}
                />
              ))}
            </TableBody>
          </Table>
          {!rows.length && <p className={REPORT_NO_ROWS}>조건에 맞는 업무가 없습니다.</p>}
        </div>
        <div className={REPORT_PAGINATION}>
          <span>
            {rows.length ? start + 1 : 0}–{Math.min(start + 50, rows.length)} / {rows.length}
          </span>
          <Button
            variant="ghost"
            aria-label="보고서 업무 이전 페이지"
            disabled={start === 0}
            onClick={() => setOffset(Math.max(0, start - 50))}
          >
            이전
          </Button>
          <Button
            variant="ghost"
            aria-label="보고서 업무 다음 페이지"
            disabled={start + 50 >= rows.length}
            onClick={() => setOffset(start + 50)}
          >
            다음
          </Button>
        </div>
      </section>
    </section>
  );
}
function Stat({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return (
    <div className={cn(REPORT_CARD, 'flex flex-col items-start gap-[0.4rem] px-[1.2rem] py-[1.1rem] max-[780px]:p-4')} aria-label={label}>
      <span className="text-sm text-fg-secondary">{label}</span>
      <strong className="text-3xl leading-[1.3] font-semibold text-fg-primary max-[780px]:text-2xl">{typeof value === 'number' ? value.toLocaleString() : value}</strong>
      {detail && <small className="text-sm text-fg-secondary">{detail}</small>}
    </div>
  );
}
function IssueRow({
  row,
  data,
  openIssue,
  timeZone,
}: {
  row: ReportIssueMetric;
  data: FeatureProps['data'];
  openIssue: FeatureProps['openIssue'];
  timeZone: string;
}) {
  const available = !row.deleted && data.issues.some((issue) => issue.id === row.issue.issueId);
  return (
    <TableRow className={REPORT_ROW}>
      <TableCell className={REPORT_TD}>
        {available ? (
          <button className={REPORT_ISSUE_LINK} onClick={() => openIssue(row.issue.issueId)}>
            <strong>{row.issue.key}</strong>
            <span>{row.issue.title}</span>
          </button>
        ) : (
          <span className={REPORT_MISSING_ISSUE}>
            <strong>{row.issue.key}</strong>
            {row.issue.title}
            <small>현재 업무를 열 수 없음</small>
          </span>
        )}
        {row.deleted && <small>삭제됨</small>}
        {row.movedOut && <small>다른 프로젝트로 이동</small>}
      </TableCell>
      <TableCell className={REPORT_TD}>
        <span className={REPORT_STATUS}>
          <i className={REPORT_SWATCH} style={{ background: META[row.issue.category].color }} />
          {row.issue.statusLabel}
        </span>
      </TableCell>
      <TableCell className={REPORT_TD}>
        {row.completed} / {row.reopened}
      </TableCell>
      <TableCell className={REPORT_TD}>{time(row.lastCompletedAt, timeZone)}</TableCell>
      <TableCell className={REPORT_TD}>{reportDuration(row.cycleHours)}</TableCell>
    </TableRow>
  );
}

const SECTION_ROW = 'flex items-center justify-between gap-4 max-[780px]:flex-col max-[780px]:items-start max-[780px]:gap-[0.35rem]';
const STAT_GRID = 'grid grid-cols-4 gap-[0.85rem] max-[780px]:grid-cols-2';
const METHOD = 'mt-[0.6rem] mb-[1.1rem] text-sm text-fg-secondary';
const INLINE_LIST = 'my-[0.85rem] flex flex-wrap gap-x-4 gap-y-[0.45rem] text-sm';

function DailyCharts({ days }: { days: ReportDay[] }) {
  const maxState = Math.max(
      1,
      ...days.map((day) =>
        day.state ? CATEGORIES.reduce((sum, category) => sum + day.state![category], 0) : 0,
      ),
    ),
    maxFlow = Math.max(1, ...days.flatMap((day) => [day.created, day.completed, day.reopened]));
  return (
    <div className="my-[1.3rem] grid grid-cols-2 gap-4 max-[1150px]:grid-cols-1">
      <section className={cn(REPORT_CARD, 'p-[1.2rem]')} aria-label="일별 상태 흐름">
        <header>
          <h2 className={REPORT_H2}>일별 상태 흐름</h2>
          <p className={CHART_NOTE}>각 날짜 종료 직전의 관측 상태 · 오늘은 집계 시점까지</p>
        </header>
        <div className={LEGEND}>
          {CATEGORIES.map((category) => (
            <span key={category} className="inline-flex items-center gap-[0.35rem]">
              <i className={REPORT_SWATCH} style={{ background: META[category].color }} />
              {META[category].label}
            </span>
          ))}
        </div>
        <div className="overflow-x-auto pb-[0.4rem]">
          <div className="reports-chart-plot" style={{ minWidth: Math.max(420, days.length * 38) }}>
            {days.map((day) => (
              <div className={`reports-chart-day is-${day.coverage}`} key={day.date}>
                <div
                  className="reports-stack"
                  role="img"
                  aria-label={`${day.date} ${COVERAGE[day.coverage]} · ${day.state ? CATEGORIES.map((category) => `${META[category].label} ${day.state![category]}`).join(', ') : '상태 값 없음'}`}
                >
                  {day.state ? (
                    CATEGORIES.map((category) => (
                      <i
                        key={category}
                        style={{
                          height: `${(day.state![category] / maxState) * 100}%`,
                          background: META[category].color,
                        }}
                      />
                    ))
                  ) : (
                    <span>미관측</span>
                  )}
                </div>
                <small>{day.date.slice(5)}</small>
                {day.coverage !== 'complete' && (
                  <span className="reports-day-coverage">
                    {day.coverage === 'partial' ? '일부' : '미관측'}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className={cn(REPORT_CARD, 'p-[1.2rem]')} aria-label="일별 생성 완료 재오픈">
        <header>
          <h2 className={REPORT_H2}>생성 · 완료 · 재오픈</h2>
          <p className={CHART_NOTE}>관측된 전이 수 · 같은 업무의 반복 완료 포함</p>
        </header>
        <div className={LEGEND}>
          <span className="inline-flex items-center gap-[0.35rem]">
            <i className={cn(REPORT_SWATCH, 'bg-chart-2')} />
            생성
          </span>
          <span className="inline-flex items-center gap-[0.35rem]">
            <i className={cn(REPORT_SWATCH, 'bg-chart-1')} />
            완료 전이
          </span>
          <span className="inline-flex items-center gap-[0.35rem]">
            <i className={cn(REPORT_SWATCH, 'bg-chart-8')} />
            재오픈
          </span>
        </div>
        <div className="overflow-x-auto pb-[0.4rem]">
          <div className="reports-chart-plot" style={{ minWidth: Math.max(420, days.length * 38) }}>
            {days.map((day) => (
              <div className={`reports-chart-day is-${day.coverage}`} key={day.date}>
                <div
                  className="reports-flow"
                  role="img"
                  aria-label={
                    day.coverage === 'unobserved'
                      ? `${day.date} 미관측 · 수치 없음`
                      : `${day.date} ${COVERAGE[day.coverage]} · 생성 ${day.created}, 완료 전이 ${day.completed}, 재오픈 ${day.reopened}`
                  }
                >
                  {day.coverage !== 'unobserved' &&
                    [
                      [day.created, 'var(--chart-2)'],
                      [day.completed, 'var(--chart-1)'],
                      [day.reopened, 'var(--chart-8)'],
                    ].map(([count, color], index) => (
                      <i
                        key={index}
                        style={{
                          height: `${(Number(count) / maxFlow) * 100}%`,
                          background: String(color),
                        }}
                      />
                    ))}
                  {day.coverage === 'unobserved' && <span>미관측</span>}
                </div>
                <small>{day.date.slice(5)}</small>
                {day.coverage !== 'complete' && (
                  <span className="reports-day-coverage">
                    {day.coverage === 'partial' ? '일부' : '미관측'}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

const CHART_NOTE = 'mt-[0.3rem] mb-[0.7rem] text-sm text-fg-secondary';
const LEGEND = 'mb-4 flex flex-wrap gap-x-[0.8rem] gap-y-2 text-sm';
