'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { ArrowRight, GitBranch, RefreshCw, Search } from 'lucide-react';
import { DEFAULT_GITLAB_ACTIVITY_FILTERS, GITLAB_ACTIVITY_QUERY_LIMIT, GITLAB_ACTIVITY_SCOPES, GITLAB_ACTIVITY_SCOPE_LABELS,
  filterGitlabActivityLinks, gitlabActivityRepositories, normalizeGitlabActivityQuery, type GitlabActivityFilters } from '../../shared/gitlab-activity-filter';
import type { FeatureProps, GitlabHistoryLimits, GitlabIssueRefreshResult, GitlabJiraRoute, GitlabJiraSource, GitlabLink, GitlabSettings, GitlabSyncCoverage, GitlabSyncCoverageState, GitlabSyncFailure, GitlabSyncPreview, GitlabSyncPreviewCounts, GitlabSyncRepositoryFailure, GitlabSyncResult, GitlabSyncStatus, Project } from '../../shared/types';
import { api, ApiError, patch, post } from '../lib/api';
import type { ChangeGitlabDeploymentView, GitlabDeploymentView } from '../lib/gitlab-deployment-route';
import type { OpenIssueForReview } from '../lib/issue-review';
import { afterAcceptedNavigation, isDevelopmentReviewNavigation } from '../lib/navigation';
import { AutomationSettings } from './AutomationSettings';
import { GitlabActivityList, GitlabActivityRefresh, gitlabActivityKindLabel, gitlabActivityStateLabel,
  gitlabLinkedStatusRefreshPath, isGitlabActivityOnPage, isGitlabLinkedStatusRefreshResult } from './GitlabActivity';
import { GitlabDeploymentPreview } from './GitlabDeploymentPreview';
import { useGitlabFollowUp } from './GitlabFollowUp';
import { RepositoryGitlabDeployments } from './GitlabDeployments';
import { GitlabProjectWebhookPanel } from './GitlabProjectWebhookPanel';
import { GitlabRepositoryPicker } from './GitlabRepositoryPicker';
import { GitlabWebhookStatusPanel } from './GitlabWebhookStatusPanel';
import { WebhookSettings } from './WebhookSettings';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Card } from '@/src/components/ui/card';
import { Checkbox } from '@/src/components/ui/checkbox';
import { cn } from '@/src/lib/utils';
import { activityActions, activityFeedback, cardHeading, cardPadding, cardSurface, cardTitle, errorBox, errorText, fieldLabel, helpText, hintText, pill, pillTone, subtlePanel } from './gitlab-ui-classes';

type Draft={baseUrl:string;ids:string;token:string;secret:string;signingToken:string;jiraRoutes:GitlabJiraRoute[]};
const empty:Draft={baseUrl:'',ids:'',token:'',secret:'',signingToken:'',jiraRoutes:[]};
const sortedRoutes = (routes: GitlabJiraRoute[]) => [...routes].sort((a, b) => a.repositoryId - b.repositoryId);
const draftOf=(settings:GitlabSettings):Draft=>({...empty,baseUrl:settings.baseUrl,ids:settings.projectIds.join(', '),jiraRoutes:sortedRoutes(settings.jiraRoutes ?? [])});
type PreviewState = { state: 'loading' } | { state: 'failed'; error: string } | { state: 'ready'; result: GitlabSyncPreview; jiraRoutes: GitlabJiraRoute[] };
type SyncStatusRead = { version: number; status: GitlabSyncStatus | null; loading: boolean; error: string; settingsChanged: boolean };
type SyncRetry = { repositoryIds: number[]; includeHistory: boolean };
type JiraSources = { items: GitlabJiraSource[]; loading: boolean; error: string };
const maxGitlabRepositories = 100;
function HistoryLimitNote({ limits }: { limits?: GitlabHistoryLimits }) {
  const capped = [limits?.branches && '브랜치 500개', limits?.commits && '커밋 100개'].filter(Boolean);
  return capped.length > 0 && <p className={cn(helpText, 'text-warning-fg')}>{capped.join(' · ')} 조회 한도에 도달했습니다.</p>;
}

const activityCoverageLabel: Record<GitlabSyncCoverageState, string> = {
  complete: '마지막 페이지까지 조회',
  limited: '추가 페이지 있음',
  unverified: '추가 페이지 확인 불가',
};

function ActivityCoverageNote({ coverage }: { coverage?: GitlabSyncCoverage }) {
  if (!coverage) return null;
  return <>
    <p className={helpText}>MR {activityCoverageLabel[coverage.mergeRequests]} · 파이프라인 {activityCoverageLabel[coverage.pipelines]}</p>
    {(coverage.mergeRequests !== 'complete' || coverage.pipelines !== 'complete') && <p className={helpText}>
      빠진 활동의 주소를 알고 있다면 티켓의 <strong>GitLab 링크 추가</strong>에서 연결할 수 있습니다.
    </p>}
  </>;
}

