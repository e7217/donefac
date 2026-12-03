'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, Check, RefreshCw, Sparkles, X } from 'lucide-react';
import type { AutomaticSchedulePreview, FeatureProps, Issue, ScheduleUndoScope } from '../../shared/types';
import { api, post } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { isUncertainScheduleResponse, scheduleUndoHeaders } from './schedule-undo';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { ScheduleDialog } from './ScheduleDialog';

export type ScheduleApplyResult = { undoId: string; updated: Issue[]; warnings?: string[] };
type Receipt = ScheduleApplyResult | { applied: false };
type ApplyState = { kind: 'uncertain' | 'rejected' } | { kind: 'applied'; result: ScheduleApplyResult };

function isApplyResult(value: Receipt): value is ScheduleApplyResult {
  return Boolean(value && 'undoId' in value && typeof value.undoId === 'string' && value.undoId && Array.isArray(value.updated));
}

export function AutomaticScheduleDialog({ data, projectId, actorId, undoScope, selectedIssueIds, conflictReview, notify, onClose, onApplied }: FeatureProps & {
  undoScope: ScheduleUndoScope;
  selectedIssueIds: string[];
  conflictReview?: { predecessorKey: string; successorKey: string };
  onClose: () => void;
  onApplied: (result: ScheduleApplyResult) => Promise<void>;
}) {
  const [initialProject] = useState(conflictReview || data.projects.some(value => value.id === projectId) ? projectId : data.projects[0]?.id || '');
  const [selectedProject, setSelectedProject] = useState(initialProject);
  const [anchorDate, setAnchorDate] = useState('');
  const [fillUnscheduled, setFillUnscheduled] = useState(false);
  const [duration, setDuration] = useState(1);
  const [preview, setPreview] = useState<AutomaticSchedulePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [applyState, setApplyState] = useState<ApplyState | null>(null);
  const busyRef = useRef(false), dirtyRef = useRef(false);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const conflictTarget = conflictReview?.successorKey;
  const selectedIds = selectedIssueIds.filter(id => data.issues.some(issue => issue.id === id && issue.projectId === selectedProject));
  const scopeCount = data.issues.filter(issue => issue.projectId === selectedProject && (!selectedIssueIds.length || selectedIds.includes(issue.id))).length;
  const dirty = applyState?.kind !== 'applied' && Boolean(preview || anchorDate || fillUnscheduled || duration !== 1 || selectedProject !== initialProject);
  const discardPrompt = applyState?.kind === 'uncertain' ? '자동 일정 적용 결과를 확인하지 못했습니다. 확인을 닫을까요?' : '자동 일정 입력과 미리보기를 버릴까요?';
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  useEffect(() => { if (conflictTarget) previewButton.current?.focus(); }, [conflictTarget]);
  useEffect(() => {
    if (!busy && (applyState?.kind === 'uncertain' || applyState?.kind === 'applied')) recoveryButton.current?.focus();
  }, [applyState, busy]);
  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (busyRef.current) { event.preventDefault(); notify('일정 제안 처리가 끝난 뒤 이동해 주세요.', 'error'); }
      else if (dirtyRef.current && !window.confirm(discardPrompt)) event.preventDefault();
      else afterAcceptedNavigation(event, onClose);
    };
    const unload = (event: BeforeUnloadEvent) => { if (busyRef.current || dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', guard); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('donefac:navigate', guard); window.removeEventListener('beforeunload', unload); };
  }, [discardPrompt, notify, onClose]);

  function close() {
    if (!busyRef.current && (!dirtyRef.current || window.confirm(discardPrompt))) onClose();
  }

  async function runRequest(run: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try { await run(); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function requestPreview(event: FormEvent) {
    event.preventDefault();
    if (!scopeCount || preview) return;
    await runRequest(async () => {
      try {
        setPreview(await post<AutomaticSchedulePreview>('/schedule/auto-preview', {
          projectId: selectedProject, ...(selectedIssueIds.length ? { issueIds: selectedIds } : {}),
          ...(anchorDate ? { anchorDate } : {}), ...(fillUnscheduled ? { defaultDuration: duration } : {}),
        }));
      } catch (cause) { setError(errorMessage(cause)); }
    });
  }

  async function reflect(result: ScheduleApplyResult) {
    setApplyState({ kind: 'applied', result });
    dirtyRef.current = false;
    try { await onApplied(result); }
    catch { setError('자동 일정을 저장했습니다. 간트에 저장 결과를 다시 불러와 주세요.'); }
  }

  async function apply(recovering: boolean) {
    if (!preview || preview.blocking.length || !preview.changes.length ||
        (recovering ? applyState?.kind !== 'uncertain' : Boolean(applyState))) return;
    await runRequest(async () => {
      let result: Receipt;
      try {
        result = recovering
          ? await api<Receipt>(`/schedule/auto-result/${encodeURIComponent(preview.previewId)}`, {
            cache: 'no-store', headers: scheduleUndoHeaders(null, actorId),
          })
          : await api<Receipt>('/schedule/auto-apply', {
            method: 'POST', headers: scheduleUndoHeaders(undoScope, actorId), body: JSON.stringify({ previewId: preview.previewId }),
          });
        if (!isApplyResult(result)) {
          if (!recovering || result?.applied !== false) throw new Error('자동 일정 적용 응답을 확인하지 못했습니다.');
          setApplyState(null);
          setStatus('아직 저장된 결과가 없습니다. 같은 제안을 다시 적용할 수 있습니다.');
          return;
        }
      } catch (cause) {
        if (recovering) setError(`저장 결과를 확인하지 못했습니다. ${errorMessage(cause)}`);
        else if (isUncertainScheduleResponse(cause)) {
          setApplyState({ kind: 'uncertain' });
          setError('자동 일정 적용 응답을 받지 못했습니다. 같은 제안의 적용 결과를 다시 확인해 주세요.');
        } else {
          setApplyState({ kind: 'rejected' });
          setError(`${errorMessage(cause)} 입력과 제안을 유지했습니다. 최신 조건으로 새 제안을 만들어 다시 시도하세요.`);
        }
        return;
      }
      await reflect(result);
    });
  }
  /* Escape runs the same guarded close as the close buttons. A review of a conflict starts on its preview button. */
  return <ScheduleDialog ref={dialog} onDismiss={close} aria-describedby="automatic-schedule-description"
    className="block w-[760px] max-h-[91vh] rounded-2xl"
    onOpenAutoFocus={event => { event.preventDefault(); (conflictTarget ? previewButton.current : dialog.current)?.focus({ preventScroll: true }); }}>
    <header className={`flex justify-between gap-4 border-b border-border-subtle ${pad} pt-6 pb-5`}><div>
      <span className="text-xs font-bold tracking-[1.9px] text-fg-tertiary max-[700px]:tracking-[1.3px]">DEPENDENCIES · WORK CALENDAR</span>
      <DialogTitle className="mt-2 flex items-center gap-2 text-2xl tracking-[-0.5px]"><Sparkles size={19} />자동 일정 제안</DialogTitle>
      <p id="automatic-schedule-description" className={`mt-2 ${note}`}>업무 연결과 업무 달력으로 제안합니다. 적용 전에는 날짜가 바뀌지 않습니다.</p></div>
      <Button variant="ghost" size="icon" aria-label="자동 일정 닫기" disabled={busy} onClick={close}><X size={20} /></Button></header>
    <form onSubmit={requestPreview} className={`${pad} py-5`}><fieldset disabled={busy || Boolean(preview)} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
      <div className="grid grid-cols-2 gap-4 max-[700px]:grid-cols-1">
        <label className={formLabel}>프로젝트<NativeSelect wrapperClassName="w-full" aria-label="자동 일정 프로젝트" value={selectedProject}
          onChange={event => setSelectedProject(event.target.value)} disabled={Boolean(conflictReview)} required>
          {data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </NativeSelect></label>
        <label className={formLabel}>미정 업무 기준일<Input type="date" aria-label="자동 일정 기준 시작일" value={anchorDate}
          required={fillUnscheduled} onChange={event => setAnchorDate(event.target.value)} /></label>
      </div>
      <div className="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-layer-1 px-3 py-2.5">
        <strong className="text-sm font-semibold">{conflictReview ? `${conflictReview.predecessorKey} → ${conflictReview.successorKey}`
          : selectedIssueIds.length ? `선택한 업무 ${selectedIds.length}개` : `프로젝트 전체 업무 ${scopeCount}개`}</strong>
        <span className="text-xs text-fg-tertiary">{conflictReview ? '이 연결의 저장 일정부터 검토합니다. 작성 중인 날짜는 간트에 유지됩니다.'
          : '선택한 범위에서 이어지는 후행 업무도 포함합니다. 필요한 만큼 뒤로 조정하며 기간은 근무일 수로 유지합니다.'}</span>
        {conflictReview && !scopeCount && <p role="alert">선택한 후행 업무를 이 프로젝트에서 확인할 수 없습니다.</p>}
      </div>
      <label className="flex items-center gap-2 text-xs text-fg-tertiary"><Checkbox checked={fillUnscheduled} onCheckedChange={checked => setFillUnscheduled(checked === true)} />날짜가 없는 업무에 명시한 기간 사용</label>
      {fillUnscheduled && <label className={`${formLabel} max-w-[180px]`}>기본 기간 (근무일)<Input type="number" min={1} max={3650} step={1}
        required aria-label="자동 일정 기본 기간" value={duration} onChange={event => setDuration(Number(event.target.value))} /></label>}
      <p className={note}>기간을 추정하지 않습니다. 미정 업무 기준일은 날짜가 없는 업무에만 적용하며 기본 기간도 함께 입력해야 합니다. 이미 날짜가 있는 업무는 선후행 조건과 근무일에 맞춰 필요한 만큼 뒤로 조정합니다.</p>
      <Button ref={previewButton} className="self-start" type="submit" disabled={!scopeCount}><Sparkles size={14} />{busy ? '제안 계산 중…' : '자동 일정 미리보기'}</Button>
    </fieldset></form>
    {preview && <div className={`border-t border-border-subtle ${pad} py-5`}><div className="mb-4 flex items-center justify-between gap-3.5 max-[700px]:flex-col max-[700px]:items-start">
      <div><h3 className="mb-2 text-md font-semibold">{preview.changes.length}개 업무 변경 제안</h3><span className="text-xs text-fg-tertiary">유효 시간 {new Date(preview.expiresAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}까지 · 업무·연결·달력 버전 검증</span></div>
      <Button variant="ghost" disabled={busy || applyState?.kind === 'uncertain' || applyState?.kind === 'applied'}
        onClick={() => { setPreview(null); setApplyState(null); setError(''); setStatus(''); }}><RefreshCw size={13} />조건 다시 입력</Button></div>
      {preview.blocking.length > 0 && <div className="automatic-blocking flex gap-2.5 rounded-md border border-danger-border bg-danger-subtle p-3 text-xs text-danger-fg [&>svg]:shrink-0" role="alert">
        <AlertCircle size={17} /><div><strong className="font-semibold">적용할 수 없는 조건을 해결하세요</strong>{preview.blocking.map((message, index) => <p key={index} className="mt-2 leading-[1.7]">{message}</p>)}</div></div>}
      {preview.warnings.length > 0 && <div className="mb-3 rounded-md border border-warning-border bg-warning-subtle px-3 py-2.5 text-xs leading-[1.8] text-warning-fg">{preview.warnings.map((message, index) => <p key={index} className="my-1">{message}</p>)}</div>}
      <div className="mt-3.5 overflow-auto"><Table className="text-xs" containerClassName="overflow-visible">
        <TableHeader><TableRow className="hover:bg-transparent"><TableHead className={head}>업무</TableHead><TableHead className={head}>현재 일정</TableHead><TableHead className={head} /><TableHead className={head}>제안 일정</TableHead></TableRow></TableHeader>
        <TableBody>{preview.changes.map(change => <TableRow key={change.id} className="hover:bg-transparent">
          <TableCell className={cell}><small className="block text-2xs text-fg-tertiary">{change.key}</small><strong className="block max-w-[240px] font-medium">{change.title}</strong></TableCell>
          <TableCell className={cell}>{change.fromStart || '미정'}<br />{change.fromEnd || '미정'}</TableCell><TableCell className={cell}><ArrowRight size={14} /></TableCell>
          <TableCell className={`automatic-new-dates text-brand-fg ${cell}`}>{change.toStart || '미정'}<br />{change.toEnd || '미정'}</TableCell></TableRow>)}</TableBody></Table>
        {!preview.changes.length && <p className={note}>변경할 일정이 없습니다. 진단 내용을 확인하세요.</p>}</div></div>}
    {error && <div className={`mx-6.5 mb-5 rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-[1.65] text-danger-fg max-[700px]:mx-5 max-[700px]:mb-4`} role="alert">{error}</div>}
    {status && <p className={`${pad} ${note}`} role="status">{status}</p>}
    <footer className={`flex items-center justify-end gap-2 border-t border-border-subtle ${pad} py-4 max-[700px]:flex-wrap`}><span className="mr-auto text-xs text-fg-tertiary max-[700px]:w-full">적용 후 간트의 되돌리기를 사용할 수 있습니다.</span>
      <Button variant="ghost" disabled={busy} onClick={close}>닫기</Button>
      {applyState?.kind === 'applied' ? <Button ref={recoveryButton} disabled={busy}
        onClick={() => void runRequest(() => reflect(applyState.result))}><RefreshCw size={15} />간트 다시 불러오기</Button>
        : applyState?.kind === 'uncertain' ? <Button ref={recoveryButton} disabled={busy}
          onClick={() => void apply(true)}><RefreshCw size={15} />적용 결과 다시 확인</Button>
          : preview && <Button disabled={busy || Boolean(applyState) || !preview.changes.length || preview.blocking.length > 0}
            onClick={() => void apply(false)}><Check size={15} />{busy ? '적용 중…' : '자동 일정 적용'}</Button>}
    </footer>
  </ScheduleDialog>;
}

const pad = 'px-6.5 max-[700px]:px-5';
const note = 'm-0 text-xs leading-[1.8] text-fg-tertiary';
const formLabel = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-fg-tertiary';
const head = 'h-auto bg-layer-1 p-2.5 text-xs font-medium text-fg-tertiary';
const cell = 'px-2.5 py-3 leading-[1.8]';
