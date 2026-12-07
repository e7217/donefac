'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowUpRight, CalendarClock, CalendarDays, ChevronRight, ClipboardCheck, GitBranch, RefreshCw, SquareChartGantt } from 'lucide-react';
import { DEFAULT_RESERVATION_TIME_ZONE, reservationDayRange, reservationLocalDateTime } from '../../shared/time-reservations';
import {
  PRIORITY, TEAM_OVERVIEW_ISSUE_METRICS, type DocumentPublicationTarget, type FeatureProps, type TeamOverviewDeadline,
  type TeamOverviewFilters, type TeamOverviewIssueMetric, type TeamOverviewIssueQueueItem, type TeamOverviewPage, type TeamOverviewResult,
} from '../../shared/types';
import type { ScheduleDependencyEndpoint } from '../../shared/schedule-dependencies';
import { api } from '../lib/api';
import type { OpenIssueForReview } from '../lib/issue-review';
import { gitlabActivityKindLabel, gitlabActivityStateLabel, gitlabActivityUrl } from './GitlabActivity';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';

type Props = Pick<FeatureProps, 'data' | 'openIssue'> & {
  filters: TeamOverviewFilters;
  onFiltersChange: (filters: TeamOverviewFilters) => void;
  openPublication: (id: string, kind: DocumentPublicationTarget['kind'], revisionId: string) => void | Promise<void>;
  openProject: (projectId: string, destination: 'overview' | 'gantt') => void;
  openGitlabActivity: (projectId: string, memberId: string) => void;
  onOpenIssueSchedule: (issueId: string, endpoint: ScheduleDependencyEndpoint) => boolean;
  onOpenIssueForReview: OpenIssueForReview;
};
type SectionKey = 'reviews' | 'gitlab' | 'reservations';
type Offsets = Partial<Record<SectionKey, number>>;
type LoadResult = { requestKey: string; snapshot: Props['data']; data: TeamOverviewResult | null; error: string };

const metricLabels = {
  open: '열린 업무', overdue: '종료일 지남', dueSoon: '오늘부터 7일 이내', unscheduled: '일정 미정', unassigned: '미배정',
} satisfies Record<TeamOverviewIssueMetric, string>;
const timingLabels = { overdue: '종료일 지남', today: '오늘 종료', soon: '7일 이내', later: '종료 예정' };
const issueSectionId = 'team-overview-issue-results';
const offsetKeys = { reviews: 'reviewOffset', gitlab: 'gitlabOffset', reservations: 'reservationOffset' } as const;
const formatCount = (count: number) => count.toLocaleString('ko-KR');
const todayInSeoul = () => reservationLocalDateTime(new Date().toISOString()).slice(0, 10);

function localTime(instant: string, zone: string): string {
  return reservationLocalDateTime(instant, zone).replace('T', ' ');
}

function Section<T>({ id, title, icon, page, busy, empty, onPage, renderItem }: {
  id?: string;
  title: string;
  icon: ReactNode;
  page: TeamOverviewPage<T>;
  busy: boolean;
  empty: string;
  onPage: (offset: number) => void;
  renderItem: (item: T) => ReactNode;
}) {
  const headingId = useId();
  const hasNext = page.offset + page.limit < page.total;
  return <section id={id} className={SURFACE} aria-labelledby={headingId} aria-busy={busy}>
    <header className={SECTION_HEADING}>
      <h2 id={headingId} className={SECTION_TITLE}>{icon}{title}</h2><span className="flex-none text-sm text-fg-tertiary">{formatCount(page.total)}건</span>
    </header>
    {page.items.length > 0
      ? <ul className="m-0 list-none p-0 [&>li]:border-t [&>li]:border-border-subtle">{page.items.map(renderItem)}</ul>
      : <p className={EMPTY}>{page.offset && page.total ? '이 페이지에 표시할 항목이 없습니다.' : empty}</p>}
    {(page.offset > 0 || hasNext) && <nav className="flex items-center justify-center gap-2.5 border-t border-border-subtle p-2 text-sm text-fg-tertiary" aria-label={`${title} 페이지`}>
      <Button type="button" variant="ghost" disabled={busy || page.offset === 0}
        onClick={() => onPage(Math.max(0, page.offset - page.limit))}>이전</Button>
      <span>{page.items.length ? `${formatCount(page.offset + 1)}–${formatCount(page.offset + page.items.length)}` : '0'} / {formatCount(page.total)}</span>
      <Button type="button" variant="ghost" disabled={busy || !hasNext} onClick={() => onPage(page.offset + page.limit)}>다음</Button>
    </nav>}
  </section>;
}

