'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { DocPage, FeatureProps } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { REPORT_ERROR } from './report-styles';

type ReportPage = { revision: string; items: readonly unknown[] };
type Props<Report extends ReportPage> = Pick<FeatureProps, 'actorId' | 'refresh' | 'notify' | 'openDocument'> & {
  report: Report;
  initialTitle: string;
  initialDestinationId: string | null;
  destinations?: readonly { id: string | null; name: string }[];
  savePath: string;
  requestFields: (report: Report, destinationId: string | null, selectedIds?: string[]) => Record<string, unknown>;
  renderReport: (report: Report) => ReactNode;
  selectItems?: {
    legend: string;
    id: (item: Report['items'][number]) => string;
    label: (item: Report['items'][number]) => string;
    description: (item: Report['items'][number]) => string;
  };
  emptyNotice: (report: Report) => string;
  reloadReport: () => Promise<Report | null>;
  onClose: () => void;
};
type Stage =
  | { kind: 'editing' | 'stale' | 'unavailable' }
  | { kind: 'recover'; body: string }
  | { kind: 'reflect' | 'saved'; document: DocPage };
type Operation = 'save' | 'reload' | 'refresh';

const TITLE_LIMIT = 200;
const UNKNOWN = '초안 저장 결과를 확인하지 못했습니다. 같은 요청으로 결과를 다시 확인해 주세요.';
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : '요청을 처리하지 못했습니다.';

