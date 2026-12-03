'use client';

import { useId, useMemo, useState, type PointerEvent } from 'react';
import { CalendarDays, Flag, Pencil, X } from 'lucide-react';
import type { Issue } from '../../shared/types';
import { classifyGanttDeadline, GANTT_DEADLINE_LABELS } from './gantt-deadline';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Toggle } from '@/src/components/ui/toggle';
import './gantt-deadlines.css';

const KIND_ORDER = { late: 0, missing: 1, within: 2 } as const;
const FILTERS = ['all', 'late', 'missing', 'within'] as const;
const PAGE_SIZE = 8;
type Filter = typeof FILTERS[number];

interface GanttDeadlinesProps {
  id: string;
  issues: readonly Issue[];
  onLocate: (issue: Issue, opener: HTMLButtonElement) => void;
  onEdit: (issue: Issue, opener: HTMLButtonElement) => void;
  onClose: () => void;
  disabled: boolean;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
}

export function GanttDeadlines({ id, issues, onLocate, onEdit, onClose, disabled, onPointerDown }: GanttDeadlinesProps) {
  const heading = useId();
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(0);
  const { entries, counts } = useMemo(() => {
    const counts = { all: 0, late: 0, missing: 0, within: 0 };
    const entries = issues.flatMap(issue => {
      const deadline = classifyGanttDeadline(issue);
      if (!deadline) return [];
      counts.all += 1;
      counts[deadline.kind] += 1;
      return [{ issue, deadline }];
    });
    entries.sort((before, after) => KIND_ORDER[before.deadline.kind] - KIND_ORDER[after.deadline.kind]
      || before.deadline.dueDate.localeCompare(after.deadline.dueDate)
      || before.issue.key.localeCompare(after.issue.key, 'ko-KR', { numeric: true })
      || before.issue.id.localeCompare(after.issue.id));
    return { entries, counts };
  }, [issues]);
  const filtered = filter === 'all' ? entries : entries.filter(entry => entry.deadline.kind === filter);
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * PAGE_SIZE;

  const actionClass = 'min-w-0 px-1.5 text-xs whitespace-normal text-brand-fg';
  return <Card id={id} role="region" className="gantt-deadlines my-4 gap-0 p-4 max-[560px]:p-3 max-[560px]:[&_button]:min-h-11" aria-labelledby={heading}>
    <header className="flex items-start justify-between gap-2">
      <div>
        <h2 id={heading} className="m-0 flex items-center gap-1.5 text-lg"><Flag size={17} className="text-brand-fg" aria-hidden="true" />목표 마감일 검토</h2>
        <p className="mt-1 mb-0 text-sm leading-normal text-fg-secondary">현재 간트에 표시된 업무의 목표 마감일과 계획 종료일을 비교합니다.</p>
      </div>
      <Button variant="ghost" size="icon" type="button" aria-label="목표 마감일 검토 닫기" data-gantt-focus-control=""
        onPointerDown={onPointerDown} onClick={onClose}>
        <X size={17} aria-hidden="true" />
      </Button>
    </header>
    <div className="my-3 grid grid-cols-4 gap-1.5 max-[560px]:grid-cols-2" role="group" aria-label="목표 마감일 상태">
      {FILTERS.map(value => <Toggle key={value} variant="outline" pressed={value === filter}
        className="h-auto min-h-10 min-w-0 justify-between gap-x-2 gap-y-1 py-1.5 text-start text-xs whitespace-normal [overflow-wrap:anywhere]"
        data-kind={value} data-gantt-focus-control="" onPointerDown={onPointerDown} onPressedChange={() => { setFilter(value); setPage(0); }}>
        <span>{value === 'all' ? '전체' : GANTT_DEADLINE_LABELS[value]}</span>{' '}
        <strong className="whitespace-nowrap">{counts[value].toLocaleString('ko-KR')}건</strong>
      </Toggle>)}
    </div>
    {filtered.length ? <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 max-[900px]:grid-cols-1" aria-label="목표 마감일이 있는 업무" role="list">
      {filtered.slice(offset, offset + PAGE_SIZE).map(({ issue, deadline }) => <li key={issue.id} className="flex min-w-0 flex-col rounded-md border border-border-subtle p-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="m-0 min-w-0 text-base [overflow-wrap:anywhere]">{issue.key} {issue.title}</h3>
          <span className="gantt-deadlines-kind" data-kind={deadline.kind}>{GANTT_DEADLINE_LABELS[deadline.kind]}</span>
        </div>
        <dl className="my-2 flex flex-wrap gap-x-3.5 gap-y-1 [&_dd]:ms-0 [&_dd]:mt-0.5 [&_dd]:mb-0 [&_dd]:text-sm [&_dd]:font-semibold [&_dd]:whitespace-nowrap [&_dt]:text-xs [&_dt]:text-fg-secondary">
          <div><dt>목표 마감일</dt><dd><time dateTime={deadline.dueDate}>{deadline.dueDate}</time></dd></div>
          <div><dt>계획 종료일</dt><dd>{deadline.endDate ? <time dateTime={deadline.endDate}>{deadline.endDate}</time> : '미정'}</dd></div>
          {deadline.kind === 'late' && deadline.delayDays !== null && <div>
            <dt>차이</dt><dd className="text-danger-fg">{deadline.delayDays.toLocaleString('ko-KR')}일 초과 · 달력일</dd>
          </div>}
        </dl>
        <div className="mt-auto flex flex-wrap items-center gap-1">
          <Button type="button" variant="ghost" className={actionClass} disabled={disabled} aria-label={`${issue.key} 목표 마감일로 이동`}
            data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={event => onLocate(issue, event.currentTarget)}>
            <CalendarDays size={14} aria-hidden="true" />마감일로 이동
          </Button>
          <Button type="button" variant="ghost" className={actionClass} disabled={disabled} aria-label={`${issue.key} 목표 마감일 수정`}
            data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={event => onEdit(issue, event.currentTarget)}>
            <Pencil size={14} aria-hidden="true" />마감일 수정
          </Button>
        </div>
      </li>)}
    </ul> : <p className="mt-1 mb-0 text-sm leading-normal text-fg-secondary" role="status">{counts.all ? '선택한 상태의 업무가 없습니다.' : '표시된 업무에 목표 마감일이 없습니다.'}</p>}
    {lastPage > 0 && <nav className="mt-1.5 flex flex-wrap items-center justify-end gap-1 text-xs text-fg-secondary" aria-label="목표 마감일 검토 페이지">
      <span aria-live="polite">{offset + 1}–{Math.min(offset + PAGE_SIZE, filtered.length)} / {filtered.length.toLocaleString('ko-KR')}</span>
      <Button type="button" variant="ghost" className={actionClass} aria-label="목표 마감일 이전 페이지" disabled={currentPage === 0}
        data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={() => setPage(currentPage - 1)}>이전</Button>
      <Button type="button" variant="ghost" className={actionClass} aria-label="목표 마감일 다음 페이지" disabled={currentPage === lastPage}
        data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={() => setPage(currentPage + 1)}>다음</Button>
    </nav>}
  </Card>;
}
