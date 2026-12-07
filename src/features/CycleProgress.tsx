'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChartNoAxesCombined, ChevronDown, RefreshCw } from 'lucide-react';
import { CYCLE_PROGRESS_MAX_DAYS, type CycleProgressReport, type FeatureProps, type PlanningItem } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { dayNumber, errorMessage, isoDay, moveDate } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';

type Props = Pick<FeatureProps, 'data' | 'projectId' | 'actorId' | 'openIssue'> & { cycle: PlanningItem };
type Metric = 'issues' | 'estimate';
type Day = CycleProgressReport['days'][number];
type DayState = NonNullable<Day['state']>;
type Evidence = NonNullable<CycleProgressReport['evidence']>;
type Change = keyof NonNullable<Day['changes']>;
type QueryResult = { key: string; data: CycleProgressReport } | { key: string; error: string; status?: number };

const DAYS_PER_TABLE_PAGE = 7;
const metricLabels: Record<Metric, string> = { issues: '업무 수', estimate: '스토리 포인트' };
const changes: Record<Change, string> = {
  added: '범위 추가', removed: '범위 제거', completed: '완료', cancelled: '취소', reopened: '다시 열림',
  estimateChanged: '추정치 변경', reclassified: '워크플로 분류 변경',
};
const changeKinds = Object.keys(changes) as Change[];
const formatNumber = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 });
const formatTime = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const formatTimestamp = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' });
const measurement = (state: DayState, type: 'remaining' | 'scope', metric: Metric) => metric === 'issues'
  ? type === 'remaining' ? state.remainingIssues : state.scopeIssues
  : type === 'remaining' ? state.remainingEstimate : state.scopeEstimate;
const coverageLabels = { complete: '관측', partial: '부분 관측', unobserved: '미관측' } as const;
const countLabel = (count: number) => `${formatNumber.format(count)}건`;
const pointLabel = (point: number | null) => point === null ? '미입력' : `${formatNumber.format(point)}점`;
const abbreviatedDate = (date: string) => date.slice(5).replace('-', '.');

function useProgressQuery(path: string | null, key: string, actorId: string, projectId: string, cycleId: string) {
  const [response, setResponse] = useState<QueryResult | null>(null);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void api<CycleProgressReport>(path, { signal: controller.signal, cache: 'no-store', headers: { 'X-Actor-Id': actorId } })
      .then(data => {
        if (controller.signal.aborted) return;
        if (data?.cycle?.id !== cycleId || data.cycle.projectId !== projectId || !Array.isArray(data.days)) {
          throw new Error('선택한 스프린트의 진행 추이를 확인할 수 없습니다.');
        }
        setResponse({ key, data });
      }).catch(cause => {
        if (!controller.signal.aborted) setResponse({ key, error: errorMessage(cause), status: cause instanceof ApiError ? cause.status : undefined });
      });
    return () => controller.abort();
  }, [actorId, cycleId, key, path, projectId]);

  return path && response?.key === key ? response : null;
}

export function CycleProgress(props: Props) {
  const headingId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener('donefac:workspace-imported', close);
    return () => window.removeEventListener('donefac:workspace-imported', close);
  }, []);

  return <section className="mb-3.5 min-w-0 rounded-xl border border-border-default bg-surface-1 text-fg-primary" aria-labelledby={headingId}>
    <h3 id={headingId} className="m-0">
      <Button variant="ghost" className="group h-auto min-h-11 w-full justify-start gap-2 px-3 py-2 text-md font-semibold" type="button" aria-expanded={open} aria-controls={bodyId}
        onClick={() => setOpen(expanded => !expanded)}>
        <ChartNoAxesCombined aria-hidden="true" />스프린트 진행 추이<ChevronDown className="ms-auto group-aria-expanded:rotate-180" aria-hidden="true" />
      </Button>
    </h3>
    <div id={bodyId} hidden={!open}>
      {open && <ProgressBody key={JSON.stringify([props.projectId, props.actorId, props.cycle.id])} {...props} />}
    </div>
  </section>;
}

