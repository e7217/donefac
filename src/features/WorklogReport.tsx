'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CalendarDays, Clock3, RefreshCw } from 'lucide-react';
import type { FeatureProps, ProjectWorklogReport } from '../../shared/types';
import { isCalendarDate } from '../../shared/calendar';
import { api } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { formatWorklogMinutes } from '../lib/worklogs';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { cn } from '@/src/lib/utils';
import { REPORT_CARD, REPORT_ERROR, REPORT_H2 } from './report-styles';

type WorklogQuery = Pick<ProjectWorklogReport, 'startDate' | 'endDate' | 'authorId'>;

function localDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function thisWeek(): WorklogQuery {
  const today = new Date();
  const monday = new Date(today);
  monday.setDate(today.getDate() - (today.getDay() + 6) % 7);
  return { startDate: localDate(monday), endDate: localDate(today), authorId: null };
}

function sameQuery(left: WorklogQuery, right: WorklogQuery): boolean {
  return left.startDate === right.startDate && left.endDate === right.endDate && left.authorId === right.authorId;
}

function queryError(query: WorklogQuery): string {
  if (!isCalendarDate(query.startDate) || !isCalendarDate(query.endDate)) {
    return '올바른 시작일과 종료일을 입력하세요.';
  }
  const days = (Date.parse(`${query.endDate}T00:00:00Z`) - Date.parse(`${query.startDate}T00:00:00Z`)) / 86_400_000 + 1;
  return days < 1 || days > 92 ? '기간은 시작일과 종료일을 포함해 1~92일로 지정하세요.' : '';
}

function weekday(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('ko-KR', { weekday: 'short', timeZone: 'UTC' });
}

export function WorklogReport(props: FeatureProps) {
  return <ProjectWorklogReportView key={`${props.projectId}:${props.actorId}`} {...props} />;
}