function readProjectIds(input: string): number[] {
  const projectIds = input.split(',').map(value => value.trim()).filter(Boolean).map(Number);
  if (projectIds.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('프로젝트 ID는 쉼표로 구분된 양의 정수로 입력해 주세요.');
  if (projectIds.length > maxGitlabRepositories || new Set(projectIds).size !== projectIds.length) throw new Error(`중복되지 않은 저장소 ID를 최대 ${maxGitlabRepositories}개까지 입력해 주세요.`);
  return projectIds;
}

function editableRepoIds(input: string): number[] {
  try { return readProjectIds(input); }
  catch { return []; }
}

function normalizedAddress(input: string): string | null {
  if (!input.trim()) return '';
  try { return new URL(input.trim()).toString().replace(/\/+$/, ''); }
  catch { return null; }
}

function syncFailure(cause: unknown, version: number): GitlabSyncFailure | null {
  if (!(cause instanceof ApiError) || cause.status !== 502 || !cause.details || typeof cause.details !== 'object') return null;
  const details = cause.details as Partial<GitlabSyncFailure>;
  return details.settingsVersion === version && typeof details.reason === 'string' && Array.isArray(details.repositories) &&
    details.repositories.length && details.repositories.every(repository => repository?.status === 'error' && repository.error)
    ? details as GitlabSyncFailure : null;
}

type DevelopmentActivityProps = {
  activityFilters: GitlabActivityFilters;
  onChangeActivityFilters: (filters: GitlabActivityFilters, mode?: 'push' | 'replace') => void;
  onOpenIssueForReview: OpenIssueForReview;
};
export function Development(props: FeatureProps & DevelopmentActivityProps & {
  deploymentView: GitlabDeploymentView;
  onChangeDeploymentView: ChangeGitlabDeploymentView;
}) {
  const {notify}=props;
  const [settings,setSettings]=useState<GitlabSettings|null>(null),[draft,setDraft]=useState< Draft>(empty),[baseline,setBaseline]=useState< Draft>(empty);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [refreshingLinkId, setRefreshingLinkId] = useState<string | null>(null);
  const [checkedActivity, setCheckedActivity] = useState<{ context: string; link: GitlabLink } | null>(null);
  const checkedActivityButton = useRef<HTMLButtonElement>(null);
  const activityRequest = useRef<AbortController | null>(null);
  const activityReturnFocus = useRef<{ trigger: HTMLButtonElement; fallback: HTMLElement | null } | null>(null);
  const [syncRead, setSyncRead] = useState<SyncStatusRead | null>(null);
  const [jiraSources, setJiraSources] = useState<JiraSources>({ items: [], loading: true, error: '' });
  const [repositorySearchRevision, setRepositorySearchRevision] = useState(0);
  const [deploymentPreviewRevision, setDeploymentPreviewRevision] = useState(0);
  const previewRequest = useRef<AbortController | null>(null);
  const syncStatusRequest = useRef<AbortController | null>(null);
  const syncStatusVersion = useRef<number | null>(null);
  const jiraSourcesRequest = useRef<AbortController | null>(null);
  const connectionForm = useRef<HTMLFormElement>(null);
  const pending=useRef(false),dirtyRef=useRef(false),alive=useRef(true);
  const dirty=JSON.stringify(draft)!==JSON.stringify(baseline);
  const { scope: activityScope, query: activityQuery, memberId: activityMember, repositoryKey: activityRepository } = props.activityFilters;
  const activityContext = JSON.stringify([props.projectId, props.actorId, activityScope, activityQuery, activityMember, activityRepository]);
  const retainsToken = settings?.tokenConfigured && normalizedAddress(draft.baseUrl) === settings.baseUrl;
  const missingRoutesAfterAddressEdit = baseline.jiraRoutes.length > 0 && draft.jiraRoutes.length === 0
    && normalizedAddress(draft.baseUrl) !== normalizedAddress(baseline.baseUrl);
  useEffect(()=>{dirtyRef.current=dirty;},[dirty]);
  useEffect(() => () => activityRequest.current?.abort(), []);
  useLayoutEffect(() => {
    const focus = activityReturnFocus.current;
    if (busy || !focus) return;
    activityReturnFocus.current = null;
    if (document.activeElement !== document.body && document.activeElement !== focus.trigger) return;
    const followUp = checkedActivityButton.current;
    const target = focus.trigger.isConnected && !focus.trigger.disabled ? focus.trigger : followUp ?? focus.fallback;
    if (target?.isConnected) target.focus({ preventScroll: target !== followUp });
  }, [busy]);
  const clearPreview = useCallback(() => {
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreview(null);
  }, []);
  const clearRepositorySearch = useCallback(() => setRepositorySearchRevision(value => value + 1), []);
  const clearDeploymentPreview = useCallback(() => setDeploymentPreviewRevision(value => value + 1), []);
  const readSyncStatus = useCallback(async (version: number): Promise<GitlabSyncStatus | null> => {
    if (!alive.current || syncStatusVersion.current !== version) return null;
    syncStatusRequest.current?.abort();
    const controller = new AbortController();
    syncStatusRequest.current = controller;
    setSyncRead(current => ({ version, status: current?.version === version ? current.status : null, loading: true, error: '', settingsChanged: false }));
    try {
      const status = await api<GitlabSyncStatus>('/integrations/gitlab/sync-status', { cache: 'no-store', signal: controller.signal });
      if (syncStatusRequest.current !== controller) return null;
      if (!Array.isArray(status?.repositories)) throw new Error('Unexpected GitLab sync status');
      if (status.settingsVersion !== version) {
        setSyncRead({ version, status: null, loading: false, settingsChanged: true,
          error: '연결 설정이 변경되었습니다. 최신 설정을 불러온 뒤 동기화 결과를 다시 확인하세요.' });
        return null;
      }
      setSyncRead({ version, status, loading: false, error: '', settingsChanged: false });
      return status;
    } catch {
      if (syncStatusRequest.current === controller) {
        setSyncRead(current => ({ version, status: current?.version === version ? current.status : null, loading: false,
          error: '저장된 GitLab 동기화 결과를 불러오지 못했습니다.', settingsChanged: false }));
      }
      return null;
    } finally {
      if (syncStatusRequest.current === controller) syncStatusRequest.current = null;
    }
  }, []);
  const accept=useCallback((value:GitlabSettings)=>{
    clearPreview();
    clearRepositorySearch();
    clearDeploymentPreview();
    setSettings(value);
    const next = draftOf(value);
    setDraft(next);
    setBaseline(next);
    dirtyRef.current = false;
    setError('');
    syncStatusVersion.current = value.baseUrl && value.projectIds.length ? value.version : null;
    if (syncStatusVersion.current !== null) void readSyncStatus(value.version);
    else {
      syncStatusRequest.current?.abort();
      syncStatusRequest.current = null;
      setSyncRead(null);
    }
  },[clearPreview,clearRepositorySearch,clearDeploymentPreview,readSyncStatus]);
  useEffect(()=>{
    alive.current=true;
    let cancelled=false;
    void api<GitlabSettings>('/integrations/gitlab').then(value=>{if(!cancelled)accept(value);}).catch(e=>{if(!cancelled)setError((e as Error).message);});
    return()=>{
      cancelled=true;
      alive.current=false;
      previewRequest.current?.abort();
      previewRequest.current=null;
      syncStatusRequest.current?.abort();
      syncStatusRequest.current=null;
      syncStatusVersion.current=null;
    };
  },[accept]);
  const loadJiraSources = useCallback(async () => {
    jiraSourcesRequest.current?.abort();
    const controller = new AbortController();
    jiraSourcesRequest.current = controller;
    setJiraSources(current => ({ ...current, loading: true, error: '' }));
    try {
      const items = await api<GitlabJiraSource[]>('/integrations/gitlab/jira-sources', { signal: controller.signal });
      if (!controller.signal.aborted) setJiraSources({ items, loading: false, error: '' });
    } catch (cause) {
      if (!controller.signal.aborted) setJiraSources(current => ({ ...current, loading: false, error: cause instanceof Error ? cause.message : '이관한 Jira 원본을 불러오지 못했습니다.' }));
    }
  }, []);
  useEffect(() => {
    const scheduled = window.setTimeout(() => void loadJiraSources(), 0);
    return () => { window.clearTimeout(scheduled); jiraSourcesRequest.current?.abort(); };
  }, [loadJiraSources]);
  useEffect(()=>{
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (pending.current) {
        event.preventDefault();
        notify('GitLab 요청이 끝난 뒤 이동해 주세요.', 'error');
        return;
      }
      if (isDevelopmentReviewNavigation(event) || !dirtyRef.current) return;
      if (!window.confirm('저장하지 않은 GitLab 설정을 버리고 이동할까요?')) event.preventDefault();
      else afterAcceptedNavigation(event, () => {
        clearPreview();
        clearRepositorySearch();
        clearDeploymentPreview();
        setDraft(baseline);
        dirtyRef.current = false;
        setError('');
      });
    };
    const unload=(event:BeforeUnloadEvent)=>{if(pending.current||dirtyRef.current){event.preventDefault();event.returnValue='';}};
    window.addEventListener('donefac:navigate',guard);window.addEventListener('beforeunload',unload);
    return()=>{window.removeEventListener('donefac:navigate',guard);window.removeEventListener('beforeunload',unload);};
  },[baseline,clearPreview,clearRepositorySearch,clearDeploymentPreview,notify]);
  function edit<K extends keyof Draft>(key: K, value: Draft[K]) {
    clearPreview();
    if (key === 'baseUrl' || key === 'token') clearRepositorySearch();
    if (key === 'baseUrl' || key === 'token' || key === 'ids') clearDeploymentPreview();
    setDraft(previous => {
      const next = { ...previous, [key]: value };
      if (key === 'baseUrl' && normalizedAddress(next.baseUrl) !== normalizedAddress(previous.baseUrl)) next.jiraRoutes = [];
      return next;
    });
  }
  function addRepository(repositoryId: number) {
    const ids = readProjectIds(draft.ids);
    if (ids.includes(repositoryId)) return;
    if (ids.length >= maxGitlabRepositories) throw new Error(`최대 ${maxGitlabRepositories}개까지 저장소를 선택할 수 있습니다.`);
    edit('ids', [...ids, repositoryId].join(', '));
  }
  function updateJiraRoute(repositoryId: number, projectId: string, jiraInstanceKey = '') {
    const other = draft.jiraRoutes.filter(route => route.repositoryId !== repositoryId);
    edit('jiraRoutes', sortedRoutes(projectId ? [...other, { repositoryId, projectId, jiraInstanceKey }] : other));
  }
  function submittedRoutes(projectIds: number[]) {
    const routes = draft.jiraRoutes.filter(route => projectIds.includes(route.repositoryId));
    const incomplete = routes.find(route => !route.jiraInstanceKey);
    if (incomplete) {
      const source = connectionForm.current?.querySelector(`[data-gitlab-source-repo="${incomplete.repositoryId}"]`);
      const input = source instanceof HTMLSelectElement && !source.disabled ? source :
        connectionForm.current?.querySelector(`[data-gitlab-project-repo="${incomplete.repositoryId}"]`);
      if (input instanceof HTMLSelectElement) input.focus();
      throw new Error(`저장소 ${incomplete.repositoryId}의 Jira 원본 인스턴스를 선택해 주세요.`);
    }
    return routes;
  }
  async function execute(action:()=>Promise<void>){if(pending.current)return;clearPreview();pending.current=true;setBusy(true);setError('');try{await action();}catch(e){if(alive.current)setError((e as Error).message);}finally{pending.current=false;if(alive.current)setBusy(false);}}
  async function reload(){if(dirtyRef.current&&!window.confirm('작성 중인 GitLab 설정을 버리고 최신 설정을 불러올까요?'))return;await execute(async()=>{accept(await api<GitlabSettings>('/integrations/gitlab'));await loadJiraSources();});}
  async function save(event:FormEvent){event.preventDefault();if(!settings)return;await execute(async()=>{
    const projectIds=readProjectIds(draft.ids);
    const jiraRoutes = submittedRoutes(projectIds);
    const saved=await patch<GitlabSettings>('/integrations/gitlab',{expectedVersion:settings.version,baseUrl:draft.baseUrl,projectIds,...(jiraRoutes.length||settings.jiraRoutes?.length?{jiraRoutes}:{}),...(draft.token?{token:draft.token}:{}),...(draft.secret?{webhookSecret:draft.secret}:{}),...(draft.signingToken?{signingToken:draft.signingToken}:{})});accept(saved);window.dispatchEvent(new Event('donefac:gitlab-settings-changed'));props.notify('GitLab 연결 설정을 저장했습니다.');
  });}
  async function disconnect(){if(!settings||!window.confirm('GitLab 자격 증명을 삭제하고 상태 자동화를 비활성화할까요? 입력 중인 연결 설정도 초기화합니다. 기존 개발 활동 기록은 유지됩니다.'))return;await execute(async()=>{accept(await patch<GitlabSettings>('/integrations/gitlab',{expectedVersion:settings.version,token:'',webhookSecret:'',signingToken:''}));window.dispatchEvent(new Event('donefac:gitlab-settings-changed'));props.notify('GitLab 자격 증명을 삭제했습니다.');});}
  async function sync(retry?: SyncRetry) {
    if (!settings) return;
    const expectedVersion = settings.version;
    const scanHistory = retry?.includeHistory ?? includeHistory;
    await execute(async () => {
      let result: GitlabSyncResult | undefined;
      try {
        result = await post<GitlabSyncResult>('/integrations/gitlab/sync', {
          expectedVersion, ...(scanHistory ? { includeHistory: true } : {}), ...(retry ? { repositoryIds: retry.repositoryIds } : {}),
        });
        if (!result?.ok || result.settings.version !== expectedVersion) throw new Error('Unexpected GitLab sync response');
      } catch (cause) {
        if (!alive.current) return;
        const failure = syncFailure(cause, expectedVersion);
        const refreshed = readSyncStatus(expectedVersion);
        if (failure) {
          await refreshed;
          if (alive.current) props.notify('요청한 저장소를 조회하지 못했습니다. 동기화 결과를 확인하세요.', 'error');
          return;
        }
        if (cause instanceof ApiError && cause.status < 500) {
          await refreshed;
          throw cause;
        }
        await Promise.all([refreshed, props.refresh().catch(() => undefined)]);
        throw new Error('GitLab 동기화 응답을 확인하지 못했습니다. 서버에 저장된 최근 결과를 확인해 주세요.');
      }
      if (!alive.current) return;
      setSettings(result.settings);
      await Promise.all([readSyncStatus(expectedVersion), props.refresh()]);
      if (alive.current) {
        if (result.partial) props.notify(`조회한 저장소에서 ${result.linked}개 연결을 저장했습니다. 실패한 저장소는 동기화 결과에서 확인하세요.`);
        else props.notify(`GitLab 동기화를 완료했습니다. ${result.linked}개 연결`);
      }
    });
  }
  async function requestPreview() {
    if (!settings || pending.current || previewRequest.current) return;
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreview({ state: 'loading' });
    try {
      const projectIds = readProjectIds(draft.ids);
      const jiraRoutes = submittedRoutes(projectIds);
      const result = await api<GitlabSyncPreview>('/integrations/gitlab/sync-preview', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ expectedVersion: settings.version, baseUrl: draft.baseUrl, projectIds,
          ...(jiraRoutes.length || settings.jiraRoutes?.length ? { jiraRoutes } : {}), ...(draft.token ? { token: draft.token } : {}), ...(includeHistory ? { includeHistory: true } : {}) }),
      });
      if (previewRequest.current === controller) setPreview({ state: 'ready', result, jiraRoutes });
    } catch (cause) {
      if (previewRequest.current === controller) setPreview({ state: 'failed', error: cause instanceof Error ? cause.message : 'GitLab 조회에 실패했습니다.' });
    } finally {
      if (previewRequest.current === controller) previewRequest.current = null;
    }
  }
  async function checkActivityStatus(link: GitlabLink, trigger: HTMLButtonElement, fallback: HTMLElement | null) {
    if (pending.current) return;
    const hadFocus = document.activeElement === trigger;
    const controller = new AbortController();
    activityRequest.current = controller;
    pending.current = true;
    setBusy(true);
    setRefreshingLinkId(link.id);
    setCheckedActivity(null);
    try {
      const result = await api<GitlabIssueRefreshResult>(gitlabLinkedStatusRefreshPath(link.issueId, link.id), {
        method: 'POST', body: '{}', signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!isGitlabLinkedStatusRefreshResult(result, link)) {
        notify('GitLab 상태 확인 결과를 받지 못했습니다. GitLab 활동 새로고침을 눌러 주세요.', 'error');
        return;
      }
      const checked = result.links[0];
      if (!checked) {
        notify(result.failures[0].message, 'error');
        return;
      }
      try { await props.refresh(); }
      catch {
        if (!controller.signal.aborted) notify('GitLab 상태를 저장했습니다. 목록을 다시 불러오려면 새로고침을 눌러 주세요.', 'error');
        return;
      }
      if (!controller.signal.aborted) {
        setCheckedActivity({ context: activityContext, link: checked });
        notify(`${gitlabActivityKindLabel(checked.kind)} 상태를 확인했습니다. ${gitlabActivityStateLabel(checked.state)}`, 'success');
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError) {
        notify(cause.message, 'error');
        if (cause.status === 404 || cause.status === 409) await props.refresh().catch(() => undefined);
      } else {
        notify('GitLab 상태 확인 결과를 받지 못했습니다. GitLab 활동 새로고침을 눌러 주세요.', 'error');
      }
    } finally {
      activityRequest.current = null;
      pending.current = false;
      if (!controller.signal.aborted) {
        if (hadFocus) activityReturnFocus.current = { trigger, fallback };
        setRefreshingLinkId(null);
        setBusy(false);
      }
    }
  }
  const repositoryIds = editableRepoIds(draft.ids);
  const currentSyncRead = syncRead?.version === settings?.version ? syncRead : null;
  const syncStatus = currentSyncRead?.status ?? null;
  const legacySyncFallback = Boolean(currentSyncRead?.error && !currentSyncRead.settingsChanged && !syncStatus);
  function focusConnectionSettings() {
    const heading = connectionForm.current?.querySelector('h2');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }
  return <div className="page development-page"><div className="page-heading max-sm:flex-col"><div><div className="eyebrow">DEVELOPMENT</div><h1>코드와 업무를 연결하세요</h1><p>GitLab 활동과 자동화, 외부 도구로 보내는 알림을 관리합니다.</p></div>
    <div className="flex flex-wrap justify-end gap-2 max-sm:justify-start">
      <Button variant="outline" type="button" onClick={focusConnectionSettings}>연결 설정으로 이동</Button>
      <Button type="button" disabled={busy||!settings?.baseUrl||!settings.projectIds.length} onClick={() => void sync()}><GitBranch size={16}/>{busy?'처리 중…':'지금 동기화'}</Button>
    </div></div>
    {error&&<div className={cn(errorBox, 'mb-4')} role="alert">{error} 작성 내용은 유지됩니다.</div>}
    <DevelopmentActivityFeed key={props.projectId} {...props} statusBusy={busy} refreshingLinkId={refreshingLinkId}
      checkedActivity={checkedActivity?.context === activityContext ? checkedActivity.link : null} checkedActivityButton={checkedActivityButton}
      onCheckActivityStatus={checkActivityStatus} />
    <div className="mb-6 grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-5 max-[900px]:grid-cols-1">
    <form ref={connectionForm} className={cn(cardSurface, 'integration-form text-base')} onSubmit={save}>
      <div className={cn(cardHeading, 'pb-2')}><h2 tabIndex={-1} className={cn(cardTitle, 'scroll-mt-[70px]')}><GitBranch size={19} aria-hidden="true"/>GitLab 연결</h2><Button variant="ghost" type="button" disabled={busy} onClick={reload}><RefreshCw size={14}/>최신 설정</Button></div>
      <fieldset disabled={busy||!settings} className="m-0 grid min-w-0 gap-4 border-0 p-0">
      <label className={fieldLabel}>GitLab 주소<Input type="url" placeholder="https://gitlab.example.com" value={draft.baseUrl} onChange={e=>edit('baseUrl',e.target.value)}/></label>
      {missingRoutesAfterAddressEdit && <p className={cn(helpText, 'text-warning-fg')} role="status">주소가 바뀌어 Jira 원본 연결 범위를 비웠습니다. 새 저장소에서 사용할 범위를 선택하세요.</p>}
      <label className={fieldLabel}>읽기 API 토큰<Input type="password" autoComplete="new-password" placeholder={retainsToken?'저장된 토큰 유지 · 변경할 때만 입력':'선택 · read_api 권한의 토큰'} value={draft.token} onChange={e=>edit('token',e.target.value)}/></label>
      {settings?.tokenConfigured && !retainsToken && !draft.token && <p className={cn(helpText, 'text-warning-fg')}>새 주소에서 인증하려면 읽기 토큰을 입력하세요. 빈칸으로 저장하면 기존 읽기 토큰이 지워집니다.</p>}
      {settings && <GitlabRepositoryPicker key={`${settings.version}:${repositorySearchRevision}`} baseUrl={draft.baseUrl}
        token={draft.token} settingsVersion={settings.version} selectedIds={repositoryIds} maxRepositories={maxGitlabRepositories} onAdd={addRepository} />}
      <label className={fieldLabel}>GitLab 프로젝트 ID<Input placeholder="예: 12, 34" value={draft.ids} onChange={e=>edit('ids',e.target.value)}/><span className={helpText}>저장소를 선택하거나 숫자 ID를 직접 입력하세요.</span></label>
      {repositoryIds.length > 0 && <JiraRouteSettings repositoryIds={repositoryIds} routes={draft.jiraRoutes} sources={jiraSources}
        projects={props.data.projects} onRetry={() => void loadJiraSources()} onChange={updateJiraRoute} />}
      <label className={fieldLabel}>웹훅 Secret Token<Input type="password" autoComplete="new-password" placeholder={settings?.webhookSecretConfigured?'저장된 비밀값 유지':'웹훅 인증에 사용할 비밀값'} value={draft.secret} onChange={e=>edit('secret',e.target.value)}/></label>
      <label className={fieldLabel}>웹훅 Signing Token<Input type="password" autoComplete="new-password" placeholder={settings?.signingTokenConfigured?'저장된 서명 키 유지':'선택 · GitLab에서 발급한 whsec_ 서명 키'} value={draft.signingToken} onChange={e=>edit('signingToken',e.target.value)}/><span className={helpText}>GitLab에서 제공하는 인증 방식에 맞춰 Secret Token 또는 Signing Token을 설정하세요.</span></label>
      <div className={subtlePanel}>
        <label className="flex items-center gap-2 text-sm font-semibold text-fg-primary"><Checkbox checked={includeHistory} aria-describedby="gitlab-history-help" onCheckedChange={checked => { clearPreview(); setIncludeHistory(checked === true); }} />기존 브랜치·커밋 포함</label>
        <p className={cn(helpText, 'mt-1')} id="gitlab-history-help">미리보기와 지금 동기화에 적용합니다. 저장소별로 브랜치 최대 500개와 최근 커밋 최대 100개를 읽습니다.</p>
      </div>
      <div className="flex flex-wrap gap-2.5 max-sm:flex-col max-sm:items-stretch"><Button disabled={!dirty}>연결 설정 저장</Button><Button variant="outline" type="button" disabled={!draft.baseUrl.trim() || !draft.ids.trim() || preview?.state === 'loading'} onClick={() => void requestPreview()}><Search size={15} aria-hidden="true"/>연결 미리보기</Button>{(settings?.tokenConfigured||settings?.webhookSecretConfigured||settings?.signingTokenConfigured)&&<Button variant="ghost" type="button" onClick={disconnect}>연결 해제</Button>}</div>
      {settings && <GitlabDeploymentPreview actorId={props.actorId} settingsVersion={settings.version} draftRevision={deploymentPreviewRevision}
        baseUrl={draft.baseUrl} token={draft.token} projectIds={repositoryIds} />}
    </fieldset>{legacySyncFallback&&settings?.lastSyncAt&&<p className={cn(helpText, 'mt-3')}>마지막 동기화: {new Date(settings.lastSyncAt).toLocaleString('ko-KR')}</p>}{legacySyncFallback&&settings?.lastError&&<p className={cn(errorText, 'mt-2')}>{settings.lastError}</p>}
    </form>
    {preview && <GitlabPreview preview={preview} projects={props.data.projects} openIssue={props.openIssue}/>}
    {settings?.baseUrl && settings.projectIds.length > 0 && <GitlabSyncReport read={currentSyncRead} busy={busy}
      onReload={() => void readSyncStatus(settings.version)} onRetry={options => void sync(options)} />}
    {settings && <GitlabProjectWebhookPanel key={`project-webhook:${props.actorId}:${settings.version}:${settings.webhookReceiverUrl ?? ''}`} settings={settings} />}
    {settings && <GitlabWebhookStatusPanel key={settings.version} settings={settings} />}
    <Card className="gap-0 p-8 text-base text-fg-secondary max-[900px]:p-6 min-[901px]:col-start-2 min-[901px]:row-start-1">
      <div className="mt-1 mb-5 flex size-16 items-center justify-center rounded-3xl bg-layer-2 text-fg-tertiary"><GitBranch size={35} aria-hidden="true"/></div>
      <h2 className="m-0 mb-3 text-lg font-semibold text-fg-primary">티켓 번호로 자연스럽게 연결</h2>
      <p className="m-0">브랜치 이름이나 커밋 메시지, MR 제목에 티켓 번호를 넣으세요.</p>
      <code className="my-5 block rounded-md border border-border-default bg-layer-1 p-3 text-sm text-fg-tertiary [overflow-wrap:anywhere]">feature/{props.data.projects.find(project=>project.id===props.projectId)?.key||'TEAM'}-12-login</code>
      <ul className="m-0 list-disc pl-4 leading-loose"><li>GitLab 웹훅에서 Push events를 켜면 MR을 열기 전에도 새 브랜치와 커밋을 티켓에서 확인할 수 있습니다.</li><li>티켓 상태 변경은 MR·파이프라인 이벤트에 연결한 활성화 규칙으로 처리합니다.</li><li>지금 동기화는 저장한 연결 설정을 사용합니다. 기존 브랜치·커밋을 포함하면 웹훅 설정 전의 활동도 찾을 수 있습니다.</li></ul>
    </Card></div>
    {settings && <RepositoryGitlabDeployments settings={settings} syncStatus={syncStatus} view={props.deploymentView} onChangeView={props.onChangeDeploymentView}
      onSyncSettled={() => readSyncStatus(settings.version)} />}
    <div className="grid gap-6"><AutomationSettings {...props}/><WebhookSettings {...props}/></div>
  </div>;
}

