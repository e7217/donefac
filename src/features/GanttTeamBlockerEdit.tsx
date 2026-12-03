'use client';

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Link2, Loader2, RefreshCw, X } from 'lucide-react';
import { isCalendarDate } from '../../shared/calendar';
import type {
  Issue, Project, ScheduleBulkLinkDateEdit, ScheduleTeamBlockerApplyResult, ScheduleTeamBlockerInput, ScheduleTeamBlockerPreview, ScheduleUndoScope,
} from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { isUncertainScheduleResponse, scheduleUndoHeaders } from './schedule-undo';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { DialogTitle } from '@/src/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/src/components/ui/radio-group';
import { cn } from '@/src/lib/utils';
import { ScheduleDialog, scheduleDialog as sd } from './ScheduleDialog';

type Dates = Pick<Issue, 'startDate' | 'endDate'>;
type DateField = keyof Dates;
const dateOptions = { saved: '저장값 사용', draft: '간트 입력 사용' } as const;
type DateOption = keyof typeof dateOptions;
type DateChoices = Partial<Record<DateField, { saved: string | null; option: DateOption }>>;
type DateConflict = { saved: string | null; draft: string | null; option: DateOption | undefined };
export type TeamBlockerDateDraft = {
  source: Pick<Issue, 'id' | 'version'> & Dates;
  changes: Partial<Dates>;
};

type Props = {
  source: Issue;
  target: Issue;
  projects: readonly Pick<Project, 'id' | 'name'>[];
  sourceDraft?: TeamBlockerDateDraft;
  targetDraft?: TeamBlockerDateDraft;
  actorId: string;
  undoScope: ScheduleUndoScope;
  refresh: () => Promise<void>;
  onDraftChange: (dirty: boolean, pending: boolean, awaitingResult?: boolean) => void;
  onClose: () => void;
  onApplied: (result: ScheduleTeamBlockerApplyResult, reviewedDates: readonly ScheduleBulkLinkDateEdit[]) => Promise<void>;
};

type Pending = 'preview' | 'apply' | 'recover' | 'refresh' | 'reflect';
type Review = { key: string; result: ScheduleTeamBlockerPreview; reviewedDates: readonly ScheduleBulkLinkDateEdit[] };
type Receipt = { result: ScheduleTeamBlockerApplyResult; reviewedDates: readonly ScheduleBulkLinkDateEdit[] };
const endpoint = '/schedule/team-blocker-edit';
const fields = [
  { field: 'startDate', label: '시작일' },
  { field: 'endDate', label: '종료일' },
] as const;
const pendingLabel: Record<Pending, string> = {
  preview: '날짜와 차단 관계를 검토하는 중입니다.',
  apply: '검토한 날짜와 차단 관계를 적용하는 중입니다.',
  recover: '이전 적용 요청의 결과를 확인하는 중입니다.',
  refresh: '최신 업무와 날짜를 불러오는 중입니다.',
  reflect: '적용 결과를 화면에 반영하는 중입니다.',
};

function reviewDates(issue: Issue, draft: TeamBlockerDateDraft | undefined, included: boolean, choices: DateChoices) {
  const dates: Partial<Dates> = {};
  const conflicts: Partial<Record<DateField, DateConflict>> = {};
  if (included && draft?.source.id === issue.id) {
    for (const { field } of fields) {
      const value = draft.changes[field];
      if (value === undefined) continue;
      const saved = issue[field];
      const decision = choices[field];
      if (saved !== value && (saved !== draft.source[field] || decision)) {
        const option = decision?.saved === saved ? decision?.option : undefined;
        conflicts[field] = { saved, draft: value, option };
        if (!option) continue;
        dates[field] = option === 'saved' ? saved : value;
      } else dates[field] = value;
    }
  }
  return { dates, conflicts, unresolved: Object.values(conflicts).some(conflict => !conflict.option) };
}

function versionedIssue(issue: Issue, dates: Partial<Dates>): ScheduleTeamBlockerInput['source'] {
  return { id: issue.id, expectedVersion: issue.version, ...(Object.keys(dates).length ? { dates } : {}) };
}

function dateProblem(issue: Issue, changes: Partial<Dates>) {
  if (Object.values(changes).some(value => value !== null && !isCalendarDate(value))) {
    return `${issue.key}의 날짜 형식을 확인해 주세요.`;
  }
  const { startDate, endDate } = { ...issue, ...changes };
  return startDate && endDate && startDate > endDate ? `${issue.key}의 시작일이 종료일보다 늦습니다.` : '';
}