function ProgressBody({ cycle, data, projectId, actorId, openIssue }: Props) {
  const [metric, setMetric] = useState<Metric>('issues');
  const [throughDate, setThroughDate] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [tablePage, setTablePage] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const source = useMemo(() => {
    const liveIds = new Set<string>();
    const members = [];
    for (const issue of data.issues) {
      if (issue.projectId !== projectId) continue;
      liveIds.add(issue.id);
      if (issue.cycleId === cycle.id) members.push(`${issue.id}:${issue.version}`);
    }
    return { liveIds, memberKey: members.sort().join(',') };
  }, [data.issues, cycle.id, projectId]);
  const route = `/projects/${encodeURIComponent(projectId)}/cycles/${encodeURIComponent(cycle.id)}/progress`;
  const path = throughDate ? `${route}?${new URLSearchParams({ throughDate })}` : route;
  const requestKey = JSON.stringify([path, cycle.version, data.workflows?.find(item => item.projectId === projectId)?.version,
    source.memberKey, refreshCount]);
  const response = useProgressQuery(path, requestKey, actorId, projectId, cycle.id);
  const report = response && 'data' in response ? response.data : null;
  const reportDays = report?.days ?? [];
  const latest = reportDays.findLast(day => day.state !== null);
  const selected = reportDays.find(day => day.date === date) ?? latest;
  const latestState = latest?.state;
  const totalPages = Math.ceil(reportDays.length / DAYS_PER_TABLE_PAGE);
  const page = Math.min(tablePage, Math.max(0, totalPages - 1));
  const visible = reportDays.toReversed().slice(page * DAYS_PER_TABLE_PAGE, (page + 1) * DAYS_PER_TABLE_PAGE);

  function changeWindow(target: string | null) {
    setThroughDate(target);
    setDate(null);
    setTablePage(0);
  }

  function refresh() { setRefreshCount(count => count + 1); }

  return <div className="grid min-w-0 gap-3 px-3 pb-3 text-base max-[420px]:px-2 [&_p]:m-0 [&_p]:[overflow-wrap:anywhere]" aria-busy={!response}>
    <div className={cn(ROW, 'justify-between')}>
      <div role="group" aria-label="진행 추이 집계 기준" className={ROW}>
        {(['issues', 'estimate'] as const).map(item => <Toggle key={item} type="button" variant="outline" className="data-[state=on]:font-bold" pressed={metric === item}
          onClick={() => setMetric(item)}>{metricLabels[item]}</Toggle>)}
      </div>
      <Button variant="ghost" type="button" disabled={!response} onClick={refresh}>
        <RefreshCw aria-hidden="true" />진행 추이 새로고침
      </Button>
    </div>
    {!response && <p role="status">스프린트 진행 추이를 불러오는 중입니다.</p>}
    {response && 'error' in response && <p className={FORM_ERROR} role="alert">{response.error}</p>}
    {report && <>
      <div className={cn(ROW, 'justify-between')}>
        <div className="min-w-0">
          {report.windowStart && report.windowEnd && <p className="tabular-nums">
            <time dateTime={report.windowStart}>{report.windowStart}</time> ~ <time dateTime={report.windowEnd}>{report.windowEnd}</time> · 서울 기준
          </p>}
          {report.completedAt && <small className="text-fg-secondary">당시 스프린트 완료 <time dateTime={report.completedAt}>{formatTimestamp.format(new Date(report.completedAt))}</time></small>}
        </div>
        {report.windowStart && report.windowEnd && report.lastDate &&
          (report.windowStart > report.firstDate || report.windowEnd < report.lastDate) && <nav aria-label="진행 추이 날짜 범위" className={PAGING}>
            <Button variant="ghost" type="button" disabled={report.windowStart <= report.firstDate}
              onClick={() => changeWindow(moveDate(report.windowStart!, -1))}><ArrowLeft aria-hidden="true" />이전 기간</Button>
            <Button variant="ghost" type="button" disabled={report.windowEnd >= report.lastDate} onClick={() => {
              const next = isoDay(Math.min(dayNumber(report.windowEnd!) + CYCLE_PROGRESS_MAX_DAYS, dayNumber(report.lastDate!)));
              changeWindow(next === report.lastDate ? null : next);
            }}>다음 기간<ArrowRight aria-hidden="true" /></Button>
          </nav>}
      </div>
      {latestState && latest ? <>
        <dl className="m-0 grid grid-cols-3 gap-[7px] max-[420px]:grid-cols-2" aria-label={`${latest.date} 관측 요약`}>
          <div className={SUMMARY}><dt className="text-fg-secondary">남은 {metricLabels[metric]}</dt><dd className={VALUE}>{formatNumber.format(measurement(latestState, 'remaining', metric))}</dd></div>
          <div className={SUMMARY}><dt className="text-fg-secondary">스프린트 범위</dt><dd className={VALUE}>{formatNumber.format(measurement(latestState, 'scope', metric))}</dd></div>
          <div className={cn(SUMMARY, 'max-[420px]:col-span-full max-[420px]:flex max-[420px]:flex-wrap max-[420px]:items-baseline max-[420px]:gap-x-1.5 max-[420px]:gap-y-0.5')}>
            <dt className="text-fg-secondary">관측 기준일</dt><dd className={cn(VALUE, 'max-[420px]:m-0')}><time dateTime={latest.date} className="text-base">{latest.date}</time></dd><small className="text-fg-secondary">{coverageLabels[latest.coverage]}</small>
          </div>
        </dl>
        {metric === 'estimate' && latestState.missingScopeEstimate > 0 && <p className="text-fg-secondary">
          입력한 추정치를 합산합니다. 추정치 미입력은 범위 {countLabel(latestState.missingScopeEstimate)}, 남은 업무 {countLabel(latestState.missingRemainingEstimate)}입니다.
        </p>}
        <ProgressChart days={reportDays} metric={metric} selected={selected?.date ?? null} />
      </> : <p className="text-fg-secondary" role="status">{reportDays.length ? '이 기간에 관측된 업무 기록이 없습니다.' : '아직 집계할 스프린트 날짜가 없습니다.'}</p>}
      {reportDays.length > 0 && <>
        <Table containerClassName="min-w-0 rounded-lg border border-border-subtle" className="table-fixed text-base tabular-nums [&_:is(th,td)]:[overflow-wrap:anywhere] [&_:is(th,td):nth-child(n+3)]:text-end">
          <caption className="sr-only">날짜별 스프린트 범위와 남은 {metricLabels[metric]}</caption>
          <TableHeader className="bg-layer-1"><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className={HEAD}>날짜</TableHead><TableHead scope="col" className={HEAD}>관측 상태</TableHead>
            <TableHead scope="col" className={HEAD}>범위</TableHead><TableHead scope="col" className={HEAD}>남음</TableHead>
          </TableRow></TableHeader>
          <TableBody>{visible.map(day => <TableRow key={day.date} data-state={selected?.date === day.date ? 'selected' : undefined}>
            <th scope="row" className="p-1.5 text-start font-normal">
              <Toggle type="button" className="h-auto min-h-[30px] max-w-full min-w-0 rounded-sm px-[3px] py-0.5 text-base font-semibold text-brand-fg underline underline-offset-2 hover:text-brand-fg data-[state=on]:bg-transparent max-[420px]:min-h-11"
                pressed={selected?.date === day.date} aria-label={`${day.date} 변경 근거`} onClick={() => setDate(day.date)}>
                <time dateTime={day.date}>{abbreviatedDate(day.date)}</time>
              </Toggle>
            </th>
            <TableCell className="p-1.5">{coverageLabels[day.coverage]}</TableCell>
            <TableCell className="p-1.5">{day.state ? formatNumber.format(measurement(day.state, 'scope', metric)) : '—'}</TableCell>
            <TableCell className="p-1.5">{day.state ? formatNumber.format(measurement(day.state, 'remaining', metric)) : '—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
        {totalPages > 1 && <nav aria-label="날짜 표 페이지" className={PAGING}>
          <Button variant="ghost" type="button" disabled={page === 0} onClick={() => setTablePage(page - 1)}>
            <ArrowLeft aria-hidden="true" />최근 날짜
          </Button>
          <span aria-live="polite">{page + 1} / {totalPages}</span>
          <Button variant="ghost" type="button" disabled={page + 1 >= totalPages} onClick={() => setTablePage(page + 1)}>
            이전 날짜<ArrowRight aria-hidden="true" />
          </Button>
        </nav>}
        {!!selected && <ProgressEvidence key={selected.date} day={selected} report={report} path={path} actorId={actorId}
          openIssue={openIssue} liveIds={source.liveIds} onRefresh={refresh} />}
      </>}
    </>}
  </div>;
}

function ProgressEvidence({ day, report, path, actorId, liveIds, openIssue, onRefresh }: {
  day: Day; report: CycleProgressReport; path: string; actorId: string; liveIds: ReadonlySet<string>;
  openIssue: Props['openIssue']; onRefresh: () => void;
}) {
  const headingId = useId();
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const hasChanges = day.changes !== null && changeKinds.some(kind => day.changes![kind] > 0);
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  query.set('date', day.date);
  query.set('expectedRevision', report.revision);
  if (offset) query.set('offset', String(offset));
  const evidencePath = hasChanges ? `${path.split('?')[0]}?${query}` : null;
  const response = useProgressQuery(evidencePath, JSON.stringify([evidencePath, retry]), actorId, report.cycle.projectId, report.cycle.id);
  const evidence = response && 'data' in response && response.data.revision === report.revision &&
    response.data.evidence?.date === day.date && response.data.evidence.offset === offset ? response.data.evidence : null;
  const error = response && !evidence ? 'error' in response ? response.error : '선택한 날짜의 변경 근거를 확인할 수 없습니다.' : null;
  const stale = response && ('status' in response && response.status === 409 || 'data' in response && response.data.revision !== report.revision);

  return <section className="border-t border-border-subtle pt-2.5" aria-labelledby={headingId} aria-busy={hasChanges && !response}>
    <h4 id={headingId} className="mt-0 mb-1.5 text-md"><time dateTime={day.date}>{day.date}</time> 변경 근거</h4>
    {day.changes && hasChanges && <ul className="m-0 mb-1.5 flex list-none flex-wrap gap-x-3 gap-y-[5px] p-0 text-fg-secondary" aria-label="날짜의 변경 건수">
      {changeKinds.filter(kind => day.changes![kind] > 0).map(kind => <li key={kind}>{changes[kind]} {countLabel(day.changes![kind])}</li>)}
    </ul>}
    {day.coverage === 'unobserved' ? <p>이 날짜에는 관측된 자료가 없습니다.</p>
      : !hasChanges ? <p>관측한 시간에 기록된 변경이 없습니다.</p> : !response && <p role="status">변경 근거를 불러오는 중입니다.</p>}
    {error && <div>
      <p className={FORM_ERROR} role="alert">{error}</p>
      <Button variant="ghost" type="button" onClick={stale ? onRefresh : () => setRetry(count => count + 1)}>
        <RefreshCw aria-hidden="true" />{stale ? '최신 진행 추이 불러오기' : '변경 근거 다시 읽기'}
      </Button>
    </div>}
    {evidence && <>
      {evidence.items.length > 0 ? <EvidenceItems evidence={evidence} liveIds={liveIds} openIssue={openIssue} />
        : <p>이 페이지에 표시할 변경 근거가 없습니다.</p>}
      {(offset > 0 || evidence.total > evidence.limit) && <nav aria-label="변경 근거 페이지" className={PAGING}>
        <Button variant="ghost" type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - evidence.limit))}>
          <ArrowLeft aria-hidden="true" />이전 근거
        </Button>
        <span aria-live="polite">{evidence.items.length ? offset + 1 : 0}–{offset + evidence.items.length} / {formatNumber.format(evidence.total)}</span>
        <Button variant="ghost" type="button" disabled={offset + evidence.limit >= evidence.total}
          onClick={() => setOffset(offset + evidence.limit)}>다음 근거<ArrowRight aria-hidden="true" /></Button>
      </nav>}
    </>}
  </section>;
}

