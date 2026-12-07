'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowRight, ArrowRightLeft, ArrowUp, GitBranch, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { type FeatureProps, type IssueRequiredField, type ProjectWorkflow, type WorkflowStatus, type WorkflowTransition } from '../../shared/types';
import { MAX_WORKING_DURATION_DAYS } from '../../shared/calendar';
import { MAX_WORKFLOW_WIP_LIMIT, projectWorkflow, STATUS_CATEGORY_LABELS } from '../../shared/workflow-helpers';
import { projectIssueSchema, projectIssueTypes, requiredFieldLabels } from '../../shared/issue-schema';
import { api, patch } from '../lib/api';
import { afterAcceptedNavigation, isSettingsSectionNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { WorkflowStatusMigration } from './WorkflowStatusMigration';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { settingsError, settingsIdInput, settingsTabButton, settingsTabCount } from './settings-card';
import { SettingsMultiSelect } from './settings-multi-select';

const pad = 'px-6 max-[900px]:px-4';
const note = 'm-0 text-xs leading-[1.8] text-fg-tertiary';
const sectionActions = 'mb-4 flex items-center justify-between gap-4.5 max-[900px]:items-start';
const ruleHeader = 'border-b border-border-subtle py-2.5 text-xs text-fg-tertiary';
const transitionGrid = 'grid grid-cols-[minmax(100px,1fr)_15px_minmax(100px,1fr)_minmax(110px,1fr)_minmax(110px,1.2fr)_32px] gap-2';
const fieldRuleGrid = 'grid grid-cols-[minmax(100px,1fr)_minmax(100px,1fr)_minmax(150px,1.8fr)_32px] items-start gap-2.5';
const colorInput = 'h-7 w-7.5 cursor-pointer rounded-sm border border-border-default bg-surface-1 p-0.5';
const empty = 'px-3 py-7.5 text-center text-xs leading-[1.8] text-fg-tertiary';

type StatusDraft = Omit<WorkflowStatus, 'wipLimit' | 'defaultDueWorkdays'> & { wipLimitText: string; defaultDueWorkdaysText: string };
type WorkflowDraft = Omit<ProjectWorkflow, 'statuses'> & { statuses: StatusDraft[] };

function workflowDraft(value: ProjectWorkflow): WorkflowDraft {
  return {
    ...value,
    statuses: value.statuses.map(({ wipLimit, defaultDueWorkdays, ...status }) => ({
      ...status, wipLimitText: String(wipLimit ?? ''), defaultDueWorkdaysText: String(defaultDueWorkdays ?? ''),
    })),
    transitions: value.transitions.map(edge => ({
      ...edge,
      requireResolvedBlockers: edge.requireResolvedBlockers === true,
      requireClosedSubtasks: edge.requireClosedSubtasks === true,
    })),
  };
}

function validOptionalInteger(value: string, maximum: number) {
  const number = Number(value);
  return value === '' || (/^[0-9]+$/.test(value) && number >= 1 && number <= maximum);
}

export function WorkflowSettings(props: FeatureProps) {
  const project = props.data.projects.find(value => value.id === props.projectId);
  if (!project) return null;
  return <WorkflowEditor key={`${project.id}:${props.actorId}`} {...props} />;
}
function WorkflowEditor({ data, projectId, actorId, refresh, notify }: FeatureProps) {
  const [draft, setDraft] = useState(() => workflowDraft(projectWorkflow(data, projectId)));
  const [baseline, setBaseline] = useState<ProjectWorkflow>(() => structuredClone(projectWorkflow(data, projectId)));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'states' | 'transitions' | 'fields'>('states');
  const [transitionFilter, setTransitionFilter] = useState('all');
  const [migrationOpen, setMigrationOpen] = useState(false);
  const limitHint = useId();
  const deadlineHint = useId();
  const closeMigration = useCallback(() => setMigrationOpen(false), []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(workflowDraft(baseline));
  const issueTypes = projectIssueTypes(data, projectId, { includeArchived: true });
  const typeLabels = Object.fromEntries(issueTypes.map(type => [type.id, `${type.name}${type.archived ? ' (보관됨)' : ''}`]));
  const requirementLabels = requiredFieldLabels(data, projectId);
  const archivedRequirements = projectIssueSchema(data, projectId).fields.filter(field => field.archived).map(field => `custom:${field.id}`);
  for (const id of archivedRequirements) requirementLabels[id] = `${requirementLabels[id]} (보관됨)`;
  const remote = data.workflows?.find(workflow => workflow.projectId === projectId);
  const remoteChanged = Boolean(remote && remote.version > baseline.version);
  if (remote && remoteChanged && !dirty && !saving && !loading) { setDraft(workflowDraft(remote)); setBaseline(structuredClone(remote)); setError(''); }
  const dirtyRef = useRef(false), savingRef = useRef(false);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  useEffect(() => {
    let active = true;
    api<ProjectWorkflow>(`/projects/${projectId}/workflow`).then(value => { if (active) { setDraft(workflowDraft(value)); setBaseline(value); } }).catch(err => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId]);
  const guard = useCallback((event: Event) => {
    if (event.defaultPrevented) return;
    if (savingRef.current) { event.preventDefault(); notify('워크플로 저장이 끝난 뒤 이동해 주세요.', 'error'); }
    else if (isSettingsSectionNavigation(event)) return;
    else if (dirtyRef.current) { if (!window.confirm('저장하지 않은 워크플로 설정을 버리고 이동할까요?')) event.preventDefault(); else afterAcceptedNavigation(event, () => { dirtyRef.current = false; setDraft(workflowDraft(baseline)); setError(''); }); }
  }, [notify, baseline]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyRef.current || savingRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', guard); window.addEventListener('beforeunload', beforeUnload);
    return () => { window.removeEventListener('donefac:navigate', guard); window.removeEventListener('beforeunload', beforeUnload); };
  }, [guard]);
  const updateStatus = (index: number, changes: Partial<StatusDraft>) => setDraft(previous => ({ ...previous, statuses: previous.statuses.map((value, row) => row === index ? { ...value, ...changes } : value) }));
  function renameNewId(index: number, id: string) {
    setDraft(previous => { const oldId = previous.statuses[index].id; return { ...previous, statuses: previous.statuses.map((status, row) => row === index ? { ...status, id } : status), initialStatusId: previous.initialStatusId === oldId ? id : previous.initialStatusId, transitions: previous.transitions.map(edge => ({ ...edge, from: edge.from === oldId ? id : edge.from, to: edge.to === oldId ? id : edge.to })), fieldRules: previous.fieldRules.map(rule => ({ ...rule, statusId: rule.statusId === oldId ? id : rule.statusId })) }; });
  }
  function removeStatus(id: string) { setDraft(previous => ({ ...previous, statuses: previous.statuses.filter(status => status.id !== id), transitions: previous.transitions.filter(edge => edge.from !== id && edge.to !== id), fieldRules: previous.fieldRules.filter(rule => rule.statusId !== id) })); }
  function moveStatus(index: number, offset: number) { setDraft(previous => { const statuses = [...previous.statuses]; [statuses[index], statuses[index + offset]] = [statuses[index + offset], statuses[index]]; return { ...previous, statuses }; }); }
  function updateTransition(index: number, changes: Partial<WorkflowTransition>) {
    setDraft(previous => ({ ...previous, transitions: previous.transitions.map((edge, row) => row === index ? { ...edge, ...changes } : edge) }));
  }
  function addTransition() {
    for (const from of draft.statuses) for (const to of draft.statuses) if (from.id !== to.id && !draft.transitions.some(edge => edge.from === from.id && edge.to === to.id)) {
      setDraft(previous => ({
        ...previous,
        transitions: [...previous.transitions, { from: from.id, to: to.id, issueTypes: [], requiredFields: [], requireResolvedBlockers: false, requireClosedSubtasks: false }],
      }));
      return;
    }
    notify('모든 상태 사이의 전이가 이미 설정되어 있습니다.', 'error');
  }
  function addMissingTransitions() {
    setDraft(previous => {
      const present = new Set(previous.transitions.map(({ from, to }) => `${from}:${to}`));
      const added = previous.statuses.flatMap(from => previous.statuses
        .filter(to => from.id !== to.id && !present.has(`${from.id}:${to.id}`))
        .map(to => ({ from: from.id, to: to.id, issueTypes: [], requiredFields: [], requireResolvedBlockers: false, requireClosedSubtasks: false })));
      return added.length ? { ...previous, transitions: [...previous.transitions, ...added] } : previous;
    });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const invalid = draft.statuses.find(status => !validOptionalInteger(status.wipLimitText, MAX_WORKFLOW_WIP_LIMIT));
    if (invalid) {
      setTab('states');
      setError(`${invalid.label || invalid.id}의 업무 한도를 1~${MAX_WORKFLOW_WIP_LIMIT.toLocaleString('ko-KR')} 사이의 정수로 입력해 주세요.`);
      return;
    }
    const invalidDeadline = draft.statuses.find(status => !validOptionalInteger(status.defaultDueWorkdaysText, MAX_WORKING_DURATION_DAYS));
    if (invalidDeadline) {
      setTab('states');
      setError(`${invalidDeadline.label || invalidDeadline.id}의 자동 종료일을 1~${MAX_WORKING_DURATION_DAYS.toLocaleString('ko-KR')} 사이의 정수로 입력해 주세요.`);
      return;
    }
    const statuses = draft.statuses.map(({ wipLimitText, defaultDueWorkdaysText, ...status }) => ({
      ...status,
      wipLimit: wipLimitText === '' ? null : Number(wipLimitText),
      defaultDueWorkdays: defaultDueWorkdaysText === '' ? null : Number(defaultDueWorkdaysText),
    }));
    savingRef.current = true; setSaving(true); setError('');
    try { const value = await patch<ProjectWorkflow>(`/projects/${projectId}/workflow`, { ...draft, statuses, expectedVersion: draft.version }); setDraft(workflowDraft(value)); setBaseline(value); dirtyRef.current = false; await refresh(); notify('프로젝트 워크플로를 저장했습니다.'); }
    catch (err) { setError(errorMessage(err)); } finally { savingRef.current = false; setSaving(false); }
  }
  async function reload() {
    if (savingRef.current || (dirtyRef.current && !window.confirm('작성 중인 설정을 버리고 최신 워크플로를 불러올까요?'))) return;
    savingRef.current = true; setLoading(true); setError('');
    try { const value = await api<ProjectWorkflow>(`/projects/${projectId}/workflow`); setDraft(workflowDraft(value)); setBaseline(value); dirtyRef.current = false; await refresh(); }
    catch (err) { setError(errorMessage(err)); } finally { savingRef.current = false; setLoading(false); }
  }
  const stateOptions = draft.statuses.map(status => <option key={status.id} value={status.id}>{status.label || status.id}</option>);
  const tabs = [['states', '상태', draft.statuses.length], ['transitions', '허용 전이', draft.transitions.length], ['fields', '필수 속성', draft.fieldRules.length]] as const;
  return <section data-slot="card" className="mb-6 min-w-0 rounded-xl border border-border-subtle bg-surface-1 text-fg-secondary shadow-xs" aria-label="프로젝트 워크플로 설정">
    <div className={cn('flex items-start justify-between gap-4 pt-6 pb-4', pad)}><div><h2 className="m-0 flex items-center gap-2 text-lg font-semibold text-fg-primary"><GitBranch size={18} />프로젝트 워크플로</h2><p className={cn(note, 'mt-2 leading-[1.7]')}>{data.projects.find(project => project.id === projectId)?.name}의 상태와 진행 규칙을 팀에 맞게 설정하세요.</p></div><span className="pt-1 text-xs whitespace-nowrap text-fg-tertiary">버전 {draft.version}{dirty ? ' · 저장 필요' : ''}</span></div>
    <form onSubmit={save}>{remoteChanged && dirty && <div className={cn(settingsError, 'mx-6 mb-4 max-[900px]:mx-4')} role="alert">서버 워크플로가 버전 {remote?.version}(으)로 변경되었습니다. 작성 중인 설정은 편집 시작 버전 {baseline.version} 기준으로 유지됩니다. 최신 설정을 확인한 뒤 다시 편집해 주세요.</div>}<fieldset className="m-0 min-w-0 border-0 p-0 disabled:opacity-65" disabled={loading || saving}><div className={cn('workflow-tabs flex gap-6 border-b border-border-subtle', pad)}>{tabs.map(([value, label, count]) => <button type="button" key={value} aria-pressed={tab === value} className={settingsTabButton(tab === value)} onClick={() => setTab(value)}>{label}<span className={settingsTabCount}>{count}</span></button>)}</div>
      {tab === 'states' && <div className={cn('py-5', pad)}>
        {baseline.statuses.length > 1 && <Button variant="outline" className="mb-3" type="button" aria-haspopup="dialog" onClick={() => setMigrationOpen(true)}><ArrowRightLeft size={14} aria-hidden="true" />상태 일괄 변경</Button>}
        <div className="mb-4.5 flex items-center gap-6 max-[900px]:flex-col max-[900px]:items-start max-[900px]:gap-2.5">
          <label className="flex items-center gap-2.5 text-xs whitespace-nowrap">새 업무의 기본 상태
            <NativeSelect className="min-w-[140px]" aria-label="새 업무의 기본 상태" value={draft.initialStatusId}
              onChange={event => setDraft(previous => ({ ...previous, initialStatusId: event.target.value }))}>{stateOptions}</NativeSelect>
          </label>
          <p className={note}>상태 ID는 저장 후 고정됩니다. 완료 분류 변경은 집계와 사용 중인 업무의 완료 시각에도 반영됩니다.</p>
        </div>
        <p id={limitHint} className="mt-0 mb-2.5 text-sm leading-relaxed text-fg-secondary">업무 한도는 해당 상태에 있는 프로젝트의 업무를 하위 업무까지 모두 셉니다. 한도를 넘으면 보드에 경고가 표시됩니다.</p>
        <p id={deadlineHint} className="mt-0 mb-2.5 text-sm leading-relaxed text-fg-secondary">종료일이 비어 있는 업무가 설정한 상태로 이동하면 프로젝트 작업 달력에서 변경일 이후의 근무일을 세어 종료일을 지정합니다. 계산한 날짜가 시작일보다 빠르면 지정하지 않습니다. 근무일 수를 비워 두면 자동 지정을 끕니다.</p>
        <Table containerClassName="mb-3" className="min-w-[740px] text-xs">
          <TableHeader className="bg-layer-1"><TableRow className="hover:bg-transparent"><TableHead className="font-normal">순서</TableHead><TableHead className="w-1/5 font-normal">상태 이름</TableHead><TableHead className="w-24 min-w-24 font-normal max-[480px]:w-21 max-[480px]:min-w-21">업무 한도</TableHead><TableHead className="w-1/5 font-normal">고유 ID</TableHead><TableHead className="font-normal">색상</TableHead><TableHead className="font-normal">분류</TableHead><TableHead className="w-32 min-w-32 font-normal whitespace-normal">자동 종료일 (근무일)</TableHead><TableHead className="font-normal">사용 중</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{draft.statuses.map((status, index) => {
            const count = data.issues.filter(issue => issue.projectId === projectId && issue.status === status.id).length;
            const existing = baseline.statuses.some(value => value.id === status.id);
            const statusName = draft.statuses.some((value, row) => row !== index && value.label === status.label)
              ? `${status.label} (${status.id})` : status.label || status.id;
            return <TableRow key={index} className="hover:bg-transparent">
              <TableCell className="px-1.5">
                <div className="flex gap-px">
                  <Button variant="ghost" size="icon-xs" className="text-fg-tertiary disabled:opacity-25" type="button" aria-label={`${status.label} 위로`} onClick={() => moveStatus(index, -1)} disabled={index === 0}><ArrowUp size={13} /></Button>
                  <Button variant="ghost" size="icon-xs" className="text-fg-tertiary disabled:opacity-25" type="button" aria-label={`${status.label} 아래로`} onClick={() => moveStatus(index, 1)} disabled={index === draft.statuses.length - 1}><ArrowDown size={13} /></Button>
                </div>
              </TableCell>
              <TableCell className="px-1.5"><Input aria-label={`상태 ${index + 1} 이름`} value={status.label} onChange={event => updateStatus(index, { label: event.target.value })} required maxLength={40} /></TableCell>
              <TableCell className="px-1.5">
                <Input className="tabular-nums aria-[invalid=true]:border-danger max-[480px]:h-10 max-[480px]:text-lg" inputMode="numeric" aria-label={`업무 한도 ${statusName}`}
                  aria-describedby={limitHint} aria-invalid={!validOptionalInteger(status.wipLimitText, MAX_WORKFLOW_WIP_LIMIT)} placeholder="미설정"
                  value={status.wipLimitText} onChange={event => updateStatus(index, { wipLimitText: event.target.value })} />
              </TableCell>
              <TableCell className="px-1.5"><Input className={settingsIdInput} aria-label={`상태 ${index + 1} ID`} value={status.id} readOnly={existing} onChange={event => renameNewId(index, event.target.value)} required maxLength={48} pattern="[a-z][a-z0-9_-]*" title={existing ? '저장된 상태의 ID는 고정됩니다.' : '영문 소문자·숫자·밑줄·하이픈'} /></TableCell>
              <TableCell className="px-1.5"><input type="color" className={colorInput} aria-label={`상태 ${index + 1} 색상`} value={status.color} onChange={event => updateStatus(index, { color: event.target.value })} /></TableCell>
              <TableCell className="px-1.5"><NativeSelect wrapperClassName="w-full min-w-24" aria-label={`상태 ${index + 1} 분류`} value={status.category} onChange={event => updateStatus(index, { category: event.target.value as WorkflowStatus['category'] })}>{Object.entries(STATUS_CATEGORY_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</NativeSelect></TableCell>
              <TableCell className="px-1.5">
                <Input className="tabular-nums aria-[invalid=true]:border-danger max-[480px]:h-10 max-[480px]:text-lg" inputMode="numeric" aria-label={`자동 종료일 (근무일) ${statusName}`}
                  aria-describedby={deadlineHint} aria-invalid={!validOptionalInteger(status.defaultDueWorkdaysText, MAX_WORKING_DURATION_DAYS)}
                  placeholder="미설정" value={status.defaultDueWorkdaysText}
                  onChange={event => updateStatus(index, { defaultDueWorkdaysText: event.target.value })} />
              </TableCell>
              <TableCell className="px-1.5"><span className="text-2xs whitespace-nowrap text-fg-tertiary">{count}개</span></TableCell>
              <TableCell className="px-1.5"><Button variant="ghost" size="icon" className="text-fg-tertiary" type="button" aria-label={`${status.label} 상태 삭제`} title={count ? '업무에서 사용 중인 상태는 삭제할 수 없습니다.' : draft.initialStatusId === status.id ? '기본 상태를 먼저 변경하세요.' : '상태 삭제'} disabled={count > 0 || draft.initialStatusId === status.id} onClick={() => removeStatus(status.id)}><Trash2 size={14} /></Button></TableCell>
            </TableRow>;
          })}</TableBody>
        </Table>
        <Button variant="ghost" type="button" onClick={() => setDraft(previous => ({
          ...previous, statuses: [...previous.statuses, { id: `state_${Date.now().toString(36)}`, label: '새 상태', color: '#588b9c', category: 'todo', wipLimitText: '', defaultDueWorkdaysText: '' }],
        }))}><Plus size={14} /> 상태 추가</Button>
      </div>}
      {tab === 'transitions' && <div className={cn('py-5', pad)}>
        <div className={sectionActions}>
          <p className={note}>등록한 방향으로만 상태를 변경할 수 있습니다. 같은 상태에서 속성을 수정하는 것은 허용됩니다.</p>
          <Button variant="outline" type="button" className="text-xs" onClick={addTransition}><Plus size={14} />전이 추가</Button>
        </div>
        <div className="mb-4.5 flex flex-wrap items-center gap-2">
          <NativeSelect className="min-w-[150px]" aria-label="출발 상태로 전이 필터" value={transitionFilter} onChange={event => setTransitionFilter(event.target.value)}>
            <option value="all">모든 출발 상태</option>{stateOptions}
          </NativeSelect>
          <Button type="button" variant="ghost" className="text-xs" onClick={addMissingTransitions}>빠진 전이 모두 추가</Button>
          <Button type="button" variant="ghost" className="text-xs" onClick={() => setDraft(previous => ({ ...previous, transitions: [] }))}>전이 모두 비우기</Button>
        </div>
        <div>
          <div className={cn(transitionGrid, ruleHeader, 'items-center max-[900px]:hidden')}><span>출발 상태</span><span /><span>도착 상태</span><span>업무 유형</span><span>전이 시 필수 속성</span><span /></div>
          {draft.transitions.map((edge, index) => transitionFilter !== 'all' && edge.from !== transitionFilter ? null : <div className={cn(transitionGrid, 'items-start border-b border-border-subtle py-2 max-[900px]:grid-cols-[1fr_16px_1fr_32px]')} key={index}>
            <NativeSelect wrapperClassName="w-full" aria-label={`전이 ${index + 1} 출발 상태`} value={edge.from}
              onChange={event => updateTransition(index, { from: event.target.value })}>{stateOptions}</NativeSelect>
            <ArrowRight size={13} aria-hidden="true" className="mt-2.5 text-fg-placeholder" />
            <NativeSelect wrapperClassName="w-full" aria-label={`전이 ${index + 1} 도착 상태`} value={edge.to}
              onChange={event => updateTransition(index, { to: event.target.value })}>{stateOptions}</NativeSelect>
            <SettingsMultiSelect className="max-[900px]:col-span-2 max-[900px]:row-start-2" label={`전이 ${index + 1} 업무 유형`} options={typeLabels} value={edge.issueTypes} emptyLabel="모든 유형"
              hint="선택하지 않으면 모든 유형에 적용됩니다." onChange={issueTypes => updateTransition(index, { issueTypes })} />
            <SettingsMultiSelect className="max-[900px]:col-span-2 max-[900px]:col-start-3 max-[900px]:row-start-2" label={`전이 ${index + 1} 필수 속성`} options={requirementLabels} disabledOptions={archivedRequirements}
              value={edge.requiredFields} emptyLabel="없음" onChange={values => updateTransition(index, { requiredFields: values as IssueRequiredField[] })} />
            <Button type="button" variant="ghost" size="icon" className="text-fg-tertiary max-[900px]:col-start-4 max-[900px]:row-start-1" aria-label={`전이 ${index + 1} 삭제`}
              onClick={() => setDraft(previous => ({ ...previous, transitions: previous.transitions.filter((_, row) => row !== index) }))}><Trash2 size={14} /></Button>
            <div className="col-span-full flex flex-wrap gap-x-4">
              <label className="flex min-h-7 items-center gap-1.5 text-xs text-fg-secondary">
                <Checkbox aria-label={`전이 ${index + 1} 열린 차단 업무 해결 필요`} checked={edge.requireResolvedBlockers === true}
                  onCheckedChange={checked => updateTransition(index, { requireResolvedBlockers: checked === true })} />
                열린 차단 업무 해결 필요
              </label>
              <label className="flex min-h-7 items-center gap-1.5 text-xs text-fg-secondary">
                <Checkbox aria-label={`전이 ${index + 1} 하위 업무 종료 필요`} checked={edge.requireClosedSubtasks === true}
                  onCheckedChange={checked => updateTransition(index, { requireClosedSubtasks: checked === true })} />
                하위 업무 종료 필요
              </label>
            </div>
          </div>)}
        </div>
        {!draft.transitions.length && <div className={empty}>허용 전이가 없습니다. 업무 속성 수정은 가능하며 상태 변경은 제한됩니다.</div>}
      </div>}
      {tab === 'fields' && <div className={cn('py-5', pad)}><div className={sectionActions}><p className={note}>선택한 유형과 상태의 업무에 적용됩니다. 기존 업무는 다음 수정부터 검사합니다.</p><Button variant="outline" type="button" className="text-xs" onClick={() => setDraft(previous => ({ ...previous, fieldRules: [...previous.fieldRules, { issueType: '*', statusId: previous.statuses[0]?.id || '', requiredFields: [] }] }))}><Plus size={14} />규칙 추가</Button></div><div className={cn(fieldRuleGrid, ruleHeader)}><span>업무 유형</span><span>적용 상태</span><span>필수 속성</span><span /></div>{draft.fieldRules.map((rule, index) => <div className={cn(fieldRuleGrid, 'border-b border-border-subtle py-2.5')} key={index}><NativeSelect wrapperClassName="w-full" aria-label={`규칙 ${index + 1} 업무 유형`} value={rule.issueType} onChange={event => setDraft(previous => ({ ...previous, fieldRules: previous.fieldRules.map((value, row) => row === index ? { ...value, issueType: event.target.value } : value) }))}><option value="*">모든 유형</option>{rule.issueType !== '*' && !Object.hasOwn(typeLabels, rule.issueType) && <option value={rule.issueType}>사용할 수 없는 유형 · {rule.issueType}</option>}{issueTypes.map(type => <option key={type.id} value={type.id}>{typeLabels[type.id]}</option>)}</NativeSelect><NativeSelect wrapperClassName="w-full" aria-label={`규칙 ${index + 1} 상태`} value={rule.statusId} onChange={event => setDraft(previous => ({ ...previous, fieldRules: previous.fieldRules.map((value, row) => row === index ? { ...value, statusId: event.target.value } : value) }))}>{stateOptions}</NativeSelect><SettingsMultiSelect label={`규칙 ${index + 1} 필수 속성`} options={requirementLabels} disabledOptions={archivedRequirements} value={rule.requiredFields} emptyLabel="없음" onChange={values => setDraft(previous => ({ ...previous, fieldRules: previous.fieldRules.map((value, row) => row === index ? { ...value, requiredFields: values as IssueRequiredField[] } : value) }))} /><Button type="button" variant="ghost" size="icon" className="text-fg-tertiary" aria-label={`규칙 ${index + 1} 삭제`} onClick={() => setDraft(previous => ({ ...previous, fieldRules: previous.fieldRules.filter((_, row) => row !== index) }))}><Trash2 size={14} /></Button></div>)}{!draft.fieldRules.length && <div className={empty}>추가 필수 속성 규칙이 없습니다. 제목 등 기본 입력 검사는 유지됩니다.</div>}</div>}
      </fieldset>{error && <div className={cn(settingsError, 'mx-6 mb-4 max-[900px]:mx-4')} role="alert">{error} 입력한 설정은 유지됩니다.</div>}<div className={cn('flex flex-wrap items-center gap-2 border-t border-border-subtle py-4', pad)}><span className="mr-auto text-xs text-fg-tertiary max-[900px]:mb-1 max-[900px]:w-full">{loading ? '설정을 불러오는 중…' : '저장하면 업무 목록·보드·간트에 반영됩니다.'}</span><Button variant="outline" type="button" className="text-xs" onClick={reload} disabled={saving || loading}><RefreshCw size={14} />최신 설정 불러오기</Button><Button type="submit" className="text-xs" disabled={saving || loading || !dirty}><Save size={14} />{saving ? '저장 중…' : '워크플로 저장'}</Button></div></form>
    {migrationOpen && <WorkflowStatusMigration actorId={actorId} savedWorkflow={baseline} users={data.users} refresh={refresh} notify={notify} onClose={closeMigration} />}
  </section>;
}
