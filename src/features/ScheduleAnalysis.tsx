'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChartNoAxesCombined, LocateFixed, X } from 'lucide-react';
import type { ProjectScheduleAnalysis } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import './schedule-analysis.css';

const linkButton = 'h-auto min-h-7.5 min-w-0 justify-start gap-1.5 p-0 text-left';
const notice = 'my-2 rounded-sm bg-warning-subtle px-2.5 py-2 text-sm leading-normal text-warning-fg';
const help = 'my-2.5 text-sm leading-normal text-fg-secondary';

const PAGE_SIZE = 8;

interface ScheduleAnalysisProps {
  id: string;
  analysis: ProjectScheduleAnalysis | null;
  error: string;
  onClose: () => void;
  openIssue: (issueId: string) => void;
  canLocateIssue: (issueId: string) => boolean;
  onLocateIssue: (issueId: string) => void;
  onLocateFinish: (date: string) => void;
}

export function ScheduleAnalysis({
  id, analysis, error, onClose, openIssue, canLocateIssue, onLocateIssue, onLocateFinish,
}: ScheduleAnalysisProps) {
  const heading = useId();
  const tasks = useMemo(() => analysis ? [...analysis.tasks].sort((a, b) =>
    a.slackDays - b.slackDays || a.earlyStart.localeCompare(b.earlyStart) || a.key.localeCompare(b.key, 'ko', { numeric: true }),
  ) : [], [analysis]);
  const criticalCount = tasks.filter(task => task.critical).length;
  const finish = analysis?.projectedFinish;

  return <Card id={id} role="region" className="gantt-analysis my-4 block p-4 max-[480px]:p-3" aria-labelledby={heading}>
    <header className="flex items-start justify-between gap-2.5">
      <div>
        <h2 id={heading} className="m-0 flex items-center gap-1.5 text-lg"><ChartNoAxesCombined size={17} className="text-(--gantt-analysis-accent)" aria-hidden="true" />일정 여유 분석</h2>
        <p className="mt-1 mb-0 text-sm leading-normal text-fg-secondary">저장된 날짜와 업무 연결을 기준으로 프로젝트 전체를 계산합니다.</p>
      </div>
      <Button variant="ghost" size="icon" type="button" aria-label="일정 여유 분석 닫기" onClick={onClose}><X size={17} aria-hidden="true" /></Button>
    </header>
    {error && <p className={notice} role="alert">{error}</p>}
    {analysis && <>
      <dl className="mt-3.5 mb-2 grid grid-cols-3 gap-2 max-[480px]:grid-cols-2 [&>div]:rounded-md [&>div]:border [&>div]:border-border-subtle [&>div]:bg-layer-1 [&>div]:px-2.5 [&>div]:py-2 max-[480px]:[&>div:first-child]:col-span-full [&_dd]:ms-0 [&_dd]:mt-1 [&_dd]:mb-0 [&_dd]:text-lg [&_dd]:font-semibold [&_dd]:text-fg-primary [&_dt]:text-xs [&_dt]:text-fg-secondary">
        <div><dt>예상 완료일</dt><dd>{finish ? <Button variant="link" className={`${linkButton} min-h-6 text-lg font-semibold`} type="button" aria-label={`${finish} 예상 완료일의 간트 위치로 이동`} onClick={() => onLocateFinish(finish)}>
          <time dateTime={finish}>{finish}</time><LocateFixed size={14} aria-hidden="true" />
        </Button> : '계산할 일정 없음'}</dd></div>
        <div><dt>여유 0근무일</dt><dd>{criticalCount.toLocaleString('ko-KR')}개</dd></div>
        <div><dt>분석한 업무</dt><dd>{tasks.length.toLocaleString('ko-KR')}개</dd></div>
      </dl>
      {analysis.partial && <p className={notice} role="status">
        {finish ? '표시한 완료일은 분석할 수 있는 업무의 예상 완료일입니다.' : '현재 입력으로 예상 완료일을 계산할 수 없습니다.'}
        {' '}아래에서 제외 사유를 확인하세요.
      </p>}
      {analysis.warnings.length > 0 && <ul className={`${notice} pl-7`} aria-label="일정 여유 분석 참고">
        {analysis.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>}
      {tasks.length > 0 ? <>
        <p className={help}>여유가 0근무일인 업무가 늦어지면 예상 완료일도 밀립니다. 보라색 테두리와 실선은 완료일에 영향을 주는 업무와 연결을 표시하며, 막대는 저장된 날짜에 그립니다.</p>
        <PagedAnalysisList title="업무별 여유" items={tasks} render={task => <>
          <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1">
            <AnalysisIssueButton item={task} openIssue={openIssue} />
            <strong className={`flex-none text-sm ${task.critical ? 'text-(--gantt-analysis-accent)' : 'text-fg-secondary'}`}>여유 {task.slackDays.toLocaleString('ko-KR')}근무일</strong>
          </div>
          <dl className="mt-1 mb-0 flex flex-wrap gap-x-4 gap-y-1.5 [&_dd]:m-0 [&_dd]:text-xs [&_dd]:whitespace-nowrap [&_dd]:text-fg-secondary [&_dt]:text-xs [&_dt]:text-fg-secondary">
            <div><dt>가장 이른 일정</dt><dd><PlanDates start={task.earlyStart} end={task.earlyFinish} /></dd></div>
            <div><dt>가장 늦은 일정</dt><dd><PlanDates start={task.latestStart} end={task.latestFinish} /></dd></div>
          </dl>
          {canLocateIssue(task.issueId) && <Button type="button" variant="link" className={`${linkButton} mt-0.5 text-xs max-[480px]:min-h-9`} aria-label={`${task.key} 간트 위치로 이동`} onClick={() => onLocateIssue(task.issueId)}>
            <LocateFixed size={14} aria-hidden="true" />간트 위치
          </Button>}
        </>} />
      </> : !analysis.partial && <p className={help}>분석할 진행 대상 업무가 없습니다.</p>}
      {analysis.excluded.length > 0 && <PagedAnalysisList title="분석에서 제외된 업무" items={analysis.excluded} render={item => <>
        <AnalysisIssueButton item={item} openIssue={openIssue} />
        <p className="my-0.5 text-sm leading-normal text-fg-secondary [overflow-wrap:anywhere]">{item.reason}</p>
      </>} />}
      {(analysis.completedCount > 0 || analysis.cancelledCount > 0) && <p className={help}>
        완료 {analysis.completedCount.toLocaleString('ko-KR')}개 · 취소 {analysis.cancelledCount.toLocaleString('ko-KR')}개는 업무별 여유 계산에서 제외했습니다.
      </p>}
    </>}
  </Card>;
}

function PlanDates({ start, end }: { start: string; end: string }) {
  return <><time dateTime={start}>{start}</time>{end !== start && <> ~ <time dateTime={end}>{end}</time></>}</>;
}

function AnalysisIssueButton({ item, openIssue }: {
  item: { issueId: string; key: string; title: string }; openIssue: ScheduleAnalysisProps['openIssue'];
}) {
  return <Button variant="link" className={`${linkButton} max-w-full text-sm font-semibold whitespace-normal max-[480px]:min-h-9`} type="button" aria-label={`${item.key} 업무 열기`} onClick={() => openIssue(item.issueId)}>
    <small className="text-2xs whitespace-nowrap">{item.key}</small><span className="[overflow-wrap:anywhere]">{item.title}</span>
  </Button>;
}

function PagedAnalysisList<T extends { issueId: string }>({ title, items, render }: {
  title: string; items: T[]; render: (item: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const heading = useId();
  const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = PAGE_SIZE * currentPage;

  return <section className="mt-3.5" aria-labelledby={heading}>
    <h3 id={heading} className="mt-0 mb-1 text-base">{title}</h3>
    <ul className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 max-[900px]:grid-cols-1">
      {items.slice(offset, offset + PAGE_SIZE).map(item => <li key={item.issueId} className="min-w-0 rounded-md border border-border-subtle px-2.5 py-1.5" data-analysis-issue-id={item.issueId}>{render(item)}</li>)}
    </ul>
    {lastPage > 0 && <nav className="mt-1.5 flex items-center justify-end gap-1.5 text-xs text-fg-secondary" aria-label={`${title} 페이지`}>
      <span aria-live="polite">{offset + 1}–{Math.min(offset + PAGE_SIZE, items.length)} / {items.length.toLocaleString('ko-KR')}</span>
      <Button variant="ghost" size="icon" type="button" aria-label={`${title} 이전 페이지`} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ArrowLeft size={15} aria-hidden="true" /></Button>
      <Button variant="ghost" size="icon" type="button" aria-label={`${title} 다음 페이지`} disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}><ArrowRight size={15} aria-hidden="true" /></Button>
    </nav>}
  </section>;
}
