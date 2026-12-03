'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarRange, ExternalLink, FileText, PackageCheck, RefreshCw } from 'lucide-react';
import { deliveryBlockerGitlabCount, deliveryBlockerGitlabLabel, deliveryBlockerGitlabState } from '../../shared/delivery-blocker-gitlab';
import {
  DELIVERY_BLOCKER_REASONS, PRIORITY, RELEASE_BLOCKER_REASONS, type DeliveryBlockerDraftScope, type DeliveryBlockerIssue, type DeliveryBlockerReason,
  type DeliveryBlockerReport, type DeliveryBlockerRow, type FeatureProps,
} from '../../shared/types';
import { SCHEDULE_DATE_LABELS } from '../../shared/schedule-dependencies';
import { api, ApiError } from '../lib/api';
import { dependencyLabel } from './schedule-utils';
import { DeliveryBlockerMeetingDraftDialog } from './DeliveryBlockerMeetingDraftDialog';
import { ISSUE_GITLAB_FILTER_LABELS } from './IssueGitlabSummary';
import { Button } from '@/src/components/ui/button';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cn } from '@/src/lib/utils';
import { REPORT_CARD, REPORT_ERROR, REPORT_H2 } from './report-styles';

type Scope = { savedViewId: string; reason: DeliveryBlockerReason | ''; releaseId: string };
type LoadOptions = { offset?: number; revision?: string; openDraft?: boolean };
type Props = Pick<FeatureProps, 'data' | 'projectId' | 'actorId' | 'notify' | 'openIssue' | 'openDocument' | 'refresh'> & {
  initialScope?: DeliveryBlockerDraftScope;
  onChangeScope?: (scope: DeliveryBlockerDraftScope) => boolean;
  onOpenReleasePlan?: (id: string) => boolean;
  onOpenReleaseGantt?: (id: string) => boolean;
};
const ALL_REASONS = [...DELIVERY_BLOCKER_REASONS, ...RELEASE_BLOCKER_REASONS];
const REASON_LABELS: Record<DeliveryBlockerReason, string> = {
  issue_block: '업무 차단',
  schedule_conflict: '간트 일정 충돌',
  gitlab: 'GitLab 조치',
  missing_schedule: '일정 미정',
  after_release_date: '릴리스 기한 초과',
};
const numberLabel = (value: number) => value.toLocaleString('ko-KR');
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : '진행 차단 보고서를 불러오지 못했습니다.';

