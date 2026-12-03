'use client';

import { useId, type CSSProperties, type PointerEventHandler, type ReactNode } from 'react';
import { ListTree, LocateFixed, X } from 'lucide-react';
import type { GanttHierarchyFocus } from '../../shared/gantt-hierarchy-focus';
import { Button } from '@/src/components/ui/button';
import './gantt-hierarchy-focus.css';

interface GanttHierarchyFocusPanelProps {
  trace: GanttHierarchyFocus | null;
  outsideFilterCount: number;
  disabled: boolean;
  onClose: () => void;
  onLocate: () => void;
  onPointerDown: PointerEventHandler<HTMLButtonElement>;
  additionalActions?: ReactNode;
}

const count = (value: number) => `${value.toLocaleString('ko-KR')}개`;

export function GanttHierarchyFocusPanel({ trace, outsideFilterCount, disabled, onClose, onLocate, onPointerDown, additionalActions }: GanttHierarchyFocusPanelProps) {
  const headingId = useId();

  return <section className="gantt-hierarchy-focus my-2.5 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-lg border border-border-subtle bg-brand-subtle px-3 py-2.5 text-fg-primary" aria-labelledby={headingId}>
    <div className="min-w-0 flex-[1_1_240px]">
      <h2 id={headingId} className="m-0 flex items-center gap-1.5 text-md text-brand-fg"><ListTree size={16} aria-hidden="true" />하위 업무 일정</h2>
      {trace ? <div role="status">
        <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere]"><strong>{trace.anchor.key}</strong> · {trace.anchor.title}</p>
        {trace.depths.size > 0 ? <>
          <p className="mt-1 mb-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs tabular-nums">
            <span className="rounded-sm bg-surface-1 px-1.5 py-0.5">전체 {count(trace.depths.size)}</span>
            <span className="rounded-sm bg-surface-1 px-1.5 py-0.5">완료 {count(trace.doneCount)}</span>
            {trace.canceledCount > 0 && <span className="rounded-sm bg-surface-1 px-1.5 py-0.5">취소 {count(trace.canceledCount)}</span>}
            <span className="rounded-sm bg-surface-1 px-1.5 py-0.5">미정 {count(trace.unscheduledCount)}</span>
            {outsideFilterCount > 0 && <span className="rounded-sm bg-warning-subtle px-1.5 py-0.5 text-warning-fg">기존 보기 밖 {count(outsideFilterCount)}</span>}
          </p>
          <dl className="mt-1 mb-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs tabular-nums">
            <dt className="font-semibold">하위 업무 범위</dt>
            <dd className="m-0">{trace.span ? <>
              <time dateTime={trace.span.startDate}>{trace.span.startDate}</time>
              {' ~ '}
              <time dateTime={trace.span.endDate}>{trace.span.endDate}</time>
            </> : '계획 범위 미정'}</dd>
          </dl>
        </> : <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere]">하위 업무가 없습니다.</p>}
      </div> : <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere]" role="status">상위 업무를 찾을 수 없습니다.</p>}
    </div>
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {trace && <Button variant="outline" type="button" disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={onLocate}>
        <LocateFixed size={14} aria-hidden="true" />상위 업무로 이동
      </Button>}
      {additionalActions}
      <Button variant="ghost" type="button" disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={onClose}>
        <X size={14} aria-hidden="true" />하위 업무 일정 닫기
      </Button>
    </div>
  </section>;
}

export function GanttHierarchyFocusLabel({ issueId, trace }: { issueId: string; trace: GanttHierarchyFocus }) {
  if (issueId === trace.anchor.id) return <span className="gantt-hierarchy-focus-label" data-tier="anchor">상위 업무</span>;
  const depth = trace.depths.get(issueId);
  return depth === undefined ? null : <span className="gantt-hierarchy-focus-label">하위 {depth}단계</span>;
}

export function GanttHierarchySpan({ anchorKey, startDate, endDate, style }: {
  anchorKey: string;
  startDate: string;
  endDate: string;
  style: CSSProperties;
}) {
  const label = `${anchorKey} 하위 업무 일정 ${startDate} ~ ${endDate}`;
  return <span className="gantt-hierarchy-span" role="img" aria-label={label} title={label} style={style} />;
}