export function ReportMeetingDraftDialog<Report extends ReportPage>({ report, initialTitle, initialDestinationId, destinations, savePath,
  requestFields, renderReport, selectItems, emptyNotice, actorId, refresh, notify, openDocument, reloadReport, onClose }: Props<Report>) {
  const destinationNoticeId = useId();
  const itemDescriptionId = useId();
  /* Read during the first render, before the dialog takes focus, so closing returns focus to the opener. */
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement);
  const input = useRef<HTMLInputElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const selectAll = useRef<HTMLButtonElement>(null);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);
  const [title, setTitle] = useState(initialTitle);
  const [destinationId, setDestinationId] = useState(initialDestinationId);
  const [scope, setScope] = useState(report);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: 'editing' });
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const trimmed = title.trim();
  const editing = stage.kind === 'editing' || stage.kind === 'stale';
  const saved = stage.kind === 'saved' ? stage.document : null;
  const needsReload = stage.kind === 'stale' || stage.kind === 'editing' && !scope.items.length;
  const titleChanged = title !== initialTitle;
  const destinationChanged = destinationId !== initialDestinationId;
  const destinationMissing = destinations?.some(destination => destination.id === destinationId) === false;
  const itemIds = selectItems ? scope.items.map(selectItems.id) : [];
  const selectedIds = selection === null ? itemIds : itemIds.filter(id => selection.has(id));
  const allSelected = selectedIds.length === itemIds.length;
  const emptySelection = Boolean(selectItems && selectedIds.length === 0);
  const selectionChanged = Boolean(selectItems && selection !== null && !allSelected);
  const dirty = editing && (titleChanged || destinationChanged || selectionChanged);

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }, [opener]);

  const canDiscard = useCallback(() => {
    if (stage.kind === 'recover') return window.confirm('초안이 저장됐을 수 있습니다. 새 초안을 만들기 전에 문서 목록에서 결과를 확인해 주세요. 계속할까요?');
    return !dirty || window.confirm(destinationChanged || selectionChanged ? '회의 초안에 입력한 내용을 버릴까요?' : '입력한 회의 초안 제목을 버릴까요?');
  }, [destinationChanged, dirty, selectionChanged, stage.kind]);

  useEffect(() => {
    function guard(event: Event) {
      if (event.defaultPrevented) return;
      if (request.current) {
        event.preventDefault();
        notify('회의 초안 요청이 끝난 뒤 이동해 주세요.', 'error');
      } else if (canDiscard()) {
        afterAcceptedNavigation(event, onClose);
      } else {
        event.preventDefault();
      }
    }
    function unload(event: BeforeUnloadEvent) {
      if (!request.current && !dirty && stage.kind !== 'recover') return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [canDiscard, dirty, notify, onClose, stage.kind]);

  useEffect(() => {
    if (busy) return;
    if (stage.kind === 'unavailable') errorNotice.current?.focus();
    else if (stage.kind !== 'editing' || notice) {
      const action = primary.current?.disabled ? selectAll.current : primary.current;
      action?.focus();
    }
  }, [busy, notice, stage.kind]);

  function close() {
    if (request.current || !canDiscard()) return;
    onClose();
  }

  async function run(operation: Operation, perform: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(operation);
    setError('');
    setNotice('');
    try {
      await perform(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  async function reflect(document: DocPage, signal: AbortSignal) {
    if (signal.aborted) return;
    try {
      await refresh();
    } catch {
      if (!signal.aborted) {
        setStage({ kind: 'reflect', document });
        setError('회의 초안을 저장했습니다. 문서 목록을 다시 불러온 뒤 열 수 있습니다.');
      }
      return;
    }
    if (!signal.aborted) setStage({ kind: 'saved', document });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stage.kind !== 'recover' && (stage.kind !== 'editing' || !trimmed || trimmed.length > TITLE_LIMIT ||
      !scope.items.length || destinationMissing || emptySelection)) return;
    void run('save', async signal => {
      const body = stage.kind === 'recover' ? stage.body : JSON.stringify({
        ...requestFields(scope, destinationId, selection === null ? undefined : selectedIds),
        requestId: newRequestId(), revision: scope.revision, title: trimmed,
      });
      let savedDocument: DocPage;
      try {
        const result = await api<{ document: DocPage; duplicate: boolean }>(savePath, {
          method: 'POST', signal, body, headers: { 'X-Actor-Id': actorId },
        });
        const document = result?.document;
        if (!document || typeof document.id !== 'string' || !document.id || typeof document.title !== 'string' ||
          document.projectId !== destinationId || typeof result.duplicate !== 'boolean') throw new Error(UNKNOWN);
        savedDocument = document;
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof ApiError) {
          const reason = (cause.details as { reason?: string } | undefined)?.reason;
          if (cause.status === 422 && reason === 'destination_unavailable') {
            setStage({ kind: 'editing' });
            setError(cause.message);
            return;
          }
          if ((cause.status === 409 && reason === 'stale_report') || (cause.status === 404 && stage.kind !== 'recover')) {
            setStage({ kind: 'stale' });
            setError('보고서가 바뀌었습니다. 최신 보고서를 불러와 회의에 담을 업무를 확인해 주세요.');
            return;
          }
          if (cause.status === 409 && (reason === 'result_unavailable' || reason === 'request_conflict')) {
            setStage({ kind: 'unavailable' });
            setError(cause.message);
            return;
          }
          if (stage.kind !== 'recover' && [400, 401, 403, 413, 422].includes(cause.status)) {
            setError(cause.message);
            return;
          }
        }
        setStage({ kind: 'recover', body });
        setError(UNKNOWN);
        return;
      }
      await reflect(savedDocument, signal);
    });
  }

  function reload() {
    void run('reload', async signal => {
      const latest = await reloadReport();
      if (signal.aborted) return;
      if (!latest) {
        setError('최신 보고서를 불러오지 못했습니다. 입력한 내용을 유지했습니다.');
        return;
      }
      setScope(latest);
      setStage({ kind: 'editing' });
      if (selectItems && selection !== null) {
        const retained = latest.items.map(selectItems.id).filter(id => selection.has(id));
        setSelection(new Set(retained));
        const removed = selection.size - retained.length;
        if (removed > 0 && latest.items.length) {
          setNotice(`선택한 근거 중 ${removed.toLocaleString('ko-KR')}건이 현재 페이지에서 빠졌습니다. 다시 선택할 수 있습니다.`);
          return;
        }
      }
      setNotice(latest.items.length ? '최신 보고서의 범위와 업무를 확인하고 저장해 주세요.' : emptyNotice(latest));
    });
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined}
      className="block max-h-[calc(100dvh-24px)] w-[min(540px,calc(100%-24px))] max-w-none overflow-hidden p-0 [overflow-wrap:anywhere] sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
    <form onSubmit={submit} className="flex max-h-[inherit] flex-col">
      <header className="flex-none border-b border-border-subtle px-4 py-[0.8rem]"><DialogTitle>회의 초안 만들기</DialogTitle></header>
      <div className={CONTENT}>
        {saved ? <p role="status"><strong>{saved.title}</strong> 문서를 초안으로 저장했습니다.</p> : <>
          <label className="font-semibold">회의 초안 제목
            <Input className="text-base" ref={input} value={title} maxLength={TITLE_LIMIT} disabled={Boolean(busy)} readOnly={!editing}
              onChange={event => setTitle(event.target.value)} />
          </label>
          {destinations && <label className="font-semibold">저장 위치
            <NativeSelect wrapperClassName="w-full" className="text-base" value={destinationId ?? ''} disabled={Boolean(busy) || !editing}
              aria-describedby={destinationMissing && editing ? destinationNoticeId : undefined}
              onChange={event => setDestinationId(event.target.value || null)}>
              {destinationMissing && <option value={destinationId ?? ''} disabled>사용할 수 없는 저장 위치</option>}
              {destinations.map(destination => <option key={destination.id ?? ''} value={destination.id ?? ''}>{destination.name}</option>)}
            </NativeSelect>
          </label>}
          {destinationMissing && editing && <p className={REPORT_ERROR_IN_DIALOG} role="alert" id={destinationNoticeId}>저장할 문서 공간을 다시 선택해 주세요.</p>}
          {renderReport(scope)}
          {selectItems && itemIds.length > 0 && <fieldset className="m-0 min-w-0 rounded-lg border border-border-default px-[0.7rem] py-2" disabled={Boolean(busy) || stage.kind !== 'editing'}>
            <legend className="px-1 text-base font-semibold">{selectItems.legend}</legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status">{selectedIds.length.toLocaleString('ko-KR')}건 선택</p>
              <Button ref={selectAll} type="button" variant="outline" onClick={() => setSelection(new Set(allSelected ? [] : itemIds))}>
                {allSelected ? '선택 모두 해제' : '전체 선택'}
              </Button>
            </div>
            <ul className="mt-2 mb-0 list-none p-0">{scope.items.map((item, index) => {
              const id = itemIds[index];
              const descriptionId = `${itemDescriptionId}-${index}`;
              return <li key={id} className="border-t border-border-subtle py-[0.45rem]">
                <label className="flex cursor-pointer items-baseline gap-2 text-base font-semibold"><Checkbox className="relative top-[3px]" checked={selection === null || selection.has(id)} aria-describedby={descriptionId}
                  onCheckedChange={checked => {
                    const next = new Set(selectedIds);
                    if (checked === true) next.add(id);
                    else next.delete(id);
                    setSelection(next);
                  }} />{selectItems.label(item)}</label>
                <small id={descriptionId} className="block ps-6 text-sm text-fg-secondary">{selectItems.description(item)}</small>
              </li>;
            })}</ul>
          </fieldset>}
        </>}
        {busy && <p role="status">{busy === 'save' ? '회의 초안을 확인하는 중입니다.' : '최신 목록을 불러오는 중입니다.'}</p>}
        {error && <p className={REPORT_ERROR_IN_DIALOG} role="alert" tabIndex={-1} ref={errorNotice}>{error}</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <footer className="flex flex-none flex-wrap justify-end gap-2 border-t border-border-subtle px-4 py-[0.8rem]">
        <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={close}>닫기</Button>
        {saved ? <Button ref={primary} type="button" onClick={() => openDocument(saved.id)}>문서 열기</Button>
          : stage.kind === 'reflect' ? <Button ref={primary} type="button" disabled={Boolean(busy)}
            onClick={() => void run('refresh', signal => reflect(stage.document, signal))}>문서 목록 다시 불러오기</Button>
          : needsReload ? <Button ref={primary} type="button" disabled={Boolean(busy)} onClick={reload}>최신 보고서 불러오기</Button>
          : stage.kind !== 'unavailable' && <Button ref={primary} type="submit"
            disabled={Boolean(busy) || !trimmed || trimmed.length > TITLE_LIMIT || (stage.kind !== 'recover' && (destinationMissing || emptySelection))}>
            {stage.kind === 'recover' ? '초안 저장 결과 다시 확인' : '회의 초안 저장'}
          </Button>}
      </footer>
    </form>
    </DialogContent>
  </Dialog>;
}

/* The report-specific summary (dl, details/summary, ol) comes from renderReport, so it is styled from the container. */
const CONTENT = 'grid min-h-0 gap-3 overflow-auto overscroll-contain px-4 py-[0.8rem] [&_p]:m-0 [&_p]:text-base ' +
  '[&_dl]:m-0 [&_dl]:grid [&_dl]:grid-cols-[repeat(auto-fit,minmax(min(100%,105px),1fr))] [&_dl]:gap-x-[0.7rem] [&_dl]:gap-y-2 [&_dl]:rounded-lg [&_dl]:bg-layer-1 [&_dl]:px-[0.8rem] [&_dl]:py-[0.65rem] [&_dl]:text-base ' +
  '[&_dt]:text-sm [&_dt]:text-fg-secondary [&_dd]:mx-0 [&_dd]:mt-[0.15rem] [&_dd]:mb-0 [&_summary]:cursor-pointer [&_summary]:text-sm [&_summary]:text-brand-fg ' +
  '[&_ol]:mt-[0.4rem] [&_ol]:mb-0 [&_ol]:grid [&_ol]:gap-[0.4rem] [&_ol]:ps-5 [&_ol]:text-base [&_li>p]:text-sm [&_li>p]:text-fg-secondary';
const REPORT_ERROR_IN_DIALOG = `${REPORT_ERROR} my-0!`;