function ProjectWorklogReportView({ data, projectId, actorId, openIssue }: FeatureProps) {
  const [initial] = useState(thisWeek);
  const [query, setQuery] = useState<WorklogQuery>(initial);
  const [baselineQuery, setBaselineQuery] = useState<WorklogQuery>(initial);
  const [report, setReport] = useState<ProjectWorklogReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const request = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const dirtyRef = useRef(false);
  const validProject = data.projects.some(project => project.id === projectId);
  const dirty = !sameQuery(query, baselineQuery);
  const validation = queryError(query);
  const authorName = (id: string) => data.users.find(user => user.id === id)?.name || `알 수 없는 작성자 (${id})`;

  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  const load = useCallback(async (input: WorklogQuery) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const currentSequence = ++sequence.current;
    setLoading(true);
    setError('');
    const parameters = new URLSearchParams({ startDate: input.startDate, endDate: input.endDate });
    if (input.authorId) parameters.set('authorId', input.authorId);
    try {
      const result = await api<ProjectWorklogReport>(
        `/projects/${encodeURIComponent(projectId)}/worklog-report?${parameters}`,
        { signal: controller.signal, headers: { 'X-Actor-Id': actorId } },
      );
      if (active.current && !controller.signal.aborted && sequence.current === currentSequence) {
        setReport(result);
        setBaselineQuery({ startDate: result.startDate, endDate: result.endDate, authorId: result.authorId });
      }
    } catch (cause) {
      if (active.current && !controller.signal.aborted && sequence.current === currentSequence) {
        const message = cause instanceof Error ? cause.message : '작업 시간 보고서를 불러오지 못했습니다.';
        setError(`${message} 입력한 조건과 이전 조회 결과는 유지됩니다.`);
      }
    } finally {
      if (active.current && !controller.signal.aborted && sequence.current === currentSequence) setLoading(false);
    }
  }, [projectId, actorId]);

  useEffect(() => {
    let cancelled = false;
    active.current = true;
    if (validProject) queueMicrotask(() => { if (!cancelled) void load(initial); });
    return () => {
      cancelled = true;
      active.current = false;
      request.current?.abort();
    };
  }, [validProject, initial, load]);

  const resetDraft = useCallback(() => {
    // Accepted navigation may leave this component mounted. Cancel its old query too.
    sequence.current++;
    request.current?.abort();
    setLoading(false);
    setQuery({ ...baselineQuery });
    setError('');
    dirtyRef.current = false;
  }, [baselineQuery]);

  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented || !dirtyRef.current) return;
      if (!window.confirm('입력 중인 작업 시간 조회 조건을 버리고 이동할까요?')) event.preventDefault();
      else afterAcceptedNavigation(event, resetDraft);
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('donefac:navigate', navigate);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', navigate);
      window.removeEventListener('beforeunload', unload);
    };
  }, [resetDraft]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (validProject && !validation) void load({ ...query });
  }

  if (!validProject) {
    return <section className={ROOT}><p>프로젝트를 선택하면 기록된 작업 시간을 확인할 수 있습니다.</p></section>;
  }

  const changedSinceDisplay = report && !sameQuery(query, report);
  const peakMinutes = report ? Math.max(0, ...report.days.map(day => day.minutes)) : 0;

  const table = (caption: string, header: [string, string, string], body: ReactNode) => <Table containerClassName={TABLE_SCROLL} className="text-left text-base">
    <caption className="sr-only">{caption}</caption>
    <TableHeader><TableRow className="hover:bg-transparent">{header.map(label =>
      <TableHead scope="col" key={label} className={cn(CELL, 'sticky top-0 z-[1] h-auto bg-layer-1 text-base font-medium whitespace-nowrap text-fg-tertiary')}>{label}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{body}</TableBody>
  </Table>;
  const rowHeader = cn(CELL, 'h-auto text-base font-medium whitespace-normal [overflow-wrap:anywhere] text-fg-primary');

  return (
    <section className={ROOT} aria-label="작업 시간 보고서">
      <form className={cn(REPORT_CARD, 'p-[1.4rem] max-[620px]:p-4')} aria-label="작업 시간 조회 조건" onSubmit={submit}>
        <div className={HEADING}>
          <h2 className={cn(REPORT_H2, 'flex items-center gap-2')}><Clock3 size={19} />기록된 작업 시간</h2>
          <Button type="button" variant="ghost" onClick={() => setQuery(previous => ({ ...thisWeek(), authorId: previous.authorId }))}>
            <CalendarDays />이번 주
          </Button>
        </div>
        <p className="mt-[.65rem] mb-4 text-sm text-fg-tertiary">작업 기록에 입력한 날짜를 기준으로 합산합니다. 시작일과 종료일을 포함해 최대 92일까지 조회할 수 있습니다.</p>
        <div className="grid grid-cols-3 gap-4 max-[620px]:grid-cols-1 max-[620px]:gap-[.7rem]">
          <label className="text-sm">시작일<Input className="mt-[.35rem]" type="date" required aria-label="작업 시간 시작일" value={query.startDate} onChange={event => setQuery(previous => ({ ...previous, startDate: event.target.value }))} /></label>
          <label className="text-sm">종료일<Input className="mt-[.35rem]" type="date" required aria-label="작업 시간 종료일" value={query.endDate} onChange={event => setQuery(previous => ({ ...previous, endDate: event.target.value }))} /></label>
          <label className="text-sm">작성자<NativeSelect wrapperClassName="mt-[.35rem] w-full" aria-label="작업 시간 작성자" value={query.authorId ?? ''} onChange={event => setQuery(previous => ({ ...previous, authorId: event.target.value || null }))}>
            <option value="">모든 작성자</option>
            {query.authorId && !data.users.some(user => user.id === query.authorId) && <option value={query.authorId}>{authorName(query.authorId)}</option>}
            {data.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
          </NativeSelect></label>
        </div>
        <div className="mt-[1.1rem] flex items-center justify-between gap-4 max-[620px]:flex-col max-[620px]:items-stretch">
          <span className={cn('text-sm text-fg-tertiary', validation && 'text-danger-fg')} aria-live="polite">
            {validation || (changedSinceDisplay ? '조건이 변경되었습니다. 조회하면 아래 결과를 갱신합니다.' : '최신 작업 기록은 조회 버튼을 눌러 갱신하세요.')}
          </span>
          <Button type="submit" disabled={Boolean(validation)} aria-label="작업 시간 조회">
            <RefreshCw className={loading ? 'spin' : undefined} />작업 시간 조회
          </Button>
        </div>
      </form>
      {error && <p className={REPORT_ERROR} role="alert">{error}</p>}
      <div className="min-h-7 pt-[.4rem] text-sm text-fg-tertiary" role="status" aria-live="polite">{loading ? '작업 시간을 집계하는 중…' : ''}</div>

      {report && <section aria-label="작업 시간 조회 결과" aria-busy={loading}>
        <div className="worklog-report-result-heading mt-[.4rem] mb-4 flex items-start justify-between gap-4 max-[620px]:flex-col max-[620px]:items-stretch">
          <div><h2 className={REPORT_H2}>조회 결과</h2><p className="mt-[.35rem] mb-0 text-sm text-fg-tertiary"><time dateTime={report.startDate}>{report.startDate}</time> ~ <time dateTime={report.endDate}>{report.endDate}</time> · {report.authorId ? authorName(report.authorId) : '모든 작성자'}</p></div>
          {changedSinceDisplay && <span className="rounded-md border border-warning-border bg-warning-subtle px-[.6rem] py-[.3rem] text-sm text-warning-fg max-[620px]:self-start">이전 조건의 결과</span>}
        </div>
        <div className="mb-[1.2rem] grid grid-cols-4 gap-[.85rem] max-[1050px]:grid-cols-2 max-[620px]:gap-[.6rem]">
          <article className={STAT}><span className={STAT_LABEL}>기록된 시간</span><strong className={STAT_VALUE}>{formatWorklogMinutes(report.minutes)}</strong></article>
          <article className={STAT}><span className={STAT_LABEL}>작업 기록</span><strong className={STAT_VALUE}>{report.entryCount.toLocaleString('ko-KR')}<small className={STAT_UNIT}>건</small></strong><small className={STAT_NOTE}>선택한 기간의 기록</small></article>
          <article className={STAT}><span className={STAT_LABEL}>작성자</span><strong className={STAT_VALUE}>{report.byAuthor.length.toLocaleString('ko-KR')}<small className={STAT_UNIT}>명</small></strong><small className={STAT_NOTE}>시간을 기록한 작성자</small></article>
          <article className={STAT}><span className={STAT_LABEL}>업무</span><strong className={STAT_VALUE}>{report.byIssue.length.toLocaleString('ko-KR')}<small className={STAT_UNIT}>개</small></strong><small className={STAT_NOTE}>시간이 기록된 업무</small></article>
        </div>
        {report.entryCount === 0 && <div className="mb-[1.2rem] flex items-center gap-[.6rem] rounded-lg bg-layer-1 px-4 py-[.9rem] text-fg-tertiary"><Clock3 size={20} /><p className="m-0">선택한 조건에 해당하는 작업 기록이 없습니다.</p></div>}

        <section className={cn(REPORT_CARD, 'mb-[1.2rem]')} aria-label="날짜별 작업 시간">
          <div className={cn(HEADING, SECTION_PAD)}><h2 className={REPORT_H2}>날짜별 작업 시간</h2><span className={HEADING_NOTE}>작업일 기준</span></div>
          {table('조회 기간의 날짜별 기록 시간과 건수', ['날짜', '기록된 시간', '기록 건수'], report.days.map(day => <TableRow key={day.date} className={ROW}>
            <TableHead scope="row" className={rowHeader}><time dateTime={day.date}>{day.date}</time><span className="ml-[.6rem] text-sm text-fg-tertiary">{weekday(day.date)}</span></TableHead>
            <TableCell className={NUMBER}><div className="flex items-center gap-4 max-[620px]:gap-0"><span className="min-w-24">{formatWorklogMinutes(day.minutes)}</span>
              <div className="h-[7px] w-[min(260px,22vw)] overflow-hidden rounded-sm bg-layer-2 max-[620px]:hidden" aria-hidden="true"><span className="block h-full rounded-[inherit] bg-chart-1" style={{ width: `${peakMinutes ? day.minutes / peakMinutes * 100 : 0}%` }} /></div></div></TableCell>
            <TableCell className={NUMBER}>{day.entries.toLocaleString('ko-KR')}건</TableCell>
          </TableRow>))}
        </section>

        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] items-start gap-4 max-[1050px]:grid-cols-1">
          <section className={REPORT_CARD} aria-label="작성자별 작업 시간">
            <div className={cn(HEADING, SECTION_PAD)}><h2 className={REPORT_H2}>작성자별 작업 시간</h2><span className={HEADING_NOTE}>{report.byAuthor.length.toLocaleString('ko-KR')}명</span></div>
            {report.byAuthor.length === 0 ? <p className={NO_ROWS}>작성자별 기록이 없습니다.</p> : table('작성자별 기록 시간과 건수', ['작성자', '기록된 시간', '기록 건수'],
              report.byAuthor.map(item => <TableRow key={item.authorId} className={ROW}><TableHead scope="row" className={rowHeader}>{authorName(item.authorId)}</TableHead>
                <TableCell className={NUMBER}>{formatWorklogMinutes(item.minutes)}</TableCell><TableCell className={NUMBER}>{item.entries.toLocaleString('ko-KR')}건</TableCell></TableRow>))}
          </section>
          <section className={REPORT_CARD} aria-label="업무별 작업 시간">
            <div className={cn(HEADING, SECTION_PAD)}><h2 className={REPORT_H2}>업무별 작업 시간</h2><span className={HEADING_NOTE}>{report.byIssue.length.toLocaleString('ko-KR')}개</span></div>
            {report.byIssue.length === 0 ? <p className={NO_ROWS}>업무별 기록이 없습니다.</p> : table('업무별 기록 시간과 건수', ['업무', '기록된 시간', '기록 건수'],
              report.byIssue.map(item => <TableRow key={item.issueId} className={ROW}>
                <TableHead scope="row" className={rowHeader}>{item.deleted
                  ? <span className={ISSUE}><span className="text-sm text-fg-tertiary">{item.key}</span><strong className={ISSUE_TITLE}>{item.title}</strong><small className="text-sm text-fg-tertiary">삭제된 업무</small></span>
                  : <button type="button" className={cn(ISSUE, 'group text-brand-fg')} onClick={() => openIssue(item.issueId)} aria-label={`${item.key} ${item.title} 업무 열기`}>
                    <span className="text-sm text-fg-tertiary">{item.key}</span><strong className={cn(ISSUE_TITLE, 'group-hover:underline')}>{item.title}</strong></button>}</TableHead>
                <TableCell className={NUMBER}>{formatWorklogMinutes(item.minutes)}</TableCell><TableCell className={NUMBER}>{item.entries.toLocaleString('ko-KR')}건</TableCell>
              </TableRow>))}
          </section>
        </div>
      </section>}
    </section>
  );
}

const ROOT = 'text-base leading-[1.55] text-fg-primary';
const HEADING = 'flex items-center justify-between gap-4';
const HEADING_NOTE = 'text-sm text-fg-tertiary';
const SECTION_PAD = 'px-[1.2rem] py-[1.1rem]';
const STAT = cn(REPORT_CARD, 'flex flex-col items-start gap-[.4rem] px-[1.2rem] py-[1.1rem] max-[620px]:p-[.9rem]');
const STAT_LABEL = 'text-sm text-fg-secondary';
const STAT_VALUE = 'text-3xl leading-[1.4] font-semibold [overflow-wrap:anywhere] text-fg-primary max-[620px]:text-2xl';
const STAT_UNIT = 'ml-[.3rem] text-sm font-normal text-fg-tertiary';
const STAT_NOTE = 'text-sm font-normal text-fg-tertiary';
const TABLE_SCROLL = 'max-h-[420px] overflow-auto border-t border-border-subtle';
const CELL = 'px-4 py-[.7rem] align-middle last:text-right max-[620px]:px-[.7rem] max-[620px]:py-[.65rem]';
const NUMBER = cn(CELL, 'tabular-nums whitespace-nowrap');
const ROW = 'last:border-b-0 hover:bg-transparent';
const NO_ROWS = 'm-0 px-[1.2rem] pb-[1.2rem] text-sm text-fg-tertiary';
const ISSUE = 'flex max-w-full flex-col items-start gap-[.15rem] p-0 text-left';
const ISSUE_TITLE = 'text-base font-medium [overflow-wrap:anywhere]';