function DevelopmentActivityFeed({ data, projectId, actorId, openIssue, refresh, notify, activityFilters, onChangeActivityFilters, onOpenIssueForReview,
  statusBusy, refreshingLinkId, checkedActivity, checkedActivityButton, onCheckActivityStatus }: Pick<FeatureProps, 'data' | 'projectId' | 'actorId' | 'openIssue' | 'refresh' | 'notify'> & DevelopmentActivityProps & {
    statusBusy: boolean;
    refreshingLinkId: string | null;
    checkedActivity: GitlabLink | null;
    checkedActivityButton: RefObject<HTMLButtonElement | null>;
    onCheckActivityStatus: (link: GitlabLink, trigger: HTMLButtonElement, fallback: HTMLElement | null) => void;
  }) {
  const { scope, query, memberId, repositoryKey, pages } = activityFilters;
  const heading = useRef<HTMLHeadingElement>(null);
  const [search, setSearch] = useState({ source: query, value: query, invalid: false });
  if (search.source !== query) setSearch({ source: query, value: query, invalid: false });
  const projectIssues = useMemo(() => data.issues.filter(issue => issue.projectId === projectId), [data.issues, projectId]);
  const issueKeys = useMemo(() => new Map(projectIssues.map(issue => [issue.id, issue.key])), [projectIssues]);
  const issueVersions = useMemo(() => new Map(projectIssues.map(issue => [issue.id, issue.version])), [projectIssues]);
  const links = useMemo(() => data.gitlabLinks.filter(link => issueKeys.has(link.issueId)), [data.gitlabLinks, issueKeys]);
  const followUp = useGitlabFollowUp({ data, projectId, actorId, openIssue, refresh, notify }, links, statusBusy, heading);
  const repositories = useMemo(() => gitlabActivityRepositories(links), [links]);
  const unavailableRepository = repositoryKey && !repositories.some(repository => repository.key === repositoryKey);
  const matching = useMemo(() => filterGitlabActivityLinks({ issues: projectIssues, issueAliases: data.issueAliases }, links,
    { scope, query, memberId, repositoryKey, pages: {} }), [data.issueAliases, projectIssues, links, scope, query, memberId, repositoryKey]);
  const checkedLink = checkedActivity && links.find(link => link.id === checkedActivity.id && link.issueId === checkedActivity.issueId &&
    link.projectId === checkedActivity.projectId && link.kind === checkedActivity.kind && link.iid === checkedActivity.iid &&
    link.manualLinkId === checkedActivity.manualLinkId);
  const checkedOutsideFilters = checkedLink && !matching.includes(checkedLink);
  const hiddenCheckedLink = checkedLink && (checkedOutsideFilters || !isGitlabActivityOnPage(matching, checkedLink, pages[checkedLink.kind] ?? 1))
    ? checkedLink : null;
  const hasFilters = scope !== 'all' || Boolean(query || memberId || repositoryKey || search.value || Object.keys(pages).length);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextQuery = normalizeGitlabActivityQuery(search.value);
    if (search.value.trim() && !nextQuery) {
      setSearch({ ...search, invalid: true });
      return;
    }
    setSearch({ source: query, value: nextQuery, invalid: false });
    onChangeActivityFilters({ ...activityFilters, query: nextQuery, pages: {} }, 'replace');
  }
  function changePage(kind: GitlabLink['kind'], page: number) {
    const next = { ...pages };
    if (page === 1) delete next[kind];
    else next[kind] = page;
    onChangeActivityFilters({ ...activityFilters, pages: next }, 'push');
  }
  function clearFilters() {
    setSearch({ source: query, value: '', invalid: false });
    onChangeActivityFilters(DEFAULT_GITLAB_ACTIVITY_FILTERS, 'push');
  }
  function openCheckedActivity({ id, issueId, projectId, kind, iid, manualLinkId }: GitlabLink, opener: HTMLButtonElement) {
    onOpenIssueForReview(issueId, { issueIds: [issueId], opener, fallback: heading.current,
      gitlabActivity: { link: { id, issueId, projectId, kind, iid, manualLinkId }, selectActivity: true } });
  }

  return <section className={cn(cardSurface, cardPadding, 'linked-development mb-4.5 text-base')} aria-label="연결된 개발 활동">
    <div className={cn(cardHeading, 'mb-3')}>
      <h2 ref={heading} tabIndex={-1} className={cardTitle}>연결된 개발 활동 <span className={cn(pill, pillTone.neutral, 'min-w-5 justify-center tabular-nums')}>{matching.length}</span></h2>
      <GitlabActivityRefresh refresh={refresh} notify={notify} disabled={statusBusy} />
    </div>
    <div className="mb-3 flex flex-wrap items-start gap-x-3 gap-y-2.5">
      <label className={cn(fieldLabel, 'flex-[1_1_12rem]')}>개발 활동 범위
        <NativeSelect wrapperClassName="w-full" value={scope} onChange={event => {
          const nextScope = GITLAB_ACTIVITY_SCOPES.find(value => value === event.currentTarget.value);
          if (nextScope) onChangeActivityFilters({ ...activityFilters, scope: nextScope, pages: {} }, 'push');
        }}>
          {GITLAB_ACTIVITY_SCOPES.map(value => <option key={value} value={value}>{GITLAB_ACTIVITY_SCOPE_LABELS[value]}</option>)}
        </NativeSelect>
      </label>
      {(repositories.length > 0 || repositoryKey) && <label className={cn(fieldLabel, 'flex-[2_1_16rem]')}>저장소
        <NativeSelect wrapperClassName="w-full" aria-label="GitLab 활동 저장소" value={repositoryKey ?? ''} onChange={event =>
          onChangeActivityFilters({ ...activityFilters, repositoryKey: event.currentTarget.value || undefined, pages: {} }, 'push')}>
          <option value="">전체 저장소</option>
          {unavailableRepository && <option disabled value={repositoryKey}>연결된 활동을 찾을 수 없는 저장소</option>}
          {repositories.map(repository => <option key={repository.key} value={repository.key}>{repository.label}</option>)}
        </NativeSelect>
      </label>}
      <label className={cn(fieldLabel, 'flex-[1_1_12rem]')}>팀원
        <NativeSelect wrapperClassName="w-full" aria-label="GitLab 활동 팀원" value={memberId ?? ''} onChange={event =>
          onChangeActivityFilters({ ...activityFilters, memberId: event.currentTarget.value || undefined, pages: {} }, 'push')}>
          <option value="">전체 팀원</option>
          {data.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
        </NativeSelect>
      </label>
      <form className="grid min-w-0 flex-[2_1_20rem] grid-cols-[minmax(0,1fr)_auto] items-end gap-x-1.5 gap-y-1" onSubmit={submitSearch}>
        <label className={fieldLabel}>개발 활동 검색
          <Input type="search" value={search.value} maxLength={GITLAB_ACTIVITY_QUERY_LIMIT}
            placeholder="티켓 키, 제목, 저장소 또는 GitLab 주소" aria-invalid={search.invalid || undefined}
            onChange={event => setSearch({ source: query, value: event.currentTarget.value, invalid: false })} />
        </label>
        <Button variant="outline" type="submit"><Search size={15} aria-hidden="true" />검색</Button>
        {search.invalid && <p role="alert" className={cn(errorText, 'col-span-full')}>GitLab 활동 주소 또는 검색어를 확인해 주세요.</p>}
      </form>
      <Button variant="ghost" type="button" className="mt-5.5 self-start max-sm:mt-0" disabled={!hasFilters} onClick={clearFilters}>활동 필터 초기화</Button>
    </div>
    {hiddenCheckedLink && <section className={activityFeedback} aria-label="확인한 GitLab 활동" data-gitlab-link-id={hiddenCheckedLink.id}>
      <p className={hintText} role="status">
        <strong>{gitlabActivityKindLabel(hiddenCheckedLink.kind)} {hiddenCheckedLink.kind === 'pipeline' ? `#${hiddenCheckedLink.iid}` :
          hiddenCheckedLink.kind === 'merge_request' ? `!${hiddenCheckedLink.iid}` : hiddenCheckedLink.title} · {gitlabActivityStateLabel(hiddenCheckedLink.state)}</strong>
        {' '}{checkedOutsideFilters ? '현재 필터 범위를 벗어났습니다.' : '상태를 확인한 뒤 다른 페이지로 이동했습니다.'}
      </p>
      <div className={activityActions}>
        <Button variant="outline" ref={checkedActivityButton} type="button" data-gitlab-review-opener="activity"
          onClick={event => openCheckedActivity(hiddenCheckedLink, event.currentTarget)}>
          <ArrowRight size={14} aria-hidden="true" />티켓에서 이 활동 보기
        </Button>
      </div>
    </section>}
    {followUp.content}
    {matching.length > 0 ? <GitlabActivityList links={matching} heading="h3" issueVersions={issueVersions} followUpActions={followUp.actions}
      issueReview={{ keys: issueKeys, openIssue: onOpenIssueForReview, fallbackRef: heading }} pagination={{ pages, onChangePage: changePage }}
      statusActions={{ disabled: statusBusy, refreshingLinkId, checkStatus: (link, trigger) => onCheckActivityStatus(link, trigger, heading.current) }} />
      : unavailableRepository ? <p className="m-0 py-4 text-base text-fg-secondary" role="status">이 프로젝트에 선택한 저장소의 개발 활동이 없습니다.</p>
        : links.length > 0 ? <p className="m-0 py-4 text-base text-fg-secondary" role="status">조건에 맞는 개발 활동이 없습니다.</p>
        : <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center text-fg-tertiary"><GitBranch aria-hidden="true" className="mb-2 size-7.5 text-fg-placeholder" /><h3 className="m-0 text-base font-medium text-fg-secondary">아직 연결된 개발 활동이 없습니다</h3>
          <p className="m-0 max-w-90 text-sm">GitLab을 연결한 뒤 티켓 번호가 들어간 브랜치를 푸시하거나 지금 동기화를 실행하세요.</p></div>}
  </section>;
}

