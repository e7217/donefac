'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CalendarDays, Check, MoveHorizontal, RefreshCw, X } from 'lucide-react';
import type {
  FeatureProps,
  PlanningItem,
  PlanScheduleShiftPreview,
  PlanScheduleShiftResult,
  ScheduleUndoScope,
} from '../../shared/types';
import { PLANNING_META } from '../../shared/planning-helpers';
import { api, ApiError } from '../lib/api';
import { scheduleUndoHeaders } from './schedule-undo';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { cn } from '@/src/lib/utils';
import { ScheduleDialog } from './ScheduleDialog';

export interface PlanScheduleShiftDialogProps {
  plan: PlanningItem;
  actorId: string;
  undoScope: ScheduleUndoScope;
  notify: FeatureProps['notify'];
  refresh: FeatureProps['refresh'];
  onClose: () => void;
  onDraftChange: (id: string, dirty: boolean, pending?: boolean) => void;
  onApplied: (result: PlanScheduleShiftResult) => Promise<void>;
}

type Inputs = { days: string; workingDays: boolean; includeLinked: boolean };
type Review = { inputs: Inputs; result: PlanScheduleShiftPreview };
type Pending = 'preview' | 'apply' | 'recover' | 'reload' | 'reflect';
type Dates = { startDate: string | null; endDate: string | null; targetDate: string | null };
const DRAFT_ID = 'plan-schedule-shift';
const PAGE_SIZE = 50;
const DEFAULT_INPUTS: Inputs = { days: '5', workingDays: false, includeLinked: true };
const sameInputs = (left: Inputs, right: Inputs) =>
  left.days === right.days &&
  left.workingDays === right.workingDays &&
  left.includeLinked === right.includeLinked;
const dateLabel = (date: string | null) => date ?? '미정';
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : '계획 일정 이동 요청을 처리하지 못했습니다.';
const isDateChange = (from: Dates, to: Dates) =>
  from.startDate !== to.startDate || from.endDate !== to.endDate || from.targetDate !== to.targetDate;

export function PlanScheduleShiftDialog(props: PlanScheduleShiftDialogProps) {
  return <ShiftDialog key={`${props.plan.id}:${props.actorId}`} {...props} />;
}