export function DeliveryBlockersReport({
  data, projectId, actorId, notify, openIssue, openDocument, refresh, initialScope, onChangeScope, onOpenReleasePlan, onOpenReleaseGantt,
}: Props) {
  const { savedViewId = '', reason = '', releaseId = '' } = initialScope ?? {};
  const initial = useMemo<Scope>(() => ({ savedViewId, reason, releaseId }), [savedViewId, reason, releaseId]);
  const [syncedScope, setSyncedScope] = useState(initial);
  const [scope, setScope] = useState(initial);
  const [page, setPage] = useState<DeliveryBlockerReport | null>(null);
  const [draftReport, setDraftReport] = useState<DeliveryBlockerReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openingIssue, setOpeningIssue] = useState<string | null>(null);
  if (syncedScope !== initial) {
    setSyncedScope(initial);
    setScope(initial);
    setPage(null);
    setError('');
    setNotice('');
    setLoading(true);
  }
  const reportRequest = useRef<AbortController | null>(null);
  const issueRequest = useRef<symbol | null>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const focusResults = useRef(false);
  const views = (data.savedViews ?? []).filter(view => view.projectId === projectId)
    .sort((left, right) => left.name.localeCompare(right.name, 'ko'));
  const releases = (data.planningItems ?? []).filter(plan => plan.projectId === projectId && plan.kind === 'release')
    .sort((left, right) => left.name.localeCompare(right.name, 'ko'));
  const releaseMode = Boolean(scope.releaseId);
  const showReleaseFilter = releaseMode || releases.length > 0;
  const reasonOptions = releaseMode ? ALL_REASONS : DELIVERY_BLOCKER_REASONS;
  const title = releaseMode ? '릴리스 준비 점검' : '진행 차단';
  const affectedLabel = releaseMode ? '준비 확인 업무' : '차단된 업무';
  const unavailableView = scope.savedViewId && !views.some(view => view.id === scope.savedViewId);
  const unavailableRelease = scope.releaseId && !releases.some(release => release.id === scope.releaseId);

  const load = useCallback(async (next: Scope, { offset = 0, revision, openDraft = false }: LoadOptions = {}) => {
    reportRequest.current?.abort();
    const controller = new AbortController();
    reportRequest.current = controller;
    issueRequest.current = null;
    focusResults.current = false;
    setOpeningIssue(null);
    setLoading(true);
    setError('');
    setNotice('');
    let stale = false;
    function requestPage(position?: { offset: number; revision: string }) {
      const params = new URLSearchParams();
      if (next.savedViewId) params.set('savedViewId', next.savedViewId);
      if (next.reason) params.set('reason', next.reason);
      if (next.releaseId) params.set('releaseId', next.releaseId);
      if (position?.offset) params.set('offset', String(position.offset));
      if (position) params.set('revision', position.revision);
      const suffix = params.size ? `?${params}` : '';
      return api<DeliveryBlockerReport>(`/projects/${encodeURIComponent(projectId)}/delivery-blockers${suffix}`, {
        cache: 'no-store', signal: controller.signal, headers: { 'X-Actor-Id': actorId },
      });
    }
    try {
      let result: DeliveryBlockerReport;
      try {
        result = await requestPage(revision ? { offset, revision } : undefined);
      } catch (cause) {
        if (controller.signal.aborted || !revision || !(cause instanceof ApiError) || cause.status !== 409) throw cause;
        stale = true;
        if (!openDraft) setPage(null);
        result = await requestPage();
        if (!controller.signal.aborted) setNotice('업무 변경을 반영해 첫 페이지를 다시 불러왔습니다.');
      }
      if (!controller.signal.aborted) {
        if (!openDraft || stale) {
          focusResults.current = Boolean(revision) && !openDraft;
          setPage(result);
        }
        if (openDraft && result.total) setDraftReport(result);
        return result;
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (stale) setPage(null);
        setError(errorMessage(cause));
      }
    } finally {
      if (!controller.signal.aborted) {
        reportRequest.current = null;
        setLoading(false);
      }
    }
    return null;
  }, [actorId, projectId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(initial), 0);
    return () => {
      clearTimeout(timer);
      reportRequest.current?.abort();
      issueRequest.current = null;
    };
  }, [initial, load]);

  useEffect(() => {
    if (!page || !focusResults.current) return;
    focusResults.current = false;
    resultsHeading.current?.focus();
  }, [page]);

  function changeScope(next: Scope) {
    if (onChangeScope) {
      onChangeScope({
        ...(next.savedViewId ? { savedViewId: next.savedViewId } : {}),
        ...(next.reason ? { reason: next.reason } : {}),
        ...(next.releaseId ? { releaseId: next.releaseId } : {}),
      });
      return;
    }
    setScope(next);
    setPage(null);
    void load(next);
  }

  function changeRelease(nextReleaseId: string) {
    const nextReason = !nextReleaseId && RELEASE_BLOCKER_REASONS.some(value => value === scope.reason) ? '' : scope.reason;
    changeScope({ ...scope, releaseId: nextReleaseId, reason: nextReason });
  }

  function changePage(offset: number) {
    if (!page || loading || offset < 0 || offset >= page.total) return;
    void load(scope, { offset, revision: page.revision });
  }

  function beginDraft() {
    if (loading || !page?.total || reportRequest.current) return;
    if (page.offset) void load(scope, { revision: page.revision, openDraft: true });
    else setDraftReport(page);
  }

  async function open(issue: DeliveryBlockerIssue) {
    if (issueRequest.current || reportRequest.current) return;
    const cached = data.issues.find(value => value.id === issue.id);
    if (cached?.projectId === issue.projectId && cached.version === issue.version) {
      openIssue(issue.id);
      return;
    }
    const token = Symbol();
    issueRequest.current = token;
    setOpeningIssue(issue.id);
    try {
      await refresh();
      if (issueRequest.current === token) openIssue(issue.id);
    } catch (cause) {
      if (issueRequest.current === token) notify(errorMessage(cause), 'error');
    } finally {
      if (issueRequest.current === token) {
        issueRequest.current = null;
        setOpeningIssue(null);
      }
    }
  }

  return <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
    <header className={cn(REPORT_CARD, CARD_PAD)}>
      <h2 className={REPORT_H2}>{title}</h2>
      <p className="mt-[0.35rem] mb-4 text-sm text-fg-secondary">{releaseMode ? '릴리스에 연결된 열린 업무의 일정과 차단 원인을 확인하세요.' : '다른 업무에 막혔거나 저장된 간트 일정이 충돌하거나 GitLab 조치가 필요한 업무를 확인하세요.'}</p>
      <div className={cn('grid grid-cols-[repeat(2,minmax(140px,1fr))_auto] items-end gap-[0.8rem] text-sm max-[620px]:grid-cols-1',
        showReleaseFilter && 'grid-cols-[repeat(auto-fit,minmax(min(100%,145px),1fr))]')}>
        {showReleaseFilter && <label className={CONTROL}>릴리스
          <NativeSelect wrapperClassName={SELECT} aria-label="진행 차단 릴리스" value={scope.releaseId}
            onChange={event => changeRelease(event.target.value)}>
            <option value="">릴리스 제한 없음</option>
            {unavailableRelease && <option value={scope.releaseId}>{page?.release?.name ?? '현재 릴리스 없음'}</option>}
            {releases.map(release => <option key={release.id} value={release.id}>{release.name}{release.status === 'archived' ? ' · 보관됨' : ''}</option>)}
          </NativeSelect>
        </label>}
        <label className={CONTROL}>공유 보기
          <NativeSelect wrapperClassName={SELECT} aria-label="진행 차단 공유 보기" value={scope.savedViewId}
            onChange={event => changeScope({ ...scope, savedViewId: event.target.value })}>
            <option value="">{releaseMode ? '릴리스 연결 업무 전체' : '프로젝트 전체'}</option>
            {unavailableView && <option value={scope.savedViewId}>{page?.savedView?.name ?? '현재 공유 보기 없음'}</option>}
            {views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
          </NativeSelect>
        </label>
        <label className={CONTROL}>차단 원인
          <NativeSelect wrapperClassName={SELECT} aria-label="진행 차단 원인" value={scope.reason}
            onChange={event => changeScope({ ...scope, reason: event.target.value as Scope['reason'] })}>
            <option value="">전체 원인</option>
            {reasonOptions.map(reason => <option key={reason} value={reason}>{REASON_LABELS[reason]}</option>)}
          </NativeSelect>
        </label>
        <Button type="button" variant="outline" className="max-[620px]:justify-self-start" disabled={loading} onClick={() => void load(scope)}>
          <RefreshCw aria-hidden="true" />진행 차단 새로고침
        </Button>
      </div>
    </header>

    {error && <p className={cn(REPORT_ERROR, 'm-0')} role="alert">{error}</p>}
    {notice && <p className={NOTICE} role="status">{notice}</p>}
    {loading && <p className={NOTICE} role="status">진행 차단을 불러오는 중입니다.</p>}
    {openingIssue && <p className={NOTICE} role="status">업무를 불러오는 중입니다.</p>}
    {page && <div aria-busy={loading}>
      {page.release && <ReleaseContext release={page.release} openPlan={onOpenReleasePlan} openGantt={onOpenReleaseGantt} />}
      <dl className={cn('m-0 grid grid-cols-4 gap-3 max-[620px]:grid-cols-2', page.release && 'grid-cols-3')} aria-label={`${title} 요약`}>
        <div className={cn(REPORT_CARD, SUMMARY, 'border-brand-border bg-brand-subtle')}><dt className={DT}>{affectedLabel}</dt><dd className={SUMMARY_VALUE}>{numberLabel(page.counts.affected)}개</dd></div>
        {reasonOptions.map(reason => <div className={cn(REPORT_CARD, SUMMARY)} key={reason}>
          <dt className={DT}>{REASON_LABELS[reason]}</dt><dd className={SUMMARY_VALUE}>{numberLabel(page.counts.reasons[reason] ?? 0)}개</dd>
        </div>)}
      </dl>
      <p className="mt-[0.65rem] mb-[1.15rem] text-sm text-fg-secondary">
        <strong className="text-fg-primary">{page.savedView?.name ?? (page.release ? '릴리스 연결 업무' : '프로젝트 전체')}</strong> · 열린 업무 {numberLabel(page.counts.open)}개 기준 · 조회 <time dateTime={page.generatedAt}>{new Date(page.generatedAt).toLocaleString('ko-KR')}</time>
      </p>
      <section aria-labelledby="delivery-blockers-results-heading">
        <header className="mb-[0.6rem] flex flex-wrap items-center justify-between gap-[0.55rem]">
          <h3 id="delivery-blockers-results-heading" ref={resultsHeading} tabIndex={-1} className="m-0 text-md">{affectedLabel}</h3>
          <div className="flex flex-wrap items-center gap-x-[0.8rem] gap-y-[0.55rem]">
            <span className="text-sm text-fg-secondary">{page.reason ? REASON_LABELS[page.reason] : '전체 원인'} · {numberLabel(page.total)}개</span>
            <Button variant="outline" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-65" type="button" aria-disabled={loading || !page.total} onClick={beginDraft}>
              <FileText aria-hidden="true" />회의 초안 만들기
            </Button>
          </div>
        </header>
        {page.items.length > 0 ? <ol className="m-0 grid list-none gap-3 p-0 [&>li]:min-w-0" role="list" aria-label={`${affectedLabel} 목록`}>
          {page.items.map(row => <li key={row.issue.id}><BlockerCard row={row} affectedLabel={affectedLabel} linkBusy={loading || Boolean(openingIssue)} open={open} /></li>)}
        </ol> : <p className={cn(REPORT_CARD, CARD_PAD, 'm-0 text-fg-secondary')}>{releaseMode ? '이 조건에서 준비를 확인할 업무가 없습니다.' : '이 조건에 해당하는 차단 업무가 없습니다.'}</p>}
        {page.total > page.limit && <nav className="mt-3 flex flex-wrap items-center justify-end gap-[0.55rem]" aria-label={`${affectedLabel} 페이지`}>
          <span role="status" className="me-auto text-sm text-fg-secondary">{numberLabel(page.offset + 1)}–{numberLabel(page.offset + page.items.length)} / {numberLabel(page.total)}개</span>
          <Button type="button" variant="outline" disabled={loading || !page.offset}
            onClick={() => changePage(Math.max(0, page.offset - page.limit))}>이전 페이지</Button>
          <Button type="button" variant="outline" disabled={loading || page.offset + page.limit >= page.total}
            onClick={() => changePage(page.offset + page.limit)}>다음 페이지</Button>
        </nav>}
      </section>
    </div>}
    {draftReport && <DeliveryBlockerMeetingDraftDialog report={draftReport} actorId={actorId} refresh={refresh} notify={notify} openDocument={openDocument}
      reasonLabel={draftReport.reason ? REASON_LABELS[draftReport.reason] : '전체 원인'}
      reloadReport={() => load({ savedViewId: draftReport.savedView?.id ?? '', reason: draftReport.reason ?? '', releaseId: draftReport.release?.id ?? '' })}
      onClose={() => setDraftReport(null)} />}
  </div>;
}

