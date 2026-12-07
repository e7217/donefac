'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, History, RefreshCw, X } from 'lucide-react';
import type { CycleCompletionIssue, CycleCompletionPreview, CycleCompletionResult, FeatureProps, PlanningItem } from '../../shared/types';
import { ApiError, api } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/src/components/ui/dialog';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cn } from '@/src/lib/utils';

const BACKLOG = 'backlog';
const BACKLOG_LABEL = '백로그 (스프린트 미지정)';
const cycleOption = (id: string) => `cycle:${id}`;
const GROUPS = [
  ['carry', '이동할 업무'], ['done', '완료 상태 업무'], ['cancelled', '취소 상태 업무'],
] as const satisfies Array<readonly [CycleCompletionIssue['disposition'], string]>;

type Operation = 'preview' | 'apply' | 'latest' | 'refresh';
type Props = Pick<FeatureProps, 'actorId' | 'notify' | 'refresh'> & {
  cycle: PlanningItem;
  plans: readonly PlanningItem[];
  onClose: () => void;
  onSaved: (cycle: PlanningItem) => void;
  onOpenRecord: (recordId: string, cycleId: string) => void;
  restoreFocus: () => void;
};

function discardMessage(unknown: boolean) {
  return unknown ? '완료 요청의 결과를 아직 확인하지 못했습니다. 완료 검토를 닫을까요?' : '이동 대상과 완료 미리보기를 버리고 닫을까요?';
}

function staleResponse(cause: unknown) {
  return cause instanceof ApiError && [404, 409, 410].includes(cause.status);
}

