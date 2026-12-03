'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ListTodo, X } from 'lucide-react';
import {
  MILESTONE_READINESS_KINDS, MILESTONE_READINESS_LABELS, milestoneReadiness,
  type MilestoneReadinessKind,
} from '../../shared/milestone-readiness';
import type { Issue, Milestone, Project, WorkspaceSnapshot } from '../../shared/types';
import { dayNumber } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Toggle } from '@/src/components/ui/toggle';
import './schedule-milestone-review.css';

const reviewButton = 'h-auto min-h-8 min-w-0 whitespace-normal max-[560px]:min-h-11';
const reviewFilter = 'h-auto min-h-8 min-w-0 whitespace-normal data-[state=on]:border-brand data-[state=on]:bg-brand-subtle data-[state=on]:font-semibold max-[560px]:min-h-11';
const reviewNote = 'mt-1 mb-0 text-sm leading-normal text-fg-tertiary';

export const SCHEDULE_MILESTONE_REVIEW_ID = 'schedule-milestone-review';
const REVIEW_PAGE_SIZE = 8;
type ReadinessFilter = 'all' | MilestoneReadinessKind;

interface ScheduleMilestoneReviewProps {
  milestone: Milestone | undefined;
  project?: Project;
  issues: readonly Issue[];
  workflows: WorkspaceSnapshot['workflows'];
  busy: boolean;
  onClose: () => void;
  onLocateIssue: (id: string) => boolean;
  onOpenIssue: (id: string, opener: HTMLButtonElement) => void;
}

export function ScheduleMilestoneReview({ milestone, project, issues, workflows, busy, onClose, onLocateIssue, onOpenIssue }: ScheduleMilestoneReviewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [filter, setFilter] = useState<ReadinessFilter>('all');
  const [page, setPage] = useState(0);
  const readiness = useMemo(() => milestone && milestoneReadiness(milestone, new Map(issues.map(issue => [issue.id, issue])), { workflows }),
    [milestone, issues, workflows]);

  useEffect(() => { heading.current?.focus(); }, []);

  const rows = readiness?.rows ?? [];
  const filtered = filter === 'all' ? rows : rows.filter(row => row.kind === filter);
  const lastPage = Math.max(0, Math.ceil(filtered.length / REVIEW_PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * REVIEW_PAGE_SIZE;
  const unavailableCount = readiness?.counts.unavailable ?? 0;
  const total = rows.length + unavailableCount;
  const visibleFilters = readiness ? MILESTONE_READINESS_KINDS.filter(kind => readiness.counts[kind] || filter === kind) : [];

  function selectFilter(value: ReadinessFilter) {
    setFilter(value);
    setPage(0);
  }

  return <section id={SCHEDULE_MILESTONE_REVIEW_ID} className="schedule-milestone-review" aria-label="이정표 연결 업무">
    <header className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 tabIndex={-1} ref={heading} className="m-0 text-lg [overflow-wrap:anywhere]">{milestone?.title ?? '이정표를 찾을 수 없습니다.'}</h2>
        {milestone && <p className={reviewNote}>{project && `${project.key} · ${project.name} · `}이정표 날짜 <time dateTime={milestone.date}>{milestone.date}</time>
          {' · '}{milestone.status === 'reached' ? '달성' : '예정'}</p>}
      </div>
      <Button type="button" variant="ghost" size="icon" className="flex-none max-[560px]:size-11" onClick={onClose} aria-label="연결 업무 닫기"><X size={16} aria-hidden="true" /></Button>
    </header>
    {milestone && readiness && <>
      {total > 0 && <div className="my-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="연결 업무 일정 조건">
        <Toggle variant="outline" className={reviewFilter} pressed={filter === 'all'} onPressedChange={() => selectFilter('all')}>전체 {total.toLocaleString('ko-KR')}개</Toggle>
        {visibleFilters.map(kind => <Toggle key={kind} variant="outline" className={reviewFilter} data-kind={kind}
          pressed={filter === kind} onPressedChange={() => selectFilter(kind)}>
          {MILESTONE_READINESS_LABELS[kind]} {readiness.counts[kind].toLocaleString('ko-KR')}개
        </Toggle>)}
      </div>}
      {filtered.length > 0 && <ul className="schedule-milestone-review-list" aria-label="이정표 업무 목록" role="list">
        {filtered.slice(offset, offset + REVIEW_PAGE_SIZE).map(({ issue, kind, status }) => <li key={issue.id} data-kind={kind}>
          <div className="schedule-milestone-review-item">
            <h3><span className="issue-key">{issue.key}</span>{' '}{issue.title}</h3>
            <span className="schedule-milestone-review-kind">{MILESTONE_READINESS_LABELS[kind]}</span>
          </div>
          <dl className="schedule-milestone-review-data">
            {status.label !== MILESTONE_READINESS_LABELS[kind] && <div><dt>업무 상태</dt><dd>{status.label}</dd></div>}
            <div><dt>계획 종료일</dt><dd>{issue.endDate ? <time dateTime={issue.endDate}>{issue.endDate}</time> : '미정'}</dd></div>
            {kind === 'late' && issue.endDate && <div><dt>이정표와 차이</dt><dd>{(dayNumber(issue.endDate) - dayNumber(milestone.date)).toLocaleString('ko-KR')}일 초과 · 달력일</dd></div>}
          </dl>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" variant="ghost" className={reviewButton} disabled={busy} aria-label={`${issue.key} 상세 열기`}
              onClick={event => onOpenIssue(issue.id, event.currentTarget)}><ListTodo size={14} aria-hidden="true" />상세 열기</Button>
            <Button type="button" variant="ghost" className={reviewButton} disabled={busy} aria-label={`${issue.key} 간트 위치`}
              onClick={() => onLocateIssue(issue.id)}><CalendarDays size={14} aria-hidden="true" />간트 위치</Button>
          </div>
        </li>)}
      </ul>}
      {!total && <p className={reviewNote} role="status">연결된 업무가 없습니다.</p>}
      {unavailableCount > 0 && (filter === 'all' || filter === 'unavailable') && <p className={reviewNote} role="status">
        현재 프로젝트에서 확인할 수 없는 연결 업무가 {unavailableCount.toLocaleString('ko-KR')}개 있습니다.
      </p>}
      {total > 0 && !filtered.length && filter !== 'all' && (filter !== 'unavailable' || !unavailableCount) &&
        <p className={reviewNote} role="status">선택한 조건의 업무가 없습니다.</p>}
      {lastPage > 0 && <nav className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5 text-sm text-fg-tertiary" aria-label="이정표 업무 페이지">
        <span aria-live="polite">{offset + 1}–{Math.min(offset + REVIEW_PAGE_SIZE, filtered.length)} / {filtered.length.toLocaleString('ko-KR')}</span>
        <Button type="button" variant="ghost" className={reviewButton} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</Button>
        <Button type="button" variant="ghost" className={reviewButton} disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>다음</Button>
      </nav>}
    </>}
  </section>;
}