function ReleaseContext({ release, openPlan, openGantt }: {
  release: NonNullable<DeliveryBlockerReport['release']>;
  openPlan?: Props['onOpenReleasePlan'];
  openGantt?: Props['onOpenReleaseGantt'];
}) {
  const deadlineLabel = release.deadlineSource === 'endDate' ? '릴리스 종료일' : release.deadline ? '릴리스 목표일' : '릴리스 기한';
  return <section className={cn(REPORT_CARD, 'mt-0 mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-[0.6rem] px-4 py-[0.8rem]')} aria-label="릴리스 범위">
    <div>
      <h3 className="m-0 text-md">{release.name}</h3>
      <p className="mt-[0.2rem] mb-0 text-sm text-fg-secondary">{deadlineLabel} {release.deadline ? <time dateTime={release.deadline}>{release.deadline}</time> : '미정'}</p>
    </div>
    {(openPlan || openGantt) && <div className="flex flex-wrap gap-2">
      {openPlan && <Button variant="outline" type="button" onClick={() => openPlan(release.id)}><PackageCheck aria-hidden="true" />릴리스 계획 열기</Button>}
      {openGantt && <Button variant="outline" type="button" onClick={() => openGantt(release.id)}><CalendarRange aria-hidden="true" />릴리스 간트 열기</Button>}
    </div>}
  </section>;
}

