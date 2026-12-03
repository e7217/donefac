'use client';

import { useId, useState, type RefObject } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import type { FeatureProps, Issue, WorkflowStatus } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import './issue-board-capacity.css';

const coarseTarget = 'max-[560px]:min-h-11 pointer-coarse:min-h-11';

export interface BoardStatusCapacity {
  status: WorkflowStatus;
  limit: number;
  issues: Issue[];
}

type OpenCapacity = (statusId: string, opener: HTMLButtonElement) => void;

export function BoardCapacitySummary({ columns, open }: { columns: BoardStatusCapacity[]; open: OpenCapacity }) {
  const over = columns.filter(column => column.issues.length > column.limit);
  if (!over.length) return null;
  return <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border border-danger-border bg-danger-subtle px-2.5 py-2 text-sm text-danger-fg"
    role="region" aria-label="보드 한도 초과">
    <span className="inline-flex items-center gap-1.5 font-semibold"><TriangleAlert size={15} aria-hidden="true" />한도 초과</span>
    {over.map(({ status, issues, limit }) => <Button type="button" key={status.id} variant="outline"
      className={`h-auto min-h-8 max-w-full min-w-0 border-danger-border py-1 whitespace-normal [overflow-wrap:anywhere] text-inherit hover:border-danger-border ${coarseTarget}`}
      aria-label={`${status.label} 한도 초과 업무 보기`} onClick={event => open(status.id, event.currentTarget)}>
      <strong className="min-w-0">{status.label}</strong> {`${(issues.length - limit).toLocaleString()}개 초과`}
    </Button>)}
  </div>;
}

export function BoardCapacityNote({ value, visible, open }: { value: BoardStatusCapacity; visible: number; open: OpenCapacity }) {
  const { status, issues, limit } = value;
  const excess = issues.length - limit;
  if (excess < 0 && visible >= issues.length) return null;
  return <div className="-mt-1.5 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm bg-layer-2 px-1.5 py-1 text-xs text-fg-secondary data-[limit-state=at]:bg-warning-subtle data-[limit-state=at]:text-warning-fg data-[limit-state=over]:bg-danger-subtle data-[limit-state=over]:text-danger-fg" data-limit-state={excess > 0 ? 'over' : excess === 0 ? 'at' : 'under'}>
    {excess >= 0 && <strong>{excess === 0 ? '한도 도달' : `${excess.toLocaleString()}개 초과`}</strong>}
    {visible < issues.length && <>
      <span>표시 {visible.toLocaleString()}개</span>
      <Button type="button" variant="link" size="xs" className={`px-1 text-inherit underline ${coarseTarget}`} aria-label={`${status.label} 전체 업무 보기`}
        onClick={event => open(status.id, event.currentTarget)}>전체 업무 보기</Button>
    </>}
  </div>;
}

const pageSize = 25;

export function BoardCapacityDetails({ value, visibleIds, users, heading, openIssue, close }: {
  value: BoardStatusCapacity;
  visibleIds: ReadonlySet<string>;
  users: FeatureProps['data']['users'];
  heading: RefObject<HTMLHeadingElement | null>;
  openIssue: (id: string, source: { opener: HTMLElement; fallback: HTMLElement | null }) => void;
  close: () => void;
}) {
  const headingId = useId();
  const { status, issues, limit } = value;
  const [offset, setOffset] = useState(0);
  const start = Math.min(offset, Math.max(0, Math.floor((issues.length - 1) / pageSize) * pageSize));
  const end = Math.min(start + pageSize, issues.length);
  const visible = issues.reduce((count, issue) => count + Number(visibleIds.has(issue.id)), 0);
  const names = new Map(users.map(user => [user.id, user.name]));

  return <Card role="region" className="mb-3 min-w-0 gap-0 px-[clamp(10px,3vw,16px)] py-3" aria-labelledby={headingId}>
    <header className="flex items-start justify-between gap-2.5">
      <div>
        <h2 tabIndex={-1} id={headingId} ref={heading} className="m-0 mb-1 text-lg [overflow-wrap:anywhere]">{status.label} 한도 업무</h2>
        <p className="m-0 text-sm text-fg-secondary">프로젝트 전체 {issues.length.toLocaleString()}개 · 한도 {limit.toLocaleString()}개
          {visible < issues.length && ` · 현재 보드 필터 밖 ${(issues.length - visible).toLocaleString()}개`}</p>
      </div>
      <Button type="button" variant="ghost" className="shrink-0" aria-label="한도 업무 닫기" onClick={close}><X aria-hidden="true" />닫기</Button>
    </header>
    {issues.length ? <ul className="mt-2 mb-0 grid list-none p-0" aria-label={`${status.label} 프로젝트 전체 업무`}>
      {issues.slice(start, end).map(issue => <li key={issue.id}
        className="grid grid-cols-[minmax(0,1fr)_minmax(70px,0.4fr)_auto] items-center gap-x-2 border-t border-border-subtle py-1.5 text-sm *:[overflow-wrap:anywhere]">
        <Button type="button" variant="link" aria-label={`${issue.key} ${issue.title}`}
          className={`grid h-auto min-h-[38px] w-full justify-stretch gap-0.5 px-0 py-1.5 text-left text-sm whitespace-normal hover:no-underline [&:hover_strong]:underline ${coarseTarget}`}
          onClick={event => openIssue(issue.id, { opener: event.currentTarget, fallback: heading.current })}>
          <small className="text-fg-secondary">{issue.key}</small><strong>{issue.title}</strong>
        </Button>
        <span>{issue.assigneeId ? names.get(issue.assigneeId) || '담당자 확인 불가' : '미배정'}</span>
        {!visibleIds.has(issue.id) && <span className="rounded-sm bg-warning-subtle px-1 py-0.5 text-xs whitespace-nowrap text-warning-fg">필터 밖</span>}
      </li>)}
    </ul> : <p className="text-sm text-fg-secondary">이 상태의 업무가 없습니다.</p>}
    {issues.length > pageSize && <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <small className="mr-auto">{start + 1}–{end} / {issues.length}</small>
      <Button type="button" variant="ghost" aria-label="한도 업무 이전 페이지" disabled={start === 0} onClick={() => setOffset(start - pageSize)}>이전</Button>
      <Button type="button" variant="ghost" aria-label="한도 업무 다음 페이지" disabled={end >= issues.length} onClick={() => setOffset(end)}>다음</Button>
    </div>}
  </Card>;
}