function ShiftDialog({
  plan,
  actorId,
  undoScope,
  notify,
  refresh,
  onClose,
  onDraftChange,
  onApplied,
}: PlanScheduleShiftDialogProps) {
  const titleId = useId();
  const [inputs, setInputs] = useState<Inputs>({ ...DEFAULT_INPUTS });
  const [review, setReview] = useState<Review | null>(null);
  const [approved, setApproved] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<{ previewId: string; inputs: Inputs } | null>(null);
  const [applied, setApplied] = useState<PlanScheduleShiftResult | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [issuePage, setIssuePage] = useState(0);
  const [skippedPage, setSkippedPage] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const daysInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const request = useRef<AbortController | null>(null);
  const dirty = !applied && (!sameInputs(inputs, DEFAULT_INPUTS) || Boolean(review) || Boolean(retry));
  const numberOfDays = Number(inputs.days);
  const validDays =
    /^-?\d+$/.test(inputs.days) &&
    Number.isInteger(numberOfDays) &&
    numberOfDays !== 0 &&
    Math.abs(numberOfDays) <= 3650;
  const result = review?.result;
  const expiry = result?.expiresAt ? Date.parse(result.expiresAt) : NaN;
  const expired = Boolean(result?.previewId && (!Number.isFinite(expiry) || expiry <= clock));
  const changedInputs = Boolean(review && !sameInputs(inputs, review.inputs));
  const changedPlan = Boolean(result && result.plan.version !== plan.version);
  const hasChanges = Boolean(
    result && (isDateChange(result.plan.from, result.plan.to) || result.changes.length),
  );
  const mayApply = Boolean(
    result?.previewId &&
      approved &&
      !changedInputs &&
      !changedPlan &&
      !expired &&
      !result.blocking.length &&
      hasChanges &&
      !applied,
  );

  useEffect(() => {
    dirtyRef.current = dirty;
    onDraftChange(DRAFT_ID, dirty, Boolean(pending));
  }, [dirty, pending, onDraftChange]);
  useEffect(() => () => onDraftChange(DRAFT_ID, false, false), [onDraftChange]);
  useEffect(() => {
    mounted.current = true;
    /* The days input takes focus in onOpenAutoFocus, once the portalled dialog has mounted. */
    const previous = document.activeElement;
    return () => {
      mounted.current = false;
      request.current?.abort();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const close = useCallback(() => {
    if (busyRef.current) {
      notify('계획 일정 요청 결과를 확인한 뒤 닫아 주세요.', 'error');
      return;
    }
    const confirmation = retry
      ? '적용 결과가 확인되지 않았습니다. 같은 요청의 결과를 다시 확인할 정보를 버리고 닫을까요?'
      : '입력한 계획 이동 조건과 미리보기를 버리고 닫을까요?';
    if (dirtyRef.current && !window.confirm(confirmation)) return;
    dirtyRef.current = false;
    onDraftChange(DRAFT_ID, false, false);
    onClose();
  }, [notify, onClose, onDraftChange, retry]);


  function update(next: Inputs) {
    if (busyRef.current || applied || retry) return;
    setInputs(next);
    setApproved(false);
    setRetry(null);
    setError('');
    dirtyRef.current = !sameInputs(next, DEFAULT_INPUTS) || Boolean(review);
    onDraftChange(DRAFT_ID, dirtyRef.current, false);
  }

  function begin(kind: Pending) {
    if (busyRef.current) return null;
    const controller = new AbortController();
    request.current = controller;
    busyRef.current = true;
    setPending(kind);
    setError('');
    onDraftChange(DRAFT_ID, dirtyRef.current, true);
    return controller;
  }

  function finish(controller: AbortController) {
    busyRef.current = false;
    if (mounted.current && !controller.signal.aborted) {
      setPending(null);
      onDraftChange(DRAFT_ID, dirtyRef.current, false);
    }
  }

  async function preview(event: FormEvent) {
    event.preventDefault();
    if (!validDays || applied || retry) return;
    const controller = begin('preview');
    if (!controller) return;
    setApproved(false);
    setRetry(null);
    const submitted = { ...inputs };
    try {
      const proposal = await api<PlanScheduleShiftPreview>(
        `/planning-items/${encodeURIComponent(plan.id)}/schedule-preview`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'X-Actor-Id': actorId },
          body: JSON.stringify({
            expectedPlanVersion: plan.version,
            days: numberOfDays,
            workingDays: inputs.workingDays,
            includeLinked: inputs.includeLinked,
          }),
        },
      );
      if (!mounted.current || controller.signal.aborted) return;
      setReview({ inputs: submitted, result: proposal });
      setApproved(Boolean(proposal.previewId && !proposal.blocking.length));
      setIssuePage(0);
      setSkippedPage(0);
      setClock(Date.now());
      dirtyRef.current = true;
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted)
        setError(
          `${messageOf(cause)} 입력과 이전 미리보기를 유지했습니다. 최신 정보를 확인한 뒤 새 미리보기를 만들어 주세요.`,
        );
    } finally {
      finish(controller);
    }
  }

  async function reload() {
    const controller = begin('reload');
    if (!controller) return;
    setApproved(false);
    try {
      await refresh();
    } catch (cause) {
      if (mounted.current) setError(`${messageOf(cause)} 입력과 이전 미리보기는 유지됩니다.`);
    } finally {
      finish(controller);
    }
  }

  async function reflect(resultToReflect: PlanScheduleShiftResult) {
    try {
      await onApplied(resultToReflect);
    } catch (cause) {
      if (mounted.current)
        setError(`계획 일정은 적용되었습니다. ${messageOf(cause)} 화면 반영을 다시 시도하세요.`);
    }
  }

  async function apply(previewId: string, submitted: Inputs, recovering: boolean) {
    if (applied || !sameInputs(inputs, submitted)) return;
    if (!recovering && (!mayApply || !Number.isFinite(expiry) || expiry <= Date.now())) {
      setClock(Date.now());
      return;
    }
    const controller = begin(recovering ? 'recover' : 'apply');
    if (!controller) return;
    setApproved(false);
    try {
      const response = await api<PlanScheduleShiftResult>(
        `/planning-items/${encodeURIComponent(plan.id)}/schedule-apply`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: scheduleUndoHeaders(undoScope, actorId),
          body: JSON.stringify({ previewId }),
        },
      );
      if (!mounted.current || controller.signal.aborted) return;
      if (
        !response ||
        response.plan?.id !== plan.id ||
        typeof response.undoId !== 'string' ||
        !Array.isArray(response.updated) ||
        !Array.isArray(response.warnings)
      )
        throw new Error('적용 응답 형식을 확인하지 못했습니다.');
      setRetry(null);
      setApplied(response);
      dirtyRef.current = false;
      onDraftChange(DRAFT_ID, false, true);
      await reflect(response);
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      const ambiguous = !(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408;
      if (ambiguous) {
        setRetry({ previewId, inputs: { ...submitted } });
        setError(
          `${messageOf(cause)} 적용 여부를 확인하지 못했습니다. 같은 요청의 적용 결과를 다시 확인해 주세요.`,
        );
      } else {
        setRetry(null);
        setError(
          `${messageOf(cause)} 입력과 미리보기는 유지됩니다. 최신 정보 확인 후 새 미리보기를 만들어 주세요.`,
        );
      }
    } finally {
      finish(controller);
    }
  }

  async function retryReflection() {
    if (!applied) return;
    const controller = begin('reflect');
    if (!controller) return;
    try {
      await reflect(applied);
    } finally {
      finish(controller);
    }
  }

  /* A press on the backdrop closes it through the same guard as Escape and the close buttons. */
  return (
    <ScheduleDialog
      ref={dialog}
      onDismiss={close}
      aria-describedby={`${titleId}-plan`}
      className="w-[min(940px,100%)] max-h-[calc(100dvh-56px)] overflow-hidden text-base max-[600px]:max-h-[calc(100dvh-20px)] max-[600px]:max-w-[calc(100%-20px)] max-[600px]:rounded-xl"
      onPointerDownOutside={(event) => {
        if ((event.detail.originalEvent.target as Element | null)?.closest('[data-slot=dialog-overlay]')) close();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        daysInput.current?.focus({ preventScroll: true });
      }}
    >
        <header className={cn(edge, 'border-b border-border-subtle')}>
          <div className="min-w-0">
            <DialogTitle className="flex items-center gap-2.5 text-xl font-semibold max-[600px]:gap-1.5 max-[600px]:text-lg">
              <MoveHorizontal size={21} aria-hidden="true" />
              계획 일정 함께 이동
            </DialogTitle>
            <p id={`${titleId}-plan`} className="mt-1.5 text-sm text-fg-secondary [overflow-wrap:anywhere]">
              {PLANNING_META[plan.kind].label} · {plan.name} · 버전 {plan.version}
            </p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="계획 이동 닫기" onClick={close}>
            <X size={20} />
          </Button>
        </header>
        <div className="grid min-h-0 gap-5 overflow-y-auto overscroll-contain px-6 py-6 max-[600px]:px-4 max-[600px]:py-4.5">
          <form onSubmit={preview} aria-label="계획 일정 이동 조건">
            <fieldset disabled={Boolean(pending) || Boolean(applied) || Boolean(retry)} className="m-0 min-w-0 border-0 p-0">
              <label className="grid max-w-[220px] gap-1.5 text-sm font-semibold max-[600px]:max-w-none">
                이동 일수
                <Input
                  ref={daysInput}
                  className="font-normal"
                  type="number"
                  aria-label="계획 이동 일수"
                  value={inputs.days}
                  onChange={(event) => update({ ...inputs, days: event.target.value })}
                  min={-3650}
                  max={3650}
                  step={1}
                  required
                />
              </label>
              <p className={cn(help, 'mt-2.5')}>
                양수는 뒤로, 음수는 앞으로 이동합니다. 0을 제외한 최대 3,650일을 입력하세요.
              </p>
              <label className={checkboxLabel}>
                <Checkbox
                  aria-label="계획 이동에 근무일 사용"
                  checked={inputs.workingDays}
                  onCheckedChange={(checked) => update({ ...inputs, workingDays: checked === true })}
                />
                프로젝트 업무 달력의 근무일로 이동
              </label>
              <label className={checkboxLabel}>
                <Checkbox
                  aria-label="연결된 업무도 함께 이동"
                  checked={inputs.includeLinked}
                  onCheckedChange={(checked) => update({ ...inputs, includeLinked: checked === true })}
                />
                연결된 업무도 함께 이동
              </label>
              <div className="mt-5.5 flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm text-fg-secondary">
                  {inputs.workingDays ? '근무일 기준' : '달력일 기준'} ·{' '}
                  {inputs.includeLinked ? '연결 업무 포함' : '계획 기간만'}
                </span>
                <Button type="submit" className="max-[600px]:w-full" disabled={!validDays}>
                  <CalendarDays size={15} aria-hidden="true" />
                  {pending === 'preview' ? '미리보기 계산 중…' : '계획 이동 미리보기'}
                </Button>
              </div>
            </fieldset>
          </form>

          {error && (
            <p className={cn(notice, 'bg-danger-subtle text-danger-fg')} role="alert">
              {error}
            </p>
          )}
          {retry && !applied && (
            <div className={cn(notice, 'bg-warning-subtle text-warning-fg')}>
              <p className="mb-3">
                같은 미리보기의 처리 결과를 확인합니다. 중복 이동하지 않습니다. 적용 결과를 확인할 때까지
                이동 조건과 새 미리보기는 잠시 잠겨 있습니다.
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(pending)}
                onClick={() => void apply(retry.previewId, retry.inputs, true)}
              >
                계획 이동 적용 결과 다시 확인
              </Button>
            </div>
          )}
          {applied && (
            <div className={cn(notice, 'bg-success-subtle text-success-fg')} role="status">
              <strong>계획 일정이 적용되었습니다.</strong>
              <p className="mt-1.5 mb-3">계획 기간과 업무 {applied.updated.length}개의 변경 결과를 받았습니다.</p>
              {error && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(pending)}
                  onClick={() => void retryReflection()}
                >
                  계획 이동 화면 반영 다시 시도
                </Button>
              )}
              <Messages title="적용 후 일정 경고" messages={applied.warnings} tone="warning" />
            </div>
          )}

          {result && (
            <section className="grid min-w-0 gap-4.5 border-t border-border-subtle pt-5" aria-label="계획 이동 미리보기 결과">
              <header>
                <h3 className="mb-1 text-lg font-semibold [overflow-wrap:anywhere]">{result.plan.name} 이동안</h3>
                <span className="text-sm text-fg-secondary">
                  {review.inputs.workingDays ? '근무일' : '달력일'}{' '}
                  {Number(review.inputs.days) > 0 ? '+' : ''}
                  {Number(review.inputs.days)}일 ·{' '}
                  {review.inputs.includeLinked ? '연결 업무 포함' : '계획 기간만'}
                </span>
              </header>
              {!applied && (changedInputs || !approved || changedPlan || expired) && (
                <p className={cn(notice, 'bg-warning-subtle text-warning-fg')} role="status">
                  {changedInputs
                    ? '입력 조건이 바뀌어 이전 미리보기를 표시합니다.'
                    : changedPlan
                      ? '계획 버전이 바뀌어 이전 미리보기를 표시합니다.'
                      : expired
                        ? '미리보기 유효 시간이 지났습니다.'
                        : '현재 적용할 수 없는 미리보기입니다.'}{' '}
                  새 미리보기로 변경을 확인하세요.
                </p>
              )}
              <div className={tableScroll}>
                <Table aria-label="계획 기간 변경 비교" className={table} containerClassName="overflow-visible">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className={head}>날짜</TableHead>
                      <TableHead className={head}>현재</TableHead>
                      <TableHead className={head} />
                      <TableHead className={head}>이동 후</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(
                      [
                        ['startDate', '시작일'],
                        ['endDate', '종료일'],
                        ['targetDate', '목표일'],
                      ] as const
                    ).map(([field, label]) => (
                      <TableRow key={field} className="hover:bg-transparent">
                        <TableHead scope="row" className={rowHead}>{label}</TableHead>
                        <TableCell className={cell}>{dateLabel(result.plan.from[field])}</TableCell>
                        <TableCell className={cell}>
                          <ArrowRight size={14} aria-hidden="true" />
                        </TableCell>
                        <TableCell
                          className={cn(cell, result.plan.from[field] !== result.plan.to[field] && changed)}
                        >
                          {dateLabel(result.plan.to[field])}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {result.expiresAt && (
                <p className={help}>
                  유효 시간: {new Date(result.expiresAt).toLocaleString('ko-KR')}까지 · 계획 버전{' '}
                  {result.plan.version} 기준
                </p>
              )}
              <Messages title="이동을 막는 조건" messages={result.blocking} tone="error" />
              <Messages title="일정·의존성 경고" messages={result.warnings} tone="warning" />
              {!hasChanges && !result.blocking.length && (
                <p className={help}>변경할 날짜가 없습니다. 미정 날짜는 그대로 유지됩니다.</p>
              )}

              <section className="min-w-0" aria-label="함께 이동할 업무">
                <h4 className={subheading}>함께 이동할 업무 {result.changes.length}개</h4>
                {result.changes.length ? (
                  <>
                    <div className={tableScroll}>
                      <Table aria-label="계획 이동 업무 일정 비교" className={table} containerClassName="overflow-visible">
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead className={head}>업무</TableHead>
                            <TableHead className={head}>현재 일정</TableHead>
                            <TableHead className={head}>이동 후 일정</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {result.changes
                            .slice(issuePage * PAGE_SIZE, (issuePage + 1) * PAGE_SIZE)
                            .map((change) => (
                              <TableRow key={change.id} className="hover:bg-transparent">
                                <TableHead scope="row" className={rowHead}>
                                  <small className="mb-1 block text-xs font-normal text-fg-secondary">{change.key}</small>
                                  <strong className="block text-base font-semibold">{change.title}</strong>
                                </TableHead>
                                <TableCell className={cell}>
                                  {dateLabel(change.fromStart)}
                                  <br />
                                  {dateLabel(change.fromEnd)}
                                </TableCell>
                                <TableCell className={cn(cell, changed)}>
                                  {dateLabel(change.toStart)}
                                  <br />
                                  {dateLabel(change.toEnd)}
                                </TableCell>
                              </TableRow>
                            ))}
                        </TableBody>
                      </Table>
                    </div>
                    <Pagination
                      label="계획 이동 업무"
                      page={issuePage}
                      total={result.changes.length}
                      size={PAGE_SIZE}
                      onChange={setIssuePage}
                    />
                  </>
                ) : (
                  <p className={help}>이동할 연결 업무가 없습니다.</p>
                )}
              </section>
              {result.skipped.length > 0 && (
                <section className="min-w-0" aria-label="이동에서 제외된 업무">
                  <h4 className={subheading}>이동에서 제외된 업무 {result.skipped.length}개</h4>
                  <ul className="m-0 list-none p-0">
                    {result.skipped
                      .slice(skippedPage * PAGE_SIZE, (skippedPage + 1) * PAGE_SIZE)
                      .map((issue) => (
                        <li key={issue.id} className="flex flex-wrap justify-between gap-3 border-b border-border-subtle py-2.5 text-base">
                          <span className="flex min-w-0 flex-wrap items-baseline gap-2">
                            <small className="text-sm text-fg-secondary">{issue.key}</small>
                            <strong className="font-medium [overflow-wrap:anywhere]">{issue.title}</strong>
                          </span>
                          <span className="text-sm text-fg-secondary">{issue.reason === 'terminal' ? '완료·취소 상태' : '일정 미정'}</span>
                        </li>
                      ))}
                  </ul>
                  <Pagination
                    label="계획 이동 제외 업무"
                    page={skippedPage}
                    total={result.skipped.length}
                    size={PAGE_SIZE}
                    onChange={setSkippedPage}
                  />
                </section>
              )}
            </section>
          )}
        </div>
        <footer className={cn(edge, 'flex-wrap items-center border-t border-border-subtle bg-surface-2')}>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm text-fg-secondary">적용 전에는 날짜가 바뀌지 않습니다.</span>
            <Button
              type="button"
              variant="ghost"
              aria-label="계획 이동 최신 정보"
              disabled={Boolean(pending) || Boolean(applied)}
              onClick={() => void reload()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              최신 정보
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 max-[600px]:w-full max-[600px]:[&>button]:flex-1">
            <Button type="button" variant="ghost" onClick={close}>
              닫기
            </Button>
            <Button
              type="button"
              disabled={Boolean(pending) || !mayApply}
              onClick={() => {
                if (review?.result.previewId) void apply(review.result.previewId, review.inputs, false);
              }}
            >
              <Check size={15} aria-hidden="true" />
              {pending === 'apply' || pending === 'recover' ? '적용 결과 확인 중…' : '계획 이동 적용'}
            </Button>
          </div>
        </footer>
    </ScheduleDialog>
  );
}

const edge = 'flex items-start justify-between gap-4.5 px-6 py-5 max-[600px]:p-4';
const help = 'mt-2.5 mb-0 text-sm text-fg-secondary [overflow-wrap:anywhere]';
const checkboxLabel = 'mt-4 flex w-fit items-center gap-2 text-sm';
const notice = 'm-0 rounded-lg px-4 py-3 text-base [overflow-wrap:anywhere]';
const subheading = 'mb-3 text-md font-semibold';
const tableScroll = 'min-w-0 overflow-x-auto';
const table = 'min-w-[425px] table-fixed text-base';
const head = 'h-auto bg-layer-1 p-3 text-sm font-semibold whitespace-normal text-fg-secondary [overflow-wrap:anywhere]';
const rowHead = 'h-auto p-3 text-base font-normal whitespace-normal text-fg-primary [overflow-wrap:anywhere]';
const cell = 'p-3 [overflow-wrap:anywhere]';
const changed = 'font-semibold text-brand-fg';

function Pagination({
  label,
  page,
  total,
  size,
  onChange,
}: {
  label: string;
  page: number;
  total: number;
  size: number;
  onChange: (page: number) => void;
}) {
  if (total <= size) return null;
  return (
    <nav className="mt-3 flex flex-wrap items-center justify-end gap-2" aria-label={`${label} 페이지`}>
      <span className="mr-auto text-sm">
        {page * size + 1}–{Math.min((page + 1) * size, total)} / {total}
      </span>
      <Button
        variant="ghost"
        type="button"
        aria-label={`${label} 이전 페이지`}
        disabled={page === 0}
        onClick={() => onChange(page - 1)}
      >
        이전
      </Button>
      <Button
        variant="ghost"
        type="button"
        aria-label={`${label} 다음 페이지`}
        disabled={(page + 1) * size >= total}
        onClick={() => onChange(page + 1)}
      >
        다음
      </Button>
    </nav>
  );
}

function Messages({
  title,
  messages,
  tone,
}: {
  title: string;
  messages: string[];
  tone: 'warning' | 'error';
}) {
  const [page, setPage] = useState(0);
  const size = 20;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(messages.length / size) - 1));
  if (!messages.length) return null;
  return (
    <section className={cn(notice, tone === 'error' ? 'bg-danger-subtle text-danger-fg' : 'bg-warning-subtle text-warning-fg')} aria-label={title}>
      <strong>
        {title} {messages.length}개
      </strong>
      <ul className="mt-2 mb-0 pl-5 [&>li+li]:mt-1">
        {messages.slice(currentPage * size, (currentPage + 1) * size).map((message, index) => (
          <li key={`${index}:${message}`}>{message}</li>
        ))}
      </ul>
      <Pagination
        label={title}
        page={currentPage}
        total={messages.length}
        size={size}
        onChange={setPage}
      />
    </section>
  );
}
