'use client';

import { useCallback, useEffect, useRef, useState, type ComponentProps, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { Archive, ArrowRight, CalendarRange, Check, CircleDashed, ClipboardCheck, Copy, Layers3, LoaderCircle, PackageCheck, Plus, RefreshCw, Save, Search, SquareChartGantt, Trash2 } from 'lucide-react';
import type { FeatureProps, Issue, PlanningItem, PlanningKind, PlanningStatus } from '../../shared/types';
import { isCalendarDate } from '../../shared/calendar';
import { planningAssignmentBlock } from '../../shared/planning-helpers';
import { statusMeta } from '../../shared/workflow-helpers';
import { api, dateLabel, patch, post, remove } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { CycleCompletionHistory, CycleCompletionRecordView } from './CycleCompletionHistory';
import { CycleCompletionPanel } from './CycleCompletionPanel';
import { CycleCopyDialog } from './CycleCopyDialog';
import { CycleProgress } from './CycleProgress';
import { PLAN_ID_FIELDS, PLAN_LABELS } from './PlanningSelectors';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Textarea } from '@/src/components/ui/textarea';
import { cn } from '@/src/lib/utils';

const STATE_LABELS: Record<PlanningStatus, string> = { planned: '계획', active: '진행 중', completed: '완료', archived: '보관됨' };
const KIND_DESCRIPTIONS: Record<PlanningKind, string> = { cycle: '정해진 기간의 업무를 모아 실행에 집중하세요.', module: '기능과 영역별로 업무를 묶고 맥락을 이어가세요.', release: '출시 목표와 포함할 업무를 함께 관리하세요.' };
const STATE_CLASSES: Record<PlanningStatus, string> = {
  planned: 'border-border-subtle bg-layer-1 text-fg-tertiary',
  active: 'border-brand-border bg-brand-subtle text-brand-fg',
  completed: 'border-border-subtle bg-success-subtle text-success-fg',
  archived: 'border-border-subtle bg-layer-2 text-fg-tertiary',
};
const KIND_ICONS = { cycle: CalendarRange, module: Layers3, release: PackageCheck };
type PlanDraft = Pick<PlanningItem, 'name' | 'description' | 'status' | 'ownerId' | 'startDate' | 'endDate' | 'targetDate'>;
type Assignment = { issueId: string; expectedVersion: number; assigned: boolean; originallyAssigned: boolean };
function draftOf(item?: PlanningItem): PlanDraft { return item ? { name: item.name, description: item.description, status: item.status, ownerId: item.ownerId, startDate: item.startDate, endDate: item.endDate, targetDate: item.targetDate } : { name: '', description: '', status: 'planned', ownerId: null, startDate: null, endDate: null, targetDate: null }; }
function progress(data: FeatureProps['data'], issues: Issue[]) { const eligible = issues.filter(issue => statusMeta(data, issue.projectId, issue.status).category !== 'cancelled'); const done = eligible.filter(issue => statusMeta(data, issue.projectId, issue.status).category === 'done').length; return { done, total: eligible.length, percent: eligible.length ? Math.round(done / eligible.length * 100) : 0 }; }

