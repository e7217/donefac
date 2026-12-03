'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import type { IssueProjectMoveInput, IssueProjectMoveMapping, IssueProjectMovePreview, IssueProjectMoveResult } from '../../shared/issue-project-move';
import type { FeatureProps, Issue, PlanningKind, WorkspaceSnapshot } from '../../shared/types';
import { issueTypeMeta } from '../../shared/issue-schema';
import { projectStatuses, requiredFieldsFor, statusMeta } from '../../shared/workflow-helpers';
import { api, ApiError } from '../lib/api';
import { CustomFields, IssueTypeSelect } from './CustomFields';
import { PLAN_ID_FIELDS, PLAN_LABELS, PlanningSelect } from './PlanningSelectors';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cn } from '@/src/lib/utils';
import { issueFormError } from './issue-form-classes';

const moveLabel = 'grid min-w-0 gap-1';
const moveNotice = 'my-2.5 rounded-md border border-border-subtle bg-layer-1 px-3 py-2 [overflow-wrap:anywhere]';
const moveSubheading = 'mt-4.5 mb-2 text-md';
const moveList = 'm-0 grid gap-1 pl-4';

type Props = {
  data: WorkspaceSnapshot;
  issue: Issue;
  draftMessage: string | null;
  beforeApply: () => string | null;
  onDraftChange: (dirty: boolean, pending: boolean, uncertain?: boolean) => void;
  onClose: () => void;
  refresh: FeatureProps['refresh'];
};
type Review = { input: IssueProjectMoveInput; preview: IssueProjectMovePreview };
type ApplyAttempt = { body: string };
const PLAN_KINDS: PlanningKind[] = ['cycle', 'module', 'release'];

