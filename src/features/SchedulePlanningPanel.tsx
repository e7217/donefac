'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Flag, History, LoaderCircle, Plus, Save, Trash2, X } from 'lucide-react';
import type { FeatureProps, Milestone, ScheduleBaseline } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation, areGanttDateDraftsPreservedByNavigation, dispatchWorkspaceNavigation, isGanttIssueOverlayNavigation, isGanttPreservedByNavigation } from '../lib/navigation';
import { ScheduleMilestoneIssuePicker } from './ScheduleMilestoneIssuePicker';
import { ScheduleMilestoneReview, SCHEDULE_MILESTONE_REVIEW_ID } from './ScheduleMilestoneReview';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { Textarea } from '@/src/components/ui/textarea';

const formLabel = 'flex min-w-0 flex-col gap-1 text-xs text-fg-tertiary';
const formWide = `${formLabel} col-span-full`;
const formWarning = 'mb-2.5 rounded-md bg-warning-subtle px-2.5 py-2 text-sm text-warning-fg';
const formFieldset = 'm-0 grid grid-cols-[minmax(150px,2fr)_repeat(3,minmax(100px,1fr))] gap-2.5 border-0 p-0 max-[760px]:grid-cols-2 max-[760px]:[&>label:first-child]:col-span-full';

type Props = FeatureProps & {
  selectedBaselineId: string | null;
  onSelectBaseline: (id: string | null) => void;
  milestoneReviewId: string | null;
  onOpenMilestoneReview: (id: string, opener: HTMLButtonElement) => void;
  onCloseMilestoneReview: () => void;
  onLocateMilestoneIssue: (id: string) => boolean;
  onOpenMilestoneIssue: (id: string, opener: HTMLButtonElement) => void;
  onOpenMilestoneCandidateIssue: (id: string, opener: HTMLButtonElement, issueIds: readonly string[]) => void;
};
type MilestoneFields = Pick<Milestone, 'title' | 'description' | 'date' | 'status' | 'ownerId' | 'issueIds'>;
type MilestoneDraft = { generation: number; id: string | null; expectedVersion: number | null; fields: MilestoneFields; original: string };
type CaptureDraft = { name: string; description: string; expectedIssueVersions: Record<string, number>; expectedMilestoneVersions: Record<string, number>; expectedCalendarVersion: number };
const fieldsOf = (item?: Milestone): MilestoneFields => item ? { title: item.title, description: item.description, date: item.date, status: item.status, ownerId: item.ownerId, issueIds: [...item.issueIds] } : { title: '', description: '', date: new Date().toISOString().slice(0, 10), status: 'open', ownerId: null, issueIds: [] };
const messageOf = (error: unknown) => error instanceof Error ? error.message : '요청을 처리하지 못했습니다.';