function JiraRouteSettings({ repositoryIds, routes, sources, projects, onRetry, onChange }: {
  repositoryIds: number[];
  routes: GitlabJiraRoute[];
  sources: JiraSources;
  projects: Project[];
  onRetry: () => void;
  onChange: (repositoryId: number, projectId: string, jiraInstanceKey?: string) => void;
}) {
  const instancesByProject = new Map<string, Set<string>>();
  for (const source of sources.items) {
    const instances = instancesByProject.get(source.projectId) ?? new Set<string>();
    instances.add(source.jiraInstanceKey);
    instancesByProject.set(source.projectId, instances);
  }
  const available = projects.filter(project => instancesByProject.has(project.id));
  const routesByRepo = new Map(routes.map(route => [route.repositoryId, route]));
  return <section className={cn(subtlePanel, 'grid gap-1')} aria-label="저장소별 Jira 원본 키 연결">
    <h3 className="m-0 text-md font-semibold text-fg-primary">저장소별 Jira 원본 키 연결</h3>
    <p className={helpText}>프로젝트와 Jira 원본 인스턴스를 선택하면 해당 프로젝트의 현재 티켓 키와 이관한 Jira 키를 함께 찾습니다.</p>
    {sources.loading && <p role="status" className={helpText}>이관한 Jira 원본을 불러오는 중입니다.</p>}
    {sources.error && <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <p className={errorText} role="alert">{sources.error}</p>
      <Button variant="ghost" type="button" onClick={onRetry}>Jira 원본 다시 불러오기</Button>
    </div>}
    {!sources.loading && !sources.error && available.length === 0 && <p className={helpText}>이관한 Jira 원본이 있는 프로젝트가 없습니다.</p>}
    {(available.length > 0 || repositoryIds.some(id => routesByRepo.has(id))) && <div className="mt-2 grid max-h-120 gap-2 overflow-auto">
      {repositoryIds.map(repositoryId => {
        const route = routesByRepo.get(repositoryId);
        const projectId = route?.projectId ?? '';
        const instance = route?.jiraInstanceKey ?? '';
        const options = [...(instancesByProject.get(projectId) ?? [])];
        const missingProject = projectId && !available.some(project => project.id === projectId);
        const missingInstance = instance && !options.includes(instance);
        const fallback = sources.loading || sources.error ? '목록 미확인' : '선택할 수 없음';
        return <div key={repositoryId} className="grid grid-cols-2 gap-x-2.5 gap-y-1 rounded-sm border border-border-default bg-surface-1 p-2 max-sm:grid-cols-1" role="group" aria-label={`저장소 ${repositoryId} Jira 키 설정`}>
          <strong className="col-span-full text-base text-fg-primary">저장소 {repositoryId}</strong>
          <label className={fieldLabel}>대상 Donefac 프로젝트
            <NativeSelect wrapperClassName="w-full" aria-label={`저장소 ${repositoryId} Donefac 프로젝트`} data-gitlab-project-repo={repositoryId} value={projectId}
              onChange={event => onChange(repositoryId, event.target.value)}>
              <option value="">현재 티켓 키만 사용</option>
              {missingProject && <option disabled value={projectId}>{projects.find(project => project.id === projectId)?.name ?? projectId} ({fallback})</option>}
              {available.map(project => <option value={project.id} key={project.id}>{project.key} · {project.name}</option>)}
            </NativeSelect>
          </label>
          <label className={fieldLabel}>Jira 원본 인스턴스
            <NativeSelect wrapperClassName="w-full" aria-label={`저장소 ${repositoryId} Jira 원본 인스턴스`} data-gitlab-source-repo={repositoryId} value={instance}
              required={Boolean(projectId)} disabled={!projectId || options.length === 0}
              onChange={event => onChange(repositoryId, projectId, event.target.value)}>
              <option value="">원본 인스턴스 선택</option>
              {missingInstance && <option disabled value={instance}>{instance} ({fallback})</option>}
              {options.map(value => <option value={value} key={value}>{value}</option>)}
            </NativeSelect>
          </label>
        </div>;
      })}
    </div>}
  </section>;
}