function EvidenceItems({ evidence, liveIds, openIssue }: { evidence: Evidence; liveIds: ReadonlySet<string>; openIssue: Props['openIssue'] }) {
  return <ol className="m-0 list-none p-0">{evidence.items.map(item => {
    const identifier = <><span>{item.key}</span><strong className="text-fg-primary">{item.title}</strong></>;
    return <li key={item.id} className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-1.5 border-b border-border-subtle px-px py-2">
      <time dateTime={item.occurredAt} className="pt-1 text-fg-secondary tabular-nums">{formatTime.format(new Date(item.occurredAt))}</time>
      <div>
        {liveIds.has(item.issueId) ? <button type="button" className={cn(ISSUE, 'hover:[&_strong]:underline max-[420px]:min-h-11')} onClick={() => openIssue(item.issueId)}>{identifier}</button>
          : <p className={ISSUE}>{identifier}<small className="font-normal text-fg-secondary">현재 프로젝트에서 열 수 없음</small></p>}
        <p>{item.kinds.map(kind => changes[kind]).join(' · ')}</p>
        {item.kinds.includes('estimateChanged') && <p>이전 {pointLabel(item.beforeEstimate)} → 이후 {pointLabel(item.afterEstimate)}</p>}
      </div>
    </li>;
  })}</ol>;
}