export function TeamOverview(props: Props) {
  const { data, filters, onFiltersChange } = props;
  const [today, setToday] = useState(todayInSeoul);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const date = filters.date || today;
  const firstPage = { ...filters, deadlineOffset: undefined, issueOffset: undefined };
  return <div className="team-overview-page mx-auto max-w-[1380px] px-[38px] pt-9 pb-12 min-[1600px]:pt-[45px] max-[1150px]:px-[25px] max-[1150px]:py-7 max-[680px]:px-[17px] max-[680px]:py-[25px]">
    <header className="mb-[22px] flex items-center justify-between gap-5 max-[680px]:items-start max-[680px]:gap-3">
      <div><h1 tabIndex={-1} className="m-0">팀 개요</h1><p className="m-0 text-sm text-fg-tertiary">기준일 <time dateTime={date}>{date}</time> · 서울 시간</p></div>
      <Button variant="ghost" type="button" aria-label="팀 개요 새로고침"
        onClick={() => setRefreshVersion(value => value + 1)}><RefreshCw aria-hidden="true" />새로고침</Button>
    </header>

    <Card className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(128px,.55fr)_auto] items-end gap-3 px-4 py-3.5 max-[680px]:grid-cols-2">
      <label className={FILTER}>프로젝트<NativeSelect wrapperClassName="w-full" className="font-normal" aria-label="프로젝트 필터" value={filters.projectId}
        onChange={event => onFiltersChange({ ...firstPage, projectId: event.target.value })}>
        <option value="">전체 프로젝트</option>
        {data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </NativeSelect></label>
      <label className={FILTER}>팀원<NativeSelect wrapperClassName="w-full" className="font-normal" aria-label="팀원 필터" value={filters.memberId}
        onChange={event => onFiltersChange({ ...firstPage, memberId: event.target.value })}>
        <option value="">전체 팀원</option>
        {data.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </NativeSelect></label>
      <label className={FILTER}>기준일<Input className="font-normal" type="date" value={date} min="0001-01-01" max="9999-12-30"
        onChange={event => {
          if (event.target.value && event.target.validity.valid) onFiltersChange({ ...firstPage, date: event.target.value });
        }} /></label>
      {filters.date && <Button variant="ghost" className="max-[680px]:justify-self-start" type="button" onClick={() => {
        setToday(todayInSeoul());
        onFiltersChange({ ...firstPage, date: '' });
      }}>오늘</Button>}
      {filters.memberId && <p className="col-span-full m-0 text-sm text-fg-tertiary">업무와 GitLab은 담당·협력, 문서는 검토자, 시간 배정은 배정된 팀원을 기준으로 조회합니다.</p>}
    </Card>
    <OverviewContent key={JSON.stringify([filters.projectId, filters.memberId, filters.date])}
      {...props} refreshVersion={refreshVersion} onDefaultDate={setToday} />
  </div>;
}

function OverviewContent({ data, filters, openIssue, openPublication, openProject, openGitlabActivity, onFiltersChange,
  onOpenIssueSchedule, onOpenIssueForReview, refreshVersion, onDefaultDate }: Props & {
  refreshVersion: number;
  onDefaultDate: (date: string) => void;
}) {
  const [offsets, setOffsets] = useState<Offsets>({});
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<LoadResult | null>(null);
  const projectNames = new Map(data.projects.map(project => [project.id, project.name]));
  const memberNames = new Map(data.users.map(user => [user.id, user.name]));
  const query = new URLSearchParams();
  if (filters.projectId) query.set('projectId', filters.projectId);
  if (filters.memberId) query.set('memberId', filters.memberId);
  if (filters.date) query.set('date', filters.date);
  if (filters.deadlineOffset) query.set('deadlineOffset', String(filters.deadlineOffset));
  const issueMetric = filters.issueMetric;
  if (issueMetric) {
    query.set('issueMetric', issueMetric);
    if (filters.issueOffset) query.set('issueOffset', String(filters.issueOffset));
  }
  for (const section of Object.keys(offsetKeys) as SectionKey[]) {
    const offset = offsets[section];
    if (offset) query.set(offsetKeys[section], String(offset));
  }
  const path = `/team-overview?${query}`;
  const requestKey = `${path}#${refreshVersion}:${revision}`;
  const busy = loaded?.requestKey !== requestKey || loaded.snapshot !== data;

  useEffect(() => {
    const controller = new AbortController();
    void api<TeamOverviewResult>(path, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setLoaded({ requestKey, snapshot: data, data: result, error: '' });
      if (!filters.date) onDefaultDate(result.date);
    }, cause => {
      if (!controller.signal.aborted) setLoaded(previous => ({
        requestKey, snapshot: data, data: previous?.data ?? null,
        error: cause instanceof Error ? cause.message : '팀 개요를 불러오지 못했습니다.',
      }));
    });
    return () => controller.abort();
  }, [path, requestKey, data, filters.date, onDefaultDate]);

  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    const events = ['focus', 'donefac:trash-changed', 'donefac:workspace-imported', 'donefac:time-reservations-changed'];
    for (const event of events) window.addEventListener(event, changed);
    return () => { for (const event of events) window.removeEventListener(event, changed); };
  }, []);

  const result = loaded?.data;
  const queue = result?.issueQueue?.metric === issueMetric ? result?.issueQueue : undefined;
  const issueIds = (issueMetric ? queue : result?.deadlines)?.items.map(issue => issue.id) ?? [];
  const issueActionsUnavailable = busy || Boolean(loaded?.error);
  const zone = result?.timeZone ?? DEFAULT_RESERVATION_TIME_ZONE;
  useEffect(() => {
    if (filters.date || !result?.date || result.date !== todayInSeoul()) return;
    const end = reservationDayRange(result.date, zone)?.endAt;
    if (!end) return;
    const timer = window.setTimeout(() => setRevision(value => value + 1), Math.max(1000, Date.parse(end) - Date.now() + 25));
    return () => window.clearTimeout(timer);
  }, [filters.date, result?.date, zone]);
  const pageTo = (key: SectionKey, offset: number) => setOffsets(previous => ({ ...previous, [key]: offset }));
  const projectName = (id: string | null) => id === null ? '팀 공통 문서' : projectNames.get(id) ?? '프로젝트';
  const memberName = (id: string | null) => id === null ? '미배정' : memberNames.get(id) ?? '팀원';

  function issueRow(issue: TeamOverviewDeadline | TeamOverviewIssueQueueItem) {
    const isQueueItem = 'startDate' in issue;
    const missingStart = isQueueItem && !issue.startDate;
    const missingEnd = isQueueItem && !issue.endDate;
    const missingLabel = missingStart && missingEnd ? '시작일·종료일 미정' : missingStart ? '시작일 미정' : missingEnd ? '종료일 미정' : null;
    const endpoint = missingStart ? 'startDate' : missingEnd ? 'endDate' : null;
    const action = missingStart ? '시작일 입력' : '종료일 입력';
    return <li key={issue.id} className={isQueueItem ? 'grid grid-cols-[minmax(0,1fr)_auto] items-center max-[680px]:grid-cols-1' : undefined}>
      <button type="button" className={cn(ROW_BUTTON, 'min-h-11 py-1.5')} data-issue-review-id={issue.id} disabled={issueActionsUnavailable}
        onClick={event => onOpenIssueForReview(issue.id, {
          issueIds, opener: event.currentTarget, fallback: null,
        })}>
        <span className={ISSUE_ROW_MAIN} title={issue.title}>
          <strong className={ISSUE_ROW_TITLE}><span className="issue-key">{issue.key}</span> {issue.title}</strong>
          <span className={cn(DETAIL, 'shrink-0 truncate max-[680px]:shrink')}>{projectName(issue.projectId)} · {memberName(issue.assigneeId)} · <span className="inline-flex size-[7px] shrink-0 rounded-full"
            style={{ background: issue.statusColor }} aria-hidden="true" />{issue.statusLabel}
            {isQueueItem && ` · ${PRIORITY[issue.priority]}`}
          </span>
        </span>
        <span className={cn(ISSUE_ROW_SIDE, 'data-[timing=overdue]:text-warning-fg')} data-timing={issue.timing ?? undefined}>
          {issue.deadline && issue.timing
            ? <><span>{timingLabels[issue.timing]} · 종료일</span>{' '}
                <time dateTime={issue.deadline}>{issue.deadline}</time></>
            : <span>종료일 미정</span>}
          {missingLabel && <span> · {missingLabel}</span>}
        </span>
        <ChevronRight size={15} aria-hidden="true" className="flex-none text-fg-tertiary" />
      </button>
      {endpoint && <div className="flex flex-wrap items-center justify-end gap-1.5 py-0 pr-4 max-[680px]:px-3 max-[680px]:pt-0 max-[680px]:pb-2">
        <Button type="button" variant="outline" className="min-h-11" aria-label={`${issue.key} ${action}`} disabled={issueActionsUnavailable}
          onClick={() => onOpenIssueSchedule(issue.id, endpoint)}>
          <SquareChartGantt aria-hidden="true" />{action}
        </Button>
      </div>}
    </li>;
  }

  return <>
    {!result && busy && <p className={cn(SURFACE, MESSAGE)} role="status">팀 개요를 불러오는 중입니다.</p>}
    {loaded?.error && !busy && <Card className={MESSAGE}>
      <p role="alert" className="mt-0 mb-2.5 text-danger-fg">{loaded.error}</p>
      <Button variant="outline" className="self-start" type="button" onClick={() => setRevision(value => value + 1)}>다시 불러오기</Button>
    </Card>}
    {result && <>
      <div className="my-4 grid grid-cols-5 gap-2.5 max-[680px]:grid-cols-2" role="group" aria-label="업무 현황" aria-busy={busy}>
        {TEAM_OVERVIEW_ISSUE_METRICS.map(metric => <Toggle variant="outline" type="button" key={metric}
          className="group/metric grid h-auto min-w-0 content-start justify-items-start gap-0.5 rounded-xl border-border-subtle px-3.5 py-3 text-start font-normal whitespace-normal shadow-xs hover:bg-layer-1-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand data-[state=on]:border-brand data-[state=on]:bg-selected data-[state=on]:text-fg-primary"
          data-metric={metric} aria-label={metricLabels[metric]} pressed={metric === issueMetric} aria-controls={issueSectionId}
          aria-describedby={`team-overview-metric-${metric}`} onClick={() => onFiltersChange({
            ...filters, issueMetric: metric === issueMetric ? undefined : metric, issueOffset: undefined,
          })}>
          <span className="text-sm text-fg-tertiary group-data-[state=on]/metric:font-bold">{metricLabels[metric]}</span>
          <span id={`team-overview-metric-${metric}`} className="text-3xl font-bold tabular-nums [overflow-wrap:anywhere] text-fg-primary group-data-[metric=overdue]/metric:text-warning-fg">
            {formatCount(result.totals[metric])}<span className="ms-1 text-sm font-medium">건</span>
          </span>
        </Toggle>)}
      </div>

      <div className="grid grid-cols-2 items-start gap-4 max-[1140px]:grid-cols-1">
        {issueMetric
          ? <Section id={issueSectionId} title={metricLabels[issueMetric]} icon={<CalendarDays size={18} aria-hidden="true" />}
              page={queue ?? { items: [], total: 0, offset: 0, limit: 10 }} busy={busy}
              onPage={offset => onFiltersChange({ ...filters, issueOffset: offset || undefined })}
              empty={busy ? '업무 목록을 불러오는 중입니다.' : loaded?.error ? '업무 목록을 불러오지 못했습니다.' : '조건에 맞는 열린 업무가 없습니다.'}
              renderItem={issueRow} />
          : <Section id={issueSectionId} title="종료일 확인" icon={<CalendarDays size={18} aria-hidden="true" />} page={result.deadlines}
              busy={busy} onPage={offset => onFiltersChange({ ...filters, deadlineOffset: offset || undefined })}
              empty="종료일이 지났거나 7일 이내인 열린 업무가 없습니다."
              renderItem={issueRow} />}

        <Section title="검토 대기 문서" icon={<ClipboardCheck size={18} aria-hidden="true" />} page={result.reviews}
          busy={busy} onPage={offset => pageTo('reviews', offset)} empty="검토를 기다리는 문서가 없습니다."
          renderItem={review => <li key={review.documentId}>
            <button type="button" className={ROW_BUTTON}
              onClick={() => { void openPublication(review.documentId, 'review', review.revision.id); }}>
              <span className={ROW_MAIN}>
                <strong className={ROW_TITLE}>{review.revision.title}</strong>
                <span className={DETAIL}>{projectName(review.projectId)} · {review.reviewerIds
                  ? `검토자 ${review.reviewerIds.length}명 · 승인 ${review.approvedCount ?? 0}/${review.reviewerIds.length}`
                  : `검토자 ${memberName(review.reviewerId)}`}</span>
              </span>
              <span className={SIDE}>
                <span>저장본 v{review.revision.version}</span><time dateTime={review.actionAt}>{localTime(review.actionAt, zone)}</time>
              </span>
              <ChevronRight size={15} aria-hidden="true" className="flex-none text-fg-tertiary" />
            </button>
          </li>} />

        <Section title="최근 GitLab 활동" icon={<GitBranch size={18} aria-hidden="true" />} page={result.gitlab}
          busy={busy} onPage={offset => pageTo('gitlab', offset)} empty="기준일을 포함한 최근 7일간 연결된 GitLab 활동이 없습니다."
          renderItem={({ link, issueId, issueKey, issueTitle, projectId }) => {
            const url = link.kind === 'branch' && link.state === 'deleted' ? null : gitlabActivityUrl(link.webUrl, link.kind);
            const title = link.kind === 'branch' ? link.sourceBranch || link.title : link.title;
            const kind = gitlabActivityKindLabel(link.kind);
            return <li key={link.id} className={ROW}>
              <div className={ROW_MAIN}>
                {url ? <a href={url.href} target="_blank" rel="noreferrer" className="flex w-fit items-start gap-1 text-brand-fg">
                  <strong className={cn(ROW_TITLE, 'text-brand-fg')}>{title}</strong><ArrowUpRight size={15} aria-hidden="true" className="flex-none" />
                </a> : <strong className={ROW_TITLE}>{title}</strong>}
                <span className={DETAIL}>{projectName(projectId)} · {kind} · {gitlabActivityStateLabel(link.state)}</span>
              </div>
              <div className={SIDE}>
                <Button type="button" variant="link" size="xs" className="h-auto justify-self-end p-0 text-xs text-fg-tertiary hover:text-brand-fg" aria-label={`${issueKey} ${issueTitle} 업무 열기`}
                  onClick={() => openIssue(issueId)}>{issueKey}</Button>
                <time dateTime={link.updatedAt}>{localTime(link.updatedAt, zone)}</time>
              </div>
            </li>;
          }} />

        <Section title="당일 시간 배정" icon={<CalendarClock size={18} aria-hidden="true" />} page={result.reservations}
          busy={busy} onPage={offset => pageTo('reservations', offset)} empty="해당 일자의 확정 시간 배정이 없습니다."
          renderItem={reservation => {
            const start = localTime(reservation.startAt, zone);
            const end = localTime(reservation.endAt, zone);
            const endLabel = start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end;
            return <li key={reservation.id}>
              <button type="button" className={ROW_BUTTON} onClick={() => openIssue(reservation.issueId)}>
                <span className={ROW_MAIN}>
                  <strong className={ROW_TITLE}><span className="issue-key">{reservation.issueKey}</span> {reservation.issueTitle}</strong>
                  <span className={DETAIL}>{projectName(reservation.projectId)} · {memberName(reservation.userId)}</span>
                </span>
                <span className={cn(SIDE, 'grid-flow-col gap-1 max-[680px]:grid-flow-row')}>
                  <time dateTime={reservation.startAt}>{start.slice(0, 10) === result.date ? start.slice(11) : start}</time>
                  <span aria-hidden="true" className="max-[680px]:hidden">–</span><time dateTime={reservation.endAt}>{endLabel}</time>
                </span>
                <ChevronRight size={15} aria-hidden="true" className="flex-none text-fg-tertiary" />
              </button>
            </li>;
          }} />
      </div>

      <section className={cn(SURFACE, 'mt-4')} aria-labelledby="team-overview-projects-heading" aria-busy={busy}>
        <header className={SECTION_HEADING}><h2 id="team-overview-projects-heading" className={SECTION_TITLE}>프로젝트 바로 가기</h2></header>
        {result.projects.length ? <div>
          {result.projects.map(project => <article className={cn(ROW, 'border-t border-border-subtle max-[680px]:flex-wrap')} key={project.projectId} aria-label={projectName(project.projectId)}>
            <div className={cn(ROW_MAIN, 'max-[680px]:basis-full')}>
              <Button variant="link" size="xs" className="h-auto justify-self-start p-0 text-left text-xs text-fg-tertiary hover:text-brand-fg" type="button" onClick={() => openProject(project.projectId, 'overview')}>{projectName(project.projectId)}</Button>
              <span className={DETAIL}>열린 업무 {formatCount(project.open)}건 · 종료일 지남 {formatCount(project.overdue)}건 · 일정 미정 {formatCount(project.unscheduled)}건</span>
            </div>
            <div className="flex flex-none flex-wrap gap-[7px] max-[680px]:flex-1">
              <Button variant="outline" type="button" onClick={() => openProject(project.projectId, 'gantt')}><SquareChartGantt aria-hidden="true" />간트 열기</Button>
              <Button variant="outline" type="button" onClick={() => openGitlabActivity(project.projectId, filters.memberId)}><GitBranch aria-hidden="true" />GitLab 활동 열기</Button>
            </div>
          </article>)}
        </div> : <p className={EMPTY}>표시할 프로젝트가 없습니다.</p>}
      </section>
    </>}
  </>;
}