type PlanningProps = FeatureProps & {
  initialPlanningId?: string | null;
  completionRecordId: string | null;
  onOpenCycleRetrospective: (documentId: string, recordId: string) => void;
  onOpenCompletionRecord: (recordId: string, cycleId: string) => void;
  onOpenCarryoverSchedule: (issueId: string, recordId: string) => void;
  onCloseCompletionRecord: () => void;
  onSelectPlanning?: (id: string | null) => boolean;
  onOpenGantt?: (id: string) => void;
  onOpenCycleBoard?: (id?: string) => void;
  onOpenReleaseReadiness?: (id: string) => void;
  onOpenIssueSchedule?: (id: string, planId?: string) => boolean;
};
function defaultPlan(plans: readonly PlanningItem[], kind: PlanningKind) {
  return (kind === 'cycle' ? plans.find(item => item.kind === kind && item.status === 'active') : undefined) ??
    plans.find(item => item.kind === kind && item.status !== 'archived');
}
function followPlanLink(event: MouseEvent<HTMLAnchorElement>, id: string, open?: (id: string) => void) {
  if (!open || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open(id);
}
export function Planning(props: PlanningProps) { return <ProjectPlanning key={props.projectId} {...props} />; }
function ProjectPlanning(props: PlanningProps) {
  const { data, projectId, initialPlanningId, onSelectPlanning, onOpenGantt, onOpenCycleBoard, onOpenReleaseReadiness } = props;
  const plans = (data.planningItems ?? []).filter(item => item.projectId === projectId);
  const routeId = initialPlanningId ?? null;
  const routedItem = plans.find(item => item.id === routeId);
  const [selection, setSelection] = useState<{ routeId: string | null; kind: PlanningKind; id: string | null; creating: boolean }>(() => ({
    routeId, kind: routedItem?.kind ?? 'cycle', id: routedItem?.id ?? defaultPlan(plans, 'cycle')?.id ?? null, creating: false,
  }));
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(routedItem?.status === 'archived');
  const { kind, creating } = selection;
  if (selection.routeId !== routeId) {
    const nextKind = routedItem?.kind ?? 'cycle';
    setSelection({ routeId, kind: nextKind, id: routedItem?.id ?? defaultPlan(plans, nextKind)?.id ?? null, creating: false });
    if (nextKind !== kind) setQuery('');
    if (routedItem?.status === 'archived') setShowArchived(true);
  }
  const items = plans.filter(item => item.kind === kind);
  const visible = items.filter(item => (showArchived || item.status !== 'archived') && (!query || `${item.name} ${item.description}`.toLowerCase().includes(query.toLowerCase())));
  const currentId = creating ? null : selection.id;
  const current = items.find(item => item.id === currentId);
  const canLeave = () => window.dispatchEvent(new Event('donefac:navigate', { cancelable: true }));
  function changeSelection(id: string | null, nextKind: PlanningKind) {
    let nextRouteId = routeId;
    if (onSelectPlanning && routeId !== id) {
      if (!onSelectPlanning(id)) return false;
      nextRouteId = id;
    } else if (!canLeave()) return false;
    setSelection({ routeId: nextRouteId, kind: nextKind, id, creating: false });
    return true;
  }
  function changeKind(value: PlanningKind) {
    if (kind !== value && changeSelection(defaultPlan(plans, value)?.id ?? null, value)) setQuery('');
  }
  function select(id: string) {
    if (creating || id !== currentId || (onSelectPlanning && routeId !== id)) changeSelection(id, kind);
  }
  function create() {
    if (canLeave()) setSelection(previous => ({ ...previous, creating: true }));
  }
  function selectCreated(item: PlanningItem) {
    if (changeSelection(item.id, item.kind) && item.status === 'archived') setShowArchived(true);
  }
  if (props.completionRecordId) return <div className="mx-auto max-w-[1600px] min-w-0 px-9 pt-8 pb-12 text-fg-primary max-[680px]:px-[17px] max-[680px]:pt-[25px] max-[680px]:pb-10">
    <CycleCompletionRecordView {...props} id={props.completionRecordId} issues={data.issues}
      onClose={props.onCloseCompletionRecord} />
  </div>;
  const Icon = KIND_ICONS[kind];
  return <div className="mx-auto max-w-[1600px] min-w-0 px-9 pt-8 pb-12 text-fg-primary max-[680px]:px-[17px] max-[680px]:pt-[25px] max-[680px]:pb-10">
    <div className="mb-[29px] flex items-center justify-between gap-6 max-[680px]:items-start">
      <div>
        <div className="text-xs font-bold tracking-[1.9px] text-fg-tertiary">TURN PLANS INTO PROGRESS</div>
        <h1 className="my-[7px] text-3xl leading-[1.4] font-bold tracking-[-1.2px] text-fg-primary max-[800px]:text-2xl">사이클 · 모듈 · 릴리스</h1>
        <p className="m-0 text-base leading-[1.7] text-fg-tertiary">기간, 기능, 출시 목표에 맞춰 같은 업무를 함께 계획하세요.</p>
      </div>
      <div className="flex flex-wrap justify-end gap-2 max-[680px]:justify-start">
        {onOpenCycleBoard && <Button variant="outline" type="button" onClick={() => onOpenCycleBoard(current?.kind === 'cycle' ? current.id : undefined)}>
          <CalendarRange aria-hidden="true" />백로그 · 사이클
        </Button>}
        <Button onClick={create}><Plus />{PLAN_LABELS[kind]} 만들기</Button>
      </div>
    </div>
    <div className="planning-kind-tabs mb-[22px] flex gap-[25px] border-b border-border-subtle max-[800px]:gap-[22px]">
      {(['cycle', 'module', 'release'] as const).map(value => {
        const KindIcon = KIND_ICONS[value];
        return <button key={value} className={cn('-mb-px flex items-center gap-2 border-b-2 border-transparent py-3 text-sm text-fg-tertiary hover:text-fg-primary max-[800px]:text-xs',
          kind === value && 'border-brand text-brand-fg hover:text-brand-fg')} onClick={() => changeKind(value)}>
          <KindIcon size={16} />{PLAN_LABELS[value]}<span className="text-2xs text-fg-tertiary">{plans.filter(item => item.kind === value && item.status !== 'archived').length}</span>
        </button>;
      })}
    </div>
    <div className="grid grid-cols-[300px_minmax(0,1fr)] items-start gap-[22px] max-[1100px]:grid-cols-[255px_minmax(0,1fr)] max-[1100px]:gap-[15px] max-[800px]:grid-cols-1">
      <aside className="overflow-hidden rounded-lg border border-border-subtle bg-surface-1">
        <div className="border-b border-border-subtle px-[17px] pt-[18px] pb-[14px] max-[800px]:p-[15px]">
          <h2 className="m-0 flex items-center gap-[7px] text-md font-semibold text-fg-primary"><Icon size={16} />{PLAN_LABELS[kind]}</h2>
          <p className="mt-[9px] mb-[14px] text-xs leading-[1.8] text-fg-tertiary max-[800px]:hidden">{KIND_DESCRIPTIONS[kind]}</p>
          <SearchInput aria-label="계획 항목 검색" placeholder="이름 또는 설명 검색" value={query} onChange={event => setQuery(event.target.value)} className="max-[800px]:mt-3" />
          <label className="mt-3 flex cursor-pointer items-center gap-1.5 text-xs text-fg-tertiary">
            <Checkbox checked={showArchived} onCheckedChange={checked => setShowArchived(checked === true)} />보관된 항목 포함
          </label>
        </div>
        <div className="max-h-[740px] overflow-auto p-[9px] max-[800px]:max-h-[330px]">
          {visible.map(item => {
            const linked = data.issues.filter(issue => issue[PLAN_ID_FIELDS[kind]] === item.id);
            const stats = progress(data, linked);
            const active = currentId === item.id && !creating;
            return <button className={cn('planning-item-card mb-[5px] flex w-full flex-col gap-2.5 rounded-md border border-transparent bg-surface-1 p-[13px] text-left hover:bg-layer-1-hover',
              active && 'active border-brand-border bg-selected hover:bg-selected')} key={item.id} onClick={() => select(item.id)}>
              <span className="flex items-center justify-between gap-[7px] text-2xs text-fg-tertiary">
                <span className={cn('rounded-sm border px-1.5 py-[3px] text-2xs whitespace-nowrap', STATE_CLASSES[item.status])}>{STATE_LABELS[item.status]}</span>
                <span>{dateLabel(item.startDate)} — {dateLabel(item.endDate || item.targetDate)}</span>
              </span>
              <strong className="text-base leading-[1.6] font-semibold [overflow-wrap:anywhere] text-fg-primary">{item.name}</strong>
              {item.description && <p className="m-0 line-clamp-2 text-xs leading-[1.7] text-fg-tertiary">{item.description}</p>}
              <ProgressTrack percent={stats.percent} />
              <span className="flex items-center justify-between gap-2 text-2xs text-fg-tertiary">
                <span>연결 {linked.length}개 · 완료 {stats.done}/{stats.total}</span><strong className="text-2xs font-medium text-success-fg">{stats.percent}%</strong>
              </span>
            </button>;
          })}
          {!visible.length && <div className="flex flex-col items-center justify-center gap-[13px] px-[18px] py-[45px] text-center text-xs text-fg-tertiary">
            <CircleDashed size={27} /><p className="m-0 leading-[1.8]">{query ? '검색 결과가 없습니다.' : `${PLAN_LABELS[kind]}을 만들어 업무를 모아보세요.`}</p>
            <Button variant="ghost" onClick={create}><Plus />새 {PLAN_LABELS[kind]}</Button>
          </div>}
        </div>
      </aside>
      {creating || currentId ? <div className="min-w-0">
        {current && <div className="mb-2.5 flex flex-wrap gap-2">
          {current.kind === 'release' && <Button asChild variant="outline" className="hover:no-underline">
            <a href={`#/${encodeURIComponent(projectId)}/reports/blockers?${new URLSearchParams({ release: current.id })}`}
              onClick={event => followPlanLink(event, current.id, onOpenReleaseReadiness)}>
              <ClipboardCheck aria-hidden="true" />릴리스 준비 점검
            </a>
          </Button>}
          <Button asChild variant="outline" className="hover:no-underline">
            <a href={`#/${encodeURIComponent(projectId)}/gantt/${encodeURIComponent(current.id)}`}
              onClick={event => followPlanLink(event, current.id, onOpenGantt)}><SquareChartGantt aria-hidden="true" />간트에서 열기</a>
          </Button>
        </div>}
        <PlanningEditor key={`${creating ? `new:${kind}` : currentId}:${props.actorId}`} {...props} kind={kind} item={current} existingId={currentId}
          onCreated={selectCreated} onDeleted={() => changeSelection(null, kind)} />
      </div> : <div className="min-w-0">
        {kind === 'cycle' && <CycleCompletionHistory {...props} issues={data.issues} />}
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-[13px] rounded-lg border border-dashed border-border-default bg-surface-2 px-[18px] py-[45px] text-center text-xs text-fg-tertiary">
          <Icon size={35} /><h2 className="mt-[5px] mb-0 text-xl font-semibold text-fg-secondary">함께 실행할 계획을 세워보세요</h2>
          <p className="m-0 text-xs leading-[1.8]">{KIND_DESCRIPTIONS[kind]}</p><Button onClick={create}><Plus />{PLAN_LABELS[kind]} 만들기</Button>
        </div>
      </div>}
    </div>
  </div>;
}

function SearchInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <div className={cn('relative', className)}>
    <Search size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-placeholder" />
    <Input className="pl-8" {...props} />
  </div>;
}

