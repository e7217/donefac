'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ClipboardList, Link2, Plus, RefreshCw, X } from 'lucide-react';
import { PRIORITY, type CustomFieldValue, type FeatureProps, type Issue, type IssueIntakePage, type IssueIntakeRequest, type IssueIntakeResult, type WorkspaceSnapshot } from '../../shared/types';
import { projectIssueSchema, requiredFieldLabels } from '../../shared/issue-schema';
import { MAX_PLANNED_EFFORT_MINUTES } from '../../shared/project-workload';
import { projectWorkflow, requiredFieldsFor } from '../../shared/workflow-helpers';
import { api, ApiError } from '../lib/api';
import { createIssueAttempt, isDefiniteIssueCreationFailure, type IssueCreationAttempt } from '../lib/issue-creation';
import { afterAcceptedNavigation } from '../lib/navigation';
import { CustomFields, initialIssueType, IssueTypeSelect } from './CustomFields';
import { PlanningSelect, PLAN_LABELS } from './PlanningSelectors';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Textarea } from '@/src/components/ui/textarea';
import { Toggle } from '@/src/components/ui/toggle';

/* No preflight: elements that get a display utility also need [hidden] to win. */
const hideable = '[&[hidden]]:hidden';
const formSection = 'px-5 pt-3 pb-4 max-[700px]:px-3';
const formFieldset = cn('m-0 grid min-w-0 gap-3 border-0 p-0', hideable);
const formLabel = cn('grid min-w-0 gap-1.5 text-sm font-semibold', hideable);
const fieldGrid = 'grid grid-cols-2 gap-x-3 gap-y-2.5 max-[700px]:grid-cols-1';
const modalActions = 'flex flex-wrap items-center justify-end gap-2 pt-3.5';
const metaText = 'm-0 text-sm text-fg-tertiary [overflow-wrap:anywhere]';
const longText = 'm-0 text-base leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]';
const errorBox = 'mt-2.5 grid justify-items-start gap-2 rounded-md border border-danger-border bg-danger-subtle p-2.5 text-sm text-danger-fg';
const feedback = 'px-4 py-6 text-fg-tertiary';
const stateStyles: Record<IssueIntakeRequest['status'], string> = {
  pending: 'border-warning-border bg-warning-subtle text-warning-fg',
  accepted: 'border-success-border bg-success-subtle text-success-fg',
  duplicate: 'border-info-border bg-info-subtle text-info-fg',
  rejected: 'border-danger-border bg-danger-subtle text-danger-fg',
};
function StateBadge({ status, className }: { status: IssueIntakeRequest['status']; className?: string }) {
  return <span className={cn('inline-block justify-self-start rounded-sm border px-2 py-1 text-sm whitespace-nowrap', stateStyles[status], className)}
    data-state={status}>{stateLabels[status]}</span>;
}

type Props = FeatureProps & {
  composeFromLink: boolean;
  selectedRequestId: string | null;
  issueOverlayOpen: boolean;
  onChangeRequest: (id: string | null) => boolean;
  onCloseCompose: () => boolean;
  onCopySubmissionLink: () => Promise<boolean>;
  onCopyRequestLink: (id: string) => Promise<boolean>;
  onOpenLinkedIssue: (id: string) => Promise<boolean>;
};
type QueueState = 'pending' | 'closed';
type QueueFilter = { state: QueueState; offset: number; query: string; mine: boolean };
type Decision = 'accept' | 'duplicate' | 'reject';
type Load<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; value: T };

const stateLabels = { pending: '처리 대기', accepted: '업무로 등록', duplicate: '기존 업무에 연결', rejected: '반려' } as const;
const decisionLabels = { accept: '업무로 등록', duplicate: '기존 업무에 연결', reject: '반려' } as const;
const utcLabel = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const readMessage = (cause: unknown) => cause instanceof Error ? cause.message : '요청을 처리하지 못했습니다.';
const conflictReason = (cause: ApiError) => cause.details && typeof cause.details === 'object' && 'reason' in cause.details
  ? cause.details.reason : undefined;

function person(data: WorkspaceSnapshot, id: string | null) {
  return data.users.find(user => user.id === id)?.name ?? '이전 팀원';
}

function IntakeTime({ value }: { value: string }) {
  return <time dateTime={value}>{utcLabel.format(new Date(value))}</time>;
}

function validResult(value: IssueIntakeResult, projectId: string, exactId?: string) {
  const item = value?.item;
  return item?.id && item.projectId === projectId && (!exactId || item.id === exactId) &&
    Object.hasOwn(stateLabels, item.status) && typeof value.duplicate === 'boolean';
}