const candidateAction = { create: '신규 연결', update: '갱신', unchanged: '유지' } as const;
const candidateKind = { merge_request: 'MR', pipeline: '파이프라인', branch: '브랜치', commit: '커밋' } as const;
const readStage = { project: '저장소 정보', 'merge-requests': 'MR', pipelines: '파이프라인', branches: '브랜치', commits: '커밋', save: '결과 저장' } as const;
const repositoryReadHints: Partial<Record<number, string>> = {
  401: '저장한 읽기 API 토큰이 유효한지 확인하세요.',
  403: '읽기 API 토큰에 이 저장소를 조회할 권한이 있는지 확인하세요.',
  404: '저장소 ID와 읽기 API 토큰의 접근 권한을 확인하세요.',
  429: 'GitLab 요청 제한이 풀린 뒤 다시 시도하세요.',
};

function RepositoryReadError({ error }: Pick<GitlabSyncRepositoryFailure, 'error'>) {
  const hint = error.httpStatus === null ? undefined : repositoryReadHints[error.httpStatus];
  return <>
    <p className={cn(errorText, 'mt-1')}>{error.message}</p>
    {hint && <p className={helpText}>{hint}</p>}
  </>;
}

function RepositoryCounts({ counts }: { counts: GitlabSyncPreviewCounts }) {
  return <>
    <p className="m-0 mt-1">MR {counts.mergeRequests}개 · 파이프라인 {counts.pipelines}개
      {counts.branches !== undefined && ` · 브랜치 ${counts.branches}개`}
      {counts.commits !== undefined && ` · 커밋 ${counts.commits}개`}</p>
    <p className="m-0 mt-1">신규 연결 {counts.create}개 · 갱신 {counts.update}개 · 유지 {counts.unchanged}개</p>
  </>;
}