function ProgressChart({ days, metric, selected }: { days: Day[]; metric: Metric; selected: string | null }) {
  const plot = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = plot.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => drawProgressChart(canvas, days, metric, selected));
    observer.observe(canvas);
    drawProgressChart(canvas, days, metric, selected);
    return () => observer.disconnect();
  }, [days, metric, selected]);

  return <figure className="m-0 min-w-0 rounded-lg border border-border-subtle p-2">
    <canvas className="block h-[138px] w-full" role="img" aria-label={`${metricLabels[metric]} 스프린트 범위와 남은 업무 그래프`} ref={plot} />
    <figcaption className="mt-1 flex flex-wrap gap-x-3 gap-y-[5px]">
      <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="w-3.5 border-t-2 border-chart-1" />남은 {metricLabels[metric]}</span>
      <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="w-3.5 border-t-2 border-dashed border-chart-7" />스프린트 범위</span>
      <small className="basis-full text-fg-secondary">미관측 구간은 선이 끊깁니다. 부분 관측 날짜는 아래 표에 표시합니다.</small>
    </figcaption>
  </figure>;
}

function drawProgressChart(canvas: HTMLCanvasElement, days: Day[], metric: Metric, selected: string | null) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 90 || height < 50) return;
  const density = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext('2d');
  if (!context) return;
  context.scale(density, density);
  // Canvas cannot resolve var(); read the design tokens from the canvas' computed style.
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim() || 'currentColor';
  context.font = '11px system-ui, sans-serif';
  const paddingTop = 14, paddingBottom = 24, right = width - 20;
  const highest = days.reduce((maximum, day) => day.state ? Math.max(maximum, measurement(day.state, 'scope', metric),
    measurement(day.state, 'remaining', metric)) : maximum, 0);
  const target = Math.max(1, highest);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const ceiling = Math.ceil(target / magnitude) * magnitude;
  const marks = [ceiling, ceiling / 2, 0];
  const left = Math.max(...marks.map(value => context.measureText(formatNumber.format(value)).width)) + 14;
  const bottom = height - paddingBottom;
  const x = (index: number) => days.length === 1 ? (left + right) / 2 : left + index * (right - left) / (days.length - 1);
  const y = (value: number) => bottom - value / ceiling * (bottom - paddingTop);
  for (const value of marks) {
    const point = y(value);
    context.strokeStyle = token('--border-default');
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(left, point);
    context.lineTo(right, point);
    context.stroke();
    context.fillStyle = token('--fg-secondary');
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    context.fillText(formatNumber.format(value), left - 7, point);
  }
  const selectedIndex = days.findIndex(day => day.date === selected);
  if (selectedIndex >= 0) {
    const atX = x(selectedIndex);
    context.fillStyle = token('--bg-selected');
    context.fillRect(atX - 2, paddingTop, 4, bottom - paddingTop);
  }

  function drawLine(type: 'scope' | 'remaining', color: string, dashed: boolean) {
    const ctx = context!;
    ctx.lineWidth = type === 'scope' ? 1.5 : 2.25;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    let previous = false;
    days.forEach((day, index) => {
      if (!day.state) { previous = false; return; }
      const px = x(index), py = y(measurement(day.state, type, metric));
      if (previous) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      previous = true;
    });
    ctx.stroke();
    if (type === 'scope') return;
    days.forEach((day, index) => {
      if (!day.state || days.length > 40 && index !== selectedIndex && days[index - 1]?.state && days[index + 1]?.state) return;
      ctx.beginPath();
      ctx.arc(x(index), y(measurement(day.state, type, metric)), selectedIndex === index ? 4 : 2.2, 0, 2 * Math.PI);
      ctx.fill();
    });
  }
  drawLine('scope', token('--chart-7'), true);
  drawLine('remaining', token('--chart-1'), false);
  context.fillStyle = token('--fg-secondary');
  context.textAlign = 'center';
  context.textBaseline = 'top';
  const ticks = days.length < 3 ? days.map((_, index) => index) : [0, Math.floor((days.length - 1) / 2), days.length - 1];
  for (const index of ticks) context.fillText(abbreviatedDate(days[index].date), x(index), bottom + 7);
}

const ROW = 'flex flex-wrap items-center gap-1.5';
const PAGING = 'flex flex-wrap items-center justify-end gap-1.5 tabular-nums';
const SUMMARY = 'min-w-0 rounded-lg border border-border-subtle bg-layer-1 p-[9px]';
const VALUE = 'mt-1 mb-0 text-xl font-semibold text-fg-primary tabular-nums [overflow-wrap:anywhere]';
const HEAD = 'h-auto p-1.5 text-start text-base font-semibold whitespace-normal text-fg-primary';
const ISSUE = 'flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 rounded-sm py-[3px] text-start font-semibold [overflow-wrap:anywhere] text-brand-fg';
const FORM_ERROR = 'rounded-md border border-danger-border bg-danger-subtle px-[13px] py-[11px] text-sm leading-[1.65] text-danger-fg';