/** Keep the exact actor, URL and serialized payload while a write's outcome is uncertain. */
function useIntakeMutation(actorId: string, projectId: string, notify: FeatureProps['notify'], onClose: () => void) {
  const attempt = useRef<(IssueCreationAttempt & { path: string; exactId?: string }) | null>(null);
  const dirty = useRef(false);
  const running = useRef(false);
  const closing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict?: boolean } | null>(null);
  const [changed, setChanged] = useState(false);

  function mayClose() {
    if (running.current) {
      notify('접수 요청이 끝난 뒤 이동해 주세요.', 'error');
      return false;
    }
    if (attempt.current) return window.confirm('접수 처리가 이미 저장됐을 수 있습니다. 결과를 확인하지 않고 닫을까요?');
    return !dirty.current || window.confirm('작성 중인 접수 내용을 버리고 닫을까요?');
  }
  function dismiss() {
    if (!mayClose()) return;
    closing.current = true;
    try { onClose(); } finally { closing.current = false; }
  }
  function markDirty() {
    dirty.current = true;
    setChanged(true);
  }
  function discard() {
    if (!mayClose()) return false;
    attempt.current = null;
    dirty.current = false;
    setChanged(false);
    setFailure(null);
    setUncertain(false);
    return true;
  }

  useEffect(() => {
    const beforeNavigation = (event: Event) => {
      if (event.defaultPrevented || closing.current) return;
      if (!mayClose()) event.preventDefault();
      else afterAcceptedNavigation(event, () => { attempt.current = null; dirty.current = false; });
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty.current && !running.current && !attempt.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('donefac:navigate', beforeNavigation);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('donefac:navigate', beforeNavigation);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  });

  async function submit(path: string, build: () => Record<string, unknown>, exactId?: string) {
    if (running.current) return;
    const replay = attempt.current !== null;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const request = attempt.current ?? { ...createIssueAttempt(actorId, build()), path, exactId };
      attempt.current = request;
      const result = await api<IssueIntakeResult>(request.path, {
        method: 'POST', headers: { 'X-Actor-Id': request.actorId }, body: request.body,
      });
      if (!validResult(result, projectId, request.exactId)) throw new Error('접수 결과를 읽을 수 없습니다.');
      dirty.current = false;
      attempt.current = null;
      setChanged(false);
      setUncertain(false);
      return result.item;
    } catch (cause) {
      if (attempt.current && !isDefiniteIssueCreationFailure(cause, replay)) {
        setUncertain(true);
        setFailure({ message: '접수 결과를 확인하지 못했습니다. 같은 요청으로 결과를 다시 확인해 주세요.' });
      } else {
        attempt.current = null;
        setUncertain(false);
        const conflict = cause instanceof ApiError && cause.status === 409 && conflictReason(cause) !== 'request_reused';
        setFailure({ message: readMessage(cause), conflict });
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, uncertain, failure, setFailure, changed, markDirty, dismiss, discard, submit };
}

function IntakeModal({ modal, title, description, children }: {
  modal: ReturnType<typeof useIntakeMutation>; title: string; description?: ReactNode; children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const { uncertain, busy, dismiss } = modal;
  useEffect(() => {
    if (uncertain && !busy) dialog.current?.querySelector<HTMLElement>('[data-intake-retry]')?.focus();
  }, [uncertain, busy]);
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent ref={dialog} showCloseButton={false} {...(description ? {} : { 'aria-describedby': undefined })}
      className="block max-h-[calc(100dvh-28px)] w-[min(720px,calc(100vw-28px))] max-w-none gap-0 overflow-auto rounded-xl border-border-strong p-0 sm:max-w-none max-[700px]:w-[calc(100vw-16px)]"
      onOpenAutoFocus={event => { event.preventDefault(); dialog.current?.querySelector<HTMLElement>('[data-intake-dialog-focus]')?.focus(); }}
      onEscapeKeyDown={event => { event.preventDefault(); dismiss(); }}
      onInteractOutside={event => event.preventDefault()}>
      <header className="sticky top-0 z-[1] flex items-start justify-between gap-2 border-b border-border-default bg-surface-1 px-5 py-4 max-[700px]:px-3">
        <div><DialogTitle className="text-xl [overflow-wrap:anywhere]">{title}</DialogTitle>{description && <DialogDescription className="mt-1 text-sm text-fg-tertiary">{description}</DialogDescription>}</div>
        <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="접수 창 닫기"
          data-intake-dialog-focus={!description || undefined} disabled={busy} onClick={dismiss}><X size={19} aria-hidden="true" /></Button>
      </header>
      {children}
    </DialogContent>
  </Dialog>;
}

export function IssueIntake(props: Props) {
  return <IssueIntakeProject key={JSON.stringify([props.projectId, props.actorId, props.data.restoreGeneration])} {...props} />;
}

function IssueIntakeProject(props: Props) {
  const { data, actorId, projectId, selectedRequestId, composeFromLink, issueOverlayOpen, onChangeRequest, onCloseCompose, onCopySubmissionLink } = props;
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<QueueFilter>({ state: 'pending', offset: 0, query: '', mine: false });
  const [queue, setQueue] = useState<Load<IssueIntakePage>>({ kind: 'loading' });
  const [listRevision, setListRevision] = useState(0);
  const [receipt, setReceipt] = useState<IssueIntakeRequest | null>(null);
  const path = `/projects/${encodeURIComponent(projectId)}/intake`;
  const project = data.projects.find(project => project.id === projectId);
  const compose = !selectedRequestId && (creating || composeFromLink);

  useEffect(() => {
    const request = new AbortController();
    const query = new URLSearchParams({ state: filter.state, offset: String(filter.offset) });
    if (filter.query.trim()) query.set('q', filter.query.trim());
    if (filter.mine) query.set('mine', '1');
    const timer = window.setTimeout(() => {
      void api<IssueIntakePage>(`${path}?${query}`, { signal: request.signal, cache: 'no-store', headers: { 'X-Actor-Id': actorId } })
        .then(value => {
          if (request.signal.aborted) return;
          if (!value || !Array.isArray(value.items) || !value.counts || !Number.isSafeInteger(value.total) || !value.limit) {
            throw new Error('업무 접수 목록을 읽을 수 없습니다.');
          }
          if (filter.offset > 0 && value.items.length === 0 && value.total <= filter.offset) {
            setFilter(current => ({ ...current, offset: value.total > 0 ? Math.floor((value.total - 1) / value.limit) * value.limit : 0 }));
            return;
          }
          setQueue({ kind: 'ready', value });
        })
        .catch(cause => { if (!request.signal.aborted) setQueue({ kind: 'error', message: readMessage(cause) }); });
    }, filter.query ? 160 : 0);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [path, actorId, filter, listRevision]);

  function chooseFilter(next: Partial<QueueFilter>) {
    setQueue({ kind: 'loading' });
    setFilter(previous => ({ ...previous, offset: 0, ...next }));
  }
  function readQueueAgain() {
    setQueue({ kind: 'loading' });
    setListRevision(revision => revision + 1);
  }
  function closeCompose() {
    if (composeFromLink && !onCloseCompose()) return;
    setCreating(false);
  }
  function receiveSubmission(item: IssueIntakeRequest) {
    closeCompose();
    setReceipt(item);
    chooseFilter({ state: 'pending', query: '', mine: false });
    props.notify('업무 요청을 접수했습니다.');
  }
  function receiveDecision() {
    setReceipt(null);
    readQueueAgain();
  }

  const ready = queue.kind === 'ready' ? queue.value : null;
  const queueStatus = ready && ready.total > 0
    ? `${ready.offset + 1}~${ready.offset + ready.items.length} / ${ready.total.toLocaleString('ko-KR')}건` : '0건';

  return <section className="mx-auto max-w-[1600px] min-w-0 px-9 pt-8 pb-12 text-fg-primary max-[700px]:px-3.5 max-[700px]:pt-4.5 max-[700px]:pb-9">
    <div className="mb-7 flex items-center justify-between gap-6 max-[700px]:mb-5 max-[700px]:gap-3">
      <div><h1 className="my-2 text-3xl leading-[1.4] font-bold tracking-[-1.2px] text-fg-primary max-[700px]:text-2xl">업무 접수</h1>{project && <p className="m-0 text-base leading-[1.7] text-fg-tertiary max-[700px]:text-xs">{project.name}</p>}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="max-[700px]:px-2" onClick={() => void onCopySubmissionLink()}><Link2 size={15} aria-hidden="true" /> 접수 링크 복사</Button>
        <Button type="button" className="max-[700px]:px-2" onClick={() => setCreating(true)}><Plus size={15} aria-hidden="true" /> 요청 작성</Button>
      </div>
    </div>
    {receipt && <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border-default bg-success-subtle px-4 py-3 [overflow-wrap:anywhere]">
      <p role="status" className="m-0">접수했습니다. <strong>{receipt.title}</strong></p>
      <Button type="button" variant="outline" onClick={() => onChangeRequest(receipt.id)}>접수한 요청 열기<ArrowRight size={15} aria-hidden="true" /></Button>
    </div>}
    <div data-slot="card" className="min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-surface-1 shadow-xs">
      <div className="flex flex-wrap items-center gap-3 border-b border-border-default p-4">
        <div role="group" aria-label="요청 상태" className="flex flex-wrap items-center gap-2">
          {(['pending', 'closed'] as const).map(state => <Toggle variant="outline" key={state} className="data-[state=on]:border-brand-border data-[state=on]:bg-brand-subtle"
            pressed={filter.state === state} onPressedChange={() => {
              if (filter.state !== state) chooseFilter({ state });
            }}>{state === 'pending' ? '처리 대기' : '처리 완료'}{ready && <span className="text-fg-tertiary tabular-nums">{ready.counts[state].toLocaleString('ko-KR')}</span>}</Toggle>)}
        </div>
        <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={filter.mine}
          onCheckedChange={checked => chooseFilter({ mine: checked === true })} />내 요청만</label>
        <label className="ml-auto flex items-center gap-2 text-sm max-[700px]:ml-0 max-[700px]:flex-[1_0_70%]"><span>요청 검색</span>
          <Input type="search" className="w-[min(36vw,244px)] max-[700px]:w-full" value={filter.query} maxLength={200} placeholder="제목·요청 내용"
            onChange={event => chooseFilter({ query: event.currentTarget.value })} />
        </label>
        <Button type="button" variant="outline" size="icon" onClick={readQueueAgain} disabled={queue.kind === 'loading'} aria-label="접수 목록 새로고침">
          <RefreshCw size={16} aria-hidden="true" />
        </Button>
      </div>
      {queue.kind === 'loading' ? <p className={cn(feedback, 'm-0')} role="status">요청을 불러오는 중입니다.</p> : queue.kind === 'error' ?
        <div className={feedback}><p role="alert" className="m-0">{queue.message}</p><Button type="button" variant="outline" className="mt-2" onClick={readQueueAgain}>다시 불러오기</Button></div>
        : queue.value.items.length === 0 ? <div className={cn(feedback, 'grid justify-items-center gap-2')}><ClipboardList size={24} aria-hidden="true" />
          <p className="m-0">{filter.query || filter.mine ? '조건에 맞는 요청이 없습니다.' : filter.state === 'pending' ? '처리 대기 중인 요청이 없습니다.' : '처리 완료된 요청이 없습니다.'}</p></div>
          : <ul className="m-0 list-none p-0 [&>li+li]:border-t [&>li+li]:border-border-default" aria-label="접수 요청">
            {queue.value.items.map(item => <li key={item.id}>
              <button type="button" className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto_1rem] items-center gap-3 border-0 bg-surface-1 px-4 py-3 text-left text-inherit [grid-template-areas:'title_state_key_arrow'] outline-none hover:bg-layer-1-hover focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset max-[700px]:grid-cols-[minmax(0,1fr)_auto_1rem] max-[700px]:gap-1.5 max-[700px]:px-3.5 max-[700px]:[grid-template-areas:'title_title_arrow'_'state_key_arrow']" onClick={() => onChangeRequest(item.id)}>
                <span className="grid gap-1 [grid-area:title] [overflow-wrap:anywhere]"><strong className="text-base">{item.title}</strong>
                  <small className="text-sm text-fg-tertiary">{person(data, item.reporterId)} · <IntakeTime value={item.createdAt} /></small></span>
                <StateBadge status={item.status} className="[grid-area:state]" />
                {item.issueKey && <span className="text-sm text-fg-tertiary [grid-area:key]">{item.issueKey}</span>}
                <ArrowRight size={16} aria-hidden="true" className="text-fg-tertiary [grid-area:arrow]" />
              </button>
            </li>)}
          </ul>}
      {ready && ready.total > 0 && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-default px-4 py-2.5 text-sm text-fg-tertiary">
        <Button type="button" variant="outline" size="icon" aria-label="이전 요청 페이지" disabled={ready.offset === 0}
          onClick={() => chooseFilter({ offset: Math.max(0, ready.offset - ready.limit) })}><ArrowLeft size={15} aria-hidden="true" /></Button>
        <span>{queueStatus}</span>
        <Button type="button" variant="outline" size="icon" aria-label="다음 요청 페이지" disabled={ready.offset + ready.limit >= ready.total}
          onClick={() => chooseFilter({ offset: ready.offset + ready.limit })}><ArrowRight size={15} aria-hidden="true" /></Button>
      </div>}
    </div>
    {compose && <IntakeSubmission {...props} path={path} onClose={closeCompose} onSaved={receiveSubmission} projectName={project?.name ?? ''} />}
    {selectedRequestId && !issueOverlayOpen && <IntakeReview key={selectedRequestId} {...props} id={selectedRequestId} path={path}
      onClose={() => onChangeRequest(null)} onSaved={receiveDecision} />}
  </section>;
}

function IntakeSubmission({ actorId, projectId, data, notify, path, projectName, onClose, onSaved }: Props & {
  path: string; projectName: string; onClose: () => void; onSaved: (item: IssueIntakeRequest) => void;
}) {
  const modal = useIntakeMutation(actorId, projectId, notify, onClose);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitted, setSubmitted] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitted || !modal.uncertain && (!title.trim() || !data.restoreGeneration)) return;
    const item = await modal.submit(path, () => ({
      restoreGeneration: data.restoreGeneration, title: title.trim(), description: description.trim(),
    }));
    if (item) {
      setSubmitted(true);
      onSaved(item);
    }
  }
  return <IntakeModal modal={modal} title="업무 요청 작성" description={projectName}>
    <form className={formSection} onSubmit={event => void submit(event)} onChange={modal.markDirty}>
      <fieldset className={formFieldset} disabled={modal.busy || modal.uncertain || submitted}>
        <label className={formLabel}>요청 제목<Input data-intake-dialog-focus required maxLength={200} value={title}
          onChange={event => setTitle(event.currentTarget.value)} /></label>
        <label className={formLabel}>요청 내용<Textarea maxLength={5000} rows={5} value={description}
          onChange={event => setDescription(event.currentTarget.value)} /></label>
      </fieldset>
      {modal.failure && <p className={errorBox} role="alert">{modal.failure.message}</p>}
      <div className={modalActions}>
        <Button variant="outline" type="button" disabled={modal.busy} onClick={modal.dismiss}>취소</Button>
        <Button type="submit" data-intake-retry
          disabled={modal.busy || submitted || !modal.uncertain && (!title.trim() || !data.restoreGeneration)}>
          {modal.busy ? '저장 중…' : modal.uncertain ? '같은 요청 다시 확인' : '요청 접수'}
        </Button>
      </div>
    </form>
  </IntakeModal>;
}