function IssueMoveRow({ data, row, projectId, overrides, expanded, update }: {
  data: WorkspaceSnapshot;
  row: IssueProjectMovePreview['issues'][number];
  projectId: string;
  overrides?: IssueProjectMoveMapping;
  expanded: boolean;
  update: (changes: Partial<IssueProjectMoveMapping>) => void;
}) {
  const [open, setOpen] = useState(expanded);
  const mapping = { ...row.mapping, ...overrides };
  const statuses = projectStatuses(data, projectId);
  const type = mapping.type ?? '';
  const status = mapping.status ?? '';
  const required = requiredFieldsFor(data, projectId, type, status);
  return <li className="rounded-lg border border-border-subtle p-2.5" data-move-issue-id={row.id}>
    <div className="flex flex-wrap items-baseline gap-1.5 [overflow-wrap:anywhere]">
      <span className="issue-key">{row.key}</span><ArrowRight className="self-center" size={13} aria-hidden="true" />
      <strong className="text-brand-fg">{row.targetKey}</strong><span>{row.title}</span>
    </div>
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="mt-2 w-fit cursor-pointer font-semibold">{row.key} 매핑 편집
        {type && status && <small className="ml-1.5 font-normal text-fg-tertiary">{issueTypeMeta(data, projectId, type).name} · {statusMeta(data, projectId, status).label}</small>}
      </summary>
      {open && <div className="mt-2.5">
        <div className="grid grid-cols-2 gap-2.5 max-[500px]:grid-cols-1">
          <label className={moveLabel}>대상 유형<IssueTypeSelect data={data} projectId={projectId} value={type}
            ariaLabel={`${row.key} 대상 유형`} onChange={next => update({ type: next })} /></label>
          <label className={moveLabel}>대상 상태<NativeSelect wrapperClassName="w-full" aria-label={`${row.key} 대상 상태`} value={status}
            onChange={event => update({ status: event.currentTarget.value })}>
            {!statuses.some(option => option.id === status) && <option value={status} disabled>상태 선택</option>}
            {statuses.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </NativeSelect></label>
          {PLAN_KINDS.map(kind => <label className={moveLabel} key={kind}>{PLAN_LABELS[kind]}
            <PlanningSelect data={data} projectId={projectId} kind={kind} value={mapping[PLAN_ID_FIELDS[kind]] ?? null}
              ariaLabel={`${row.key} 대상 ${PLAN_LABELS[kind]}`} required={required.includes(kind)}
              onChange={value => update({ [PLAN_ID_FIELDS[kind]]: value })} />
          </label>)}
        </div>
        {type && status && <div className="pt-3"><CustomFields data={data} projectId={projectId} issueType={type} status={status}
          values={mapping.customFields ?? {}} requiredFields={required} labelPrefix={`${row.key} `}
          onChange={customFields => update({ customFields })} /></div>}
      </div>}
    </details>
  </li>;
}

export function IssueProjectMove({ data, issue, draftMessage, beforeApply, onDraftChange, onClose, refresh }: Props) {
  const [source] = useState(issue);
  const [projectId, setProjectId] = useState('');
  const [includeConnected, setIncludeConnected] = useState(false);
  const [edits, setEdits] = useState<Record<string, IssueProjectMoveMapping>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [requiresReview, setRequiresReview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [attempt, setAttempt] = useState<ApplyAttempt | null>(null);
  const [receipt, setReceipt] = useState<IssueProjectMoveResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [error, setError] = useState('');
  const destination = useRef<HTMLSelectElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<AbortController | null>(null);
  const titleId = useId();
  const confirmId = useId();
  const projects = data.projects.filter(project => project.id !== source.projectId);
  const destinationProject = projects.find(project => project.id === projectId);
  const sourceMoved = issue.projectId !== source.projectId;
  const dirty = !receipt && Boolean(projectId || includeConnected || attempt);
  const canApply = Boolean(review?.preview.token && !review.preview.blockers.length && !requiresReview && !sourceMoved &&
    review.input.expectedVersion === issue.version && destinationProject && !draftMessage);
  const path = `/issues/${encodeURIComponent(source.id)}/project-move`;

  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => { onDraftChange(dirty, Boolean(busy), Boolean(attempt)); }, [dirty, busy, attempt, onDraftChange]);
  useLayoutEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);
  useLayoutEffect(() => { if (confirming) confirmButton.current?.focus(); }, [confirming]);
  useLayoutEffect(() => { if (receipt) receiptHeading.current?.focus(); }, [receipt]);

  function close() {
    if (pending.current || refreshing) return;
    if (dirty && !window.confirm(attempt ? '이동 결과를 아직 확인하지 못했습니다. 창을 닫을까요?' : '작성 중인 프로젝트 이동 설정을 버릴까요?')) return;
    onClose();
  }

  function setNeedsReview() {
    setRequiresReview(true);
    setError('');
    setConfirming(false);
  }

  async function syncDrawer() {
    setRefreshing(true);
    setRefreshFailed(false);
    try { await refresh(); }
    catch { setRefreshFailed(true); }
    finally { setRefreshing(false); }
  }

  async function preview() {
    if (pending.current || refreshing || !destinationProject || sourceMoved || attempt) return;
    const request = new AbortController();
    pending.current = request;
    onDraftChange(true, true);
    setBusy('preview');
    setError('');
    setConfirming(false);
    const input: IssueProjectMoveInput = { expectedVersion: issue.version, projectId, includeConnected, mappings: Object.values(edits) };
    let reload = false;
    try {
      const result = await api<IssueProjectMovePreview>(`${path}/preview`, { method: 'POST', signal: request.signal, body: JSON.stringify(input) });
      if (!request.signal.aborted) {
        const reviewedIds = new Set(result.issues.map(row => row.id));
        const relevantEdits = input.mappings.filter(mapping => reviewedIds.has(mapping.issueId));
        const scopeChanged = relevantEdits.length !== input.mappings.length;
        if (scopeChanged) setEdits(Object.fromEntries(relevantEdits.map(mapping => [mapping.issueId, mapping])));
        setReview({ input, preview: result });
        setRequiresReview(scopeChanged);
      }
    } catch (cause) {
      if (!request.signal.aborted) {
        setRequiresReview(true);
        setError(cause instanceof Error ? cause.message : '이동 미리보기를 불러오지 못했습니다.');
        reload = cause instanceof ApiError && (cause.status === 409 || cause.status === 404);
      }
    } finally {
      pending.current = null;
      if (!request.signal.aborted) { onDraftChange(true, false); setBusy(null); }
    }
    if (reload) await syncDrawer();
  }

  async function apply() {
    if (pending.current || refreshing) return;
    const reason = beforeApply();
    if (reason) { setError(reason); return; }
    let submitted = attempt;
    if (!submitted) {
      if (!review?.preview.token || !canApply || !confirming) return;
      submitted = { body: JSON.stringify({ ...review.input, token: review.preview.token }) };
    }
    const request = new AbortController();
    pending.current = request;
    onDraftChange(true, true);
    setBusy('apply');
    setError('');
    let result: IssueProjectMoveResult | undefined;
    let reload = false;
    try {
      const response = await api<IssueProjectMoveResult>(`${path}/apply`, { method: 'POST', signal: request.signal, body: submitted.body });
      if (request.signal.aborted) return;
      if (!response?.issues.some(moved => moved.id === source.id && moved.projectId === projectId)) throw new Error('이동 업무를 확인하지 못했습니다.');
      result = response;
      setReceipt(result);
      setAttempt(null);
      reload = true;
    } catch (cause) {
      if (!request.signal.aborted) {
        if (!(cause instanceof ApiError) || cause.status === 408 || cause.status >= 500) {
          setAttempt(submitted);
          setError('이동 결과를 확인하지 못했습니다. 같은 요청으로 저장 여부를 확인할 수 있습니다.');
        } else {
          setAttempt(null);
          setRequiresReview(true);
          setError(cause.message);
          reload = cause.status === 409 || cause.status === 404;
        }
      }
    } finally {
      pending.current = null;
      if (!request.signal.aborted) {
        onDraftChange(!result, false);
        setBusy(null);
        setConfirming(false);
      }
    }
    if (reload) await syncDrawer();
  }

  const rows = review?.preview.issues ?? [];
  const sourceKeys = new Map(rows.map(row => [row.id, row.key]));
  const blockers = review?.preview.blockers ?? [];
  const warnings = review?.preview.warnings ?? [];

  const locked = Boolean(busy || refreshing || attempt || confirming || sourceMoved);
  const pad = 'px-4.5 max-[500px]:px-3';
  return <Dialog open onOpenChange={next => { if (!next) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined} aria-busy={Boolean(busy || refreshing)}
      className="flex max-h-[calc(100dvh-24px)] w-[min(680px,calc(100%-24px))] max-w-none flex-col gap-0 overflow-hidden rounded-3xl border-border-default p-0 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); destination.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()}
      onEscapeKeyDown={event => { event.preventDefault(); close(); }} onInteractOutside={event => event.preventDefault()}>
      <header className={cn('flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle py-3.5', pad)}>
        <DialogTitle className="text-xl">프로젝트 이동</DialogTitle>
        <Button variant="ghost" size="icon" type="button" aria-label="프로젝트 이동 닫기" disabled={Boolean(busy || refreshing)} onClick={close}>
          <X size={19} aria-hidden="true" />
        </Button>
      </header>
      <div className={cn('min-h-0 overflow-y-auto py-3.5 text-base', pad)}>
        {receipt ? <section aria-labelledby={`${titleId}-receipt`}>
          <h3 className="mt-0 mb-2 text-md" ref={receiptHeading} id={`${titleId}-receipt`} tabIndex={-1}>프로젝트 이동 완료</h3>
          <ul className={moveList}>{receipt.issues.map(moved => <li className="[overflow-wrap:anywhere]" key={moved.id}><strong>{moved.key}</strong> {moved.title}</li>)}</ul>
        </section> : <>
          <p className="m-0 mb-3.5 [overflow-wrap:anywhere]"><strong className="mr-1">{source.key}</strong> {source.title}</p>
          <fieldset className="m-0 grid min-w-0 grid-cols-[minmax(160px,1fr)_auto] items-end gap-3 border-0 p-0 max-[500px]:grid-cols-1 max-[500px]:gap-1" disabled={locked}>
            <label className={moveLabel}>대상 프로젝트<NativeSelect ref={destination} wrapperClassName="w-full" value={projectId} onChange={event => {
              setProjectId(event.currentTarget.value); setEdits({}); setReview(null); setNeedsReview();
            }}>
              <option value="">프로젝트 선택</option>
              {projectId && !destinationProject && <option value={projectId} disabled>선택한 프로젝트를 찾을 수 없음</option>}
              {projects.map(project => <option key={project.id} value={project.id}>{project.name} ({project.key})</option>)}
            </NativeSelect></label>
            <label className="flex min-h-9 items-center gap-2"><Checkbox checked={includeConnected} onCheckedChange={state => {
              const checked = state === true;
              setIncludeConnected(checked);
              if (!checked) setEdits(previous => previous[source.id] ? { [source.id]: previous[source.id] } : {});
              setReview(null); setNeedsReview();
            }} />연결된 업무 함께 이동</label>
          </fieldset>
          {draftMessage && <p role="status" className={moveNotice}>{draftMessage}</p>}
          {sourceMoved && !attempt && <p role="status" className={moveNotice}>업무의 프로젝트가 바뀌었습니다. 창을 닫고 현재 프로젝트에서 다시 확인해 주세요.</p>}
          {review && <section aria-label="이동 대상 업무">
            <h3 className={moveSubheading} ref={reviewHeading} tabIndex={-1}>이동 대상 업무 <small className="ml-1 font-medium text-fg-tertiary">{rows.length}개</small></h3>
            {(requiresReview || review.input.expectedVersion !== issue.version) && !attempt &&
              <p role="status" className={moveNotice}>이동 미리보기를 다시 실행해 변경 내용을 확인해 주세요.</p>}
            {blockers.length > 0 && <section className={cn(moveNotice, 'border-danger-border bg-danger-subtle text-danger-fg')} aria-label="이동을 막는 항목">
              <h4 className="m-0 mb-1 text-sm">이동을 막는 항목</h4><ul className={moveList}>{blockers.map((notice, index) => <li key={`${notice.code}:${index}`}>
                {notice.issueId && sourceKeys.has(notice.issueId) && <strong>{sourceKeys.get(notice.issueId)} </strong>}{notice.message}</li>)}</ul>
            </section>}
            {warnings.length > 0 && <section className={moveNotice} aria-label="이동 시 바뀌는 항목">
              <h4 className="m-0 mb-1 text-sm">이동 시 바뀌는 항목</h4><ul className={moveList}>{warnings.map((notice, index) => <li key={`${notice.code}:${index}`}>
                {notice.issueId && sourceKeys.has(notice.issueId) && <strong>{sourceKeys.get(notice.issueId)} </strong>}{notice.message}</li>)}</ul>
            </section>}
            <fieldset className="m-0 min-w-0 border-0 p-0" disabled={locked}>
              <ul className="m-0 grid list-none gap-2 p-0">{rows.map(row => <IssueMoveRow key={row.id} row={row} data={data} projectId={projectId} overrides={edits[row.id]}
                expanded={row.id === source.id || blockers.some(notice => notice.issueId === row.id)}
                update={changes => {
                  setEdits(previous => ({ ...previous, [row.id]: { ...previous[row.id], ...changes, issueId: row.id } })); setNeedsReview();
                }} />)}</ul>
            </fieldset>
          </section>}
          {confirming && <section className={moveNotice} aria-labelledby={confirmId}>
            <h3 className="mt-0 mb-2 text-md" id={confirmId}>{destinationProject?.name} 프로젝트에 업무 {rows.length}개를 이동할까요?</h3>
            <p className="m-0">목록에 표시된 키와 대상 프로젝트 설정을 적용합니다.</p>
          </section>}
        </>}
        {error && <p className={issueFormError} role="alert">{error}</p>}
        {refreshFailed && <p className={issueFormError} role="alert">최신 업무를 불러오지 못했습니다. 업무 화면을 새로고침해 주세요.</p>}
      </div>
      <footer className={cn('flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-subtle py-3.5', pad)}>
        {refreshFailed && <Button type="button" variant="outline" disabled={refreshing} onClick={() => void syncDrawer()}>업무 화면 새로고침</Button>}
        {receipt ? <Button type="button" disabled={refreshing} onClick={close}>이동한 업무 보기</Button>
          : attempt ? <Button type="button" disabled={Boolean(busy || refreshing)} onClick={() => void apply()}>같은 요청 다시 확인</Button>
          : confirming ? <>
            <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => {
              setConfirming(false); requestAnimationFrame(() => applyButton.current?.focus());
            }}>미리보기로 돌아가기</Button>
            <Button ref={confirmButton} type="button" disabled={Boolean(busy) || !canApply}
              aria-describedby={confirmId} onClick={() => void apply()}>이동 확정</Button>
          </> : <>
            <Button type="button" variant="outline" disabled={Boolean(busy || refreshing || sourceMoved) || !destinationProject}
              onClick={() => void preview()}>{busy === 'preview' ? '미리보기 불러오는 중' : '이동 미리보기'}</Button>
            {review && <Button ref={applyButton} type="button" disabled={Boolean(busy || refreshing) || !canApply}
              onClick={() => setConfirming(true)}>이동 적용</Button>}
          </>}
      </footer>
    </DialogContent>
  </Dialog>;
}
