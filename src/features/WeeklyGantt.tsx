import { useState } from 'react';
import { CalendarRange, ChartNoAxesGantt, ChevronLeft, ChevronRight, Ellipsis, Plus, TriangleAlert } from 'lucide-react';
import type { FeatureProps, Issue } from '../../shared/types';
import { statusMeta } from '../../shared/workflow-helpers';
import { issueViewToday } from '../../shared/issue-view';
import { useIssueViewDate } from '../lib/use-issue-view-date';
import { Button } from '../components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { cn } from '../lib/utils';
import { dayNumber, isoDay } from './schedule-utils';

type Props = Pick<FeatureProps, 'data'> & {
  issues: Issue[];
  conflicts: number;
  busy: boolean;
  onDetails: (action?: 'analysis' | 'findings' | 'calendar') => void;
  onCreate: (opener: HTMLButtonElement) => void;
  onOpenIssue: (id: string, opener: HTMLElement) => void;
  onEdit: (issue: Issue, opener: HTMLButtonElement) => void;
  isWorking: (date: string) => boolean;
};

const shortDate = (date: string) => date.slice(5).replace('-', '.');
const weekdays = ['월', '화', '수', '목', '금', '토', '일'];

/** Compact projection of the same rows. Both the bar and an empty range open the versioned schedule editor. */
export function WeeklyGantt({ data, issues, conflicts, busy, onDetails, onCreate, onOpenIssue, onEdit, isWorking }: Props) {
  const today = useIssueViewDate(true) ?? issueViewToday();
  const day = dayNumber(today);
  const [week, setWeek] = useState<number>();
  const [onlyMissing, setOnlyMissing] = useState(false);
  const start = week ?? day - (day + 3) % 7;
  const days = weekdays.map((label, index) => {
    const date = isoDay(start + index);
    return { label, date, shade: date === today ? 'bg-selected' : !isWorking(date) ? 'bg-surface-2' : '' };
  });
  const missing = issues.filter(issue => !issue.startDate || !issue.endDate);
  const rows = onlyMissing ? missing : issues;
  const from = days[0].date, to = days[6].date;
  const statuses = new Map(rows.map(issue => [issue.status, statusMeta(data, issue.projectId, issue.status)]));
  return <section className="@container" aria-label="주간 간트">
    <div className="flex flex-wrap items-center gap-0.5">
      <Button size="icon" variant="ghost" aria-label="이전 주" className="h-11" onClick={() => setWeek(start - 7)}
        disabled={start < dayNumber('0000-01-01') + 7}><ChevronLeft/></Button>
      <strong aria-live="polite" className="text-md tabular-nums">{shortDate(from)} – {shortDate(to)}</strong>
      <Button size="icon" variant="ghost" aria-label="다음 주" className="h-11" onClick={() => setWeek(start + 7)}
        disabled={start + 13 > dayNumber('9999-12-31')}><ChevronRight/></Button>
      <Button variant="outline" className="ms-auto h-10 px-2" onClick={() => setWeek(undefined)}>오늘</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-10" aria-label="간트 동작 더 보기"><Ellipsis/></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onDetails()}><ChartNoAxesGantt/>상세 간트 · 일정 편집</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onDetails('calendar')}><CalendarRange/>월간 일정</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onDetails('analysis')}>일정 여유 분석</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button aria-label="업무 추가" title="업무 추가" className="h-10 px-3" disabled={busy} onClick={event => onCreate(event.currentTarget)}>
        <Plus/><span className="@max-[408px]:sr-only">업무 추가</span>
      </Button>
    </div>
    <div className="my-2 flex flex-wrap items-center gap-1 text-sm text-fg-secondary">
      <span className="me-auto">{from.slice(0,4)}년 {Number(from.slice(5,7))}월</span>
      <Button variant="ghost" className={cn('px-2', conflicts > 0 && 'bg-warning-subtle text-warning-fg')} onClick={() => onDetails('findings')}>
        <TriangleAlert className="size-3.5"/>일정 충돌 {conflicts}
      </Button>
      <Button variant={onlyMissing ? 'secondary' : 'ghost'} className="px-2" aria-pressed={onlyMissing}
        onClick={() => setOnlyMissing(value => !value)}>미정 {missing.length}</Button>
    </div>
    <div className="overflow-hidden rounded-lg border border-border-default bg-surface-1" role="region" aria-label="간트 차트">
      <div className="grid grid-cols-[clamp(100px,36%,152px)_1fr] border-b border-border-subtle bg-surface-2 text-sm text-fg-secondary">
        <span className="self-center px-2">업무 {rows.length}개</span>
        <div className="grid grid-cols-7">{days.map(({ label, date, shade }) =>
          <time dateTime={date} key={date} className={cn('grid justify-items-center border-s border-border-subtle py-1 tabular-nums', shade)}>
            {label}<strong className={cn('grid size-5 place-items-center', date === today && 'rounded-full bg-primary text-primary-foreground')}>{date.slice(-2)}</strong>
          </time>)}</div>
      </div>
      {rows.map(issue => {
        const { startDate, endDate } = issue;
        const status = statuses.get(issue.status)!;
        const scheduled = startDate && endDate;
        const left = startDate ? dayNumber(startDate) - start : 0;
        const right = endDate ? dayNumber(endDate) - start + 1 : 0;
        const visible = scheduled && left < 7 && right > 0;
        const label = scheduled ? `${startDate} – ${endDate}` : startDate ? `시작 ${startDate}` : endDate ? `종료 ${endDate}` : '날짜 지정';
        return <div key={issue.id} data-issue-id={issue.id}
          className="grid grid-cols-[clamp(100px,36%,152px)_1fr] border-b border-border-subtle last:border-0">
          <button type="button" className="grid min-h-14 min-w-0 content-center gap-0.5 px-2 text-start hover:bg-layer-1"
            title={issue.title} onClick={event => onOpenIssue(issue.id, event.currentTarget)}>
            <span className="flex items-center gap-1 text-xs text-fg-tertiary">
              <span aria-hidden="true" className="size-2 rounded-full" style={{ background: status.color }}/>{issue.key}
            </span>
            <strong className="truncate text-sm font-medium">{issue.title}</strong>
          </button>
          <button type="button" className="relative grid min-w-0 grid-cols-7 focus-visible:-outline-offset-2" disabled={busy}
            aria-label={`${issue.key} 일정과 연결 편집 · ${status.label} · ${label}`} title={`${issue.title} · ${status.label} · ${label}`}
            onClick={event => onEdit(issue, event.currentTarget)}>
            {days.map(({ date, shade }) => <span key={date} className={cn('border-s border-border-subtle', shade)}/>)}
            {visible ? <span className="absolute top-1/2 h-5 -translate-y-1/2 rounded-sm"
              style={{ background: status.color, left: `calc(${Math.max(left, 0) * 100 / 7}% + 2px)`,
                right: `calc(${(7 - Math.min(right, 7)) * 100 / 7}% + 2px)` }}/> :
              <span className="absolute inset-0 flex items-center justify-center gap-1 text-sm text-fg-secondary">
                {scheduled ? right <= 0 ? <><ChevronLeft size={14}/>{shortDate(endDate)} 종료</> : <>{shortDate(startDate)} 시작<ChevronRight size={14}/></>
                  : <><Plus size={14}/>{label}</>}
              </span>}
          </button>
        </div>;
      })}
      {!rows.length && <p className="p-5 text-center text-sm text-fg-tertiary">{onlyMissing ? '일정이 미정인 업무가 없습니다.' : '표시할 업무가 없습니다.'}</p>}
    </div>
    <div className="mt-4 flex flex-wrap justify-center gap-4 text-sm text-fg-secondary">
      {[...statuses.values()].map(status => <span key={status.id} className="inline-flex items-center gap-1.5">
        <span className="size-2 rounded-full" style={{ background: status.color }}/>{status.label}</span>)}
    </div>
  </section>;
}