const SURFACE = 'min-w-0 rounded-xl border border-border-subtle bg-surface-1 text-fg-primary shadow-xs';
const FILTER = 'grid min-w-0 gap-[5px] text-sm font-semibold';
const SECTION_HEADING = 'flex items-center justify-between gap-2 px-4 py-[13px]';
const SECTION_TITLE = 'm-0 flex items-center gap-[7px] text-lg text-fg-primary [&>svg]:flex-none [&>svg]:text-brand-fg';
const EMPTY = 'm-0 px-4 py-3.5 text-base text-fg-tertiary';
const MESSAGE = 'mt-4 mb-0 gap-0 px-4 py-3.5 text-base text-fg-tertiary';
const ROW = 'flex min-w-0 items-center gap-2.5 px-4 py-2.5 max-[680px]:gap-2 max-[680px]:px-3';
const ROW_BUTTON = cn(ROW, 'w-full text-left hover:enabled:bg-layer-1-hover focus-visible:bg-layer-1-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand');
const ROW_MAIN = 'grid min-w-0 flex-1 gap-[3px] [overflow-wrap:anywhere]';
const ROW_TITLE = 'text-base leading-[1.4] text-fg-primary';
const DETAIL = 'text-xs text-fg-tertiary';
/* Issue rows are one line (DESIGN.md 목록 행): title ellipsizes, project · assignee · status follow on the same line. */
const ISSUE_ROW_MAIN = 'flex min-w-0 flex-1 items-baseline gap-x-2 max-[680px]:flex-wrap';
const ISSUE_ROW_TITLE = 'min-w-0 truncate text-base leading-[1.4] font-semibold text-fg-primary max-[680px]:whitespace-normal';
const ISSUE_ROW_SIDE = 'flex-none text-end text-xs whitespace-nowrap text-fg-tertiary tabular-nums max-[680px]:whitespace-normal';
const SIDE = 'grid flex-none gap-0.5 text-end text-xs text-fg-tertiary tabular-nums [&_time]:whitespace-nowrap';
