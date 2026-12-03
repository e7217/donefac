'use client';

import { useId, useMemo, useState } from 'react';
import type { ProjectWorkloadRow, User } from '../../shared/types';
import { formatWorklogMinutes } from '../lib/worklogs';
import { Button } from '@/src/components/ui/button';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';
import { workloadStyles as ws } from './workload-styles';

const PAGE_SIZE = 8;
const countFormat = new Intl.NumberFormat('ko-KR');
const nameOrder = new Intl.Collator('ko');

type OverloadSelection = { userId: string; date: string };
type Props = {
  rows: readonly ProjectWorkloadRow[];
  users: ReadonlyMap<string, User>;
  selected: OverloadSelection | null;
  onSelect: (value: OverloadSelection, opener: HTMLButtonElement) => void;
};

export function WorkloadOverloadList({ rows, users, selected, onSelect }: Props) {
  const heading = useId();
  const [page, setPage] = useState(0);
  const overloads = useMemo(() => {
    const entries: Array<OverloadSelection & { name: string; excess: number }> = [];
    for (const row of rows) {
      const user = users.get(row.userId);
      if (!user) continue;
      for (const day of row.days) {
        const excess = day.scheduledMinutes - day.availableMinutes;
        if (excess > 0) entries.push({ userId: row.userId, date: day.date, name: user.name, excess });
      }
    }
    return entries.sort((a, b) => b.excess - a.excess || a.date.localeCompare(b.date) ||
      nameOrder.compare(a.name, b.name) || a.userId.localeCompare(b.userId));
  }, [rows, users]);

  if (overloads.length === 0) return null;
  const lastPage = Math.ceil(overloads.length / PAGE_SIZE) - 1;
  const currentPage = Math.min(page, lastPage);
  const first = currentPage * PAGE_SIZE;
  const last = Math.min(first + PAGE_SIZE, overloads.length);

  return <section className="my-2.5 min-w-0 rounded-md border border-border-subtle px-3 py-2.5" aria-labelledby={heading}>
    <div className={ws.sectionHeading}>
      <h3 id={heading}>초과 일정</h3>
      <span className="text-xs text-fg-tertiary tabular-nums">{countFormat.format(overloads.length)}건</span>
    </div>
    <ul role="list" className="mt-2 mb-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,275px),1fr))] gap-1 p-0">
      {overloads.slice(first, last).map(({ userId, date, name, excess }) => {
        const formattedExcess = formatWorklogMinutes(excess);
        return <li key={`${userId}:${date}`}>
          {/* 44px entries: the list is the touch path to an overloaded cell on narrow screens. */}
          <Toggle variant="outline" className={entry}
            aria-label={`${date} ${name} 초과 ${formattedExcess}`}
            pressed={selected?.userId === userId && selected.date === date}
            onClick={event => onSelect({ userId, date }, event.currentTarget)}>
            <time dateTime={date} className="text-fg-tertiary tabular-nums max-[400px]:col-span-full max-[400px]:text-xs">{date}</time>
            <strong className="[overflow-wrap:anywhere]">{name}</strong>
            <span className="text-danger-fg">초과 {formattedExcess}</span>
          </Toggle>
        </li>;
      })}
    </ul>
    {lastPage > 0 && <div className={ws.pageActions} role="group" aria-label="초과 일정 페이지">
      <span aria-live="polite">{countFormat.format(first + 1)}~{countFormat.format(last)}</span>
      <Button variant="ghost" className="min-h-11" type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</Button>
      <Button variant="ghost" className="min-h-11" type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>다음</Button>
    </div>}
  </section>;
}

const entry = cn('grid h-auto min-h-11 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 whitespace-normal rounded-sm border-border-subtle bg-layer-1 px-2 py-1.5 text-left text-sm font-normal text-fg-primary',
  'hover:border-brand hover:bg-layer-1 hover:text-fg-primary max-[400px]:grid-cols-[minmax(0,1fr)_auto] max-[400px]:gap-x-2 max-[400px]:gap-y-1',
  'data-[state=on]:border-brand data-[state=on]:bg-danger-subtle data-[state=on]:text-fg-primary');