type IssueAction = { linkBusy: boolean; open: (issue: DeliveryBlockerIssue) => void };

function BlockerIssueButton({ issue, linkBusy, open }: IssueAction & { issue: DeliveryBlockerIssue }) {
  return <button type="button" className="group inline-flex min-h-7 max-w-full items-baseline gap-[0.45rem] rounded-sm text-left text-brand-fg aria-disabled:cursor-wait aria-disabled:opacity-65"
    aria-label={`${issue.key} ${issue.title} 업무 열기`} aria-disabled={linkBusy} onClick={() => { if (!linkBusy) open(issue); }}>
    <span className="issue-key flex-none text-inherit">{issue.key}</span><strong className="min-w-0 [overflow-wrap:anywhere] group-hover:underline">{issue.title}</strong>
  </button>;
}

function BlockerCard({ row, affectedLabel, ...action }: IssueAction & { row: DeliveryBlockerRow; affectedLabel: string }) {
  const { issue, deadline, blockers, scheduleConflicts, gitlab, gitlabEvidence = [], releaseSchedule } = row;
  const manualPipelines = gitlab.manualPipelines ?? 0;
  const omittedGitlab = deliveryBlockerGitlabCount(gitlab) - gitlabEvidence.length;
  return <article className={cn(REPORT_CARD, CARD_PAD)} aria-label={`${affectedLabel} ${issue.key}`}>
    <h4 className="mt-0 mb-[0.6rem] text-md"><BlockerIssueButton issue={issue} {...action} /></h4>
    <dl className="mt-0 mb-3 grid grid-cols-4 gap-x-3 gap-y-[0.4rem] text-base max-[620px]:grid-cols-2 [&_dd]:m-0 [&_dt]:text-sm [&_dt]:text-fg-secondary">
      <div><dt>상태</dt><dd>{issue.statusLabel}</dd></div>
      <div><dt>담당자</dt><dd>{issue.assigneeName ?? '미지정'}</dd></div>
      <div><dt>우선순위</dt><dd>{PRIORITY[row.priority]}</dd></div>
      <div><dt>{deadline?.source === 'endDate' ? '종료일' : '목표 마감일'}</dt>
        <dd>{deadline ? <time dateTime={deadline.value}>{deadline.value}</time> : '미정'}</dd>
      </div>
    </dl>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,225px),1fr))] gap-[0.65rem] [&>section]:min-w-0 [&>section]:rounded-md [&>section]:border [&>section]:border-border-subtle [&>section]:bg-layer-1 [&>section]:px-3 [&>section]:py-[0.6rem] [&>section]:text-sm [&_h5]:mt-0 [&_h5]:mb-[0.35rem] [&_h5]:text-sm [&_h5>span]:ms-[0.2rem] [&_h5>span]:font-medium [&_h5>span]:text-fg-secondary [&_p]:mt-[0.2rem] [&_p]:mb-0 [&_p]:text-fg-secondary [&_ul]:m-0 [&_ul]:grid [&_ul]:list-none [&_ul]:gap-[0.3rem] [&_ul]:p-0">
      {releaseSchedule && <section>
        <h5>릴리스 일정</h5>
        <ul>
          <li>시작일 {releaseSchedule.startDate ? <time dateTime={releaseSchedule.startDate}>{releaseSchedule.startDate}</time> : '미정'}</li>
          <li>종료일 {releaseSchedule.endDate ? <time dateTime={releaseSchedule.endDate}>{releaseSchedule.endDate}</time> : '미정'}</li>
          {releaseSchedule.afterDeadline && <li>{REASON_LABELS.after_release_date}</li>}
        </ul>
      </section>}
      {blockers.total > 0 && <section>
        <h5>{REASON_LABELS.issue_block} <span>{numberLabel(blockers.total)}건</span></h5>
        <ul>{blockers.items.map(source => <li key={source.id}>
          <BlockerIssueButton issue={source} {...action} />
          {source.origin === 'jira' && <small className="block w-fit rounded-sm bg-info-subtle px-[0.4rem] py-[0.1rem] text-xs text-info-fg">Jira 이관 관계</small>}
        </li>)}</ul>
        {blockers.total > blockers.items.length && <p>앞 {numberLabel(blockers.items.length)}건을 표시합니다.</p>}
      </section>}
      {scheduleConflicts.total > 0 && <section>
        <h5>{REASON_LABELS.schedule_conflict} <span>{numberLabel(scheduleConflicts.total)}건</span></h5>
        <ul>{scheduleConflicts.items.map(conflict => <li key={`${conflict.predecessor.id}:${conflict.type}:${conflict.lagDays}`}>
          <BlockerIssueButton issue={conflict.predecessor} {...action} />
          <p>{dependencyLabel(conflict)} · {SCHEDULE_DATE_LABELS[conflict.endpoint]} <time dateTime={conflict.scheduledDate}>{conflict.scheduledDate}</time> · <time dateTime={conflict.requiredDate}>{conflict.requiredDate}</time>부터 가능</p>
        </li>)}</ul>
        {scheduleConflicts.total > scheduleConflicts.items.length && <p>앞 {numberLabel(scheduleConflicts.items.length)}건을 표시합니다.</p>}
      </section>}
      {Boolean(gitlab.blockedMergeRequests || gitlab.failedPipelines || manualPipelines) && <section>
        <h5>{REASON_LABELS.gitlab}</h5>
        <ul>
          {gitlab.blockedMergeRequests > 0 && <li>병합 확인이 필요한 MR {numberLabel(gitlab.blockedMergeRequests)}건</li>}
          {gitlab.failedPipelines > 0 && <li>실패한 파이프라인 {numberLabel(gitlab.failedPipelines)}건</li>}
          {manualPipelines > 0 && <li>{ISSUE_GITLAB_FILTER_LABELS.manual_pipeline} {numberLabel(manualPipelines)}건</li>}
        </ul>
        {gitlabEvidence.length > 0 && <ul className="mt-[0.55rem]! gap-[0.55rem]! border-t border-border-subtle pt-[0.45rem]! [&_a]:font-semibold [&_a]:text-brand-fg [&_a]:underline [&_a]:underline-offset-[0.15em] [&_a_svg]:ms-[0.3em] [&_a_svg]:inline [&_a_svg]:align-text-bottom" aria-label="GitLab 원인 활동">
          {gitlabEvidence.map(evidence => {
            const label = deliveryBlockerGitlabLabel(evidence);
            return <li key={evidence.id}>
              {evidence.href
                ? <a href={evidence.href} target="_blank" rel="noopener noreferrer">{label}<ExternalLink size={13} aria-hidden="true" /></a>
                : <strong>{label}</strong>}
              <p>{deliveryBlockerGitlabState(evidence)}</p>
            </li>;
          })}
        </ul>}
        {gitlabEvidence.length > 0 && omittedGitlab > 0 && <p>표시된 활동 외 {numberLabel(omittedGitlab)}건</p>}
      </section>}
    </div>
  </article>;
}

const CARD_PAD = 'min-w-0 px-5 py-[1.15rem] max-[620px]:p-[0.85rem]';
const CONTROL = 'min-w-0 font-semibold';
const SELECT = 'mt-[0.35rem] w-full max-w-full';
const NOTICE = 'm-0 rounded-md bg-brand-subtle px-[0.8rem] py-[0.6rem] text-sm text-fg-secondary';
const SUMMARY = 'px-4 py-[0.8rem]';
const DT = 'text-sm text-fg-secondary';
const SUMMARY_VALUE = 'mt-[0.2rem] mb-0 ml-0 text-2xl font-semibold text-fg-primary';
