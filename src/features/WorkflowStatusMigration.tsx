'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowRightLeft, RefreshCw, X } from 'lucide-react';
import type { FeatureProps, IssueBulkEditPreview, IssueBulkEditResult, ProjectWorkflow, User } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/src/components/ui/dialog';
import { NativeSelect } from '@/src/components/ui/native-select';
import { settingsError } from './settings-card';

const line = 'my-0.5 leading-[1.55] [overflow-wrap:anywhere]';

const PAGE_SIZE = 25;
type RequestKind = 'preview' | 'apply' | 'workflow' | 'refresh';

type Props = Pick<FeatureProps, 'actorId' | 'refresh' | 'notify'> & {
  savedWorkflow: ProjectWorkflow;
  users: User[];
  onClose: () => void;
};

function discardMessage(uncertain: boolean) {
  return uncertain ? '적용 결과를 아직 확인하지 못했습니다. 상태 일괄 변경을 닫을까요?' : '상태 선택과 미리보기를 버리고 닫을까요?';
}

export function WorkflowStatusMigration({ actorId, refresh, notify, savedWorkflow, users, onClose }: Props) {
  const titleId = useId();
  const descriptionId = `${titleId}-description`;
  const fromInput = useRef<HTMLSelectElement>(null);
  const request = useRef<AbortController | null>(null);
  const [workflow, setWorkflow] = useState(savedWorkflow);
  const [fromStatusId, setFromStatusId] = useState('');
  const [toStatusId, setToStatusId] = useState('');
  const [preview, setPreview] = useState<IssueBulkEditPreview | null>(null);
  const [applied, setApplied] = useState<IssueBulkEditResult | null>(null);
  const [busy, setBusy] = useState<RequestKind | null>(null);
  const [applyUncertain, setApplyUncertain] = useState(false);
  const [needsLatest, setNeedsLatest] = useState(false);
  const [error, setError] = useState('');
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [page, setPage] = useState(0);
  const path = `/projects/${encodeURIComponent(workflow.projectId)}/workflow`;
  const headers = { 'X-Actor-Id': actorId };
  const dirty = !applied && Boolean(fromStatusId || toStatusId || preview || applyUncertain);

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (request.current) {
        event.preventDefault();
        notify('상태 일괄 변경 요청이 끝난 뒤 이동해 주세요.', 'error');
      } else if (dirty && !window.confirm(discardMessage(applyUncertain))) event.preventDefault();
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
  }, [applyUncertain, dirty, notify, onClose]);

  function close() {
    if (request.current || (dirty && !window.confirm(discardMessage(applyUncertain)))) return;
    onClose();
  }

  async function run(kind: RequestKind, action: (signal: AbortSignal) => Promise<void>) {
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
    if (!fromStatusId || !toStatusId || fromStatusId === toStatusId || needsLatest || applied || applyUncertain) return;
    void run('preview', async signal => {
      setPreview(null);
      try {
        const result = await api<IssueBulkEditPreview>(`${path}/status-migration-preview`, {
          method: 'POST', headers, signal,
          body: JSON.stringify({ fromStatusId, toStatusId, expectedWorkflowVersion: workflow.version }),
        });
        if (signal.aborted) return;
        setPreview(result);
        setBlockedOnly(false);
        setPage(0);
      } catch (cause) {
        if (!signal.aborted && cause instanceof ApiError && (cause.status === 404 || cause.status === 409)) setNeedsLatest(true);
        throw cause;
      }
    });
  }

  function apply() {
    const previewId = preview?.previewId;
    if (!previewId || preview.blocked || applied || needsLatest) return;
    void run('apply', async signal => {
      let result: IssueBulkEditResult;
      try {
        result = await api<IssueBulkEditResult>(`${path}/status-migration-apply`, {
          method: 'POST', headers, signal, body: JSON.stringify({ previewId }),
        });
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
          setApplyUncertain(false);
          setPreview(null);
          setNeedsLatest(cause.status === 409 || cause.status === 404);
          throw cause;
        }
        setApplyUncertain(true);
        throw new Error('적용 결과를 확인하지 못했습니다. 같은 미리보기로 다시 확인할 수 있습니다.');
      }
      if (signal.aborted) return;
      setApplied(result);
      setApplyUncertain(false);
      notify(`${result.updated.length}개 업무의 상태를 변경했습니다.`);
      try { await refresh(); }
      catch { if (!signal.aborted) setError('상태 이동은 저장되었습니다. 최신 업무를 다시 불러와 주세요.'); }
    });
  }

  function reloadWorkflow() {
    void run('workflow', async signal => {
      const latest = await api<ProjectWorkflow>(path, { headers, signal });
      if (signal.aborted) return;
      setWorkflow(latest);
      setFromStatusId(value => latest.statuses.some(status => status.id === value) ? value : '');
      setToStatusId(value => latest.statuses.some(status => status.id === value) ? value : '');
      setPreview(null);
      setNeedsLatest(false);
    });
  }

  const statusName = (id: string) => workflow.statuses.find(status => status.id === id)?.label ?? id;
  const userName = (id: string | null) => id ? users.find(user => user.id === id)?.name ?? id : '미지정';
  const rows = preview?.rows.filter(row => !blockedOnly || row.outcome === 'blocked') ?? [];
  const pageCount = Math.ceil(rows.length / PAGE_SIZE);
  const locked = Boolean(busy || applyUncertain || applied);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={descriptionId}
      className="flex max-h-[88dvh] w-[min(650px,calc(100%-24px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); fromInput.current?.focus({ preventScroll: true }); }}
      onEscapeKeyDown={event => { event.preventDefault(); close(); }}
      onInteractOutside={event => event.preventDefault()}>
    <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-[clamp(12px,4vw,22px)] py-2.5">
      <DialogTitle className="flex items-center gap-2 text-xl"><ArrowRightLeft size={19} aria-hidden="true" className="text-brand" />상태 일괄 변경</DialogTitle>
      <Button variant="ghost" size="icon" type="button" aria-label="상태 일괄 변경 닫기" onClick={close} disabled={Boolean(busy)}><X size={18} aria-hidden="true" /></Button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[clamp(12px,4vw,22px)] py-3 text-base" aria-busy={Boolean(busy)}>
      <DialogDescription id={descriptionId} className={`${line} text-base text-fg-primary`}>같은 상태의 현재 업무를 다른 상태로 옮깁니다. 저장한 도착 상태의 필수 속성을 검사하고 담당자 자동 배정을 적용합니다.</DialogDescription>
      {applied ? <p role="status" className={`${line} rounded-md bg-brand-subtle px-2.5 py-2`}><strong>{applied.updated.length}개 업무의 상태를 변경했습니다.</strong></p> : <form onSubmit={review}>
        <fieldset className="mx-0 mt-3 mb-0 flex min-w-0 flex-wrap items-end gap-2 border-0 p-0" disabled={locked}>
          <label className="flex min-w-0 flex-[1_1_140px] flex-col gap-1 text-sm">출발 상태<NativeSelect wrapperClassName="w-full" ref={fromInput} value={fromStatusId} onChange={event => {
            const value = event.currentTarget.value;
            setFromStatusId(value);
            if (value === toStatusId) setToStatusId('');
            setPreview(null); setError('');
          }}><option value="">상태 선택</option>{workflow.statuses.map(status => <option key={status.id} value={status.id}>{status.label}</option>)}</NativeSelect></label>
          <label className="flex min-w-0 flex-[1_1_140px] flex-col gap-1 text-sm">도착 상태<NativeSelect wrapperClassName="w-full" value={toStatusId} onChange={event => {
            setToStatusId(event.currentTarget.value); setPreview(null); setError('');
          }}><option value="">상태 선택</option>{workflow.statuses.filter(status => status.id !== fromStatusId).map(status => <option key={status.id} value={status.id}>{status.label}</option>)}</NativeSelect></label>
          <Button variant="outline" type="submit" disabled={!fromStatusId || !toStatusId || needsLatest}>{busy === 'preview' ? '확인 중…' : '변경 미리보기'}</Button>
        </fieldset>
      </form>}
      {error && <p className={`${settingsError} mt-2.5 mb-0 [overflow-wrap:anywhere]`} role="alert">{error}</p>}
      {needsLatest && !applied && <Button variant="outline" className="mt-2" type="button" onClick={reloadWorkflow} disabled={Boolean(busy)}><RefreshCw size={14} aria-hidden="true" />최신 상태 불러오기</Button>}
      {applied && error && <Button variant="outline" className="mt-2" type="button" onClick={() => void run('refresh', refresh)} disabled={Boolean(busy)}><RefreshCw size={14} aria-hidden="true" />최신 업무 다시 불러오기</Button>}
      {preview && !applied && <section className="mt-3 border-t border-border-subtle pt-2.5" aria-label="상태 이동 미리보기">
        <h3 className="mt-0 mb-1 text-md">{statusName(fromStatusId)} → {statusName(toStatusId)}</h3>
        <p role="status" className={line}>변경 {preview.changed}개 · 차단 {preview.blocked}개</p>
        {preview.blocked > 0 && <>
          <p className={`${line} text-danger-fg`}>차단된 업무의 사유를 해결한 뒤 다시 미리보기를 열어 주세요.</p>
          <label className="my-2 flex items-center gap-1.5"><Checkbox checked={blockedOnly} onCheckedChange={checked => { setBlockedOnly(checked === true); setPage(0); }} />차단된 업무만 보기</label>
        </>}
        {!preview.rows.length && <p className={line}>출발 상태에 이동할 업무가 없습니다.</p>}
        {rows.length > 0 && <ul className="mt-2 mb-0 list-none p-0" aria-label="이동 대상 업무">
          {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => <li key={row.id} className="border-t border-border-subtle py-1.5 [overflow-wrap:anywhere]">
            <div><a className="text-brand-fg underline" href={`#/${encodeURIComponent(workflow.projectId)}/issues?issue=${encodeURIComponent(row.id)}`} target="_blank" rel="noopener noreferrer" aria-label={`${row.key} 업무 새 탭에서 열기`}>{row.key}</a> <strong>{row.title}</strong></div>
            {row.reason && <p className={`${line} text-danger-fg`}>{row.reason}</p>}
            {row.after && row.before.assigneeId !== row.after.assigneeId && <p className={line}>담당자 {userName(row.before.assigneeId)} → {userName(row.after.assigneeId)}</p>}
          </li>)}
        </ul>}
        {pageCount > 1 && <div className="mt-2 flex items-center justify-between gap-2">
          <Button variant="outline" type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>이전 업무</Button>
          <span aria-live="polite">{page + 1} / {pageCount}</span>
          <Button variant="outline" type="button" disabled={page + 1 === pageCount} onClick={() => setPage(value => value + 1)}>다음 업무</Button>
        </div>}
      </section>}
    </div>
    <footer className="flex items-center justify-end gap-2 border-t border-border-subtle px-[clamp(12px,4vw,22px)] py-2.5">
      <Button variant="outline" type="button" onClick={close} disabled={Boolean(busy)}>닫기</Button>
      {preview && !applied && <Button type="button" onClick={apply} disabled={!preview.previewId || preview.blocked > 0 || Boolean(busy) || needsLatest}>
        {busy === 'apply' ? '적용 중…' : applyUncertain ? '적용 결과 다시 확인' : '상태 이동 적용'}
      </Button>}
    </footer>
    </DialogContent>
  </Dialog>;
}