function GitlabSyncReport({ read, busy, onReload, onRetry }: {
  read: SyncStatusRead | null;
  busy: boolean;
  onReload: () => void;
  onRetry: (options: SyncRetry) => void;
}) {
  const repositories = read?.status?.repositories ?? [];
  const failed = repositories.flatMap(({ repositoryId, activity }) => activity?.result.status === 'error'
    ? [{ repositoryId, includeHistory: activity.includeHistory }] : []);
  const completed = repositories.filter(repository => repository.activity?.result.status === 'ok');
  const history = completed.filter(repository => repository.activity?.includeHistory);
  const branches = history.reduce((total, repository) => total + (repository.activity?.result.counts.branches ?? 0), 0);
  const commits = history.reduce((total, repository) => total + (repository.activity?.result.counts.commits ?? 0), 0);
  const untried = repositories.length - completed.length - failed.length;
  const retryMode = failed[0]?.includeHistory;
  const aggregateRetry = retryMode !== undefined && failed.every(repository => repository.includeHistory === retryMode);
  const disabled = busy || Boolean(read?.loading);
  return <section className={cn(cardSurface, cardPadding, 'col-span-full grid gap-1.5 text-base text-fg-secondary [overflow-wrap:anywhere]')} aria-labelledby="gitlab-sync-result-title">
    <div className={cn(cardHeading, 'mb-1.5 gap-x-3')}>
      <h2 id="gitlab-sync-result-title" className={cardTitle}>GitLab 동기화 결과</h2>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button variant="outline" type="button" disabled={disabled} onClick={onReload}>
          <RefreshCw size={15} aria-hidden="true" />동기화 결과 새로고침
        </Button>
        {aggregateRetry && <Button variant="outline" type="button" disabled={disabled}
          onClick={() => onRetry({ repositoryIds: failed.map(repository => repository.repositoryId), includeHistory: retryMode })}>
          <RefreshCw size={15} aria-hidden="true" />실패한 저장소 다시 시도
        </Button>}
      </div>
    </div>
    {read?.error && <p className={errorText} role="alert">{read.error}</p>}
    {read?.loading && !read.status && <p role="status" className="m-0">동기화 결과를 불러오는 중입니다.</p>}
    {read?.status && <p role="status" className="m-0">저장소 {completed.length}곳 동기화 완료 · {failed.length}곳 실패{untried > 0 && ` · ${untried}곳 기록 없음`}</p>}
    {history.length > 0 && <div className="text-base text-fg-secondary" role="status" aria-label="기존 개발 이력 동기화 결과">
      <p className="m-0">브랜치 {branches}개 · 커밋 {commits}개 조회</p>
    </div>}
    {repositories.length > 0 && <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2 p-0 mt-1.5" aria-label="저장소별 동기화 결과">
      {repositories.map(({ repositoryId, activity }) => {
        const result = activity?.result;
        return <li key={repositoryId}>
          <section aria-label={`저장소 ${repositoryId}`} className="h-full rounded-md border border-border-default bg-layer-1 px-3 py-2.5">
            <h3 className="m-0 flex flex-wrap items-center gap-2 text-md font-semibold text-fg-primary">저장소 {repositoryId} <span className={cn(pill, result ? pillTone[result.status === 'ok' ? 'ok' : 'error'] : pillTone.neutral)}>
              {result?.status === 'ok' ? '동기화 완료' : result?.status === 'error'
                ? result.error.stage === 'save' ? '결과 저장 실패' : `${readStage[result.error.stage]} 조회 실패`
                : '동기화 기록 없음'}
            </span></h3>
            {activity && <div className="my-1.5 text-sm text-fg-tertiary tabular-nums [&_p]:m-0">
              <p>최근 시도 <time dateTime={activity.completedAt}>{new Date(activity.completedAt).toLocaleString('ko-KR')}</time></p>
              <p>마지막 성공 {activity.lastSuccessfulAt
                ? <time dateTime={activity.lastSuccessfulAt}>{new Date(activity.lastSuccessfulAt).toLocaleString('ko-KR')}</time>
                : '기록 없음'}</p>
              <p>{activity.includeHistory ? '브랜치·커밋 포함' : 'MR·파이프라인'}</p>
            </div>}
            {result?.status === 'error' && <>
              <RepositoryReadError error={result.error} />
              {!aggregateRetry && activity && <Button variant="ghost" className="mt-1.5" type="button" disabled={disabled}
                onClick={() => onRetry({ repositoryIds: [repositoryId], includeHistory: activity.includeHistory })}>
                <RefreshCw size={14} aria-hidden="true" />저장소 {repositoryId} 다시 시도
              </Button>}
            </>}
            {result?.status === 'ok' && <>
              <RepositoryCounts counts={result.counts} />
              <ActivityCoverageNote coverage={result.coverage} />
              <HistoryLimitNote limits={result.historyLimits} />
            </>}
          </section>
        </li>;
      })}
    </ul>}
  </section>;
}