function ProgressTrack({ percent, className }: { percent: number; className?: string }) {
  return <span className={cn('block h-1 overflow-hidden rounded-sm bg-layer-2', className)}><i className="block h-full rounded-sm bg-success" style={{ width: `${percent}%` }} /></span>;
}

function PlanningEditor({ data, projectId, actorId, kind, item, existingId, refresh, notify, openIssue, onOpenCycleRetrospective, onOpenCompletionRecord,
  onOpenCarryoverSchedule, onOpenIssueSchedule, onCreated, onDeleted }: FeatureProps & {
  kind: PlanningKind; item?: PlanningItem; existingId: string | null;
  onOpenCycleRetrospective: PlanningProps['onOpenCycleRetrospective'];
  onOpenCompletionRecord: PlanningProps['onOpenCompletionRecord'];
  onOpenCarryoverSchedule: PlanningProps['onOpenCarryoverSchedule'];
  onOpenIssueSchedule?: PlanningProps['onOpenIssueSchedule']; onCreated: (item: PlanningItem) => void; onDeleted: () => void;
}) {
  const [draft, setDraft] = useState<PlanDraft>(() => draftOf(item));
  const [baseline, setBaseline] = useState<PlanDraft>(() => draftOf(item));
  const [version, setVersion] = useState(item?.version || 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [membershipError, setMembershipError] = useState('');
  const [assignments, setAssignments] = useState<Record<string, Assignment>>({});
  const [assignmentVersion, setAssignmentVersion] = useState<number | null>(null);
  const [issueQuery, setIssueQuery] = useState('');
  const [showCandidates, setShowCandidates] = useState(false);
  const [completionCycle, setCompletionCycle] = useState<PlanningItem | null>(null);
  const [copyCycle, setCopyCycle] = useState<PlanningItem | null>(null);
  const completionButton = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const pendingRef = useRef(false), dirtyRef = useRef(false);
  const closeCompletion = useCallback(() => setCompletionCycle(null), []);
  const closeCopy = useCallback(() => setCopyCycle(null), []);
  const restoreCompletionFocus = useCallback(() => {
    const button = completionButton.current;
    (button && !button.disabled ? button : title.current)?.focus({ preventScroll: true });
  }, []);
  const restoreCopyFocus = useCallback(() => {
    const button = copyButton.current;
    (button && !button.disabled ? button : title.current)?.focus({ preventScroll: true });
  }, []);
  const acceptCycle = useCallback((latest: PlanningItem) => {
    const next = draftOf(latest);
    setDraft(next);
    setBaseline(next);
    setVersion(latest.version);
    setError('');
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const selectedAssignments = Object.values(assignments);
  const assignmentBlock = planningAssignmentBlock(item && item.version >= version ? item : { kind, status: baseline.status });
  const hasBlockedAssignments = Boolean(assignmentBlock && selectedAssignments.some(assignment => assignment.assigned));
  const hasUnsaved = dirty || selectedAssignments.length > 0;
  const remoteChanged = Boolean(item && item.version > version);
  const requiresCycleCompletion = Boolean(item && kind === 'cycle' && baseline.status === 'active');
  const cycleActionsDisabled = busy || hasUnsaved || remoteChanged;
  function startCompletion() {
    if (item && requiresCycleCompletion && !pendingRef.current && !hasUnsaved && !remoteChanged) {
      setCompletionCycle({ ...item, ...baseline, version });
    }
  }
  function startCopy() {
    if (item && kind === 'cycle' && !pendingRef.current && !cycleActionsDisabled) setCopyCycle(item);
  }
  if (item && remoteChanged && !hasUnsaved && !busy) { setDraft(draftOf(item)); setBaseline(draftOf(item)); setVersion(item.version); setError(''); }
  useEffect(() => { dirtyRef.current = hasUnsaved; }, [hasUnsaved]);
  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (pendingRef.current) { event.preventDefault(); notify('계획 변경이 끝난 뒤 이동해 주세요.', 'error'); }
      else if (dirtyRef.current) {
        if (!window.confirm('저장하지 않은 계획 변경을 버리고 이동할까요?')) event.preventDefault();
        else afterAcceptedNavigation(event, () => {
          dirtyRef.current = false;
          setDraft({ ...baseline });
          setAssignments({});
          setAssignmentVersion(null);
          setError('');
          setMembershipError('');
        });
      }
    };
    const unload = (event: BeforeUnloadEvent) => { if (pendingRef.current || dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', guard); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('donefac:navigate', guard); window.removeEventListener('beforeunload', unload); };
  }, [notify, baseline]);
  const field = PLAN_ID_FIELDS[kind];
  const linked = data.issues.filter(issue => issue[field] === existingId && issue.projectId === projectId);
  const stats = progress(data, linked);
  const candidates = data.issues.filter(issue => issue.projectId === projectId && (showCandidates || issue[field] === existingId) && (!issueQuery || `${issue.key} ${issue.title}`.toLowerCase().includes(issueQuery.toLowerCase()))).sort((a, b) => Number(b[field] === existingId) - Number(a[field] === existingId));
  function update<K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) { setDraft(previous => ({ ...previous, [key]: value })); }
  async function save(event: FormEvent) {
    event.preventDefault(); if (pendingRef.current) return; pendingRef.current = true; setBusy(true); setError('');
    try {
      const saved = existingId ? await patch<PlanningItem>(`/planning-items/${existingId}`, { ...draft, expectedVersion: version }) : await post<PlanningItem>('/planning-items', { ...draft, projectId, kind });
      setDraft(draftOf(saved)); setBaseline(draftOf(saved)); setVersion(saved.version); dirtyRef.current = false; await refresh(); notify(`${PLAN_LABELS[kind]}을 저장했습니다.`); if (!existingId) { pendingRef.current = false; onCreated(saved); }
    } catch (err) { setError(errorMessage(err)); } finally { pendingRef.current = false; setBusy(false); }
  }
  async function reload() {
    if (pendingRef.current || (dirtyRef.current && !window.confirm('작성 중인 변경을 버리고 최신 계획을 불러올까요?'))) return;
    pendingRef.current = true; setBusy(true);
    try { const latest = await api<PlanningItem>(`/planning-items/${existingId}`); setDraft(draftOf(latest)); setBaseline(draftOf(latest)); setVersion(latest.version); setAssignments({}); setAssignmentVersion(null); dirtyRef.current = false; setError(''); setMembershipError(''); await refresh(); }
    catch (err) { setError(errorMessage(err)); } finally { pendingRef.current = false; setBusy(false); }
  }
  async function deleteItem() {
    if (!existingId || pendingRef.current || !window.confirm(`“${draft.name}” ${PLAN_LABELS[kind]}을 삭제할까요? 저장하지 않은 변경도 사라집니다.`)) return;
    pendingRef.current = true; setBusy(true); setError('');
    try { await remove(`/planning-items/${existingId}?expectedVersion=${version}`); dirtyRef.current = false; await refresh(); pendingRef.current = false; onDeleted(); notify('계획 항목을 삭제했습니다.'); }
    catch (err) { setError(errorMessage(err)); } finally { pendingRef.current = false; setBusy(false); }
  }
  function toggle(issue: Issue, assigned: boolean) {
    if (!existingId) return;
    if (!selectedAssignments.length) setAssignmentVersion(item?.version || version);
    setAssignments(previous => { const next = { ...previous }; const original = next[issue.id]?.originallyAssigned ?? issue[field] === existingId; if (assigned === original) delete next[issue.id]; else next[issue.id] = { issueId: issue.id, expectedVersion: next[issue.id]?.expectedVersion || issue.version, assigned, originallyAssigned: original }; return next; });
  }
  async function applyAssignments() {
    if (!existingId || pendingRef.current || dirty || hasBlockedAssignments || !selectedAssignments.length) return;
    pendingRef.current = true; setBusy(true); setMembershipError('');
    try { const result = await post<{ item: PlanningItem; updated: Issue[] }>(`/planning-items/${existingId}/issues`, { expectedVersion: assignmentVersion ?? version, assignments: selectedAssignments.map(({ issueId, expectedVersion, assigned }) => ({ issueId, expectedVersion, assigned })) }); setAssignments({}); setAssignmentVersion(null); setDraft(draftOf(result.item)); setBaseline(draftOf(result.item)); setVersion(result.item.version); dirtyRef.current = false; await refresh(); notify(`${selectedAssignments.length}개 업무의 연결을 변경했습니다.`); }
    catch (err) { setMembershipError(errorMessage(err)); await refresh().catch(() => undefined); } finally { pendingRef.current = false; setBusy(false); }
  }
  const Icon = KIND_ICONS[kind];
  return <section className="min-w-0 rounded-lg border border-border-subtle bg-surface-1 px-[25px] py-[23px] max-[1100px]:p-5 max-[800px]:p-[18px]" aria-label={`${PLAN_LABELS[kind]} 상세`}>
    <div className="mb-6 flex items-start justify-between gap-[15px]">
      <div>
        <span className="text-xs font-bold tracking-[1.9px] text-fg-tertiary">{existingId ? `PLAN · V${version}` : 'NEW PLAN'}</span>
        <h2 ref={title} tabIndex={-1} className="mt-[9px] mb-0 flex items-center gap-2 text-2xl leading-normal tracking-[-.4px] [overflow-wrap:anywhere] text-fg-primary max-[1100px]:text-xl"><Icon size={21} />{existingId ? baseline.name : `새 ${PLAN_LABELS[kind]}`}</h2>
      </div>
      {existingId && <Button variant="ghost" size="sm" className="shrink-0" disabled={busy} onClick={reload}><RefreshCw />최신 정보</Button>}
    </div>
    {existingId && !item && <FormError className="mb-4">이 항목이 현재 작업공간에 없습니다. 작성 내용은 유지됩니다. 최신 정보를 확인하세요.</FormError>}
    {remoteChanged && hasUnsaved && <FormError className="mb-4">다른 작업자가 계획을 변경했습니다. 작성 중인 내용은 버전 {version} 기준으로 유지됩니다.</FormError>}
    {item && kind === 'cycle' && <div className="mb-[18px] flex flex-wrap items-center gap-x-3 gap-y-2">
      {requiresCycleCompletion && <Button ref={completionButton} type="button" disabled={cycleActionsDisabled}
        onClick={startCompletion}><Check />사이클 완료</Button>}
      <Button ref={copyButton} variant="outline" type="button" disabled={cycleActionsDisabled} onClick={startCopy}>
        <Copy aria-hidden="true" />업무와 함께 복제
      </Button>
      {hasUnsaved && <p className="m-0 text-sm text-fg-tertiary">계획 정보와 업무 연결 변경을 먼저 저장하거나 초기화해 주세요.</p>}
    </div>}
    {completionCycle && <CycleCompletionPanel cycle={completionCycle} plans={data.planningItems ?? []} actorId={actorId}
      refresh={refresh} notify={notify} onClose={closeCompletion} onSaved={acceptCycle} onOpenRecord={onOpenCompletionRecord} restoreFocus={restoreCompletionFocus} />}
    {copyCycle && <CycleCopyDialog source={copyCycle} cycle={item} data={data} actorId={actorId}
      refresh={refresh} notify={notify} onClose={closeCopy} onOpenCycle={onCreated} restoreFocus={restoreCopyFocus} />}
    {kind === 'cycle' && item && <CycleProgress cycle={{ ...item, version: Math.max(item.version, version) }}
      projectId={projectId} actorId={actorId} data={data} openIssue={openIssue} />}
    {kind === 'cycle' && <CycleCompletionHistory projectId={projectId} actorId={actorId} issues={data.issues} openIssue={openIssue} refresh={refresh} onOpenCycleRetrospective={onOpenCycleRetrospective}
      onOpenCarryoverSchedule={onOpenCarryoverSchedule}
      cycle={item && { id: item.id, version: Math.max(item.version, version) }} />}
    <form onSubmit={save} aria-label="계획 정보 편집">
      <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0" disabled={busy || selectedAssignments.length > 0}>
        <label className={FIELD_LABEL}>이름<Input className="h-9 text-md font-semibold" aria-label="계획 이름" value={draft.name} onChange={event => update('name', event.target.value)} placeholder={`${PLAN_LABELS[kind]} 이름`} required maxLength={120} /></label>
        <label className={FIELD_LABEL}>설명<Textarea className="leading-[1.8]" aria-label="계획 설명" value={draft.description} onChange={event => update('description', event.target.value)} rows={3} placeholder="목표와 범위를 간단히 적어주세요." /></label>
        <div className="grid grid-cols-2 gap-[15px] max-[800px]:gap-3">
          <label className={FIELD_LABEL}>상태<NativeSelect wrapperClassName="w-full" aria-label="계획 상태" value={draft.status} onChange={event => {
            const value = event.target.value as PlanningStatus;
            if (value !== 'completed' || !requiresCycleCompletion) update('status', value);
          }}>{Object.entries(STATE_LABELS).map(([value, label]) => <option key={value} value={value} disabled={value === 'completed' && requiresCycleCompletion}>{label}</option>)}</NativeSelect></label>
          <label className={FIELD_LABEL}>책임자<NativeSelect wrapperClassName="w-full" aria-label="계획 책임자" value={draft.ownerId || ''} onChange={event => update('ownerId', event.target.value || null)}><option value="">미지정</option>{data.users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}</NativeSelect></label>
          <label className={FIELD_LABEL}>시작일<Input type="date" aria-label="계획 시작일" value={draft.startDate || ''} onChange={event => update('startDate', event.target.value || null)} /></label>
          <label className={FIELD_LABEL}>종료일<Input type="date" aria-label="계획 종료일" value={draft.endDate || ''} onChange={event => update('endDate', event.target.value || null)} /></label>
          <label className={FIELD_LABEL}>목표일<Input type="date" aria-label="계획 목표일" value={draft.targetDate || ''} onChange={event => update('targetDate', event.target.value || null)} /></label>
        </div>
        {error && <FormError>{error} 작성 내용은 유지됩니다.</FormError>}
        <div className="mt-0.5 flex items-center justify-between gap-3 max-[1100px]:flex-col max-[1100px]:items-start">
          <span className="text-xs leading-[1.8] text-fg-tertiary">{selectedAssignments.length ? '업무 연결 변경을 적용하거나 초기화한 뒤 계획 정보를 수정하세요.' : '계획 상태와 개별 업무 상태는 별도로 관리됩니다.'}</span>
          <Button className="max-[1100px]:self-end" type="submit" disabled={busy || (existingId !== null && !dirty)}><Save />{busy ? '처리 중…' : existingId ? '계획 저장' : '계획 만들기'}</Button>
        </div>
      </fieldset>
    </form>
    {existingId && <>
      <div className="planning-issue-summary mt-[25px] border-t border-border-subtle pt-[21px]">
        <div className="mb-[13px] flex items-baseline gap-[17px]">
          <strong className="text-3xl font-semibold text-success-fg">{stats.percent}<small className="pl-[3px] text-base font-normal">%</small></strong>
          <span className="text-xs text-fg-tertiary">연결 업무 {linked.length}개 · 완료 {stats.done}/{stats.total}</span>
        </div>
        <ProgressTrack percent={stats.percent} className="h-[5px]" />
        <p className="mt-2 mb-0 text-xs text-fg-tertiary">취소를 제외한 연결 업무 개수 기준입니다.</p>
      </div>
      <section className="mt-[26px]">
        <div className="mb-[13px] flex items-center justify-between gap-2.5">
          <h3 className="m-0 text-base font-semibold text-fg-primary">연결된 업무 <span className="ml-1 text-2xs text-fg-tertiary">{linked.length}</span></h3>
          <Button variant="ghost" size="sm" onClick={() => setShowCandidates(!showCandidates)} disabled={busy}><Plus />{showCandidates ? '연결된 업무만' : '업무 연결·해제'}</Button>
        </div>
        <SearchInput aria-label="연결할 업무 검색" placeholder="업무 번호 또는 제목 검색" value={issueQuery} onChange={event => setIssueQuery(event.target.value)} />
        {dirty && <p className={MEMBERSHIP_NOTE}>계획 정보를 먼저 저장한 뒤 업무를 연결해 주세요.</p>}
        {assignmentBlock && <p className={MEMBERSHIP_NOTE}>{assignmentBlock === 'archived' ? '보관된 항목' : '완료된 사이클'}에는 새 업무를 연결할 수 없습니다. 기존 연결은 해제할 수 있습니다.</p>}
        <div className="mt-2.5 max-h-[420px] overflow-auto">{candidates.map(issue => {
          const assigned = issue[field] === existingId;
          const assignment = assignments[issue.id];
          const meta = statusMeta(data, issue.projectId, issue.status);
          const currentPlan = (data.planningItems ?? []).find(plan => plan.id === issue[field]);
          const start = isCalendarDate(issue.startDate) ? issue.startDate : null;
          const end = isCalendarDate(issue.endDate) ? issue.endDate : null;
          const scheduleAction = start && end ? '간트에서 일정 보기' : '간트에서 날짜 입력';
          return <div className="planning-membership-row flex items-center gap-2 border-b border-border-subtle px-[3px] py-3" key={issue.id}>
            <Checkbox aria-label={`${issue.key} 계획 연결`} checked={assignment?.assigned ?? assigned}
              disabled={busy || dirty || Boolean(assignmentBlock && !assigned && !assignment?.assigned)} onCheckedChange={checked => toggle(issue, checked === true)} />
            <div className="min-w-0 flex-1">
              <button className="planning-linked-issue flex w-full min-w-0 flex-1 flex-col items-start gap-1 text-left" type="button" onClick={() => openIssue(issue.id)}>
                <span className="issue-key">{issue.key}</span><strong className="text-xs leading-[1.6] font-medium [overflow-wrap:anywhere] text-fg-secondary">{issue.title}</strong>
                {!assigned && currentPlan && <small className="text-2xs leading-[1.6] text-fg-tertiary">현재 {currentPlan.name}</small>}
                {assignment && assignment.expectedVersion !== issue.version && <small className="text-2xs leading-[1.6] text-warning-fg">다른 변경 있음 · 선택 초기화 후 확인</small>}
              </button>
              {assigned && <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-[3px]">
                <span className="text-2xs whitespace-nowrap text-fg-secondary">시작일 {start ? <time dateTime={start}>{dateLabel(start)}</time> : '미정'}</span>
                <span className="text-2xs whitespace-nowrap text-fg-secondary">종료일 {end ? <time dateTime={end}>{dateLabel(end)}</time> : '미정'}</span>
                {onOpenIssueSchedule && <Button variant="ghost" size="sm" type="button" aria-label={`${issue.key} ${scheduleAction}`}
                  onClick={() => onOpenIssueSchedule(issue.id, existingId)}><CalendarRange size={13} aria-hidden="true" />{scheduleAction}</Button>}
              </div>}
            </div>
            <span className="shrink-0 text-2xs whitespace-nowrap" style={{ color: meta.color }}>{meta.label}</span><ArrowRight size={13} aria-hidden="true" className="shrink-0 text-fg-placeholder" />
          </div>;
        })}{!candidates.length && <div className="px-[7px] py-[30px] text-center text-xs leading-[1.8] text-fg-tertiary">{showCandidates ? '조건에 맞는 업무가 없습니다.' : '아직 연결된 업무가 없습니다. 업무 연결·해제에서 선택하세요.'}</div>}</div>
        {membershipError && <FormError>{membershipError} 선택한 변경은 유지됩니다. 최신 상태를 확인하고 선택을 초기화해 주세요.</FormError>}
        {selectedAssignments.length > 0 && <div className="mt-[15px] flex flex-wrap items-center justify-end gap-[7px] rounded-md border border-border-subtle bg-layer-1 p-3">
          <span className="mr-auto text-xs text-fg-tertiary">{selectedAssignments.length}개 업무 연결 변경</span>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setAssignments({}); setAssignmentVersion(null); setMembershipError(''); }}>선택 초기화</Button>
          <Button size="sm" disabled={busy || dirty || hasBlockedAssignments} onClick={applyAssignments}>{busy ? <LoaderCircle className="spin" /> : <Check />}연결 변경 적용</Button>
        </div>}
      </section>
      <div className="mt-[25px] border-t border-border-subtle pt-[17px]">
        {linked.length > 0 && <p className="mt-0 mb-[11px] text-xs leading-[1.8] text-fg-tertiary">연결된 업무가 있어 삭제할 수 없습니다. 더 사용하지 않는 항목은 보관해 주세요.</p>}
        <div className="flex flex-wrap justify-end gap-[7px]">
          {draft.status !== 'archived' && <Button variant="ghost" size="sm" disabled={busy || selectedAssignments.length > 0} onClick={() => update('status', 'archived')}><Archive />보관 상태로 변경</Button>}
          <Button variant="ghost" size="sm" disabled={busy || linked.length > 0 || selectedAssignments.length > 0} title={linked.length ? '연결된 업무를 먼저 해제하세요.' : '계획 항목 삭제'} onClick={deleteItem}><Trash2 />계획 삭제</Button>
        </div>
      </div>
    </>}
  </section>;
}

const FIELD_LABEL = 'flex min-w-0 flex-col gap-[7px] text-xs font-medium text-fg-tertiary';
const MEMBERSHIP_NOTE = 'mt-2.5 mb-0 rounded-sm border border-warning-border bg-warning-subtle p-2.5 text-xs leading-[1.8] text-warning-fg';

function FormError({ className, children }: { className?: string; children: ReactNode }) {
  return <div role="alert" className={cn('rounded-md border border-danger-border bg-danger-subtle px-[13px] py-[11px] text-sm leading-[1.65] text-danger-fg', className)}>{children}</div>;
}