function IntakeReview({ id, path, onClose, onSaved, data, projectId, actorId, notify, onCopyRequestLink, onOpenLinkedIssue }: Props & {
  id: string; path: string; onClose: () => void; onSaved: () => void;
}) {
  const modal = useIntakeMutation(actorId, projectId, notify, onClose);
  const detailPath = `${path}/${encodeURIComponent(id)}`;
  const [loaded, setLoaded] = useState<Load<IssueIntakeRequest>>({ kind: 'loading' });
  const [latestData, setLatestData] = useState(data);
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const checkingRef = useRef(false);
  const current = loaded.kind === 'ready' ? loaded.value : null;
  useEffect(() => {
    const request = new AbortController();
    void api<IssueIntakeRequest>(detailPath, { cache: 'no-store', signal: request.signal, headers: { 'X-Actor-Id': actorId } })
      .then(value => {
        if (request.signal.aborted) return;
        if (value?.id !== id || value.projectId !== projectId || !Object.hasOwn(stateLabels, value.status)) {
          throw new Error('접수 요청을 읽을 수 없습니다.');
        }
        setLoaded({ kind: 'ready', value });
      })
      .catch(cause => { if (!request.signal.aborted) setLoaded({ kind: 'error', message: readMessage(cause) }); });
    return () => request.abort();
  }, [detailPath, projectId, id, actorId, revision]);

  async function readLatest() {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const headers = { 'X-Actor-Id': actorId };
      const [value, workspace] = await Promise.all([
        api<IssueIntakeRequest>(detailPath, { cache: 'no-store', headers }),
        api<WorkspaceSnapshot>('/workspace', { cache: 'no-store', headers }),
      ]);
      if (value?.id !== id || value.projectId !== projectId || !Object.hasOwn(stateLabels, value.status) || !workspace?.restoreGeneration) {
        throw new Error('최신 접수 요청이나 프로젝트 설정을 읽을 수 없습니다.');
      }
      setLatestData(workspace);
      setLoaded({ kind: 'ready', value });
      modal.setFailure(null);
      if (value.status !== 'pending') onSaved();
    } catch (cause) {
      modal.setFailure({ message: readMessage(cause), conflict: true });
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }

  const issueId = current?.issueId;
  async function openLinkedIssue() {
    if (!issueId || checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      if (!await onOpenLinkedIssue(issueId)) notify('연결된 업무를 열지 못했습니다.', 'error');
    } catch {
      notify('업무 목록을 불러오지 못했습니다. 다시 시도해 주세요.', 'error');
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }

  function closeEdit() {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }

  return <IntakeModal modal={modal} title="접수 요청 검토">
    {!current ? <div className={feedback}>
      {loaded.kind === 'error' ? <><p role="alert" className="m-0">{loaded.message}</p><Button type="button" variant="outline" className="mt-2" onClick={() => {
        setLoaded({ kind: 'loading' }); setRevision(value => value + 1);
      }}>다시 불러오기</Button></> : <p role="status" className="m-0">요청을 불러오는 중입니다.</p>}
    </div> : <>
      <section className="grid gap-2 border-b border-border-default bg-layer-1 px-5 pt-3 pb-4 max-[700px]:px-3" aria-label="접수 원문">
        <div className="flex flex-wrap items-center justify-between gap-2"><StateBadge status={current.status} />
          <Button type="button" variant="outline" onClick={async () => setCopyStatus(await onCopyRequestLink(id) ? 'copied' : 'failed')}>
            <Link2 size={15} aria-hidden="true" /> 요청 링크 복사
          </Button></div>
        {copyStatus && <p role="status" className={metaText}>{copyStatus === 'copied' ? '요청 링크를 복사했습니다.' : '요청 링크를 복사하지 못했습니다.'}</p>}
        <h3 className="m-0 text-lg [overflow-wrap:anywhere]">{current.title}</h3>
        <p className={metaText}>{person(latestData, current.reporterId)} · <IntakeTime value={current.createdAt} /></p>
        {current.description && <p className={longText}>{current.description}</p>}
        {!editing && current.status === 'pending' && current.reporterId === actorId &&
          <Button type="button" variant="outline" className="justify-self-start" ref={editButton} disabled={checking || modal.changed || modal.busy || modal.uncertain}
            onClick={() => setEditing(true)}>요청 수정</Button>}
      </section>
      {editing ? <IntakeOriginalEdit item={current} generation={latestData.restoreGeneration} modal={modal} checking={checking}
        readLatest={readLatest} onCancel={() => { if (modal.discard()) closeEdit(); }} onSubmit={async fields => {
          const result = await modal.submit(`${detailPath}/edit`, fields, id);
          if (!result) return;
          setLoaded({ kind: 'ready', value: result });
          closeEdit();
          onSaved();
          notify('업무 요청을 수정했습니다.');
        }} /> : <IntakeDecision item={current} snapshot={latestData} modal={modal} checking={checking}
        readLatest={readLatest} onSubmit={async fields => {
          const result = await modal.submit(`${detailPath}/decision`, fields, id);
          if (!result) return;
          setLoaded({ kind: 'ready', value: result });
          onSaved();
          notify('접수 요청의 처리 결과를 저장했습니다.');
        }} />}
      {current.status !== 'pending' && <section className="grid justify-items-start gap-2 px-5 pt-3 pb-4 text-base max-[700px]:px-3" aria-label="처리 결과">
        <h3 className="m-0 text-lg">처리 결과</h3>
        <p className="m-0">{stateLabels[current.status]} · {person(latestData, current.reviewerId)} · <IntakeTime value={current.updatedAt} /></p>
        {current.reason && <p className={longText}>{current.reason}</p>}
        {current.issueId && <Button type="button" onClick={() => void openLinkedIssue()} disabled={checking}>
          {current.issueKey ? `${current.issueKey} 업무 열기` : '업무 열기'} <ArrowRight size={15} aria-hidden="true" />
        </Button>}
      </section>}
    </>}
  </IntakeModal>;
}

function IntakeOriginalEdit({ item, generation, modal, checking, readLatest, onCancel, onSubmit }: {
  item: IssueIntakeRequest; generation: WorkspaceSnapshot['restoreGeneration']; modal: ReturnType<typeof useIntakeMutation>;
  checking: boolean; readLatest: () => Promise<void>; onCancel: () => void;
  onSubmit: (input: () => Record<string, unknown>) => Promise<void>;
}) {
  const titleInput = useRef<HTMLInputElement>(null);
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const [descriptionEdit, setDescriptionEdit] = useState<string | null>(null);
  const title = titleEdit ?? item.title;
  const description = descriptionEdit ?? item.description;
  const open = item.status === 'pending';
  const locked = !open || modal.busy || modal.uncertain || checking;
  const blocked = !generation || !title.trim() || Boolean(modal.failure?.conflict) ||
    title.trim() === item.title && description.trim() === item.description;
  useEffect(() => { titleInput.current?.focus(); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open || checking || !modal.uncertain && blocked) return;
    void onSubmit(() => ({ restoreGeneration: generation, expectedVersion: item.version, title: title.trim(), description: description.trim() }));
  }

  return <form aria-label="요청 수정" className={formSection} onSubmit={submit} onChange={modal.markDirty}>
    {!open && <p role="status" className="mt-0 mb-2">요청은 이미 처리됐습니다. 입력한 내용을 확인할 수 있습니다.</p>}
    <fieldset className={formFieldset} disabled={locked}>
      <label className={formLabel}>요청 제목<Input ref={titleInput} value={title} maxLength={200} required
        onChange={event => setTitleEdit(event.currentTarget.value === item.title ? null : event.currentTarget.value)} /></label>
      <label className={formLabel}>요청 내용<Textarea value={description} maxLength={5000} rows={5}
        onChange={event => setDescriptionEdit(event.currentTarget.value === item.description ? null : event.currentTarget.value)} /></label>
    </fieldset>
    {modal.failure && <div className={errorBox}><p role="alert" className="m-0">{modal.failure.message}</p>
      {modal.failure.conflict && <Button type="button" variant="outline" disabled={checking} onClick={() => void readLatest()}>
        {checking ? '확인 중…' : '최신 상태 확인'}
      </Button>}
    </div>}
    <div className={modalActions}>
      <Button type="button" variant="outline" disabled={modal.busy || checking} onClick={onCancel}>수정 취소</Button>
      <Button type="submit" data-intake-retry disabled={!open || modal.busy || checking || !modal.uncertain && blocked}>
        {modal.busy ? '저장 중…' : modal.uncertain ? '같은 요청 다시 확인' : '수정 저장'}
      </Button>
    </div>
  </form>;
}

function IntakeDecision({ item, snapshot, modal, checking, readLatest, onSubmit }: {
  item: IssueIntakeRequest; snapshot: WorkspaceSnapshot; modal: ReturnType<typeof useIntakeMutation>; checking: boolean;
  readLatest: () => Promise<void>; onSubmit: (input: () => Record<string, unknown>) => Promise<void>;
}) {
  const { projectId } = item;
  const [decision, setDecision] = useState<Decision>('accept');
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const [descriptionEdit, setDescriptionEdit] = useState<string | null>(null);
  const title = titleEdit ?? item.title;
  const description = descriptionEdit ?? item.description;
  const [type, setType] = useState(() => initialIssueType(snapshot, projectId));
  const workflow = projectWorkflow(snapshot, projectId);
  const [status, setStatus] = useState(() => workflow.initialStatusId);
  const [customFields, setCustomFields] = useState<Record<string, CustomFieldValue>>({});
  const [target, setTarget] = useState<Pick<Issue, 'id' | 'key' | 'title' | 'version'> | null>(null);
  const [reason, setReason] = useState('');
  const required = requiredFieldsFor(snapshot, projectId, type, status);
  const targetIssue = target && snapshot.issues.find(issue => issue.id === target.id && issue.projectId === projectId);
  const targetChanged = target !== null && (!targetIssue || target.version !== targetIssue.version);
  const open = item.status === 'pending';
  const locked = !open || modal.busy || modal.uncertain || checking;
  const blocked = Boolean(!snapshot.restoreGeneration || modal.failure?.conflict ||
    (decision === 'accept' && (!title.trim() || !workflow.statuses.some(value => value.id === status))) ||
    (decision === 'duplicate' && (!target || targetChanged)) || (decision === 'reject' && !reason.trim()));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open || checking || !modal.uncertain && blocked) return;
    const form = event.currentTarget;
    void onSubmit(() => {
      const base = { restoreGeneration: snapshot.restoreGeneration, expectedVersion: item.version, decision,
        ...(decision !== 'accept' && reason.trim() ? { reason: reason.trim() } : {}) };
      if (decision === 'duplicate') return { ...base, issueId: target?.id, expectedIssueVersion: target?.version };
      if (decision === 'reject') return base;
      const fields = new FormData(form);
      const text = (name: string) => String(fields.get(name) ?? '');
      const nullable = (name: string) => text(name) || null;
      const number = (name: string) => text(name) === '' ? null : Number(text(name));
      return { ...base, expectedWorkflowVersion: workflow.version, expectedIssueSchemaVersion: projectIssueSchema(snapshot, projectId).version,
        issue: { title: title.trim(), description, type, status, priority: text('priority'), assigneeId: nullable('assigneeId'),
          startDate: nullable('startDate'), endDate: nullable('endDate'), dueDate: nullable('dueDate'), labels: text('labels').split(',')
            .map(value => value.trim()).filter(Boolean), parentId: nullable('parentId'), collaboratorIds: fields.getAll('collaboratorIds'),
          cycleId: nullable('cycleId'), moduleId: nullable('moduleId'), releaseId: nullable('releaseId'), estimate: number('estimate'),
          plannedEffortMinutes: number('plannedEffortMinutes'), customFields } };
    });
  }

  return <form className={cn(formSection, hideable)} hidden={!open && !modal.changed} onSubmit={submit} onChange={modal.markDirty}>
    {!open && <p role="status" className="mt-0 mb-2">요청은 이미 처리됐습니다. 작성 중이던 검토 내용을 확인할 수 있습니다.</p>}
    <fieldset className={formFieldset} disabled={locked}>
      <label className={formLabel}>처리 방식<NativeSelect wrapperClassName="w-full" value={decision} onChange={event => setDecision(event.currentTarget.value as Decision)}>
        {Object.entries(decisionLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </NativeSelect></label>
      <fieldset className={formFieldset} hidden={decision !== 'accept'} disabled={decision !== 'accept'}>
        <label className={formLabel}>업무 제목<Input required value={title} maxLength={300}
          onChange={event => setTitleEdit(event.currentTarget.value === item.title ? null : event.currentTarget.value)} /></label>
        <label className={formLabel}>업무 설명<Textarea value={description} rows={4} maxLength={200000}
          required={required.includes('description')} onChange={event => setDescriptionEdit(event.currentTarget.value === item.description ? null : event.currentTarget.value)} /></label>
        <div className={fieldGrid}>
          <label className={formLabel}>유형<IssueTypeSelect data={snapshot} projectId={projectId} value={type} onChange={setType} /></label>
          <label className={formLabel}>상태<NativeSelect wrapperClassName="w-full" value={status} required onChange={event => setStatus(event.currentTarget.value)}>
            {!workflow.statuses.some(value => value.id === status) && <option value={status} disabled>{status} (현재 사용 불가)</option>}
            {workflow.statuses.map(value => <option value={value.id} key={value.id}>{value.label}</option>)}
          </NativeSelect></label>
          <label className={formLabel}>우선순위<NativeSelect wrapperClassName="w-full" name="priority" defaultValue="medium">
            {Object.entries(PRIORITY).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </NativeSelect></label>
          <label className={formLabel}>담당자<NativeSelect wrapperClassName="w-full" name="assigneeId" required={required.includes('assigneeId')} defaultValue="">
            <option value="">미지정</option>{snapshot.users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}
          </NativeSelect></label>
          <label className={formLabel}>목표 마감일<Input type="date" name="dueDate" required={required.includes('dueDate')} /></label>
        </div>
        <CustomFields data={snapshot} projectId={projectId} issueType={type} status={status} values={customFields} disabled={locked || decision !== 'accept'}
          onChange={value => { modal.markDirty(); setCustomFields(value); }} requiredFields={required} />
        {required.length > 0 && <p className={metaText}>필수 속성 · {requiredFieldLabels(snapshot, projectId, required).join(', ')}</p>}
        <details className="group/details rounded-md border border-border-default p-2.5"
          open={required.some(field => ['startDate', 'endDate', 'estimate', 'labels', 'parentId', 'collaboratorIds', 'cycle', 'module', 'release'].includes(field)) || undefined}>
          <summary className="cursor-pointer text-sm group-open/details:mb-2.5">추가 속성</summary>
          <div className={fieldGrid}>
            <label className={formLabel}>시작일<Input type="date" name="startDate" required={required.includes('startDate')} /></label>
            <label className={formLabel}>종료일<Input type="date" name="endDate" required={required.includes('endDate')} /></label>
            <label className={formLabel}>예상 소요 (포인트)<Input type="number" name="estimate" min={0} step="any" required={required.includes('estimate')} /></label>
            <label className={formLabel}>계획 작업 시간 (분)<Input type="number" name="plannedEffortMinutes" min={0} max={MAX_PLANNED_EFFORT_MINUTES} step={1} /></label>
            <label className={formLabel}>라벨<Input name="labels" placeholder="쉼표로 구분" required={required.includes('labels')} /></label>
            <label className={formLabel}>상위 업무<NativeSelect wrapperClassName="w-full" name="parentId" required={required.includes('parentId')} defaultValue=""><option value="">미지정</option>
              {snapshot.issues.filter(issue => issue.projectId === projectId)
                .map(issue => <option value={issue.id} key={issue.id}>{issue.key} · {issue.title}</option>)}</NativeSelect></label>
            {(['cycle', 'module', 'release'] as const).map(kind => <label key={kind} className={formLabel}>{PLAN_LABELS[kind]}<PlanningSelect data={snapshot} projectId={projectId}
              kind={kind} required={required.includes(kind)} /></label>)}
            <label className={formLabel}>참여자<NativeSelect wrapperClassName="w-full" name="collaboratorIds" required={required.includes('collaboratorIds')} multiple>
              {snapshot.users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}</NativeSelect></label>
          </div>
        </details>
      </fieldset>
      <fieldset className={formFieldset} hidden={decision !== 'duplicate'} disabled={decision !== 'duplicate'}>
        <IntakeDuplicatePicker issues={snapshot.issues} projectId={projectId} target={target}
          onChoose={issue => { modal.markDirty(); setTarget(issue); }} />
        {targetChanged && <p role="status" className="m-0">선택한 업무가 변경됐습니다. 목록에서 최신 업무를 다시 선택해 주세요.</p>}
      </fieldset>
      <label className={formLabel} hidden={decision === 'accept'}>{decision === 'reject' ? '반려 사유' : '연결 메모'}
        <Textarea maxLength={1000} rows={3} value={reason} required={decision === 'reject'}
          disabled={decision === 'accept'} onChange={event => setReason(event.currentTarget.value)} /></label>
    </fieldset>
    {modal.failure && <div className={errorBox}><p role="alert" className="m-0">{modal.failure.message}</p>
      {modal.failure.conflict && <Button type="button" variant="outline" disabled={checking} onClick={() => void readLatest()}>
        {checking ? '확인 중…' : '최신 상태 확인'}
      </Button>}
    </div>}
    {open && <div className={modalActions}>
      <Button type="button" variant="outline" disabled={modal.busy} onClick={modal.dismiss}>닫기</Button>
      <Button type="submit" data-intake-retry disabled={modal.busy || checking || !modal.uncertain && blocked}>
        {modal.busy ? '저장 중…' : modal.uncertain ? '같은 요청 다시 확인' : decisionLabels[decision]}
      </Button>
    </div>}
  </form>;
}

function IntakeDuplicatePicker({ issues, projectId, target, onChoose }: {
  issues: readonly Issue[]; projectId: string; target: Pick<Issue, 'id' | 'key' | 'title' | 'version'> | null;
  onChoose: (issue: Pick<Issue, 'id' | 'key' | 'title' | 'version'>) => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase('ko-KR');
  const matching = issues.filter(issue => issue.projectId === projectId && (!needle ||
    `${issue.key} ${issue.title}`.toLocaleLowerCase('ko-KR').includes(needle)))
    .sort((a, b) => Number(b.key.toLowerCase() === needle) - Number(a.key.toLowerCase() === needle) || b.updatedAt.localeCompare(a.updatedAt));
  return <div className="grid gap-1.5">
    <label className={formLabel}>기존 업무 검색<Input type="search" value={query} maxLength={200}
      placeholder="업무 번호·제목" onChange={event => setQuery(event.currentTarget.value)} /></label>
    {target && <p className={metaText}>선택한 업무 · <strong>{target.key} {target.title}</strong></p>}
    {matching.length > 0 ? <ul className="m-0 grid max-h-[205px] list-none gap-1 overflow-auto p-0" aria-label="연결할 기존 업무">{matching.slice(0, 20).map(issue => <li key={issue.id}>
      <Toggle variant="outline" className="h-auto min-h-8 w-full justify-start gap-2 py-1.5 text-left whitespace-normal data-[state=on]:border-brand-border data-[state=on]:bg-brand-subtle"
        pressed={target?.id === issue.id && target.version === issue.version}
        onPressedChange={() => onChoose({ id: issue.id, key: issue.key, title: issue.title, version: issue.version })}>
        <span className="shrink-0 text-fg-tertiary">{issue.key}</span><strong className="[overflow-wrap:anywhere]">{issue.title}</strong>
      </Toggle>
    </li>)}</ul> : <p role="status" className="m-0">이 프로젝트에서 검색 조건에 맞는 업무가 없습니다.</p>}
    {matching.length > 20 && <small className="text-fg-tertiary">20건을 표시합니다. 더 자세한 검색어를 입력해 주세요.</small>}
  </div>;
}