export function CycleCompletionPanel({ cycle, plans, actorId, notify, refresh, onClose, onSaved, onOpenRecord, restoreFocus }: Props) {
  const destinationInput = useRef<HTMLSelectElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState(cycle);
  const [destination, setDestination] = useState('');
  const [preview, setPreview] = useState<CycleCompletionPreview | null>(null);
  const [result, setResult] = useState<CycleCompletionResult | null>(null);
  const recordId = result?.recordId;
  const [busy, setBusy] = useState<Operation | null>(null);
  const [needsLatest, setNeedsLatest] = useState(false);
  const [missingCycle, setMissingCycle] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [error, setError] = useState('');
  const choices = plans.filter(plan => plan.id !== current.id && plan.projectId === current.projectId &&
    plan.kind === 'cycle' && (plan.status === 'planned' || plan.status === 'active'));
  const chosenCycle = choices.find(plan => cycleOption(plan.id) === destination);
  const invalidDestination = Boolean(destination && destination !== BACKLOG && !chosenCycle);
  const inactive = missingCycle || current.status !== 'active';
  const dirty = !result && Boolean(destination || preview || unknown);
  const path = `/planning-items/${encodeURIComponent(current.id)}`;
  const headers = { 'X-Actor-Id': actorId };

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    restoreFocus();
  }, [restoreFocus]);

  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (request.current) {
        event.preventDefault();
        notify('스프린트 완료 요청이 끝난 뒤 이동해 주세요.', 'error');
      } else if (dirty && !window.confirm(discardMessage(unknown))) event.preventDefault();
      else afterAcceptedNavigation(event, onClose);
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!request.current && !dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    window.addEventListener('donefac:workspace-imported', onClose);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('donefac:workspace-imported', onClose);
    };
  }, [dirty, notify, onClose, unknown]);

  useEffect(() => {
    if (result) outcome.current?.focus();
    else if (preview) previewHeading.current?.focus();
  }, [preview, result]);

  function close() {
    if (!request.current && (!dirty || window.confirm(discardMessage(unknown)))) onClose();
  }

  async function run(kind: Operation, action: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind);
    setError('');
    try { await action(controller.signal); }
    catch (cause) { if (!controller.signal.aborted) setError(errorMessage(cause)); }
    finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!destination || invalidDestination || needsLatest || inactive || unknown || result) return;
    void run('preview', async signal => {
      setPreview(null);
      try {
        const checked = await api<CycleCompletionPreview>(`${path}/complete/preview`, {
          method: 'POST', signal, headers,
          body: JSON.stringify({ expectedVersion: current.version, destinationId: chosenCycle?.id ?? null }),
        });
        if (!signal.aborted) setPreview(checked);
      } catch (cause) {
        if (!signal.aborted && (staleResponse(cause) || (cause instanceof ApiError && cause.status === 422))) setNeedsLatest(true);
        throw cause;
      }
    });
  }

  async function refreshWorkspace(signal: AbortSignal) {
    try {
      await refresh();
      if (!signal.aborted) setRefreshFailed(false);
    } catch { if (!signal.aborted) setRefreshFailed(true); }
  }

  function apply() {
    if (!preview?.previewId || preview.counts.blocked > 0 || result || needsLatest) return;
    const { previewId } = preview;
    void run('apply', async signal => {
      let saved: CycleCompletionResult;
      try {
        saved = await api<CycleCompletionResult>(`${path}/complete`, {
          method: 'POST', signal, headers, body: JSON.stringify({ previewId }),
        });
        if (saved?.cycle?.id !== current.id || saved.cycle.status !== 'completed' || !saved.counts) throw new Error('완료 응답을 확인하지 못했습니다.');
      } catch (cause) {
        if (signal.aborted) return;
        if (staleResponse(cause)) {
          setNeedsLatest(true);
          setUnknown(false);
          setPreview(null);
          throw cause;
        }
        if (!unknown && cause instanceof ApiError && [400, 401, 403, 422].includes(cause.status)) {
          setPreview(null);
          throw cause;
        }
        setUnknown(true);
        throw new Error('완료 요청의 결과를 확인하지 못했습니다. 같은 요청의 결과를 다시 확인할 수 있습니다.');
      }
      if (signal.aborted) return;
      setResult(saved);
      setUnknown(false);
      onSaved(saved.cycle);
      notify(`${saved.cycle.name} 스프린트를 완료했습니다.`);
      await refreshWorkspace(signal);
    });
  }

  function loadLatest() {
    void run('latest', async signal => {
      try {
        const [latest] = await Promise.all([api<PlanningItem>(path, { signal, headers }), refresh()]);
        if (signal.aborted) return;
        setCurrent(latest);
        onSaved(latest);
        setMissingCycle(false);
        setNeedsLatest(false);
        setPreview(null);
        destinationInput.current?.focus({ preventScroll: true });
      } catch (cause) {
        if (!signal.aborted && cause instanceof ApiError && cause.status === 404) setMissingCycle(true);
        throw cause;
      }
    });
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false}
      className="grid max-h-[88dvh] w-[min(640px,calc(100%-24px))] max-w-none grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); destinationInput.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
      <header className={cn(EDGE, 'justify-between border-b border-border-subtle')}>
        <DialogTitle className="text-xl">스프린트 완료</DialogTitle>
        <Button variant="ghost" size="icon" type="button" aria-label="스프린트 완료 닫기" disabled={Boolean(busy)} onClick={close}><X className="size-[19px]" /></Button>
      </header>
      <div className="flex flex-col items-start gap-3 overflow-y-auto overscroll-contain px-[clamp(12px,4vw,22px)] py-3 text-base [&>*]:max-w-full [&>*]:shrink-0 [&_p]:m-0 [&_p]:leading-[1.55] [&_p]:[overflow-wrap:anywhere]"
        aria-busy={Boolean(busy)}>
        <DialogDescription className="text-base text-fg-primary"><strong>{current.name}</strong> 스프린트의 미완료 업무 이동을 검토합니다. 완료·취소 상태의 업무는 현재 스프린트에 남습니다.</DialogDescription>
        {result ? <>
          <div className="w-full rounded-md bg-success-subtle px-3 py-2.5">
            <p ref={outcome} tabIndex={-1} role="status" className="mb-1! font-semibold focus:outline-offset-[3px]">스프린트를 완료했습니다.</p>
            <p>{result.counts.carry}건 이동 · 완료 {result.counts.done}건 유지 · 취소 {result.counts.cancelled}건 유지</p>
            {result.counts.carry > 0 && <p>이동 대상 {result.destination?.name ?? BACKLOG_LABEL}</p>}
          </div>
          {refreshFailed && <div>
            <p role="alert">완료 결과를 저장했습니다. 계획 목록의 최신 업무를 불러오지 못했습니다.</p>
            <Button variant="ghost" className="mt-1.5" type="button" disabled={Boolean(busy)} onClick={() => void run('refresh', refreshWorkspace)}><RefreshCw />최신 업무 불러오기</Button>
          </div>}
        </> : <>
          <form className="flex w-full flex-wrap items-end gap-2" onSubmit={review}>
            <label className="flex min-w-0 flex-[1_1_210px] flex-col gap-1 font-semibold">
              미완료 업무 이동 대상
              <NativeSelect wrapperClassName="w-full" ref={destinationInput} value={destination} required disabled={Boolean(busy || unknown || inactive)}
                onChange={event => { setDestination(event.target.value); setPreview(null); setError(''); }}>
                <option value="">이동 대상 선택</option>
                <option value={BACKLOG}>{BACKLOG_LABEL}</option>
                {invalidDestination && <option value={destination} disabled>이전 선택을 사용할 수 없습니다</option>}
                {choices.map(plan => <option value={cycleOption(plan.id)} key={plan.id}>{plan.name} ({plan.status === 'planned' ? '계획' : '진행 중'})</option>)}
              </NativeSelect>
            </label>
            <Button type="submit" variant="outline" disabled={!destination || invalidDestination || inactive || needsLatest || Boolean(busy || unknown)}>
              {busy === 'preview' ? '업무 확인 중…' : '완료 미리보기'}
            </Button>
          </form>
          {inactive && <p className={FORM_ERROR} role="alert">{missingCycle ? '스프린트를 찾을 수 없습니다.' : '스프린트 상태가 변경되었습니다. 진행 중인 스프린트에서 완료를 시작할 수 있습니다.'}</p>}
          {error && <p className={FORM_ERROR} role="alert">{error}</p>}
          {needsLatest && !missingCycle && <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={loadLatest}><RefreshCw />최신 스프린트 확인</Button>}
          {preview && <div className="w-full border-t border-border-subtle pt-[11px]">
            <h3 ref={previewHeading} tabIndex={-1} className="mt-0 mb-1 text-lg focus:outline-offset-[3px]">스프린트 완료 미리보기</h3>
            <p>이동 대상 {preview.destination?.name ?? BACKLOG_LABEL}</p>
            {preview.counts.blocked > 0 && <p className="text-danger-fg" role="alert">업무 {preview.counts.blocked}건을 이동할 수 없습니다. 아래 사유를 확인해 주세요.</p>}
            {GROUPS.map(([key, label]) => <section className="mt-3" key={key}>
              <h4 className="m-0 text-base">{label} {preview.counts[key]}건</h4>
              {preview.issues.some(issue => issue.disposition === key) && <ul className="mt-[5px] mb-0 list-none p-0">
                {preview.issues.filter(issue => issue.disposition === key).map(issue => <li key={issue.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-[3px] border-t border-border-subtle py-1.5">
                  <span className="[overflow-wrap:anywhere]"><span className="issue-key">{issue.key}</span> <strong>{issue.title}</strong></span>
                  <span className="max-w-[9ch] text-right [overflow-wrap:anywhere] text-fg-tertiary">{issue.statusLabel}</span>
                  {issue.blockedReason && <p className="col-span-full text-danger-fg">{issue.blockedReason}</p>}
                </li>)}
              </ul>}
            </section>)}
          </div>}
        </>}
      </div>
      <footer className={cn(EDGE, 'flex-wrap justify-end border-t border-border-subtle')}>
        <Button variant="ghost" type="button" disabled={Boolean(busy)} onClick={close}>닫기</Button>
        {recordId && <Button type="button" disabled={Boolean(busy)} onClick={() => onOpenRecord(recordId, current.id)}>
          <History aria-hidden="true" />완료 기록 보기
        </Button>}
        {!result && preview && <Button type="button" disabled={Boolean(busy || needsLatest || !preview.previewId || preview.counts.blocked)} onClick={apply}>
          {unknown ? <RefreshCw /> : <Check />}{unknown ? '같은 완료 요청 다시 확인' : '스프린트 완료 적용'}
        </Button>}
      </footer>
    </DialogContent>
  </Dialog>;
}

const EDGE = 'flex items-center gap-2 px-[clamp(12px,4vw,22px)] py-2.5';
const FORM_ERROR = 'rounded-md border border-danger-border bg-danger-subtle px-[13px] py-[11px] text-sm leading-[1.65] text-danger-fg';
