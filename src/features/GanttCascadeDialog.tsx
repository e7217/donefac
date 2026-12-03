'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Check, RefreshCw } from 'lucide-react';
import type { AutomaticSchedulePreview, Issue, Project, ScheduleAnchorChange, ScheduleUndoScope, WorkspaceSnapshot } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import type { ScheduleApplyResult } from './AutomaticScheduleDialog';
import { GanttTeamFollowUpChooser, type TeamFollowUpChoice } from './GanttTeamFollowUpChooser';
import { errorMessage } from './schedule-utils';
import { scheduleUndoHeaders } from './schedule-undo';
import { groupActiveTeamBlockers } from './team-follow-up-choices';
import { Button } from '@/src/components/ui/button';
import { DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { GanttReviewDialog, previewDialog as pd } from './GanttReviewDialog';

export type CascadeAnchorChange = ScheduleAnchorChange;

type SourceDates = Pick<Issue, 'startDate' | 'endDate'>;
type SourceSchedule = SourceDates & Pick<Issue, 'version'>;

export type TeamFollowUpSelection = {
  choices: readonly TeamFollowUpChoice[];
  source: Pick<Issue, 'id' | 'key' | 'projectId'> & SourceSchedule;
  initialChange?: ScheduleAnchorChange;
};

type Props = {
  actorId: string;
  undoScope: ScheduleUndoScope;
  onClose: () => void;
  onApplied: (result: ScheduleApplyResult, unchangedSource?: SourceSchedule) => Promise<void> | void;
  onBusyChange: (value: boolean) => void;
  onInputDirtyChange?: (dirty: boolean) => void;
  onOutcomeUnknownChange?: (unknown: boolean) => void;
} & (
  | { projectId: string; anchorChange: CascadeAnchorChange; teamFollowUp?: never; projects?: never; restoreGeneration?: never }
  | { teamFollowUp: TeamFollowUpSelection; projects: readonly Project[]; restoreGeneration: WorkspaceSnapshot['restoreGeneration']; projectId?: never; anchorChange?: never }
);

type Operation = 'preview' | 'apply' | 'recover' | 'refresh' | 'relations';
type RelationReview = { source: Issue; choices: TeamFollowUpChoice[]; projects: Project[]; reviewedIds: string[] };

function isApplyResult(value: ScheduleApplyResult | { applied: false }): value is ScheduleApplyResult {
  return Boolean(value && 'undoId' in value && typeof value.undoId === 'string' && Array.isArray(value.updated));
}

function datesMatch(left: SourceDates, right: SourceDates) {
  return left.startDate === right.startDate && left.endDate === right.endDate;
}

function dateValues({ startDate, endDate }: SourceDates): SourceDates {
  return { startDate, endDate };
}

function rebaseDates(dates: SourceDates, previous: SourceDates, latest: SourceDates): SourceDates {
  return {
    startDate: dates.startDate === previous.startDate ? latest.startDate : dates.startDate,
    endDate: dates.endDate === previous.endDate ? latest.endDate : dates.endDate,
  };
}

function currentSourceSchedule(cause: unknown): SourceSchedule | null {
  if (!(cause instanceof ApiError) || cause.status !== 409 || !cause.details || typeof cause.details !== 'object') return null;
  const { reason, currentVersion, startDate, endDate } = cause.details as Record<string, unknown>;
  if (reason !== 'stale_team_follow_up_source' || typeof currentVersion !== 'number' || !Number.isSafeInteger(currentVersion) ||
      (startDate !== null && typeof startDate !== 'string') || (endDate !== null && typeof endDate !== 'string')) return null;
  return { version: currentVersion, startDate, endDate };
}

function needsRelationReview(cause: unknown) {
  return cause instanceof ApiError && (cause.status === 409 || cause.status === 404) &&
    (cause.details as { reason?: unknown } | null)?.reason === 'stale_team_follow_up_relations';
}

export function GanttCascadeDialog({
  projectId, anchorChange, teamFollowUp, projects, restoreGeneration, actorId, undoScope, onClose, onApplied, onBusyChange,
  onInputDirtyChange, onOutcomeUnknownChange,
}: Props) {
  const sourceDateErrorId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<AutomaticSchedulePreview | null>(null);
  const [pending, setPending] = useState<Operation | null>('preview');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [freshPreviewNeeded, setFreshPreviewNeeded] = useState(false);
  const [applied, setApplied] = useState<ScheduleApplyResult | null>(null);
  const initialChange = teamFollowUp?.initialChange;
  const [sourceBaseline, setSourceBaseline] = useState<SourceSchedule | null>(teamFollowUp?.source ?? null);
  const [sourceDates, setSourceDates] = useState<SourceDates>(() => teamFollowUp
    ? dateValues(initialChange ?? teamFollowUp.source) : { startDate: null, endDate: null });
  const [handoffDates, setHandoffDates] = useState<SourceDates | null>(() => initialChange ? dateValues(initialChange) : null);
  const [reviewedSourceDates, setReviewedSourceDates] = useState<SourceDates | null>(null);
  const [staleSource, setStaleSource] = useState<SourceSchedule | null>(null);
  const [staleRelations, setStaleRelations] = useState(false);
  const [relationReview, setRelationReview] = useState<RelationReview | null>(null);
  const [choices, setChoices] = useState(teamFollowUp?.choices);
  const [reviewedProjects, setReviewedProjects] = useState<readonly Project[]>();
  const fromIssue = undoScope.kind === 'issue';
  const route = teamFollowUp ? '/schedule/team-follow-up' : '/schedule/auto';
  const sourceDatesDirty = sourceBaseline !== null && !datesMatch(sourceDates, sourceBaseline);
  const inputDirty = !applied && (handoffDates ? !datesMatch(sourceDates, handoffDates) : sourceDatesDirty);
  const sourceDateOrderInvalid = Boolean(sourceDates.startDate && sourceDates.endDate && sourceDates.startDate > sourceDates.endDate);
  const sourceDatesNeedPreview = reviewedSourceDates !== null && !datesMatch(sourceDates, reviewedSourceDates);
  const needsPreview = freshPreviewNeeded || sourceDatesNeedPreview || staleSource !== null || staleRelations;

  const begin = useCallback((operation: Operation) => {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    setPending(operation);
    setError('');
    setStatus('');
    onBusyChange(true);
    return controller;
  }, [onBusyChange]);

  const finish = useCallback((controller: AbortController) => {
    if (request.current !== controller) return;
    request.current = null;
    setPending(null);
    onBusyChange(false);
  }, [onBusyChange]);

  const load = useCallback(async (change?: ScheduleAnchorChange, reviewedDates?: SourceDates, selected = teamFollowUp?.choices) => {
    const controller = begin('preview');
    if (!controller) return;
    setFreshPreviewNeeded(true);
    try {
      const relations = selected?.map(({ relation }) => ({ relationId: relation.id, expectedVersion: relation.version }));
      const input = relations ? { ...(relations.length === 1 ? relations[0] : { relations }),
        ...(change ? { anchorChange: change } : {}) } : { projectId, anchorChange };
      const result = await api<AutomaticSchedulePreview>(`${route}-preview`, {
        method: 'POST', signal: controller.signal, body: JSON.stringify(input),
      });
      if (controller.signal.aborted) return;
      setPreview(result);
      if (teamFollowUp) {
        const savedSource = change ? undefined : result.teamFollowUp?.sourceSchedule;
        if (savedSource) {
          const dates = dateValues(savedSource);
          setSourceBaseline(savedSource);
          setSourceDates(dates);
          setReviewedSourceDates(dates);
        } else setReviewedSourceDates(reviewedDates ?? dateValues(teamFollowUp.source));
      }
      setFreshPreviewNeeded(false);
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (teamFollowUp) {
          setStaleSource(currentSourceSchedule(cause));
          setStaleRelations(needsRelationReview(cause));
        }
        setError(errorMessage(cause));
      }
    } finally { finish(controller); }
  }, [anchorChange, begin, finish, projectId, route, teamFollowUp]);

  useLayoutEffect(() => {
    if (relationReview) return;
    const active = document.activeElement;
    if (!dialog.current?.contains(active) || active?.matches(':disabled')) dialog.current?.focus({ preventScroll: true });
  }, [pending, outcomeUnknown, needsPreview, sourceDatesDirty, staleSource, applied, relationReview]);
  useLayoutEffect(() => {
    onInputDirtyChange?.(inputDirty);
    return () => onInputDirtyChange?.(false);
  }, [onInputDirtyChange, inputDirty]);
  useEffect(() => {
    const scheduled = window.setTimeout(() => void load(initialChange, initialChange), 0);
    return () => {
      window.clearTimeout(scheduled);
      const active = request.current;
      if (active) {
        active.abort();
        request.current = null;
        onBusyChange(false);
      }
    };
  }, [load, onBusyChange, initialChange]);

  function reloadPreview() {
    if (staleSource || staleRelations || sourceDateOrderInvalid) return;
    const change = teamFollowUp && sourceBaseline && (sourceDatesDirty || initialChange)
      ? { id: teamFollowUp.source.id, expectedVersion: sourceBaseline.version, ...sourceDates }
      : undefined;
    void load(change, teamFollowUp ? sourceDates : undefined, choices);
  }

  async function loadCurrentRelations() {
    if (!teamFollowUp || !choices || !staleRelations) return;
    const controller = begin('relations');
    if (!controller) return;
    try {
      const snapshot = await api<WorkspaceSnapshot>('/workspace', { cache: 'no-store', headers: { 'X-Actor-Id': actorId },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) });
      if (controller.signal.aborted) return;
      if (!restoreGeneration || snapshot.restoreGeneration !== restoreGeneration) {
        setError('워크스페이스가 복원되었습니다. 최신 업무를 연 뒤 일정과 차단 관계를 다시 확인해 주세요.');
        return;
      }
      const source = snapshot.issues.find(issue => issue.id === teamFollowUp.source.id && issue.projectId === teamFollowUp.source.projectId);
      const projectsById = new Map(snapshot.projects.map(project => [project.id, project]));
      const current = source && groupActiveTeamBlockers(snapshot, projectsById).outgoing.get(source.id);
      if (!source || !current?.length) {
        setError('같은 선행 업무에서 다시 선택할 열린 차단 관계가 없습니다. 입력한 날짜를 확인해 주세요.');
        return;
      }
      const previous = new Map(choices.map(choice => [choice.relation.id, choice]));
      const reviewedIds = current.filter(({ relation, target }) => {
        const prior = previous.get(relation.id);
        return prior?.target.id === target.id && prior.target.projectId === target.projectId;
      }).map(({ relation }) => relation.id);
      setRelationReview({ source, choices: current, projects: snapshot.projects, reviewedIds });
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally { finish(controller); }
  }

  function reviewSelectedRelations(selected: readonly TeamFollowUpChoice[]) {
    if (!relationReview || !sourceBaseline || !selected.length) return;
    const { source, projects } = relationReview;
    const dates = rebaseDates(sourceDates, sourceBaseline, source);
    if (handoffDates) setHandoffDates(rebaseDates(handoffDates, sourceBaseline, source));
    setSourceBaseline({ ...dateValues(source), version: source.version });
    setSourceDates(dates);
    setChoices(selected);
    setReviewedProjects(projects);
    setStaleSource(null);
    setStaleRelations(false);
    setRelationReview(null);
    setPreview(null);
    setError('');
    setFreshPreviewNeeded(true);
    if (dates.startDate && dates.endDate && dates.startDate > dates.endDate) return;
    const change = !datesMatch(dates, source) ? { id: source.id, expectedVersion: source.version, ...dates } : undefined;
    void load(change, dates, selected);
  }

  function rebaseSource() {
    if (!staleSource || !sourceBaseline) return;
    setSourceDates(rebaseDates(sourceDates, sourceBaseline, staleSource));
    if (handoffDates) setHandoffDates(rebaseDates(handoffDates, sourceBaseline, staleSource));
    setSourceBaseline(staleSource);
    setStaleSource(null);
    setError('');
    setFreshPreviewNeeded(true);
  }

  async function reflect(result: ScheduleApplyResult) {
    setApplied(result);
    try { await onApplied(result, preview?.teamFollowUp?.sourceSchedule); }
    catch { setError(fromIssue ? '일정이 저장되었습니다. 업무를 다시 불러와 주세요.' : '일정이 저장되었습니다. 간트 화면을 다시 불러와 주세요.'); }
  }

  function updateOutcomeUnknown(unknown: boolean) {
    setOutcomeUnknown(unknown);
    onOutcomeUnknownChange?.(unknown);
  }

  async function apply(recovering: boolean) {
    if (!preview || applied || preview.blocking.length || !preview.changes.length) return;
    if (!recovering && (needsPreview || outcomeUnknown || Date.parse(preview.expiresAt) <= Date.now())) {
      setFreshPreviewNeeded(true);
      setError('미리보기를 다시 계산한 뒤 적용해 주세요.');
      return;
    }
    const controller = begin(recovering ? 'recover' : 'apply');
    if (!controller) return;
    try {
      const result = recovering
        ? await api<ScheduleApplyResult | { applied: false }>(`${route}-result/${encodeURIComponent(preview.previewId)}`, { signal: controller.signal, cache: 'no-store' })
        : await api<ScheduleApplyResult>(`${route}-apply`, {
          method: 'POST', signal: controller.signal, headers: scheduleUndoHeaders(undoScope, actorId), body: JSON.stringify({ previewId: preview.previewId }),
        });
      if (controller.signal.aborted) return;
      if (!isApplyResult(result)) {
        if (!recovering || result?.applied !== false) throw new Error('적용 결과를 확인하지 못했습니다.');
        updateOutcomeUnknown(false);
        setStatus('아직 저장된 결과가 없습니다. 같은 제안을 다시 적용할 수 있습니다.');
        return;
      }
      updateOutcomeUnknown(false);
      await reflect(result);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const ambiguous = recovering || !(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408;
      updateOutcomeUnknown(ambiguous);
      if (!ambiguous) {
        if (teamFollowUp) {
          setStaleSource(currentSourceSchedule(cause));
          setStaleRelations(needsRelationReview(cause));
        }
        setFreshPreviewNeeded(true);
      }
      setError(ambiguous ? '적용 여부를 확인하지 못했습니다. 같은 제안의 적용 결과를 다시 확인해 주세요.' : errorMessage(cause));
    } finally { finish(controller); }
  }

  async function refreshApplied() {
    if (!applied) return;
    const controller = begin('refresh');
    if (!controller) return;
    try { await reflect(applied); }
    finally { finish(controller); }
  }

  function close() {
    if (request.current) return;
    const returnTarget = fromIssue ? '업무 상세로' : initialChange ? '이전 일정 화면으로' : teamFollowUp ? '차단 관계 목록으로' : '입력으로';
    if (outcomeUnknown) {
      if (!window.confirm(`일정 적용 여부를 확인하지 못했습니다. ${returnTarget} 돌아갈까요?`)) return;
    } else if (inputDirty && !window.confirm(`여기서 수정한 선행 업무 일정을 버리고 ${returnTarget} 돌아갈까요?`)) return;
    onClose();
  }

  const canApply = preview && preview.changes.length > 0 && !preview.blocking.length && !needsPreview;
  const anchorId = teamFollowUp?.source.id ?? anchorChange?.id;
  const anchorListed = preview?.changes.some(change => change.id === anchorId);
  const singleChoice = choices?.length === 1 ? choices[0] : undefined;
  const selectedTargets = new Set(choices?.map(({ target }) => target.id));
  const projectNames = new Map((reviewedProjects ?? projects)?.map(project => [project.id, project.name]));
  /* Escape and outside clicks go through close(), which guards unsaved dates and unknown outcomes; callers restore focus. */
  return <><GanttReviewDialog onDismiss={close} ref={dialog} aria-describedby={undefined}
      className={`${pd.content}${teamFollowUp ? ' gantt-team-follow-up-modal' : ''}`}
      onOpenAutoFocus={event => { event.preventDefault(); dialog.current?.focus({ preventScroll: true }); }}>
    <header className={pd.header}><div><DialogTitle className={pd.title}>{teamFollowUp ? '프로젝트 간 후행 일정 검토' : '후행 일정 미리보기'}</DialogTitle>
      {teamFollowUp ? <>
        {singleChoice ? <>
          <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]"><strong>{teamFollowUp.source.key} → {singleChoice.target.key}</strong></p>
          <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]">{projectNames.get(singleChoice.target.projectId) ?? '프로젝트 정보 없음'}</p>
          {singleChoice.relation.origin === 'jira' && <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]">Jira 이관 관계</p>}
        </> : <>
          <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]">선행 업무 <strong>{teamFollowUp.source.key}</strong></p>
          <ul className="my-2 grid gap-1 ps-5 [overflow-wrap:anywhere]" role="list" aria-label="선택한 후행 업무">
            {choices?.map(({ relation, target }) => <li key={relation.id}>
              <strong>{target.key}</strong> · {target.title}
              <small className="block text-fg-secondary">{projectNames.get(target.projectId) ?? '프로젝트 정보 없음'}{relation.origin === 'jira' && ' · Jira 이관 관계'}</small>
            </li>)}
          </ul>
        </>}
        {preview?.teamFollowUp && <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]">기준 업무 종료일 <strong>{preview.teamFollowUp.sourceEndDate ?? '미정'}</strong></p>}
        <p className="mt-1.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]">선행 업무의 일정으로 후행 업무가 각 프로젝트 달력에서 얼마나 밀리는지 확인합니다.</p>
      </> : <>
        <p className={pd.lead}>선후행 조건을 맞추는 데 필요한 만큼 후행 일정을 미룹니다.</p>
        {!anchorListed && anchorChange && <p className={pd.lead}>입력한 일정 {anchorChange.startDate ?? '미정'} ~ {anchorChange.endDate ?? '미정'}</p>}
      </>}</div></header>
    {teamFollowUp && sourceBaseline && <fieldset className="mx-6 my-3 grid min-w-0 grid-cols-2 gap-2 rounded-md border border-border-subtle px-3 pt-2 pb-2.5 max-[550px]:mx-3 [&>button]:col-span-full [&>button]:justify-self-start [&>p]:col-span-full [&>p]:m-0" disabled={Boolean(pending || outcomeUnknown || applied)}>
      <legend className="px-1 text-sm font-semibold text-fg-primary">선행 업무 일정</legend>
      <label className="grid min-w-0 gap-1 text-sm">선행 업무 시작일<Input className="px-1.5" type="date" min="0000-01-01" max="9999-12-31"
        aria-invalid={sourceDateOrderInvalid || undefined} aria-describedby={sourceDateOrderInvalid ? sourceDateErrorId : undefined}
        value={sourceDates.startDate ?? ''} onChange={event => setSourceDates({ ...sourceDates, startDate: event.target.value || null })} /></label>
      <label className="grid min-w-0 gap-1 text-sm">선행 업무 종료일<Input className="px-1.5" type="date" min="0000-01-01" max="9999-12-31"
        aria-invalid={sourceDateOrderInvalid || undefined} aria-describedby={sourceDateOrderInvalid ? sourceDateErrorId : undefined}
        value={sourceDates.endDate ?? ''} onChange={event => setSourceDates({ ...sourceDates, endDate: event.target.value || null })} /></label>
      <Button variant="ghost" type="button" disabled={!sourceDatesDirty} onClick={() => setSourceDates(dateValues(sourceBaseline))}>저장된 날짜로 되돌리기</Button>
      {sourceDateOrderInvalid && <p id={sourceDateErrorId} className="rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-[1.65] text-danger-fg" role="alert">시작일과 같거나 그 이후의 종료일을 입력해 주세요.</p>}
    </fieldset>}
    {staleSource && <div className="mx-6 my-2 text-sm max-[550px]:mx-3">
      <p className="mt-0 mb-1.5">최신 선행 업무 일정 <strong>{staleSource.startDate ?? '미정'} ~ {staleSource.endDate ?? '미정'}</strong></p>
      <Button variant="outline" type="button" onClick={rebaseSource}>최신 일정 기준으로 다시 검토</Button>
    </div>}
    {sourceDatesNeedPreview && !pending && !staleSource && !staleRelations && <p className="mx-6 my-2 text-sm text-fg-tertiary max-[550px]:mx-3" role="status">입력한 날짜로 미리보기를 다시 계산해 주세요.</p>}
    {pending === 'relations' && <p className={pd.note} role="status">최신 차단 관계를 불러오는 중입니다.</p>}
    {pending === 'preview' && <p className={pd.note} role="status">선후행 일정을 계산하는 중입니다.</p>}
    {preview?.blocking.length ? <div className={pd.warnings} role="alert"><AlertCircle size={17} aria-hidden="true" />
      <div><strong>함께 적용하기 전에 해결할 항목</strong>{preview.blocking.map(text => <p key={text}>{text}</p>)}</div></div> : null}
    {preview?.warnings.length ? <div className={pd.warnings}><AlertCircle size={17} aria-hidden="true" />
      <div><strong>검토할 일정</strong>{preview.warnings.map(text => <p key={text}>{text}</p>)}</div></div> : null}
    {error && <p className={pd.error} role="alert">{error}</p>}
    {status && <p className={pd.note} role="status">{status}</p>}
    {preview && <div className={pd.tableWrap}><Table aria-label="검토할 업무 일정" className={pd.table} containerClassName="overflow-visible">
      <TableHeader><TableRow className={pd.row}><TableHead className={pd.head} scope="col">업무</TableHead><TableHead className={pd.head} scope="col">이전 일정</TableHead><TableHead className={pd.head} aria-hidden="true" /><TableHead className={pd.head} scope="col">검토 일정</TableHead></TableRow></TableHeader>
      <TableBody>{preview.changes.map(change => <TableRow key={change.id} className={pd.row}>
        <TableCell className={`${pd.cell} ${pd.issueCell} [&>small]:text-fg-secondary [&>small]:[overflow-wrap:anywhere]`}><span className="issue-key">{change.key}</span><strong>{change.title}</strong>
          {teamFollowUp && change.projectId && <small data-schedule-project={change.projectId}>{projectNames.get(change.projectId) ?? '프로젝트 정보 없음'}</small>}
          <small>{change.id === anchorId ? (teamFollowUp ? '선행 업무' : '입력한 업무') : selectedTargets.has(change.id) ? '차단되는 업무' : '후행 업무'}</small></TableCell>
        <TableCell className={pd.cell}>{change.fromStart ?? '미정'}<br />{change.fromEnd ?? '미정'}</TableCell><TableCell className={pd.cell}><ArrowRight aria-hidden="true" size={16} /></TableCell>
        <TableCell className={`${pd.cell} ${pd.newDates}`}>{change.toStart ?? '미정'}<br />{change.toEnd ?? '미정'}</TableCell>
      </TableRow>)}</TableBody></Table>
      {!preview.changes.length && <p className={pd.empty}>적용할 일정 변경이 없습니다.</p>}
    </div>}
    <footer className={pd.footer}><span className={pd.footerNote}>함께 적용한 날짜는 {fromIssue ? '업무 상세에서' : '간트에서'} 한 번에 되돌릴 수 있습니다.</span>
      <Button variant="ghost" type="button" disabled={Boolean(pending)} onClick={close}>돌아가기</Button>
      {applied ? <Button type="button" disabled={Boolean(pending)} onClick={() => void refreshApplied()}><RefreshCw size={15} />{fromIssue ? '업무 다시 불러오기' : '간트 다시 불러오기'}</Button>
        : outcomeUnknown ? <Button type="button" disabled={Boolean(pending)} onClick={() => void apply(true)}><RefreshCw size={15} />적용 결과 다시 확인</Button>
        : <>
          {staleRelations && <Button variant="outline" type="button" disabled={Boolean(pending)}
            onClick={() => void loadCurrentRelations()}><RefreshCw size={15} />최신 차단 관계 확인</Button>}
          {needsPreview && !pending && !staleSource && !staleRelations && <Button variant="outline" type="button" disabled={sourceDateOrderInvalid}
            onClick={reloadPreview}><RefreshCw size={15} />미리보기 다시 계산</Button>}
          {preview && (teamFollowUp || !needsPreview || pending) && <Button type="button" disabled={Boolean(pending) || !canApply}
            onClick={() => void apply(false)}><Check size={16} />{pending === 'apply' ? '적용 중…' : '함께 적용'}</Button>}
        </>}
    </footer>
  </GanttReviewDialog>
  {relationReview && <GanttTeamFollowUpChooser source={relationReview.source} choices={relationReview.choices}
    projects={relationReview.projects} reviewedIds={relationReview.reviewedIds} onChoose={reviewSelectedRelations} onClose={() => setRelationReview(null)} />}
  </>;
}
