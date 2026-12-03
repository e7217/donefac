'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, FlaskConical, Plus, RefreshCw, Save, Trash2, UserRoundCheck, X } from 'lucide-react';
import type {
  FeatureProps,
  IssueAssignmentOutcome,
  IssueAssignmentPreview,
  IssueAssignmentRule,
  IssueAssignmentRuleInput,
  IssueAssignmentRunPage,
} from '../../shared/types';
import { issueTypeMeta, projectIssueTypes } from '../../shared/issue-schema';
import { projectStatuses, statusMeta } from '../../shared/workflow-helpers';
import { ApiError, api } from '../lib/api';
import { afterAcceptedNavigation, isSettingsSectionNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';
import { outcomePill, ruleUi } from './automation-ui-classes';

const PAGE_SIZE = 20;
const PREVIEW_LIMIT = 50;
const DEFAULT_RULE: IssueAssignmentRuleInput = {
  name: '',
  enabled: false,
  fromStatuses: [],
  toStatusId: '',
  issueTypes: [],
  assigneeId: '',
  mode: 'unassigned',
  priority: 100,
};
const MODE_LABELS = { unassigned: '담당자 미지정 업무만 배정', replace: '기존 담당자 교체' };
const OUTCOME_LABELS = { assigned: '배정됨', unchanged: '유지됨', skipped: '건너뜀', blocked: '전환 불가' };
const OUTCOME_TONES = { assigned: 'changed', unchanged: 'unchanged', skipped: 'ignored', blocked: 'blocked' };
const formatRunDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
type Editor = { rule: IssueAssignmentRule | null; draft: IssueAssignmentRuleInput };

function ruleInput(rule: IssueAssignmentRule): IssueAssignmentRuleInput {
  const { name, enabled, fromStatuses, toStatusId, issueTypes, assigneeId, mode, priority } = rule;
  return { name, enabled, fromStatuses, toStatusId, issueTypes, assigneeId, mode, priority };
}

function toggleChoice(items: string[], id: string, checked: boolean) {
  return checked ? [...items, id] : items.filter(item => item !== id);
}

function OutcomeBadge({ outcome, preview = false }: { outcome: IssueAssignmentOutcome['outcome']; preview?: boolean }) {
  return <span data-outcome={outcome} className={outcomePill(OUTCOME_TONES[outcome])}>
    {preview && outcome === 'assigned' ? '배정 예정' : OUTCOME_LABELS[outcome]}
  </span>;
}

export function IssueAssignmentRules(props: FeatureProps) {
  if (!props.data.projects.some(project => project.id === props.projectId)) return null;
  return <ProjectAssignmentRules key={`${props.projectId}:${props.actorId}`} {...props} />;
}

function ProjectAssignmentRules({ data, projectId, actorId, notify, openIssue }: FeatureProps) {
  const [rules, setRules] = useState<IssueAssignmentRule[]>([]);
  const [runs, setRuns] = useState<IssueAssignmentRunPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewIssueIds, setPreviewIssueIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<IssueAssignmentOutcome[] | null>(null);
  const listing = useRef<AbortController | null>(null);
  const pending = useRef<AbortController | null>(null);

  const path = `/projects/${encodeURIComponent(projectId)}`;
  const statuses = projectStatuses(data, projectId);
  const issueTypes = projectIssueTypes(data, projectId, { includeArchived: true });
  const projectIssues = data.issues.filter(issue => issue.projectId === projectId);
  const projectIssueIds = new Set(projectIssues.map(issue => issue.id));
  const selectedIssues = previewIssueIds.filter(id => projectIssueIds.has(id));
  const dirty = editor !== null && (
    JSON.stringify(editor.draft) !== JSON.stringify(editor.rule ? ruleInput(editor.rule) : DEFAULT_RULE)
    || selectedIssues.length > 0
    || preview !== null
  );
  const statusLabel = (id: string) => statusMeta(data, projectId, id).label;
  const memberLabel = (id: string | null) => id ? data.users.find(user => user.id === id)?.name ?? `팀원 ${id}` : '미지정';
  const assigneeChange = (outcome: IssueAssignmentOutcome) =>
    `${memberLabel(outcome.previousAssigneeId)} → ${memberLabel(outcome.assigneeId)}`;

  const request = useCallback(<T,>(suffix: string, options: RequestInit = {}) => {
    return api<T>(`${path}${suffix}`, { ...options, headers: { 'X-Actor-Id': actorId } });
  }, [actorId, path]);

  const load = useCallback(async (offset = 0) => {
    listing.current?.abort();
    const controller = new AbortController();
    listing.current = controller;
    setLoading(true);
    setLoadError('');
    try {
      const [latestRules, latestRuns] = await Promise.all([
        request<IssueAssignmentRule[]>('/assignment-rules', { signal: controller.signal }),
        request<IssueAssignmentRunPage>(`/assignment-runs?offset=${offset}&limit=${PAGE_SIZE}`, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setRules(latestRules);
      setRuns(latestRuns);
    } catch (err) {
      if (!controller.signal.aborted) setLoadError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [request]);

  const resetEditor = useCallback((rule?: IssueAssignmentRule | null) => {
    setEditor(rule === undefined ? null : { rule, draft: rule ? ruleInput(rule) : DEFAULT_RULE });
    setPreviewIssueIds([]);
    setPreview(null);
    setConflict(false);
    setError('');
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => { void load(); }, 0);
    return () => {
      window.clearTimeout(initial);
      listing.current?.abort();
    };
  }, [data.issues, load]);

  useEffect(() => {
    const imported = () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
      resetEditor();
      setRules([]);
      setRuns(null);
      void load();
    };
    window.addEventListener('donefac:workspace-imported', imported);
    return () => {
      pending.current?.abort();
      window.removeEventListener('donefac:workspace-imported', imported);
    };
  }, [load, resetEditor]);

  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented) return;
      if (pending.current) {
        event.preventDefault();
        notify('담당자 배정 요청이 끝난 뒤 이동해 주세요.', 'error');
      } else if (isSettingsSectionNavigation(event)) {
        return;
      } else if (dirty) {
        if (window.confirm('작성 중인 배정 규칙과 미리보기를 버리고 이동할까요?')) {
          afterAcceptedNavigation(event, resetEditor);
        } else {
          event.preventDefault();
        }
      }
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!pending.current && !dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('donefac:navigate', navigate);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('donefac:navigate', navigate);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [dirty, notify, resetEditor]);

  function switchEditor(rule?: IssueAssignmentRule | null) {
    if (pending.current || (dirty && !window.confirm('작성 중인 배정 규칙과 미리보기를 버릴까요?'))) return;
    resetEditor(rule);
  }

  function updateDraft(changes: Partial<IssueAssignmentRuleInput>) {
    setEditor(current => current && { ...current, draft: { ...current.draft, ...changes } });
    setPreview(null);
  }

  function validateDraft(draft: IssueAssignmentRuleInput) {
    if (!draft.name.trim()) return '규칙 이름을 입력해 주세요.';
    if (!draft.toStatusId || !draft.assigneeId) {
      return '도착 상태와 배정할 팀원을 선택해 주세요.';
    }
    if (!Number.isInteger(draft.priority) || draft.priority < 0 || draft.priority > 10000) {
      return '우선순위를 0에서 10000 사이의 정수로 입력해 주세요.';
    }
    return '';
  }

  async function execute(task: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      await task(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(errorMessage(err));
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        void load(runs?.offset);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const { rule, draft } = editor;
    const validation = validateDraft(draft);
    if (validation) {
      setError(validation);
      return;
    }
    await execute(async signal => {
      const saved = await request<IssueAssignmentRule>(
        rule ? `/assignment-rules/${encodeURIComponent(rule.id)}` : '/assignment-rules',
        { signal, method: rule ? 'PATCH' : 'POST', body: JSON.stringify({ ...draft, expectedVersion: rule?.version }) },
      );
      if (signal.aborted) return;
      resetEditor(saved);
      setRules(current => [...current.filter(item => item.id !== saved.id), saved]);
      notify('담당자 배정 규칙을 저장했습니다.');
      void load(runs?.offset);
    });
  }

  async function removeRule(rule: IssueAssignmentRule) {
    if (pending.current || !window.confirm(`‘${rule.name}’ 배정 규칙을 삭제할까요?`)) return;
    await execute(async signal => {
      await request<void>(`/assignment-rules/${encodeURIComponent(rule.id)}?expectedVersion=${rule.version}`, { signal, method: 'DELETE' });
      if (signal.aborted) return;
      resetEditor();
      setRules(current => current.filter(item => item.id !== rule.id));
      notify('담당자 배정 규칙을 삭제했습니다.');
      void load(runs?.offset);
    });
  }

  async function runPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !selectedIssues.length) return;
    const validation = validateDraft(editor.draft);
    if (validation) {
      setError(validation);
      return;
    }
    setPreview(null);
    await execute(async signal => {
      const result = await request<IssueAssignmentPreview>('/assignment-rules/preview', {
        signal,
        method: 'POST',
        body: JSON.stringify({ rule: editor.draft, issueIds: selectedIssues }),
      });
      if (!signal.aborted) setPreview(result.outcomes);
    });
  }

  const activeRule = editor?.rule;
  const remoteRule = activeRule && rules.find(rule => rule.id === activeRule.id);
  const remoteChanged = Boolean(activeRule && (!remoteRule || remoteRule.version !== activeRule.version));
  const draft = editor?.draft;
  const sourceOptions = statuses.map(({ id, label }) => ({ id, label }));
  const typeOptions = issueTypes.map(type => ({ id: type.id, label: type.archived ? `${type.name} (보관됨)` : type.name }));
  for (const id of draft?.fromStatuses ?? []) {
    if (!statuses.some(status => status.id === id)) sourceOptions.push({ id, label: `${id} (삭제됨)` });
  }
  for (const id of draft?.issueTypes ?? []) {
    if (!issueTypes.some(type => type.id === id)) typeOptions.push({ id, label: `${id} (삭제됨)` });
  }
  const sortedRules = [...rules].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  return <section className={ruleUi.card} aria-label="상태별 담당자 자동 배정">
    <header className={ruleUi.header}>
      <div>
        <h2 className={ruleUi.title}><UserRoundCheck size={21} aria-hidden="true" />상태별 담당자 자동 배정</h2>
        <p className={ruleUi.lead}>업무의 상태가 바뀔 때 조건에 맞는 팀원을 배정합니다.</p>
      </div>
      <div className={ruleUi.headerActions}>
        <Button variant="ghost" type="button" aria-label="담당자 배정 새로고침" disabled={busy || loading} onClick={() => void load()}>
          <RefreshCw size={16} />새로고침
        </Button>
        <Button type="button" disabled={busy} onClick={() => switchEditor(null)}>
          <Plus size={16} />배정 규칙 만들기
        </Button>
      </div>
    </header>
    <p className={cn(ruleUi.policy, 'max-w-[80ch]')}>직접 전환하거나 보드, API, GitLab에서 상태를 바꿀 때 적용됩니다. 조건에 맞는 활성 규칙은 우선순위 숫자가 낮은 순서로 확인하고 첫 규칙에서 처리를 마칩니다. 상태와 함께 담당자를 직접 지정하거나 비우면 그 입력을 적용합니다.</p>
    {loadError && <p role="alert" className={ruleUi.error}>{loadError}</p>}
    <div className={ruleUi.list} aria-label="담당자 배정 규칙">
      {sortedRules.map(rule => <Toggle key={rule.id} className={cn('automation-rule-card', ruleUi.ruleCard, ruleUi.ruleCardButton, 'data-[state=on]:text-fg-primary', activeRule?.id === rule.id && ruleUi.ruleCardSelected)}
        pressed={activeRule?.id === rule.id} disabled={busy} onPressedChange={() => {
          if (activeRule?.id !== rule.id) switchEditor(rule);
        }}>
        <span className={cn(ruleUi.state, rule.enabled ? ruleUi.stateOn : ruleUi.stateOff)}>{rule.enabled ? '활성' : '비활성'}</span>
        <strong className={ruleUi.ruleName}>{rule.name}</strong>
        <span className={ruleUi.ruleLine}>{rule.fromStatuses.map(statusLabel).join(', ') || '모든 출발 상태'} → {statusLabel(rule.toStatusId)}</span>
        <span className={ruleUi.ruleLine}>{rule.issueTypes.map(id => issueTypeMeta(data, projectId, id).name).join(', ') || '모든 업무 유형'}</span>
        <small className={ruleUi.ruleMeta}>{memberLabel(rule.assigneeId)} · {MODE_LABELS[rule.mode]} · 우선순위 {rule.priority}</small>
      </Toggle>)}
      {!sortedRules.length && <div className={ruleUi.empty}>
        {loading ? '배정 규칙을 불러오는 중입니다.' : loadError ? '배정 규칙을 읽을 수 없습니다.' : '등록된 배정 규칙이 없습니다.'}
      </div>}
    </div>

    {draft && <section className={ruleUi.editor} aria-label="담당자 배정 규칙 편집">
      <div className={ruleUi.editorHeading}>
        <h3 className={ruleUi.editorTitle}>{activeRule ? activeRule.name : '새 담당자 배정 규칙'}</h3>
        <Button variant="ghost" type="button" disabled={busy} onClick={() => switchEditor()} aria-label="배정 규칙 편집 닫기">
          <X size={17} />닫기
        </Button>
      </div>
      {(conflict || remoteChanged) && activeRule && <div className={cn(ruleUi.notice, 'mx-5 mt-4 mb-0 [&>p]:m-0')}>
        <p>{remoteRule ? '다른 작업자가 이 규칙을 변경했습니다. 작성 중인 입력을 유지합니다.' : '현재 목록에서 이 규칙을 찾을 수 없습니다. 작성 중인 입력을 유지합니다.'}</p>
        {remoteRule && <Button variant="secondary" type="button" className="mt-2" disabled={busy || loading} onClick={() => switchEditor(remoteRule)}>
          최신 규칙 불러오기
        </Button>}
      </div>}
      {error && <p role="alert" className={cn(ruleUi.error, 'mx-5 mt-4 mb-0')}>{error}</p>}

      <form className={ruleUi.editorBody} onSubmit={save}>
        <fieldset className={ruleUi.fieldset} disabled={busy}>
          <div className={ruleUi.grid}>
            <label className={ruleUi.label}>규칙 이름
              <Input aria-label="배정 규칙 이름" value={draft.name} maxLength={100} required
                onChange={event => updateDraft({ name: event.target.value })} />
            </label>
            <label className={ruleUi.label}>우선순위
              <Input aria-label="배정 규칙 우선순위" value={Number.isNaN(draft.priority) ? '' : draft.priority}
                type="number" min={0} max={10000} step={1} required onChange={event => updateDraft({ priority: event.target.valueAsNumber })} />
            </label>
            <label className={ruleUi.label}>도착 상태
              <NativeSelect wrapperClassName="w-full" aria-label="배정 도착 상태" value={draft.toStatusId} required
                onChange={event => updateDraft({ toStatusId: event.target.value })}>
                <option value="">상태 선택</option>
                {draft.toStatusId && !statuses.some(status => status.id === draft.toStatusId) && <option value={draft.toStatusId}>{draft.toStatusId} (삭제됨)</option>}
                {statuses.map(status => <option value={status.id} key={status.id}>{status.label}</option>)}
              </NativeSelect>
            </label>
            <label className={ruleUi.label}>배정할 팀원
              <NativeSelect wrapperClassName="w-full" aria-label="배정 대상 팀원" value={draft.assigneeId} required
                onChange={event => updateDraft({ assigneeId: event.target.value })}>
                <option value="">팀원 선택</option>
                {draft.assigneeId && !data.users.some(user => user.id === draft.assigneeId) && <option value={draft.assigneeId}>{draft.assigneeId} (삭제됨)</option>}
                {data.users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}
              </NativeSelect>
            </label>
            <label className={ruleUi.label}>기존 담당자 처리
              <NativeSelect wrapperClassName="w-full" aria-label="기존 담당자 처리" value={draft.mode} onChange={event => updateDraft({ mode: event.target.value === 'replace' ? 'replace' : 'unassigned' })}>
                <option value="unassigned">{MODE_LABELS.unassigned}</option>
                <option value="replace">{MODE_LABELS.replace}</option>
              </NativeSelect>
            </label>
          </div>

          <div className={ruleUi.checkGroup} role="group" aria-label="배정 출발 상태">
            <strong className={ruleUi.checkGroupTitle}>출발 상태 · 선택하지 않으면 모든 상태</strong>
            {sourceOptions.map(({ id, label }) => <label key={id} className={ruleUi.checkLabel}>
              <Checkbox aria-label={`배정 출발 상태 ${label}`} checked={draft.fromStatuses.includes(id)}
                onCheckedChange={checked => updateDraft({ fromStatuses: toggleChoice(draft.fromStatuses, id, checked === true) })} />
              {label}
            </label>)}
          </div>
          <div className={ruleUi.checkGroup} role="group" aria-label="배정 업무 유형">
            <strong className={ruleUi.checkGroupTitle}>업무 유형 · 선택하지 않으면 모든 유형</strong>
            {typeOptions.map(({ id, label }) => <label key={id} className={ruleUi.checkLabel}>
              <Checkbox aria-label={`배정 업무 유형 ${label}`} checked={draft.issueTypes.includes(id)}
                onCheckedChange={checked => updateDraft({ issueTypes: toggleChoice(draft.issueTypes, id, checked === true) })} />
              {label}
            </label>)}
          </div>
          <label className={ruleUi.enable}>
            <Checkbox aria-label="배정 규칙 활성화" checked={draft.enabled}
              onCheckedChange={checked => updateDraft({ enabled: checked === true })} />규칙 활성화
          </label>
          <div className={ruleUi.actions}>
            {activeRule && <Button variant="destructive" type="button" onClick={() => void removeRule(activeRule)}>
              <Trash2 size={16} />배정 규칙 삭제
            </Button>}
            <Button type="submit"><Save size={16} />배정 규칙 저장</Button>
          </div>
        </fieldset>
      </form>

      <form className={ruleUi.preview} onSubmit={runPreview}>
        <fieldset className={ruleUi.fieldset} disabled={busy}>
          <h4 className={ruleUi.previewTitle}><FlaskConical size={17} aria-hidden="true" />미리보기</h4>
          <p className={ruleUi.previewLead}>업무를 최대 {PREVIEW_LIMIT}개 고르면 편집 중인 규칙을 단독으로 시뮬레이션합니다. 비활성 규칙도 미리 볼 수 있습니다.</p>
          {projectIssues.length > 0 ? <div className={ruleUi.previewIssues} role="group" aria-label="배정 미리보기 업무">
            {projectIssues.map(issue => <label key={issue.id} className={ruleUi.previewIssue}>
              <Checkbox aria-label={`${issue.key} 배정 미리보기 선택`} checked={selectedIssues.includes(issue.id)}
                disabled={selectedIssues.length >= PREVIEW_LIMIT && !selectedIssues.includes(issue.id)}
                onCheckedChange={checked => {
                  setPreviewIssueIds(toggleChoice(selectedIssues, issue.id, checked === true));
                  setPreview(null);
                }} />
              <span><strong>{issue.key}</strong> {issue.title} · {statusLabel(issue.status)}</span>
            </label>)}
          </div> : <p className={ruleUi.previewLead}>이 프로젝트에 미리 볼 업무가 없습니다.</p>}
          <Button variant="secondary" type="submit" disabled={!selectedIssues.length}>배정 미리보기</Button>
        </fieldset>
        {preview && <div className={ruleUi.previewResult} aria-live="polite">
          <strong>미리보기 결과 · {preview.length}건</strong>
          {preview.map(outcome => <div className={cn('automation-preview-outcome', ruleUi.outcome)} key={outcome.issueId}>
            <strong>{outcome.issueKey} {outcome.issueTitle}</strong>
            <span className={ruleUi.outcomeDetail}>{statusLabel(outcome.fromStatusId)} → {statusLabel(outcome.toStatusId)}</span>
            <span className={ruleUi.outcomeDetail}>{assigneeChange(outcome)}</span>
            <OutcomeBadge outcome={outcome.outcome} preview />
            <p>{outcome.reason}</p>
          </div>)}
        </div>}
      </form>
    </section>}

    <section className={ruleUi.runs} aria-label="담당자 배정 실행 기록">
      <div className={ruleUi.runsHeading}>
        <h3 className={ruleUi.runsTitle}>담당자 배정 실행 기록</h3>
        {runs && <span className={ruleUi.runsNote}>총 {runs.total}건</span>}
      </div>
      {runs?.items.length ? <div tabIndex={0} role="region" aria-label="담당자 배정 실행 기록 표"
        className="overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
        <Table className={ruleUi.table} containerClassName="overflow-visible">
          <TableHeader><TableRow className="hover:bg-transparent"><TableHead className={ruleUi.th} scope="col">업무</TableHead><TableHead className={ruleUi.th} scope="col">규칙</TableHead><TableHead className={ruleUi.th} scope="col">상태 전환</TableHead><TableHead className={ruleUi.th} scope="col">담당자</TableHead><TableHead className={ruleUi.th} scope="col">결과</TableHead><TableHead className={ruleUi.th} scope="col">실행 시각</TableHead></TableRow></TableHeader>
          <TableBody>{runs.items.map(run => <TableRow key={run.id}>
            <TableCell className={ruleUi.td}>{projectIssueIds.has(run.issueId)
              ? <Button variant="link" type="button" className={ruleUi.issueLink} onClick={() => openIssue(run.issueId)}>{run.issueKey}</Button>
              : <strong>{run.issueKey}</strong>}
              <small>{run.issueTitle}</small>
            </TableCell>
            <TableCell className={ruleUi.td}>{run.ruleName}<small>{run.source === 'gitlab' ? 'GitLab' : memberLabel(run.actorId)}</small></TableCell>
            <TableCell className={ruleUi.td}>{statusLabel(run.fromStatusId)} → {statusLabel(run.toStatusId)}</TableCell>
            <TableCell className={ruleUi.td}>{assigneeChange(run)}</TableCell>
            <TableCell className={ruleUi.td}><OutcomeBadge outcome={run.outcome} /><small>{run.reason}</small></TableCell>
            <TableCell className={ruleUi.td}><time dateTime={run.createdAt}>{formatRunDate.format(new Date(run.createdAt))}</time></TableCell>
          </TableRow>)}</TableBody>
      </Table></div> : <p className={ruleUi.empty}>
        {loading ? '실행 기록을 불러오는 중입니다.' : loadError ? '실행 기록을 읽을 수 없습니다.' : '기록된 실행이 없습니다.'}
      </p>}
      {runs && runs.total > runs.limit && <div className="mt-3 flex flex-wrap items-center justify-end gap-2" aria-label="배정 실행 기록 페이지">
        <Button variant="ghost" type="button" disabled={busy || loading || runs.offset === 0}
          onClick={() => void load(Math.max(0, runs.offset - runs.limit))}><ChevronLeft size={16} />이전</Button>
        <span className="text-sm text-fg-secondary">{runs.offset + 1}–{Math.min(runs.offset + runs.limit, runs.total)} / {runs.total}</span>
        <Button variant="ghost" type="button" disabled={busy || loading || runs.offset + runs.limit >= runs.total}
          onClick={() => void load(runs.offset + runs.limit)}>다음<ChevronRight size={16} /></Button>
      </div>}
    </section>
  </section>;
}
