'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { FlaskConical, Plus, RefreshCw, Save, Trash2, Workflow, X } from 'lucide-react';
import type { AutomationPreview, AutomationRule, AutomationRun, FeatureProps, GitlabAutomationTrigger, GitlabPipelineRefKind, GitlabSettings } from '../../shared/types';
import { AUTOMATION_TRIGGER_LABELS, AUTOMATION_TRIGGERS, PIPELINE_REF_KIND_LABELS, automationPipelineContextLabel, isMergeRequestAutomationTrigger, isPipelineAutomationTrigger, sortedAutomationRules } from '../../shared/automation';
import { GITLAB_PIPELINE_SOURCE_OPTIONS, gitlabPipelineSourceLabel } from '../../shared/gitlab-pipeline-source';
import { projectIssueTypes } from '../../shared/issue-schema';
import { projectStatuses, statusMeta } from '../../shared/workflow-helpers';
import { api, patch, post, remove } from '../lib/api';
import { afterAcceptedNavigation, isDevelopmentReviewNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { cn } from '@/src/lib/utils';
import { outcomePill, ruleUi } from './automation-ui-classes';

type RuleDraft = Pick<AutomationRule, 'name' | 'enabled' | 'trigger' | 'gitlabProjectIds' | 'branchPattern' | 'issueTypes' | 'fromStatuses' | 'toStatusId' | 'actorId' | 'priority'> & {
  targetBranchPattern: string;
  environment: string;
  pipelineSources: string[];
  pipelineRefKind: GitlabPipelineRefKind | '';
};
const draftOf = (rule: AutomationRule): RuleDraft => ({
  name: rule.name, enabled: rule.enabled, trigger: rule.trigger, gitlabProjectIds: [...rule.gitlabProjectIds],
  branchPattern: rule.branchPattern, targetBranchPattern: rule.targetBranchPattern ?? '',
  environment: rule.environment ?? '', pipelineSources: [...(rule.pipelineSources ?? [])],
  pipelineRefKind: rule.pipelineRefKind ?? '', issueTypes: [...rule.issueTypes], fromStatuses: [...rule.fromStatuses],
  toStatusId: rule.toStatusId, actorId: rule.actorId, priority: rule.priority,
});
const emptyDraft = (actorId: string): RuleDraft => ({
  name: '', enabled: false, trigger: 'merge_request.merged', gitlabProjectIds: [], branchPattern: '*', targetBranchPattern: '',
  environment: '', pipelineSources: [], pipelineRefKind: '', issueTypes: [], fromStatuses: [], toStatusId: '', actorId, priority: 100,
});
const sourceLabel = (source: string) => GITLAB_PIPELINE_SOURCE_OPTIONS.includes(source) ? gitlabPipelineSourceLabel(source) : source;
const ready = (settings: GitlabSettings | null) => Boolean(settings?.baseUrl && settings.projectIds.length && (settings.webhookSecretConfigured || settings.signingTokenConfigured));
const time = (value: string | null) => value ? new Date(value).toLocaleString('ko-KR') : '없음';

export function AutomationSettings(props: FeatureProps) { return <ProjectAutomation key={`${props.projectId}:${props.actorId}`} {...props} />; }
function ProjectAutomation(props: FeatureProps) {
  const { projectId, actorId } = props;
  const [rules, setRules] = useState<AutomationRule[]>([]), [runs, setRuns] = useState<AutomationRun[]>([]);
  const [connection, setConnection] = useState<GitlabSettings | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null), [creating, setCreating] = useState(false);
  const active = useRef(true), sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try { const [nextRules, nextRuns, settings] = await Promise.all([api<AutomationRule[]>(`/automation-rules?projectId=${encodeURIComponent(projectId)}`), api<AutomationRun[]>(`/automation-runs?projectId=${encodeURIComponent(projectId)}&limit=50`), api<GitlabSettings>('/integrations/gitlab')]); if (!active.current || request !== sequence.current) return; setRules(sortedAutomationRules(nextRules)); setRuns(nextRuns); setConnection(settings); setError(''); }
    catch (cause) { if (active.current && request === sequence.current) setError(errorMessage(cause)); } finally { if (active.current && request === sequence.current) setLoading(false); }
  }, [projectId]);
  useEffect(() => { active.current = true; const initial = setTimeout(() => { void load(); }, 0); const changed = () => { void load(); }; window.addEventListener('donefac:gitlab-settings-changed', changed); return () => { clearTimeout(initial); active.current = false; window.removeEventListener('donefac:gitlab-settings-changed', changed); }; }, [load]);
  const canLeave = () => window.dispatchEvent(new Event('donefac:navigate', { cancelable: true }));
  const current = rules.find(value => value.id === selectedId);
  const validProject = props.data.projects.some(value => value.id === projectId);
  if (!validProject) return <section className={ruleUi.card}><h2 className={ruleUi.title}>GitLab 상태 자동화</h2><p className={ruleUi.lead}>프로젝트를 선택하면 상태 전환 규칙을 관리할 수 있습니다.</p></section>;
  return <section className={ruleUi.card} aria-label="GitLab 상태 자동화 설정">
    <header className={ruleUi.header}><div><h2 className={ruleUi.title}><Workflow size={21} aria-hidden="true" />GitLab 상태 자동화</h2><p className={ruleUi.lead}>인증된 새 GitLab 이벤트에 맞춰 업무 상태를 전환합니다.</p></div><div className={ruleUi.headerActions}><Button variant="ghost" disabled={loading} onClick={() => { void load(); void props.refresh(); }} aria-label="자동화 설정 새로고침"><RefreshCw size={16} />새로고침</Button><Button disabled={loading || creating} onClick={() => { if (canLeave()) { setSelectedId(null); setCreating(true); } }}><Plus size={16} />규칙 만들기</Button></div></header>
    {!ready(connection) && !loading && <p className={ruleUi.notice} role="status">GitLab 주소·프로젝트 ID와 웹훅 인증을 먼저 설정하세요. 읽기 API 토큰 없이도 인증된 수신 이벤트를 사용할 수 있습니다.</p>}
    <p className={ruleUi.policy}>같은 업무에는 우선순위 숫자가 가장 작은 첫 규칙만 적용합니다. 전환이 차단되어도 이후 규칙으로 넘어가지 않습니다. 활성화 이후 수신한 이벤트부터 처리합니다.</p>
    {error && <p className={ruleUi.error} role="alert">{error} 기존 입력과 로그는 유지됩니다.</p>}
    {loading && <p>자동화 설정을 불러오는 중입니다.</p>}
    <div className={ruleUi.list}>{rules.map(rule => {
      const enabled = rule.enabled && ready(connection) && rule.gitlabBaseUrl === connection?.baseUrl && rule.gitlabProjectIds.every(id => connection?.projectIds.includes(id));
      const mergeRequest = isMergeRequestAutomationTrigger(rule.trigger);
      const reference = rule.trigger === 'deployment.succeeded' ? `환경 ${rule.environment}`
        : mergeRequest ? `소스 브랜치 ${rule.branchPattern}` : rule.branchPattern;
      const scope = [rule.pipelineRefKind && PIPELINE_REF_KIND_LABELS[rule.pipelineRefKind], rule.pipelineSources?.map(sourceLabel).join(', ')].filter(Boolean).join(' · ');
      const selectedRule = selectedId === rule.id && !creating;
      return <Button type="button" variant="outline" key={rule.id} className={cn('automation-rule-card', ruleUi.ruleCard, ruleUi.ruleCardButton, selectedRule && ruleUi.ruleCardSelected)} onClick={() => { if (selectedId === rule.id && !creating || canLeave()) { setCreating(false); setSelectedId(rule.id); } }}>
        <span className={ruleUi.ruleMeta}>우선순위 {rule.priority}</span><strong className={ruleUi.ruleName}>{rule.name}</strong>
        <span className={cn(ruleUi.state, enabled ? ruleUi.stateOn : ruleUi.stateOff)}>{enabled ? '활성' : rule.enabled ? '연결 확인 필요' : '비활성'}</span>
        <span className={ruleUi.ruleLine}>{AUTOMATION_TRIGGER_LABELS[rule.trigger]} · {reference}</span>
        {mergeRequest && rule.targetBranchPattern && <span className={ruleUi.ruleLine}>대상 브랜치 {rule.targetBranchPattern}</span>}
        {scope && <span className={ruleUi.ruleLine}>{scope}</span>}
        <small className={ruleUi.ruleMeta}>저장소 {rule.gitlabProjectIds.join(', ')} · 버전 {rule.version}</small>
      </Button>;
    })}{!loading && !rules.length && <div className={ruleUi.empty}>등록된 규칙이 없습니다. 미리보기로 동작을 확인한 뒤 활성화하세요.</div>}</div>
    {(creating || selectedId) && <RuleEditor key={`${creating ? 'new' : selectedId}:${actorId}`} {...props} rule={current} creating={creating} connection={connection} onClose={() => { if (canLeave()) { setSelectedId(null); setCreating(false); } }} onSaved={async rule => { setRules(previous => sortedAutomationRules([rule, ...previous.filter(value => value.id !== rule.id)])); setCreating(false); setSelectedId(rule.id); await load(); }} onDeleted={async () => { setSelectedId(null); setCreating(false); await load(); }} />}
    <section className={ruleUi.runs} aria-label="자동화 실행 기록"><div className={ruleUi.runsHeading}><h3 className={ruleUi.runsTitle}>최근 실행 기록</h3><span className={ruleUi.runsNote}>최대 50건 · 차단 이유도 기록합니다.</span></div>{!runs.length ? <p className={ruleUi.empty}>아직 처리한 이벤트가 없습니다.</p> : <Table className={ruleUi.table}><TableHeader><TableRow className="hover:bg-transparent"><TableHead className={ruleUi.th}>업무</TableHead><TableHead className={ruleUi.th}>규칙</TableHead><TableHead className={ruleUi.th}>처리 결과</TableHead><TableHead className={ruleUi.th}>이유</TableHead><TableHead className={ruleUi.th}>시각</TableHead></TableRow></TableHeader><TableBody>{runs.map(run => <TableRow key={run.id}><TableCell className={ruleUi.td}><Button variant="link" className={ruleUi.issueLink} onClick={() => props.openIssue(run.issueId)}>{run.key}</Button><span>{run.title}</span></TableCell><TableCell className={ruleUi.td}>{rules.find(rule => rule.id === run.ruleId)?.name || '삭제된 규칙'}
      {run.context?.objectKind === 'deployment' && <small>배포 #{run.context.objectId} · 환경 {run.context.environment}</small>}
      {run.context?.objectKind === 'merge_request' && <>
        {run.context.branch && <small>소스 브랜치 <code>{run.context.branch}</code></small>}
        {run.context.targetBranch && <small>대상 브랜치 <code>{run.context.targetBranch}</code></small>}
      </>}
      {run.context?.objectKind === 'pipeline' && (run.context.pipelineSource !== undefined || run.context.pipelineTag !== undefined) &&
        <small>파이프라인 #{run.context.objectId} · {automationPipelineContextLabel(run.context.pipelineSource, run.context.pipelineTag)}</small>}
    </TableCell><TableCell className={ruleUi.td}><span data-outcome={run.outcome} className={outcomePill(run.outcome)}>{outcomeLabel(run.outcome, false)}</span><small>{statusMeta(props.data, projectId, run.fromStatus).label} / {statusMeta(props.data, projectId, run.toStatus).label}</small></TableCell><TableCell className={ruleUi.td}>{run.reason}</TableCell><TableCell className={cn(ruleUi.td, 'text-xs')}><time>{time(run.createdAt)}</time><details className="text-xs"><summary className="mt-1 cursor-pointer text-fg-tertiary">이벤트 정보</summary><code className="block [overflow-wrap:anywhere]">{run.eventId}</code><span className="block [overflow-wrap:anywhere]">발생 {time(run.occurredAt)}</span></details></TableCell></TableRow>)}</TableBody></Table>}</section>
  </section>;
}

function RuleEditor({ rule, creating, connection, onClose, onSaved, onDeleted, ...props }: FeatureProps & { rule?: AutomationRule; creating: boolean; connection: GitlabSettings | null; onClose: () => void; onSaved: (rule: AutomationRule) => Promise<void>; onDeleted: () => Promise<void> }) {
  const { data, projectId, actorId, notify } = props;
  const environmentHint = useId();
  const targetBranchHint = useId();
  const [draft, setDraft] = useState<RuleDraft>(() => rule ? draftOf(rule) : emptyDraft(actorId)), [baseline, setBaseline] = useState<RuleDraft>(() => rule ? draftOf(rule) : emptyDraft(actorId));
  const [id] = useState(rule?.id || '');
  const [version, setVersion] = useState(rule?.version || 0), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [preview, setPreview] = useState<AutomationPreview | null>(null), [selected, setSelected] = useState<string[]>([]), [branch, setBranch] = useState('main');
  const [sampleTargetBranch, setSampleTargetBranch] = useState('');
  const [chosenSampleTrigger, setSampleTrigger] = useState<GitlabAutomationTrigger | null>(null);
  const [chosenSampleEnvironment, setSampleEnvironment] = useState<string | null>(null);
  const [samplePipelineSource, setSamplePipelineSource] = useState('');
  const [samplePipelineRefKind, setSamplePipelineRefKind] = useState<GitlabPipelineRefKind | ''>('');
  const [sampleProject, setSampleProject] = useState(draft.gitlabProjectIds[0] || connection?.projectIds[0] || 0);
  const sampleTrigger = chosenSampleTrigger ?? draft.trigger;
  const sampleEnvironment = chosenSampleEnvironment ?? draft.environment;
  const mergeRequestRule = isMergeRequestAutomationTrigger(draft.trigger);
  const mergeRequestSample = isMergeRequestAutomationTrigger(sampleTrigger);
  const deploymentRule = draft.trigger === 'deployment.succeeded';
  const deploymentSample = sampleTrigger === 'deployment.succeeded';
  const pipelineRule = isPipelineAutomationTrigger(draft.trigger);
  const pipelineSample = isPipelineAutomationTrigger(sampleTrigger);
  const { environment, pipelineSources, pipelineRefKind, targetBranchPattern, ...baseRule } = draft;
  const targetBranchCondition = targetBranchPattern.trim();
  const ruleValues = {
    ...baseRule, projectId,
    ...(mergeRequestRule && targetBranchCondition ? { targetBranchPattern: targetBranchCondition } : {}),
    ...(deploymentRule ? { environment, branchPattern: '*' } : {}),
    ...(pipelineRule ? { pipelineSources, pipelineRefKind: pipelineRefKind || null } : {}),
  };
  const pipelineSourceOptions = [...new Set([...GITLAB_PIPELINE_SOURCE_OPTIONS, ...pipelineSources])];
  const sampleSourceOptions = [...new Set([...pipelineSourceOptions, ...(samplePipelineSource ? [samplePipelineSource] : [])])];
  const busyRef = useRef(false), dirtyRef = useRef(false), active = useRef(true);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline), remoteChanged = Boolean(rule && rule.version > version);
  if (rule && remoteChanged && !dirty && !busy && !preview) { setDraft(draftOf(rule)); setBaseline(draftOf(rule)); setVersion(rule.version); setError(''); }
  useEffect(() => { dirtyRef.current = dirty || Boolean(preview); }, [dirty, preview]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { const guard = (event: Event) => { if (event.defaultPrevented) return; if (busyRef.current) { event.preventDefault(); notify('자동화 처리가 끝난 뒤 이동해 주세요.', 'error'); } else if (!isDevelopmentReviewNavigation(event) && dirtyRef.current) { if (!window.confirm('저장하지 않은 자동화 입력과 미리보기를 버리고 이동할까요?')) event.preventDefault(); else afterAcceptedNavigation(event, () => { dirtyRef.current = false; setDraft(structuredClone(baseline)); setPreview(null); setError(''); }); } }; const unload = (event: BeforeUnloadEvent) => { if (busyRef.current || dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } }; window.addEventListener('donefac:navigate', guard); window.addEventListener('beforeunload', unload); return () => { window.removeEventListener('donefac:navigate', guard); window.removeEventListener('beforeunload', unload); }; }, [baseline, notify]);
  function update<K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) { setDraft(previous => ({ ...previous, [key]: value })); setPreview(null); }
  const statuses = projectStatuses(data, projectId), knownTypes = projectIssueTypes(data, projectId, { includeArchived: true });
  const types = [...knownTypes, ...draft.issueTypes.filter(id => !knownTypes.some(value => value.id === id)).map(id => ({ id, name: `${id} (현재 양식에 없음)`, color: '', archived: true }))];
  const repositories = [...new Set([...(connection?.projectIds || []), ...draft.gitlabProjectIds, ...(rule?.gitlabProjectIds || [])])];
  const sources = [...statuses, ...draft.fromStatuses.filter(id => !statuses.some(value => value.id === id)).map(id => ({ id, label: `${id} (현재 워크플로에 없음)`, color: '', category: 'backlog' as const }))];
  async function execute(action: () => Promise<void>) { if (busyRef.current) return; busyRef.current = true; setBusy(true); setError(''); try { await action(); } catch (cause) { if (active.current) setError(errorMessage(cause)); } finally { busyRef.current = false; if (active.current) setBusy(false); } }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft.fromStatuses.length || !draft.gitlabProjectIds.length || !draft.toStatusId) {
      setError('저장소, 출발 상태와 도착 상태를 명시적으로 선택하세요.');
      return;
    }
    await execute(async () => {
      const saved = creating ? await post<AutomationRule>('/automation-rules', ruleValues)
        : await patch<AutomationRule>(`/automation-rules/${id}`, {
          ...ruleValues, expectedVersion: version,
          ...(mergeRequestRule && !targetBranchCondition && baseline.targetBranchPattern ? { targetBranchPattern: null } : {}),
        });
      if (!active.current) return;
      const savedDraft = draftOf(saved);
      setDraft(savedDraft);
      setBaseline(savedDraft);
      setVersion(saved.version);
      setPreview(null);
      dirtyRef.current = false;
      await onSaved(saved);
      notify('자동화 규칙을 저장했습니다.');
    });
  }

  function previewRule(event: FormEvent) {
    event.preventDefault();
    if (!selected.length) {
      setError('미리 볼 업무를 하나 이상 선택하세요.');
      return;
    }
    if (deploymentRule && !environment.trim()) {
      setError('규칙의 배포 환경 이름을 입력하세요.');
      return;
    }
    const sample = {
      trigger: sampleTrigger,
      gitlabProjectId: sampleProject,
      ...(deploymentSample ? { environment: sampleEnvironment } : { branch }),
      ...(mergeRequestSample && sampleTargetBranch ? { targetBranch: sampleTargetBranch } : {}),
      ...(pipelineSample && samplePipelineSource ? { pipelineSource: samplePipelineSource } : {}),
      ...(pipelineSample && samplePipelineRefKind ? { pipelineTag: samplePipelineRefKind === 'tag' } : {}),
    };
    void execute(async () => {
      const result = await post<AutomationPreview>('/automation/preview', { rule: ruleValues, issueIds: selected, sample });
      if (active.current) setPreview(result);
    });
  }
  async function reload() { if (!id || busyRef.current || dirtyRef.current && !window.confirm('작성 중인 자동화 입력과 미리보기를 버리고 최신 규칙을 불러올까요?')) return; await execute(async () => { const values = await api<AutomationRule[]>(`/automation-rules?projectId=${encodeURIComponent(projectId)}`), latest = values.find(value => value.id === id); if (!latest) throw new Error('이 규칙은 서버에서 삭제되었습니다. 입력을 유지합니다.'); if (!active.current) return; setDraft(draftOf(latest)); setBaseline(draftOf(latest)); setVersion(latest.version); setPreview(null); dirtyRef.current = false; await onSaved(latest); }); }
  const checkList = (values: string[], value: string, checked: boolean) => checked ? [...values, value] : values.filter(item => item !== value);
  return <section className={ruleUi.editor} aria-label="자동화 규칙 편집"><div className={ruleUi.editorHeading}><h3 className={ruleUi.editorTitle}>{creating ? '새 자동화 규칙' : baseline.name}</h3><Button variant="ghost" disabled={busy} onClick={onClose} aria-label="자동화 규칙 편집 닫기"><X size={17} />닫기</Button></div>
    {!creating && !rule && <p className={cn(ruleUi.error, 'mx-5')} role="alert">이 규칙이 서버 목록에 없습니다. 작성 중인 입력은 유지됩니다.</p>}{remoteChanged && (dirty || preview) && <p className={cn(ruleUi.error, 'mx-5')} role="alert">다른 작업자가 규칙을 변경했습니다. 입력은 버전 {version} 기준으로 유지됩니다.</p>}
    <form className={ruleUi.editorBody} onSubmit={save}><fieldset className={ruleUi.fieldset} disabled={busy}><div className={ruleUi.grid}><label className={ruleUi.label}>규칙 이름<Input aria-label="자동화 규칙 이름" value={draft.name} required maxLength={120} onChange={event => update('name', event.target.value)} /></label><label className={ruleUi.label}>이벤트<Select ariaLabel="자동화 이벤트" value={draft.trigger} onChange={value => update('trigger', value as GitlabAutomationTrigger)}>{AUTOMATION_TRIGGERS.map(trigger => <option value={trigger} key={trigger}>{AUTOMATION_TRIGGER_LABELS[trigger]}</option>)}</Select></label>
      {deploymentRule ? <label className={ruleUi.label}>배포 환경<Input aria-label="자동화 배포 환경" aria-describedby={environmentHint} maxLength={255} value={environment}
        required autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={event => update('environment', event.target.value)} />
        <small id={environmentHint}>GitLab 환경 이름이 대소문자까지 같아야 합니다.</small>
      </label> : <label className={ruleUi.label}>{pipelineRule ? '참조 이름 패턴' : '소스 브랜치 패턴'}<Input aria-label={pipelineRule ? '자동화 참조 패턴' : '자동화 브랜치 패턴'} maxLength={128} value={draft.branchPattern}
        required onChange={event => update('branchPattern', event.target.value)} />
        <small>*는 모든 길이, ?는 한 글자와 일치합니다. 나머지는 그대로 비교합니다.</small>
      </label>}
      {mergeRequestRule && <label className={ruleUi.label}>대상 브랜치 패턴 (선택)<Input aria-label="자동화 대상 브랜치 패턴"
        aria-describedby={targetBranchHint} maxLength={128} value={targetBranchPattern} autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onChange={event => update('targetBranchPattern', event.target.value)} />
        <small id={targetBranchHint}>비워 두면 모든 대상 브랜치에 적용됩니다.</small>
      </label>}
      {pipelineRule && <label className={ruleUi.label}>참조 유형<PipelineRefSelect ariaLabel="자동화 파이프라인 참조 유형" emptyLabel="브랜치와 태그 모두" value={pipelineRefKind} onChange={value => update('pipelineRefKind', value)} /></label>}
      <label className={ruleUi.label}>우선순위<Input type="number" aria-label="자동화 우선순위" min={0} max={10000} step={1} value={draft.priority} required onChange={event => update('priority', Number(event.target.value))} /></label><label className={ruleUi.label}>도착 상태<Select ariaLabel="자동화 도착 상태" value={draft.toStatusId} onChange={value => update('toStatusId', value)}><option value="">상태 선택</option>{draft.toStatusId && !statuses.some(value => value.id === draft.toStatusId) && <option value={draft.toStatusId}>{draft.toStatusId} (현재 워크플로에 없음)</option>}{statuses.map(status => <option value={status.id} key={status.id}>{status.label}</option>)}</Select></label><label className={ruleUi.label}>실행 작업자<Select ariaLabel="자동화 실행 작업자" value={draft.actorId} onChange={value => update('actorId', value)}>{!data.users.some(user => user.id === draft.actorId) && <option value={draft.actorId}>찾을 수 없는 작업자 · {draft.actorId}</option>}{data.users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}</Select></label></div>
      {pipelineRule && <div className={ruleUi.checkGroup} role="group" aria-label="자동화 파이프라인 실행 유형">
        <strong className={ruleUi.checkGroupTitle}>파이프라인 실행 유형 · 선택하지 않으면 모든 유형</strong>
        {pipelineSourceOptions.map(source => <label key={source} className={ruleUi.checkLabel}>
          <Checkbox checked={pipelineSources.includes(source)} onCheckedChange={checked => update('pipelineSources',
            checked === true ? [...pipelineSources, source].sort() : pipelineSources.filter(value => value !== source))} />
          {sourceLabel(source)}
        </label>)}
      </div>}
      <div className={ruleUi.checkGroup} role="group" aria-label="자동화 GitLab 저장소"><strong className={ruleUi.checkGroupTitle}>GitLab 저장소 · 필수</strong>{repositories.length ? repositories.map(id => <label key={id} className={ruleUi.checkLabel}><Checkbox aria-label={`자동화 저장소 ${id}`} checked={draft.gitlabProjectIds.includes(id)} disabled={!connection?.projectIds.includes(id) && !draft.gitlabProjectIds.includes(id)} onCheckedChange={checked => update('gitlabProjectIds', checked === true ? [...draft.gitlabProjectIds, id] : draft.gitlabProjectIds.filter(value => value !== id))} />{id}{!connection?.projectIds.includes(id) && <small>연결에서 제거됨</small>}</label>) : <p>위 GitLab 연결에 프로젝트 ID를 먼저 등록하세요.</p>}</div>
      <div className={ruleUi.checkGroup} role="group" aria-label="자동화 출발 상태"><strong className={ruleUi.checkGroupTitle}>출발 상태 · 하나 이상 직접 선택</strong>{sources.map(status => <label key={status.id} className={ruleUi.checkLabel}><Checkbox aria-label={`자동화 출발 상태 ${status.label}`} checked={draft.fromStatuses.includes(status.id)} onCheckedChange={checked => update('fromStatuses', checkList(draft.fromStatuses, status.id, checked === true))} />{status.label}</label>)}</div>
      <div className={ruleUi.checkGroup} role="group" aria-label="자동화 업무 유형"><strong className={ruleUi.checkGroupTitle}>업무 유형 · 선택하지 않으면 모든 유형</strong>{types.map(type => <label key={type.id} className={ruleUi.checkLabel}><Checkbox aria-label={`자동화 업무 유형 ${type.name}`} checked={draft.issueTypes.includes(type.id)} onCheckedChange={checked => update('issueTypes', checkList(draft.issueTypes, type.id, checked === true))} />{type.name}{type.archived && <small>보관됨</small>}</label>)}</div>
      <label className={ruleUi.enable}><Checkbox aria-label="자동화 규칙 활성화" checked={draft.enabled} disabled={!ready(connection) && !draft.enabled} onCheckedChange={checked => update('enabled', checked === true)} />규칙 활성화</label><p className={ruleUi.policy}>새 규칙의 기본값은 비활성입니다. 활성화를 선택하면 인증된 이후 이벤트가 실제 업무를 변경하며 워크플로·필수 속성 규칙을 따릅니다.</p>
      {error && <p className={ruleUi.error} role="alert">{error} 입력과 미리보기는 유지됩니다.</p>}
      <div className={ruleUi.actions}>{!creating && <><Button variant="ghost" type="button" onClick={() => void reload()}>최신 규칙</Button><Button variant="ghost" type="button" onClick={() => { if (window.confirm('이 규칙을 삭제할까요? 저장하지 않은 규칙 입력도 사라집니다. 실행 기록은 유지됩니다.')) void execute(async () => { await remove(`/automation-rules/${id}?expectedVersion=${version}`); dirtyRef.current = false; await onDeleted(); notify('자동화 규칙을 삭제했습니다.'); }); }}><Trash2 size={16} />삭제</Button></>}<Button type="submit" disabled={!dirty || !draft.name.trim()}><Save size={16} />{busy ? '처리 중…' : '규칙 저장'}</Button></div>
    </fieldset></form>
    <form className={ruleUi.preview} aria-label="자동화 미리보기" onSubmit={previewRule}><fieldset className={ruleUi.fieldset} disabled={busy}><h4 className={ruleUi.previewTitle}><FlaskConical size={18} aria-hidden="true" />저장 전 동작 미리보기</h4><p className={ruleUi.previewLead}>업무 상태를 바꾸지 않습니다. 비활성 규칙도 같은 조건으로 시험합니다.</p><div className={ruleUi.grid}><label className={ruleUi.label}>시험 이벤트<Select ariaLabel="미리보기 이벤트" value={sampleTrigger} onChange={value => { setSampleTrigger(value as GitlabAutomationTrigger); setPreview(null); }}>{AUTOMATION_TRIGGERS.map(trigger => <option value={trigger} key={trigger}>{AUTOMATION_TRIGGER_LABELS[trigger]}</option>)}</Select></label><label className={ruleUi.label}>시험 저장소<Select ariaLabel="미리보기 GitLab 저장소" value={String(sampleProject)} onChange={value => { setSampleProject(Number(value)); setPreview(null); }}><option value="0">저장소 선택</option>{repositories.map(id => <option value={id} key={id}>{id}</option>)}</Select></label>
      {deploymentSample ? <label className={cn(ruleUi.label, ruleUi.wide)}>시험 배포 환경<Input aria-label="미리보기 배포 환경"
        value={sampleEnvironment} maxLength={255} required autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onChange={event => { setSampleEnvironment(event.target.value); setPreview(null); }} />
      </label> : <label className={cn(ruleUi.label, pipelineSample && ruleUi.wide)}>{pipelineSample ? '시험 참조 이름' : '표본 소스 브랜치'}<Input aria-label={pipelineSample ? '미리보기 참조' : '미리보기 브랜치'} value={branch}
        maxLength={512} onChange={event => { setBranch(event.target.value); setPreview(null); }} />
      </label>}
      {mergeRequestSample && <label className={ruleUi.label}>표본 대상 브랜치<Input aria-label="표본 대상 브랜치"
        value={sampleTargetBranch} maxLength={512} autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onChange={event => { setSampleTargetBranch(event.target.value); setPreview(null); }} />
      </label>}
      {pipelineSample && <>
        <label className={ruleUi.label}>시험 실행 유형<Select ariaLabel="미리보기 파이프라인 실행 유형" value={samplePipelineSource} onChange={value => { setSamplePipelineSource(value); setPreview(null); }}>
          <option value="">미확인</option>
          {sampleSourceOptions.map(source => <option key={source} value={source}>{sourceLabel(source)}</option>)}
        </Select></label>
        <label className={ruleUi.label}>시험 참조 유형<PipelineRefSelect ariaLabel="미리보기 파이프라인 참조 유형" emptyLabel="미확인" value={samplePipelineRefKind}
          onChange={value => { setSamplePipelineRefKind(value); setPreview(null); }} /></label>
      </>}
      </div><div className={ruleUi.previewIssues} role="group" aria-label="미리 볼 업무">{data.issues.filter(issue => issue.projectId === projectId).map(issue => <label key={issue.id} className={ruleUi.previewIssue}><Checkbox aria-label={`${issue.key} 자동화 미리보기 선택`} checked={selected.includes(issue.id)} onCheckedChange={checked => { setSelected(checkList(selected, issue.id, checked === true)); setPreview(null); }} /><span>{issue.key} · {issue.title}</span></label>)}</div><Button variant="outline" type="submit" disabled={!selected.length || !sampleProject}><FlaskConical size={16} />{busy ? '확인 중…' : '변경 없이 미리보기'}</Button></fieldset>{preview && <div className={ruleUi.previewResult} role="status"><strong>미리보기 결과 · 저장하거나 상태를 변경하지 않았습니다.</strong>{preview.warnings.map((warning, index) => <p className={ruleUi.notice} key={index}>{warning}</p>)}{preview.outcomes.map(outcome => <div className={cn('automation-preview-outcome', ruleUi.outcome)} key={outcome.issueId}><span className={outcomePill(outcome.outcome)}>{outcomeLabel(outcome.outcome, true)}</span><strong>{outcome.key} · {outcome.title}</strong><span className={ruleUi.outcomeDetail}>{statusMeta(data, projectId, outcome.fromStatus).label} / {statusMeta(data, projectId, outcome.toStatus).label}</span><p>{outcome.reason}</p></div>)}<Button variant="ghost" disabled={busy} onClick={() => setPreview(null)} type="button">미리보기 닫기</Button></div>}</form>
    {!creating && <p className={ruleUi.meta}>버전 {version} · 마지막 활성화 {time(rule?.enabledAt || null)} · 연결 {rule?.gitlabBaseUrl || '미설정'}</p>}
  </section>;
}

function outcomeLabel(value: AutomationRun['outcome'], preview: boolean) { return value === 'changed' ? preview ? '변경 예정' : '변경됨' : value === 'no_op' ? '변경 없음' : value === 'blocked' ? '차단됨' : '대상 아님'; }
function Select({ ariaLabel, value, onChange, children }: { ariaLabel: string; value: string; onChange: (value: string) => void; children: ReactNode }) { return <NativeSelect wrapperClassName="w-full" aria-label={ariaLabel} value={value} onChange={event => onChange(event.target.value)}>{children}</NativeSelect>; }

function PipelineRefSelect({ ariaLabel, emptyLabel, value, onChange }: {
  ariaLabel: string; emptyLabel: string; value: GitlabPipelineRefKind | ''; onChange: (value: GitlabPipelineRefKind | '') => void;
}) {
  return <Select ariaLabel={ariaLabel} value={value} onChange={kind => onChange(kind === 'branch' || kind === 'tag' ? kind : '')}>
    <option value="">{emptyLabel}</option>
    <option value="branch">{PIPELINE_REF_KIND_LABELS.branch}</option>
    <option value="tag">{PIPELINE_REF_KIND_LABELS.tag}</option>
  </Select>;
}