export function GanttTeamBlockerEdit({
  source, target, projects, sourceDraft, targetDraft, actorId, undoScope, refresh, onDraftChange, onClose, onApplied,
}: Props) {
  const reviewId = useId();
  const followUpHelpId = useId();
  const [includeSource, setIncludeSource] = useState(true);
  const [includeTarget, setIncludeTarget] = useState(true);
  const [sourceChoices, setSourceChoices] = useState<DateChoices>({});
  const [targetChoices, setTargetChoices] = useState<DateChoices>({});
  const [rescheduleSuccessors, setRescheduleSuccessors] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [retryId, setRetryId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const modal = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<'review' | 'error' | 'retry' | 'preview' | null>(null);
  const request = useRef<AbortController | null>(null);

  const sourceReview = reviewDates(source, sourceDraft, includeSource, sourceChoices);
  const targetReview = reviewDates(target, targetDraft, includeTarget, targetChoices);
  const input: ScheduleTeamBlockerInput = {
    source: versionedIssue(source, sourceReview.dates), target: versionedIssue(target, targetReview.dates),
    ...(rescheduleSuccessors ? { rescheduleSuccessors: true } : {}),
  };
  const key = JSON.stringify([source.projectId, target.projectId, input]);
  const problem = source.projectId === target.projectId ? '서로 다른 프로젝트의 업무를 선택해 주세요.'
    : sourceReview.unresolved || targetReview.unresolved ? '저장값이 바뀐 날짜마다 반영할 값을 고르세요.'
      : dateProblem(source, sourceReview.dates) || dateProblem(target, targetReview.dates);
  const projectNames = new Map(projects.map(project => [project.id, project.name]));
  const followUpIssueIds = new Set(review?.result.followUpIssueIds);
  const reviewErrors = review?.result.errors ?? [];
  const expiresAt = review?.result.expiresAt;
  const expiry = expiresAt ? Date.parse(expiresAt) : NaN;
  const locked = Boolean(pending || retryId || receipt);
  const canPreview = Boolean(actorId && !locked && !problem && !reloadNeeded);
  const applyId = canPreview && review?.key === key && !reviewErrors.length && expiry > clock ? review.result.previewId : null;

  const reportDraft = useEffectEvent(onDraftChange);
  useLayoutEffect(() => {
    reportDraft(!receipt, Boolean(pending), Boolean(retryId));
  }, [pending, receipt, retryId]);
  /* Opening focus moves to the heading in onOpenAutoFocus, once the portalled dialog has mounted. */
  useLayoutEffect(() => () => {
    request.current?.abort();
    request.current = null;
    reportDraft(false, false, false);
  }, []);

  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiry]);

  useLayoutEffect(() => {
    if (pending) {
      heading.current?.focus({ preventScroll: true });
      return;
    }
    const target = focusAfter.current;
    focusAfter.current = null;
    if (target === 'review') reviewHeading.current?.focus();
    else if (target === 'error') errorNotice.current?.focus();
    else if (target === 'retry') retryButton.current?.focus();
    else if (target === 'preview') (modal.current?.querySelector<HTMLElement>('[data-unresolved-date]') ?? previewButton.current)?.focus();
  }, [pending]);

  function begin(kind: Pending) {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    focusAfter.current = null;
    setPending(kind);
    setError('');
    setNotice('');
    onDraftChange(!receipt, true, Boolean(retryId));
    return controller;
  }

  function finish(controller: AbortController) {
    if (request.current !== controller || controller.signal.aborted) return;
    request.current = null;
    setPending(null);
  }

  function close() {
    if (request.current || retryId && !window.confirm('날짜와 차단 관계가 이미 적용됐을 수 있습니다. 적용 결과 확인을 닫을까요?')) return;
    onDraftChange(false, false, false);
    onClose();
  }

  function resetReview() {
    setReview(null);
    setError('');
    setNotice('');
  }

  async function preview() {
    if (!canPreview) return;
    const controller = begin('preview');
    if (!controller) return;
    setReview(null);
    try {
      const result = await api<ScheduleTeamBlockerPreview>(`${endpoint}/preview`, {
        method: 'POST', headers: { 'X-Actor-Id': actorId }, body: JSON.stringify(input), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result?.sourceId !== input.source.id || result.targetId !== input.target.id ||
          !Array.isArray(result.changes) || !Array.isArray(result.warnings) ||
          result.errors !== undefined && !Array.isArray(result.errors) ||
          result.followUpIssueIds !== undefined && !Array.isArray(result.followUpIssueIds)) {
        throw new Error('검토할 날짜와 차단 관계를 확인하지 못했습니다.');
      }
      setClock(Date.now());
      const reviewedDates = [input.source, input.target].flatMap(({ id, expectedVersion, dates }) =>
        dates ? [{ issue: { id, expectedVersion }, changes: dates }] : []);
      setReview({ key, result, reviewedDates });
      focusAfter.current = 'review';
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [404, 409, 410].includes(cause.status)) setReloadNeeded(true);
      setError(`${errorMessage(cause)} 날짜 입력을 유지했습니다.`);
      focusAfter.current = 'error';
    } finally { finish(controller); }
  }

  async function reload() {
    const controller = begin('refresh');
    if (!controller) return;
    setReview(null);
    try {
      await refresh();
      if (controller.signal.aborted) return;
      setReloadNeeded(false);
      setNotice('입력한 날짜를 유지했습니다. 현재 저장값을 비교한 뒤 미리보기를 만들어 주세요.');
      focusAfter.current = 'preview';
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(`${errorMessage(cause)} 날짜 입력을 유지했습니다.`);
      focusAfter.current = 'error';
    } finally { finish(controller); }
  }

  async function reflect({ result, reviewedDates }: Receipt, controller: AbortController) {
    try { await onApplied(result, reviewedDates); }
    catch (cause) {
      if (controller.signal.aborted) return;
      setError(`날짜와 차단 관계를 적용했습니다. ${errorMessage(cause)} 화면에 다시 반영할 수 있습니다.`);
      focusAfter.current = 'error';
    }
  }

  async function apply(id: string, recovering: boolean) {
    if (review?.result.previewId !== id || (recovering ? id !== retryId : id !== applyId || Date.now() >= expiry)) {
      setClock(Date.now());
      return;
    }
    const controller = begin(recovering ? 'recover' : 'apply');
    if (!controller) return;
    try {
      const result = await api<ScheduleTeamBlockerApplyResult>(`${endpoint}/apply`, {
        method: 'POST', headers: scheduleUndoHeaders(undoScope, actorId),
        body: JSON.stringify({ previewId: id }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!result?.undoId || !Array.isArray(result.updated) || !Array.isArray(result.warnings) ||
          JSON.stringify(result.followUpIssueIds ?? []) !== JSON.stringify(review.result.followUpIssueIds ?? []) ||
          result.relation?.sourceIssueId !== review.result.sourceId || result.relation.targetIssueId !== review.result.targetId ||
          result.relation.type !== 'blocks') throw new Error('적용 결과를 확인하지 못했습니다.');
      const receipt = { result, reviewedDates: review.reviewedDates };
      setReceipt(receipt);
      setRetryId(null);
      onDraftChange(false, true, false);
      await reflect(receipt, controller);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const errorStatus = cause instanceof ApiError ? cause.status : undefined;
      const uncertain = isUncertainScheduleResponse(cause) || recovering && (errorStatus === 401 || errorStatus === 403);
      setRetryId(uncertain ? id : null);
      if (uncertain) {
        setError('적용 여부를 확인하지 못했습니다. 같은 요청으로 적용 결과를 다시 확인해 주세요.');
        focusAfter.current = 'retry';
      } else {
        setReview(null);
        if (errorStatus === 404 || errorStatus === 409 || errorStatus === 410) setReloadNeeded(true);
        setError(`${errorMessage(cause)} 날짜 입력을 유지했습니다.`);
        focusAfter.current = 'error';
      }
    } finally { finish(controller); }
  }

  async function retryReflection() {
    if (!receipt) return;
    const controller = begin('reflect');
    if (!controller) return;
    try { await reflect(receipt, controller); }
    finally { finish(controller); }
  }

  /* Modal like the native <dialog>.showModal() it replaces: the page behind is inert. */
  return <ScheduleDialog modal ref={modal} onDismiss={close} aria-describedby={undefined}
    className="w-[min(44rem,calc(100%-1.5rem))] max-h-[min(90dvh,52rem)] sm:max-w-[min(44rem,calc(100%-1.5rem))]"
    onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus({ preventScroll: true }); }}>
    <header className={sd.header}>
      <DialogTitle ref={heading} tabIndex={-1} className={cn(sd.title, '[&>svg]:flex-none')}><Link2 size={20} aria-hidden="true" />프로젝트 간 날짜와 차단 관계 검토</DialogTitle>
      <Button type="button" variant="ghost" size="icon" aria-label="닫기" disabled={Boolean(pending)} onClick={close}>
        <X size={20} aria-hidden="true" />
      </Button>
    </header>
    <div className={sd.body}>
      <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
        <div className="grid grid-cols-2 gap-2.5 max-[480px]:grid-cols-1">
          <PairDates label="차단하는 업무" issue={source} projectName={projectNames.get(source.projectId)} draft={sourceDraft}
            included={includeSource} conflicts={sourceReview.conflicts}
            onInclude={value => { setIncludeSource(value); resetReview(); }}
            onChoose={(field, saved, option) => { setSourceChoices(choices => ({ ...choices, [field]: { saved, option } })); resetReview(); }} />
          <PairDates label="차단되는 업무" issue={target} projectName={projectNames.get(target.projectId)} draft={targetDraft}
            included={includeTarget} conflicts={targetReview.conflicts}
            onInclude={value => { setIncludeTarget(value); resetReview(); }}
            onChoose={(field, saved, option) => { setTargetChoices(choices => ({ ...choices, [field]: { saved, option } })); resetReview(); }} />
        </div>
        <div className="my-3.5">
          <label className={sd.checkboxLabel}><Checkbox checked={rescheduleSuccessors} aria-describedby={followUpHelpId}
            onCheckedChange={checked => { setRescheduleSuccessors(checked === true); resetReview(); }} />후행 일정 함께 검토</label>
          <p id={followUpHelpId} className={sd.help}>이 차단 관계로 이어진 후행 업무도 각 프로젝트의 근무일을 기준으로 검토합니다.</p>
        </div>
        {problem && <p className={sd.error} role="alert">{problem}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" ref={previewButton} disabled={!canPreview} onClick={() => void preview()}>
            날짜와 차단 관계 미리보기
          </Button>
          <Button type="button" variant="outline" onClick={() => void reload()}>
            <RefreshCw size={15} aria-hidden="true" />최신 업무 다시 불러오기
          </Button>
        </div>
      </fieldset>
    </div>
    <div className={cn(sd.body, 'empty:hidden')}>
      {pending && <p className={sd.pending} role="status">
        <Loader2 size={16} className="animate-spin" aria-hidden="true" />{pendingLabel[pending]}
      </p>}
      {error && <p ref={errorNotice} tabIndex={-1} className={sd.error} role="alert">{error}</p>}
      {notice && <p className={sd.success} role="status">{notice}</p>}
      {review && <section aria-labelledby={reviewId}>
        <h3 id={reviewId} ref={reviewHeading} tabIndex={-1} className={sd.sectionTitle}>날짜와 차단 관계 미리보기</h3>
        <p className="my-2.5">{source.key} → {target.key} 차단 관계 추가</p>
        {!pending && !retryId && !receipt && !applyId && !reviewErrors.length &&
          <p className={sd.warning}>현재 업무 기준으로 다시 미리보기를 만들어 주세요.</p>}
        {review.result.changes.length > 0 ? <ul className="my-2.5 grid list-none gap-2 p-0" aria-label="일정 변경 목록">
          {review.result.changes.map(change => <li key={change.id} className={teamBlockerBox}>
            <strong>{change.key} · {change.title}</strong>
            {change.projectId && projectNames.has(change.projectId) && <small className="block">{projectNames.get(change.projectId)}</small>}
            {followUpIssueIds.has(change.id) && <small className="block">후행 조정</small>}
            <dl className={dateList}>
              <DateComparison label="시작일" before={change.fromStart} after={change.toStart} />
              <DateComparison label="종료일" before={change.fromEnd} after={change.toEnd} />
            </dl>
          </li>)}
        </ul> : !reviewErrors.length && <p className="my-2.5">변경되는 일정이 없습니다.</p>}
        {reviewErrors.length > 0 && <section className={sd.error} aria-label="일정 검토 오류">
          <h4 className="mb-2 text-md font-semibold">일정 검토 오류</h4>
          <ul role="alert" className="mt-2 mb-0 pl-5 [&>li]:my-1.5">{reviewErrors.map(({ key, message }, index) => <li key={index}>{key ? `${key} · ${message}` : message}</li>)}</ul>
        </section>}
        {review.result.warnings.length > 0 && <section className={sd.warning} aria-label="일정 검토 경고">
          <h4 className="mb-2 text-md font-semibold">일정 검토 경고</h4>
          <ul className="mt-2 mb-0 pl-5 [&>li]:my-1.5">{review.result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </section>}
      </section>}
    </div>
    <footer className={sd.footer}>
      <span className={sd.footerNote}>{receipt ? '날짜와 차단 관계를 저장했습니다.' : retryId
        ? '같은 적용 요청의 결과를 다시 확인할 수 있습니다.' : '검토한 날짜와 차단 관계를 한 번에 적용합니다.'}</span>
      {receipt ? <Button type="button" disabled={Boolean(pending)} onClick={() => void retryReflection()}>
        적용 결과 화면에 반영
      </Button> : retryId ? <Button type="button" ref={retryButton} disabled={Boolean(pending)}
        onClick={() => void apply(retryId, true)}>적용 결과 다시 확인</Button>
        : <Button type="button" disabled={!applyId}
          onClick={() => { if (applyId) void apply(applyId, false); }}>
          <Check size={16} aria-hidden="true" />날짜와 차단 관계 적용
        </Button>}
    </footer>
  </ScheduleDialog>;
}

const teamBlockerBox = 'min-w-0 rounded-md border border-border-subtle px-3 py-2.5 [overflow-wrap:anywhere]';
const dateList = 'mt-1.5 mb-0 grid gap-1 text-base [&>div]:grid [&>div]:grid-cols-[3.25rem_minmax(0,1fr)] [&>div]:gap-1.5 [&_dd]:m-0 [&_dd]:tabular-nums';

function PairDates({ label, issue, projectName, draft, included, conflicts, onInclude, onChoose }: {
  label: string; issue: Issue; projectName?: string; draft?: TeamBlockerDateDraft; included: boolean; onInclude: (value: boolean) => void;
  conflicts: Partial<Record<DateField, DateConflict>>;
  onChoose: (field: DateField, saved: string | null, option: DateOption) => void;
}) {
  const headingId = useId();
  const currentDraft = draft?.source.id === issue.id ? draft : undefined;
  const hasInput = currentDraft && fields.some(({ field }) => currentDraft.changes[field] !== undefined);

  return <section className={teamBlockerBox} aria-labelledby={headingId}>
    <h3 id={headingId} className={sd.sectionTitle}>{label}</h3>
    <p className="my-1 text-base"><strong>{issue.key}</strong> {issue.title}</p>
    {projectName && <small>{projectName}</small>}
    <dl className={dateList}>{fields.map(({ field, label: fieldLabel }) => {
      const conflict = conflicts[field];
      if (conflict) {
        const group = `${headingId}-${field}`;
        return <div key={field}><dt>{fieldLabel}</dt><dd>
          <span id={`${group}-values`}>저장값 <strong>{conflict.saved ?? '미정'}</strong> · 간트 입력 <strong>{conflict.draft ?? '미정'}</strong></span>
          <fieldset className="m-0 mt-1 mb-2 min-w-0 border-0 p-0" aria-describedby={`${group}-values`}>
            <legend className="sr-only">{issue.key} {fieldLabel} 선택</legend>
            <RadioGroup name={group} className="flex flex-wrap gap-x-2.5 gap-y-1" value={conflict.option ?? ''}
              onValueChange={option => onChoose(field, conflict.saved, option === 'draft' ? 'draft' : 'saved')}>
              <label className={choiceLabel}><RadioGroupItem value="saved" aria-label={`${issue.key} ${fieldLabel} ${dateOptions.saved}`}
                data-unresolved-date={!conflict.option || undefined} />{dateOptions.saved}</label>
              <label className={choiceLabel}><RadioGroupItem value="draft" aria-label={`${issue.key} ${fieldLabel} ${dateOptions.draft}`} />{dateOptions.draft}</label>
            </RadioGroup>
          </fieldset>
        </dd></div>;
      }
      const next = included ? currentDraft?.changes[field] : undefined;
      return <DateComparison key={field} label={fieldLabel} before={issue[field]} after={next} />;
    })}</dl>
    {hasInput && <label className="mt-2 flex items-start gap-1.5 text-sm font-semibold">
      <Checkbox className="mt-0.5" checked={included} onCheckedChange={checked => onInclude(checked === true)} />
      {issue.key} 날짜 입력 포함
    </label>}
  </section>;
}

const choiceLabel = 'm-0 inline-flex items-center gap-1 text-sm font-semibold';

function DateComparison({ label, before, after }: { label: string; before: string | null; after?: string | null }) {
  return <div><dt>{label}</dt><dd>
    {before ?? '미정'}{after !== undefined && after !== before && <> → <strong>{after ?? '미정'}</strong></>}
  </dd></div>;
}