function GitlabPreview({ preview, projects, openIssue }: { preview: PreviewState; projects: Project[]; openIssue: FeatureProps['openIssue'] }) {
  return <section className={cn(cardSurface, cardPadding, 'col-span-full grid gap-1.5 text-base text-fg-secondary [overflow-wrap:anywhere]')} aria-labelledby="gitlab-preview-title">
    <div className={cn(cardHeading, 'mb-1.5')}><h2 id="gitlab-preview-title" className={cardTitle}><Search size={18} aria-hidden="true"/>GitLab 연결 미리보기</h2></div>
    {preview.state === 'loading' && <p role="status" className="m-0">입력한 설정으로 GitLab 저장소를 조회하는 중입니다.</p>}
    {preview.state === 'failed' && <p className={errorBox} role="alert">{preview.error} 작성 내용은 유지됩니다.</p>}
    {preview.state === 'ready' && <>
      <p className="m-0">현재 입력값으로 조회한 결과입니다. 지금 동기화는 저장한 설정을 사용해 조회를 마친 저장소의 연결을 저장합니다.</p>
      <div className="flex flex-wrap gap-x-4 gap-y-2 py-3 [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&_strong]:text-fg-primary [&_strong]:tabular-nums" aria-label="미리보기 집계">
        <span>조회 MR <strong>{preview.result.counts.mergeRequests}</strong></span>
        <span>조회 파이프라인 <strong>{preview.result.counts.pipelines}</strong></span>
        {preview.result.counts.branches !== undefined && <span>조회 브랜치 <strong>{preview.result.counts.branches}</strong></span>}
        {preview.result.counts.commits !== undefined && <span>조회 커밋 <strong>{preview.result.counts.commits}</strong></span>}
        <span>연결 후보가 있는 항목 <strong>{preview.result.counts.matched}</strong></span>
        <span>일치 티켓 없음 <strong>{preview.result.counts.unmatched}</strong></span>
        <span>조회 결과에서 건너뜀 <strong>{preview.result.counts.skipped}</strong></span>
      </div>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2 p-0" aria-label="저장소별 조회 결과">
        {preview.result.repositories.map(repository => {
          const route = preview.jiraRoutes.find(item => item.repositoryId === repository.projectId);
          const ambiguousKeys = repository.status === 'ok' ? repository.ambiguousKeys ?? [] : [];
          return <li key={repository.projectId}>
            <section aria-label={`저장소 ${repository.projectId}`} className="h-full rounded-md border border-border-default bg-layer-1 px-3 py-2.5">
              <h3 className="m-0 flex flex-wrap items-center gap-2 text-md font-semibold text-fg-primary">저장소 {repository.projectId} <span className={cn(pill, pillTone[repository.status === 'ok' ? 'ok' : 'error'])}>{repository.error ? `${readStage[repository.error.stage]} 조회 실패` : '조회 가능'}</span></h3>
              {route && <p className={cn(helpText, 'mt-1')}>연결 범위 {projects.find(project => project.id === route.projectId)?.name ?? route.projectId} · Jira 원본 {route.jiraInstanceKey}</p>}
              {repository.error ? <RepositoryReadError error={repository.error} /> : <>
                  <RepositoryCounts counts={repository.counts} />
                  <ActivityCoverageNote coverage={repository.coverage} />
                  {ambiguousKeys.length > 0 && <div className="mt-1.5 text-warning-fg">
                    <p className="m-0 font-semibold">여러 티켓과 일치한 키</p>
                    <ul aria-label="연결이 보류된 키" className="m-0 flex list-none flex-wrap gap-x-2 gap-y-1 p-0 [overflow-wrap:anywhere]">{ambiguousKeys.map(key => <li key={key}><code>{key}</code></li>)}</ul>
                  </div>}
                  <HistoryLimitNote limits={repository.historyLimits} />
                </>}
            </section>
          </li>;
        })}
      </ul>
      <section className="mt-4" aria-labelledby="gitlab-preview-candidates-title">
        <h3 id="gitlab-preview-candidates-title" className="m-0 text-md font-semibold text-fg-primary">티켓 연결 후보</h3>
        {preview.result.candidates.length ? <ul className="m-0 list-none p-0">
          {preview.result.candidates.map(candidate => <li key={`${candidate.projectId}:${candidate.kind}:${candidate.objectId}:${candidate.issueId}`}
            className="flex items-center justify-between gap-x-5 gap-y-2.5 border-b border-border-subtle py-2.5 max-sm:flex-col max-sm:items-start">
            <div className="min-w-0 [&>*]:block [&>*]:[overflow-wrap:anywhere]"><small className="text-fg-tertiary">저장소 {candidate.projectId} · {candidateKind[candidate.kind]} · {candidate.state}</small><strong>{candidate.title}</strong>
              {candidate.originalJiraKey && <small className="text-fg-tertiary">원본 Jira 키 <code>{candidate.originalJiraKey}</code></small>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 max-sm:justify-start"><span className={cn(pill, pillTone.neutral)}>{candidateAction[candidate.action]}</span><Button variant="link" type="button" className="h-auto p-0 text-left text-sm font-normal whitespace-normal text-fg-secondary [overflow-wrap:anywhere] hover:text-brand-fg" aria-label={`업무 ${candidate.issueKey} 열기`} onClick={() => openIssue(candidate.issueId)}>{candidate.issueKey} · {candidate.issueTitle}</Button></div>
          </li>)}
        </ul> : <p className="m-0 mt-1.5">조회한 항목에서 티켓 연결 후보를 찾지 못했습니다.</p>}
        {preview.result.candidatesTruncated && <p className={cn(helpText, 'mt-1.5')}>연결 후보 중 {preview.result.candidates.length}개를 표시합니다.</p>}
      </section>
    </>}
  </section>;
}
