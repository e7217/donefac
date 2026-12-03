'use client';

import { useId, type PointerEventHandler } from 'react';
import { LocateFixed, Network, X } from 'lucide-react';
import type { GanttDependencyFocus } from '../../shared/gantt-dependency-focus';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import './gantt-dependency-focus.css';

interface GanttDependencyFocusPanelProps {
  trace: GanttDependencyFocus | null;
  outsideFilterCount: number;
  disabled: boolean;
  teamBlockers?: {
    included: boolean;
    onChange: (included: boolean) => void;
    links: readonly { id: string; predecessorKey: string; successorKey: string }[];
  };
  onClose: () => void;
  onLocate: () => void;
  onPointerDown: PointerEventHandler<HTMLButtonElement>;
}

const count = (value: number) => `${value.toLocaleString('ko-KR')}개`;

export function GanttDependencyFocusPanel({ trace, outsideFilterCount, disabled, teamBlockers, onClose, onLocate, onPointerDown }: GanttDependencyFocusPanelProps) {
  const headingId = useId();

  return <section className="gantt-dependency-focus my-2.5 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-lg border border-brand-border bg-brand-subtle px-3 py-2.5 text-fg-primary" aria-labelledby={headingId}>
    <div className="min-w-0 flex-[1_1_240px]">
      <h2 id={headingId} className="m-0 flex items-center gap-1.5 text-md"><Network size={16} aria-hidden="true" />선후행 흐름</h2>
      {trace ? <div role="status">
        <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere]"><strong>{trace.anchor.key}</strong> · {trace.anchor.title}</p>
        <p className="mt-1 mb-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-secondary tabular-nums">
          <span className="rounded-sm bg-layer-2 px-1.5 py-0.5">선행 {count(trace.predecessorDepths.size)}</span>
          <span className="rounded-sm bg-layer-2 px-1.5 py-0.5">후행 {count(trace.successorDepths.size)}</span>
          {outsideFilterCount > 0 && <span className="rounded-sm bg-warning-subtle px-1.5 py-0.5 text-warning-fg">기존 보기 밖 {count(outsideFilterCount)}</span>}
        </p>
      </div> : <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere]" role="status">기준 업무를 찾을 수 없습니다.</p>}
      {trace && teamBlockers && <div className="mt-2 grid gap-1 text-sm">
        <label className="flex w-fit items-center gap-1.5"><Checkbox checked={teamBlockers.included} disabled={disabled} data-gantt-focus-control=""
          onCheckedChange={checked => teamBlockers.onChange(checked === true)} /> 프로젝트 간 차단 포함</label>
        {teamBlockers.included && (teamBlockers.links.length > 0 ? (
          <details>
            <summary><span className="gantt-focus-team-swatch" aria-hidden="true" />프로젝트 간 차단 {teamBlockers.links.length}건</summary>
            <ul className="m-0">{teamBlockers.links.map(({ id, predecessorKey, successorKey }) =>
              <li key={id}>{predecessorKey} → {successorKey}</li>)}</ul>
          </details>
        ) : <p className="m-0" role="status">이 흐름의 프로젝트 간 차단은 0건입니다.</p>)}
      </div>}
    </div>
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {trace && <Button variant="outline" type="button" disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={onLocate}>
        <LocateFixed size={14} aria-hidden="true" />기준 업무로 이동
      </Button>}
      <Button variant="ghost" type="button" disabled={disabled} data-gantt-focus-control="" onPointerDown={onPointerDown} onClick={onClose}>
        <X size={14} aria-hidden="true" />선후행 흐름 닫기
      </Button>
    </div>
  </section>;
}

export function GanttDependencyFocusLabel({ issueId, trace }: { issueId: string; trace: GanttDependencyFocus }) {
  if (issueId === trace.anchor.id) return <span className="gantt-dependency-focus-labels">
    <span data-direction="anchor">기준 업무</span>
  </span>;

  const predecessorDepth = trace.predecessorDepths.get(issueId);
  const successorDepth = trace.successorDepths.get(issueId);
  if (predecessorDepth === undefined && successorDepth === undefined) return null;

  return <span className="gantt-dependency-focus-labels">
    {predecessorDepth !== undefined && <span data-direction="predecessor">선행 {predecessorDepth}단계</span>}
    {successorDepth !== undefined && <span data-direction="successor">후행 {successorDepth}단계</span>}
  </span>;
}