export function SchedulePlanningPanel(props: Props) {
  return <ProjectSchedulePlanning key={`${props.projectId}:${props.actorId}`} {...props} />;
}
function ProjectSchedulePlanning({ data, projectId, actorId, refresh, notify, selectedBaselineId, onSelectBaseline,
  milestoneReviewId, onOpenMilestoneReview, onCloseMilestoneReview, onLocateMilestoneIssue, onOpenMilestoneIssue, onOpenMilestoneCandidateIssue }: Props) {
  const milestones = (data.milestones || []).filter(item => item.projectId === projectId).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const baselines = (data.baselines || []).filter(item => item.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const issues = useMemo(() => data.issues.filter(item => item.projectId === projectId), [data.issues, projectId]);
  const calendar = data.calendars?.find(item => item.projectId === projectId);
  const selected = baselines.find(item => item.id === selectedBaselineId);
  const reviewedMilestone = milestones.find(item => item.id === milestoneReviewId);
  const [draft, setDraft] = useState<MilestoneDraft | null>(null);
  const [capture, setCapture] = useState<CaptureDraft | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const pending = useRef(false);
  const draftGeneration = useRef(0);
  const dirty = !!draft && JSON.stringify(draft.fields) !== draft.original || !!capture && !!(capture.name || capture.description);
  const current = draft?.id ? milestones.find(item => item.id === draft.id) : null;
  const reset = useCallback(() => { setDraft(null); setCapture(null); setError(''); }, [setDraft, setCapture, setError]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented) return;
      if (pending.current) { event.preventDefault(); notify('일정 정보를 저장하고 있습니다. 잠시 기다려주세요.', 'error'); return; }
      if (isGanttPreservedByNavigation(event) || isGanttIssueOverlayNavigation(event) || !dirty) return;
      if (!window.confirm('작성 중인 일정 정보를 버리고 이동할까요?')) {
        event.preventDefault();
        return;
      }
      // Local actions replace or clear the form themselves after all listeners accept the event.
      if (!areGanttDateDraftsPreservedByNavigation(event)) afterAcceptedNavigation(event, reset);
    };
    const unload = (event: BeforeUnloadEvent) => { if (dirty || pending.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', navigate); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('donefac:navigate', navigate); window.removeEventListener('beforeunload', unload); };
  }, [dirty, notify, reset]);
  const canNavigate = () => dispatchWorkspaceNavigation({ preserveGantt: 'dateDrafts' });
  const source = () => calendar ? { expectedIssueVersions: Object.fromEntries(issues.map(item => [item.id, item.version])), expectedMilestoneVersions: Object.fromEntries(milestones.map(item => [item.id, item.version])), expectedCalendarVersion: calendar.version } : null;
  const openMilestone = (item?: Milestone) => {
    if (!canNavigate()) return;
    const fields = fieldsOf(item);
    draftGeneration.current += 1;
    setCapture(null);
    setError('');
    setDraft({ generation: draftGeneration.current, id: item?.id ?? null, expectedVersion: item?.version ?? null, fields, original: JSON.stringify(fields) });
  };
  const openCapture = () => {
    const versions = source(); if (!versions || !canNavigate()) return;
    setDraft(null); setError(''); setCapture({ name: '', description: '', ...versions });
  };
  const cancel = () => { if (canNavigate()) reset(); };
  const selectBaseline = (id: string | null) => {
    if (!canNavigate()) return;
    if (dirty) reset();
    onSelectBaseline(id);
  };
  const update = <K extends keyof MilestoneFields>(key: K, value: MilestoneFields[K]) => setDraft(previous => previous ? { ...previous, fields: { ...previous.fields, [key]: value } } : previous);
  const mutate = async (operation: () => Promise<unknown>, success: string, after?: (value: unknown) => void) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const value = await operation();
      if (!active.current) return;
      reset(); after?.(value); notify(success);
      try { await refresh(); } catch { notify('저장은 완료됐지만 화면을 새로고침하지 못했습니다.', 'error'); }
    } catch (failure) {
      if (!active.current) return;
      setError(messageOf(failure));
      if (failure instanceof ApiError && [400, 409].includes(failure.status)) {
        try { await refresh(); } catch { /* Keep the draft even when refresh is unavailable. */ }
      }
    } finally { pending.current = false; if (active.current) setBusy(false); }
  };
  const request = <T,>(path: string, method: string, body?: unknown) => api<T>(path, { method, headers: { 'X-Actor-Id': actorId }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const saveMilestone = (event: FormEvent) => {
    event.preventDefault(); if (!draft) return;
    const captured = draft;
    void mutate(() => request(captured.id ? `/milestones/${captured.id}` : '/milestones', captured.id ? 'PATCH' : 'POST', { projectId, ...captured.fields, ...(captured.id ? { expectedVersion: captured.expectedVersion } : {}) }), '이정표를 저장했습니다.');
  };
  const saveBaseline = (event: FormEvent) => {
    event.preventDefault(); if (!capture) return;
    const captured = capture;
    void mutate(() => request<ScheduleBaseline>('/baselines', 'POST', { projectId, ...captured }), '일정 기준선을 저장했습니다.', value => onSelectBaseline((value as ScheduleBaseline).id));
  };
  const deleteMilestone = (item: Milestone) => {
    if (pending.current || !window.confirm(`'${item.title}' 이정표를 삭제할까요? 저장된 기준선은 보존됩니다.`) || !canNavigate()) return;
    void mutate(() => request(`/milestones/${item.id}?expectedVersion=${item.version}`, 'DELETE'), '이정표를 삭제했습니다.');
  };
  const deleteBaseline = () => {
    if (!selected || pending.current || !window.confirm(`'${selected.name}' 기준선을 삭제할까요? 이 작업은 되돌릴 수 없습니다.`) || !canNavigate()) return;
    const captured = selected;
    void mutate(() => request(`/baselines/${captured.id}?expectedVersion=${captured.version}`, 'DELETE'), '기준선을 삭제했습니다.', () => onSelectBaseline(null));
  };
  const captureStale = capture && calendar && (JSON.stringify(capture.expectedIssueVersions) !== JSON.stringify(Object.fromEntries(issues.map(item => [item.id, item.version]))) || JSON.stringify(capture.expectedMilestoneVersions) !== JSON.stringify(Object.fromEntries(milestones.map(item => [item.id, item.version]))) || capture.expectedCalendarVersion !== calendar.version);

  const formTitle = (title: string) => <div className="mb-2 flex items-center justify-between text-base"><strong>{title}</strong><Button type="button" variant="ghost" size="icon" aria-label="일정 양식 닫기" disabled={busy} onClick={cancel}><X size={15} /></Button></div>;
  return <section className="schedule-planning mb-4.5 overflow-hidden rounded-lg border border-border-subtle bg-surface-1" aria-label="이정표와 일정 기준선">
    {/* Collapsed by default: the chart shows milestones and the selected baseline; the tools open on demand. */}
    <details className="schedule-milestone-list group">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm text-fg-tertiary hover:bg-layer-1-hover max-[560px]:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
        <Flag size={14} className="shrink-0 text-fg-secondary" aria-hidden="true" />
        <span className="font-semibold text-fg-primary">이정표 · 기준선</span>
        <span className="min-w-0 truncate">이정표 {milestones.length}개 · 기준선 {baselines.length}개{selected ? ` · 비교 중 ${selected.name}` : ''}</span>
        {busy && <LoaderCircle size={14} className="spin ml-auto shrink-0" aria-label="일정 정보 저장 중" />}
      </summary>
      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle px-4 py-2.5 max-[760px]:p-2.5">
        <label className="mr-auto flex items-center gap-1.5 text-sm text-fg-tertiary max-[760px]:w-full"><History size={14} aria-hidden="true" /><NativeSelect wrapperClassName="max-w-[230px] max-[760px]:max-w-full max-[760px]:flex-1" className="truncate" aria-label="비교 기준선" value={selected?.id || ''} disabled={busy} onChange={event => selectBaseline(event.currentTarget.value || null)}><NativeSelectOption value="">기준선 비교 안 함</NativeSelectOption>{baselines.map(item => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect></label>
        <Button variant="ghost" disabled={busy || !calendar} title={!calendar ? '근무일 기준을 불러오는 중입니다.' : undefined} onClick={openCapture}><History size={14} />기준선 저장</Button>
        <Button variant="ghost" disabled={busy} onClick={() => openMilestone()}><Plus size={14} />이정표 만들기</Button>
      </div>
      {selected && <div className="flex items-center justify-between gap-3 bg-layer-1 px-4 py-2.5 text-sm text-fg-tertiary max-[760px]:items-start"><span><strong className="text-fg-primary">{selected.name}</strong> · {new Date(selected.createdAt).toLocaleString('ko-KR')} · 업무 {selected.issues.length}개 · 이정표 {selected.milestones.length}개 · {selected.calendar.name} v{selected.calendar.version}{selected.description && <small className="mt-1 block whitespace-pre-wrap">{selected.description}</small>}</span><Button variant="ghost" aria-label="선택한 기준선 삭제" disabled={busy} onClick={deleteBaseline}><Trash2 size={13} />삭제</Button></div>}
      <div className="border-t border-border-subtle px-4">
      {milestones.length === 0 && <p className="py-2.5 text-sm text-fg-tertiary">출시와 검토 등 중요한 날짜를 이정표로 표시하세요.</p>}
      {milestones.map(item => <div className="schedule-milestone-row flex items-center gap-2.5 border-t border-border-subtle py-2 first:border-t-0 max-[560px]:grid max-[560px]:grid-cols-[auto_minmax(0,1fr)_auto] max-[560px]:gap-y-0" key={item.id}>
        <span className={`size-2.25 shrink-0 rotate-45 ${item.status === 'reached' ? 'bg-success' : 'bg-warning'}`} />
        <Button variant="ghost" className="schedule-milestone-name h-auto min-w-0 flex-1 flex-col items-start gap-1 px-1.5 py-1 text-left font-normal whitespace-normal text-fg-primary" onClick={() => openMilestone(item)} disabled={busy}>
          <strong className="block text-sm font-semibold [overflow-wrap:anywhere]">{item.title}</strong>
          <small className="block text-xs text-fg-tertiary">{item.date} · {item.status === 'reached' ? '달성' : '예정'} · {data.users.find(user => user.id === item.ownerId)?.name || '담당자 없음'}</small>
        </Button>
        <Button variant="ghost" className="schedule-milestone-review-action flex-none text-brand max-[560px]:col-start-2 max-[560px]:row-start-2 max-[560px]:min-h-11 max-[560px]:justify-self-start" type="button" disabled={busy}
          aria-label={`${item.title} 연결 업무 확인`} aria-expanded={milestoneReviewId === item.id}
          aria-controls={milestoneReviewId === item.id ? SCHEDULE_MILESTONE_REVIEW_ID : undefined}
          onClick={event => onOpenMilestoneReview(item.id, event.currentTarget)}>
          연결 업무 {item.issueIds.length}개
        </Button>
        <Button variant="ghost" size="icon" disabled={busy} onClick={() => deleteMilestone(item)} aria-label={`${item.title} 이정표 삭제`}><Trash2 size={14} /></Button>
      </div>)}
      </div>
    </details>
    {milestoneReviewId && <ScheduleMilestoneReview key={milestoneReviewId} milestone={reviewedMilestone} issues={issues}
      workflows={data.workflows} busy={busy} onClose={onCloseMilestoneReview} onLocateIssue={onLocateMilestoneIssue} onOpenIssue={onOpenMilestoneIssue} />}
    {draft && <form className="mx-4 mb-4 border-t border-border-subtle pt-3 max-[760px]:mx-2.5 max-[760px]:mb-3" aria-label="이정표 편집" onSubmit={saveMilestone}>
      {formTitle(draft.id ? '이정표 편집' : '새 이정표')}
      {draft.id && (!current || current.version !== draft.expectedVersion) && <div className={formWarning}>다른 변경사항이 있습니다. 입력은 유지됩니다. 취소 후 이정표를 다시 열어 최신 내용을 확인하세요.</div>}
      <fieldset className={formFieldset} disabled={busy}>
        <label className={formLabel}>제목<Input aria-label="이정표 제목" maxLength={300} required value={draft.fields.title} onChange={event => update('title', event.target.value)} /></label>
        <label className={formLabel}>날짜<Input aria-label="이정표 날짜" type="date" required value={draft.fields.date} onChange={event => update('date', event.target.value)} /></label>
        <label className={formLabel}>상태<NativeSelect wrapperClassName="w-full" aria-label="이정표 상태" value={draft.fields.status} onChange={event => update('status', event.target.value as Milestone['status'])}><NativeSelectOption value="open">예정</NativeSelectOption><NativeSelectOption value="reached">달성</NativeSelectOption></NativeSelect></label>
        <label className={formLabel}>책임자<NativeSelect wrapperClassName="w-full" aria-label="이정표 책임자" value={draft.fields.ownerId || ''} onChange={event => update('ownerId', event.target.value || null)}><NativeSelectOption value="">미지정</NativeSelectOption>{data.users.map(user => <NativeSelectOption key={user.id} value={user.id}>{user.name}</NativeSelectOption>)}</NativeSelect></label>
        <label className={formWide}>설명<Textarea aria-label="이정표 설명" value={draft.fields.description} onChange={event => update('description', event.target.value)} /></label>
        <ScheduleMilestoneIssuePicker key={draft.generation} issues={issues} issueAliases={data.issueAliases}
          selectedIds={draft.fields.issueIds} onChange={ids => update('issueIds', ids)} onOpenIssue={onOpenMilestoneCandidateIssue} />
      </fieldset>
      <div className="mt-3 flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={cancel}>취소</Button><Button disabled={busy || !draft.fields.title.trim() || !draft.fields.date || !!draft.id && !dirty}><Save size={14} />이정표 저장</Button></div>
    </form>}
    {capture && <form className="mx-4 mb-4 border-t border-border-subtle pt-3 max-[760px]:mx-2.5 max-[760px]:mb-3" aria-label="일정 기준선 저장" onSubmit={saveBaseline}>{formTitle('현재 일정을 기준선으로 저장')}<p className="mb-3 text-sm leading-relaxed text-fg-tertiary">프로젝트 전체 업무 {Object.keys(capture.expectedIssueVersions).length}개와 이정표 {Object.keys(capture.expectedMilestoneVersions).length}개, 근무일 기준 v{capture.expectedCalendarVersion}를 변경할 수 없는 기록으로 남깁니다. 화면의 필터와 관계없이 전체 일정을 포함합니다.</p><fieldset className={formFieldset} disabled={busy}><label className={formWide}>이름<Input aria-label="기준선 이름" maxLength={300} required value={capture.name} onChange={event => setCapture(previous => previous ? { ...previous, name: event.target.value } : previous)} /></label><label className={formWide}>설명<Textarea aria-label="기준선 설명" value={capture.description} onChange={event => setCapture(previous => previous ? { ...previous, description: event.target.value } : previous)} /></label></fieldset>{captureStale && <p className={formWarning}>양식을 연 뒤 일정이 변경되었습니다. 입력을 유지한 채 최신 자료를 다시 확인해주세요.</p>}<div className="mt-3 flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={cancel}>취소</Button><Button type="button" variant="ghost" disabled={busy || !calendar} onClick={() => { const versions = source(); if (versions) { setCapture(previous => previous ? { ...previous, ...versions } : previous); setError(''); } }}>최신 자료로 다시 확인</Button><Button disabled={busy || !capture.name.trim()}><Save size={14} />기준선 확정 저장</Button></div></form>}
    {error && <p className="mx-4 my-3 rounded-md border border-danger-border bg-danger-subtle px-3 py-2 text-sm leading-relaxed text-danger-fg" role="alert">{error} {draft || capture ? '작성한 입력은 유지됩니다.' : ''}</p>}
  </section>;
}
