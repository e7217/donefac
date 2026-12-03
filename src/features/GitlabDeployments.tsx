'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, ExternalLink, RefreshCw, Rocket, Search } from 'lucide-react';
import { isGitlabDeploymentEnvironment, MAX_GITLAB_DEPLOYMENT_ENVIRONMENT_LENGTH } from '../../shared/automation';
import { gitlabObjectSha } from '../../shared/gitlab-links';
import { GITLAB_DEPLOYMENT_STATES, type GitlabDeployment, type GitlabDeploymentFilters, type GitlabDeploymentPage, type GitlabDeploymentSyncAttempt,
  type GitlabDeploymentSyncResult, type GitlabLink, type GitlabSettings, type GitlabSyncStatus } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { DEFAULT_GITLAB_DEPLOYMENT_VIEW, type ChangeGitlabDeploymentView, type GitlabDeploymentListing, type GitlabDeploymentView } from '../lib/gitlab-deployment-route';
import { gitlabActivityUrl } from './GitlabActivity';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { cardPadding, cardSurface, errorText } from './gitlab-ui-classes';

const deploymentHint = 'm-0 text-sm text-fg-secondary [overflow-wrap:anywhere]';
const filterLabel = 'grid min-w-0 flex-[1_1_130px] gap-1 text-sm text-fg-secondary [&_input]:font-normal [&_select]:font-normal';
const headingClass = 'm-0 mr-auto flex min-w-0 items-center gap-2 font-semibold';

export const gitlabDeploymentStatusLabels: Record<GitlabDeployment['status'], string> = {
  blocked: '차단됨',
  created: '대기 중',
  running: '실행 중',
  success: '성공',
  failed: '실패',
  canceled: '취소됨',
  skipped: '건너뜀',
};

const tierLabels: ReadonlyMap<string, string> = new Map([
  ['production', '프로덕션'], ['staging', '스테이징'], ['testing', '테스트'], ['development', '개발'], ['other', '기타'],
]);

type DeploymentRequest = { offset: number; filters: GitlabDeploymentFilters; refresh: number };
type DeploymentResponse = { scope: string; request: DeploymentRequest; links?: readonly GitlabLink[] } &
  ({ page: GitlabDeploymentPage } | { error: string });
type SyncState = { pending: boolean; receipt?: GitlabDeploymentSyncResult; previousCompletedAt?: string; error?: string };
type DeploymentReviewAction = {
  disabled: boolean;
  pendingKey?: string;
  check: (deployment: GitlabDeployment, trigger: HTMLButtonElement, refreshPage: () => void) => void;
};

export function gitlabDeploymentKey({ instance, repositoryId, deploymentId }: GitlabDeployment) {
  return `${instance}:${repositoryId}:${deploymentId}`;
}

export function deploymentSource({ jobUrl, projectUrl, sha }: GitlabDeployment) {
  const project = gitlabActivityUrl(projectUrl, 'commit');
  if (!project || project.search || project.hash) return null;
  const repositoryPath = project.pathname.replace(/\/+$/u, '');
  const job = gitlabActivityUrl(jobUrl, 'commit');
  const jobPrefix = `${repositoryPath}/-/jobs/`;
  if (job && job.origin === project.origin && !job.search && !job.hash && job.pathname.startsWith(jobPrefix) &&
      /^[1-9]\d*$/u.test(job.pathname.slice(jobPrefix.length))) {
    return { href: job.href, label: 'GitLab 작업 열기' };
  }
  const commit = gitlabObjectSha(sha);
  if (!commit) return null;
  project.pathname = `${repositoryPath}/-/commit/${commit}`;
  return { href: project.href, label: 'GitLab 커밋 열기' };
}

function DeploymentRow({ deployment, showRepository, review, refreshPage }: {
  deployment: GitlabDeployment;
  showRepository: boolean;
  review?: DeploymentReviewAction;
  refreshPage: () => void;
}) {
  const source = deploymentSource(deployment);
  const { deploymentId, environment, environmentTier, repositoryId, status, changedAt, sha, mergeRequests } = deployment;
  const tier = environmentTier && environmentTier !== environment.toLowerCase() ? tierLabels.get(environmentTier) : undefined;
  return <li className="group/deployment grid min-w-0 gap-1 border-t border-border-subtle px-3 py-2.5 first:border-t-0" data-deployment-id={deploymentId} data-deployment-status={status}>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
      <strong className="text-base">{environment}</strong>
      {tier && <span className="text-sm text-fg-secondary">{tier}</span>}
      <span className="ml-auto rounded-sm bg-layer-2 px-1.5 py-0.5 text-xs font-semibold text-fg-secondary group-data-[deployment-status=success]/deployment:bg-success-subtle group-data-[deployment-status=success]/deployment:text-success-fg group-data-[deployment-status=failed]/deployment:bg-danger-subtle group-data-[deployment-status=failed]/deployment:text-danger-fg group-data-[deployment-status=blocked]/deployment:bg-danger-subtle group-data-[deployment-status=blocked]/deployment:text-danger-fg">{gitlabDeploymentStatusLabels[status]}</span>
    </div>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-fg-secondary [overflow-wrap:anywhere]">
      {showRepository && <span>저장소 #{repositoryId}</span>}
      <time dateTime={changedAt}>{new Date(changedAt).toLocaleString('ko-KR')}</time>
      <code title={sha}>{sha.slice(0, 12)}</code>
      {deployment.source === 'sync' && <span>GitLab 동기화</span>}
      {mergeRequests && mergeRequests.length > 0 && <span>포함 MR {mergeRequests.length}개</span>}
    </div>
    {source && <a className="inline-flex items-center gap-1.5 justify-self-start text-sm text-fg-primary underline" href={source.href} target="_blank" rel="noopener noreferrer">
      {source.label}<ExternalLink size={13} aria-hidden="true" />
    </a>}
    {review && <Button variant="outline" className="justify-self-start aria-disabled:cursor-default aria-disabled:opacity-55" type="button" aria-disabled={review.disabled}
      onClick={event => { if (!review.disabled) review.check(deployment, event.currentTarget, refreshPage); }}>
      {review.pendingKey === gitlabDeploymentKey(deployment) ? '배포 확인 중…' : '이 배포로 상태 검토'}
    </Button>}
  </li>;
}

const deploymentSyncFailureLabels: Record<NonNullable<GitlabDeploymentSyncAttempt['error']>['stage'], string> = {
  deployments: '배포 조회 실패',
  'deployment-merge-requests': '포함 MR 조회 실패',
  save: '결과 저장 실패',
};

function knownDeploymentFailure(cause: ApiError): GitlabDeploymentSyncAttempt['error'] {
  const details = cause.details;
  if (cause.status !== 502 || !details || typeof details !== 'object') return null;
  const { stage, httpStatus, reason } = details as { stage?: unknown; httpStatus?: unknown; reason?: unknown };
  if (stage !== 'project' && stage !== 'deployments' && stage !== 'deployment-merge-requests' && stage !== 'save') return null;
  if ((httpStatus !== null && typeof httpStatus !== 'number') || typeof reason !== 'string') return null;
  return { stage: stage === 'project' ? 'deployments' : stage, httpStatus, message: reason };
}

function DeploymentSync({ repositoryId, settingsVersion, attempt, statusAvailable, refreshPage, onSyncSettled }: {
  repositoryId: number;
  settingsVersion: number;
  attempt: GitlabDeploymentSyncAttempt | null;
  statusAvailable: boolean;
  refreshPage: () => void;
  onSyncSettled: () => Promise<GitlabSyncStatus | null>;
}) {
  const [state, setState] = useState<SyncState | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);

  async function syncDeployments() {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setState({ pending: true });
    let confirmed: GitlabDeploymentSyncResult | undefined;
    let error: string | undefined;
    let knownFailure: GitlabDeploymentSyncAttempt['error'] = null;
    try {
      const result = await api<GitlabDeploymentSyncResult>('/integrations/gitlab/deployments/sync', {
        method: 'POST',
        body: JSON.stringify({ repositoryId, expectedVersion: settingsVersion }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result?.repositoryId !== repositoryId || result.settingsVersion !== settingsVersion) {
        throw new Error('이 저장소의 배포 동기화 결과를 확인하지 못했습니다.');
      }
      confirmed = result;
      refreshPage();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError) knownFailure = knownDeploymentFailure(cause);
      if (cause instanceof ApiError && (cause.status < 500 || knownFailure)) error = cause.message;
      else {
        error = 'GitLab 배포 동기화 응답을 확인하지 못했습니다. 서버에 저장된 최근 결과를 확인해 주세요.';
        refreshPage();
      }
    } finally {
      if (!controller.signal.aborted) {
        const status = await onSyncSettled();
        const latest = status?.repositories.find(repository => repository.repositoryId === repositoryId)?.deployments;
        const shownFailure = knownFailure && latest?.error?.stage === knownFailure.stage &&
          latest.error.httpStatus === knownFailure.httpStatus && latest.error.message === knownFailure.message;
        if (!controller.signal.aborted) setState({ pending: false, error: shownFailure ? undefined : error,
          receipt: latest ? undefined : confirmed, previousCompletedAt: attempt?.completedAt });
      }
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  }

  const receipt = attempt?.completedAt === state?.previousCompletedAt ? state?.receipt : undefined;
  const persisted = receipt ? null : attempt;
  const result = receipt ?? persisted?.result;
  return <div className="grid min-w-0 justify-items-start gap-1.5 [&_p]:m-0">
    <Button className="aria-disabled:cursor-default aria-disabled:opacity-55" variant="outline" type="button" aria-disabled={state?.pending ?? false} onClick={() => void syncDeployments()}>
      <Download size={14} aria-hidden="true" />배포 이력 동기화
    </Button>
    {state?.pending && <p className={deploymentHint} role="status">GitLab에서 배포 이력을 읽고 있습니다.</p>}
    {state?.error && <p className={errorText} role="alert">{state.error}</p>}
    {(persisted || result) && <div className="text-sm text-fg-secondary [overflow-wrap:anywhere] [&_p+p]:mt-0.5" role="status" aria-label="배포 이력 동기화 결과">
      {persisted && <div className="mb-1 text-fg-tertiary tabular-nums">
        <p>최근 시도 <time dateTime={persisted.completedAt}>{new Date(persisted.completedAt).toLocaleString('ko-KR')}</time></p>
        <p>마지막 성공 {persisted.lastSuccessfulAt
          ? <time dateTime={persisted.lastSuccessfulAt}>{new Date(persisted.lastSuccessfulAt).toLocaleString('ko-KR')}</time>
          : '기록 없음'}</p>
      </div>}
      {persisted?.status === 'error' && <div className={errorText}>
        <strong>{deploymentSyncFailureLabels[persisted.error.stage]}</strong>
        <p>{persisted.error.message}</p>
      </div>}
      {result && <>
        <p>배포 {result.deploymentsRead}건 조회 · {result.deploymentsStored}건 반영 · 포함 MR {result.mergeRequestsStored}건 반영</p>
        {result.deploymentLimitReached && <p>배포 조회 한도에 도달했습니다.</p>}
        {result.associationUnavailable > 0 && <p>포함 MR을 조회하지 못한 배포 {result.associationUnavailable}건</p>}
        {result.associationLimited > 0 && <p>포함 MR 조회 한도에 도달한 배포 {result.associationLimited}건</p>}
      </>}
    </div>}
    {statusAvailable && !persisted && !result && !state?.pending && <p className={deploymentHint}>배포 이력 동기화 기록이 없습니다.</p>}
  </div>;
}

function DeploymentHistory({ path, repositoryId, settingsVersion, links, heading, description, empty, onRefresh, renderSyncControl, review,
  listing, onChangeListing }: {
  path: string;
  repositoryId?: number;
  settingsVersion?: number;
  links?: readonly GitlabLink[];
  heading: ReactNode;
  description: string;
  empty: string;
  onRefresh?: () => void;
  renderSyncControl?: (refreshPage: () => void) => ReactNode;
  review?: DeploymentReviewAction;
  listing?: GitlabDeploymentListing;
  onChangeListing?: (listing: GitlabDeploymentListing, mode: 'push' | 'replace') => void;
}) {
  const scope = JSON.stringify([path, repositoryId, settingsVersion]);
  const [localListing, setLocalListing] = useState<GitlabDeploymentListing>(DEFAULT_GITLAB_DEPLOYMENT_VIEW);
  const { environment: appliedEnvironment, status: appliedStatus, offset } = listing ?? localListing;
  const filters = useMemo<GitlabDeploymentFilters>(() => ({ environment: appliedEnvironment, status: appliedStatus }), [appliedEnvironment, appliedStatus]);
  const [refresh, setRefresh] = useState(0);
  const request = useMemo<DeploymentRequest>(() => ({ offset, filters, refresh }), [offset, filters, refresh]);
  const [input, setInput] = useState({ source: filters, environment: appliedEnvironment ?? '', status: appliedStatus, invalid: false });
  if (input.source !== filters) setInput({ source: filters, environment: appliedEnvironment ?? '', status: appliedStatus, invalid: false });
  const { environment, status, invalid: environmentInvalid } = input;
  const environmentInput = useRef<HTMLInputElement>(null);
  const [response, setResponse] = useState<DeploymentResponse | null>(null);
  const current = response?.scope === scope && response.request.filters === filters ? response : null;
  const pending = current?.request !== request || current.links !== links;
  const page = current && 'page' in current ? current.page : null;
  const error = !pending && current && 'error' in current ? current.error : '';
  const filtered = Boolean(appliedEnvironment || appliedStatus);
  const changeListing = useCallback((next: GitlabDeploymentListing, mode: 'push' | 'replace') => {
    if (onChangeListing) onChangeListing(next, mode);
    else setLocalListing(current => mode === 'push' || current === localListing ? next : current);
  }, [localListing, onChangeListing]);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(repositoryId === undefined ? {} : { repositoryId: String(repositoryId) });
    query.set('offset', String(request.offset));
    if (request.filters.environment) query.set('environment', request.filters.environment);
    if (request.filters.status) query.set('status', request.filters.status);
    void api<GitlabDeploymentPage>(`${path}?${query}`, { cache: 'no-store', signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return;
      if (request.offset > 0 && page.offset === request.offset && page.offset >= page.total && page.limit > 0) {
        const lastOffset = Math.max(0, Math.floor((page.total - 1) / page.limit) * page.limit);
        changeListing({ ...request.filters, offset: lastOffset }, 'replace');
        return;
      }
      setResponse({ scope, request, links, page });
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setResponse({ scope, request, links, error: cause instanceof Error ? cause.message : 'GitLab 배포 기록을 불러오지 못했습니다.' });
      }
    });
    return () => controller.abort();
  }, [path, repositoryId, request, links, scope, changeListing]);

  const previousOffset = page ? Math.max(0, page.offset - page.limit) : 0;
  const previousAvailable = Boolean(page?.offset);
  const nextAvailable = Boolean(page && page.offset + page.limit < page.total);
  function browse(offset: number) {
    if (!pending) changeListing({ ...filters, offset }, 'push');
  }
  function refreshPage() {
    setRefresh(current => current + 1);
  }

  return <>
    <div className="flex flex-wrap items-center gap-2">
      {heading}
      <Button className="aria-disabled:cursor-default aria-disabled:opacity-55" variant="ghost" type="button" aria-disabled={pending} onClick={() => {
        if (pending) return;
        refreshPage();
        onRefresh?.();
      }}>
        <RefreshCw size={14} aria-hidden="true" />배포 새로고침
      </Button>
    </div>
    <p className={deploymentHint}>{description}</p>
    {renderSyncControl?.(refreshPage)}
    <form className="flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1.5" onSubmit={event => {
      event.preventDefault();
      const name = environment.trim();
      if (name && !isGitlabDeploymentEnvironment(name)) {
        setInput({ ...input, invalid: true });
        return;
      }
      setInput({ ...input, environment: name, invalid: false });
      if (offset === 0 && appliedEnvironment === (name || undefined) && appliedStatus === status) refreshPage();
      else changeListing({ offset: 0, environment: name || undefined, status }, 'push');
    }}>
      <label className={filterLabel}>배포 환경
        <Input ref={environmentInput} type="search" value={environment} maxLength={MAX_GITLAB_DEPLOYMENT_ENVIRONMENT_LENGTH}
          placeholder="환경 이름 일부" aria-invalid={environmentInvalid || undefined}
          onChange={event => setInput({ ...input, environment: event.currentTarget.value, invalid: false })} />
      </label>
      <label className={filterLabel}>배포 상태
        <NativeSelect wrapperClassName="w-full" value={status ?? ''} onChange={event => {
          const value = event.currentTarget.value;
          setInput({ ...input, status: GITLAB_DEPLOYMENT_STATES.find(candidate => candidate === value) });
        }}>
          <option value="">전체 상태</option>
          {GITLAB_DEPLOYMENT_STATES.map(value => <option key={value} value={value}>{gitlabDeploymentStatusLabels[value]}</option>)}
        </NativeSelect>
      </label>
      <Button variant="outline" type="submit"><Search size={14} aria-hidden="true" />배포 검색</Button>
      {(filtered || environment || status) && <Button variant="ghost" type="button" onClick={() => {
        setInput({ source: filters, environment: '', status: undefined, invalid: false });
        if (filtered) changeListing({ offset: 0 }, 'push');
        environmentInput.current?.focus();
      }}>배포 필터 초기화</Button>}
      {environmentInvalid && <p className={cn(errorText, 'basis-full')} role="alert">배포 환경 이름을 확인해 주세요.</p>}
    </form>
    {pending && <p className={deploymentHint} role="status">배포 기록을 불러오는 중입니다.</p>}
    <div className="grid min-w-0 gap-2" aria-busy={pending}>
      {error && <p className={errorText} role="alert">{error}</p>}
      {page && page.items.length > 0 && <ul className="m-0 grid min-w-0 list-none rounded-md border border-border-default p-0" role="list" aria-label="GitLab 배포 목록">
        {page.items.map(deployment => <DeploymentRow key={gitlabDeploymentKey(deployment)}
          deployment={deployment} showRepository={repositoryId === undefined} review={review} refreshPage={refreshPage} />)}
      </ul>}
      {!pending && page && page.items.length === 0 && <p className={deploymentHint} role="status">
        {filtered ? '조건에 맞는 GitLab 배포가 없습니다.' : empty}
      </p>}
      {page && (previousAvailable || nextAvailable) && <nav className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-fg-secondary" aria-label="GitLab 배포 페이지">
        <Button className="aria-disabled:cursor-default aria-disabled:opacity-55" variant="ghost" type="button" aria-disabled={pending || !previousAvailable} onClick={() => { if (previousAvailable) browse(previousOffset); }}>이전 배포</Button>
        <span>{page.items.length ? `${page.offset + 1}–${page.offset + page.items.length} / ${page.total}` : `0 / ${page.total}`}</span>
        <Button className="aria-disabled:cursor-default aria-disabled:opacity-55" variant="ghost" type="button" aria-disabled={pending || !nextAvailable} onClick={() => { if (nextAvailable) browse(page.offset + page.limit); }}>다음 배포</Button>
      </nav>}
    </div>
  </>;
}

export function IssueGitlabDeployments({ issueId, links, review }: {
  issueId: string;
  links: readonly GitlabLink[];
  review: DeploymentReviewAction;
}) {
  const headingId = useId();
  return <section className="mt-3.5 grid min-w-0 gap-2 border-t border-border-subtle pt-3.5" aria-labelledby={headingId}>
    <DeploymentHistory key={issueId} path={`/issues/${encodeURIComponent(issueId)}/gitlab-deployments`} links={links}
      heading={<h4 id={headingId} className={cn(headingClass, 'text-md')}><Rocket size={16} aria-hidden="true" />연결된 GitLab 배포</h4>}
      description="업무에 연결된 커밋 또는 GitLab이 배포에 포함됐다고 확인한 MR의 기록입니다."
      empty="이 업무에서 확인된 GitLab 배포가 없습니다." review={review} />
  </section>;
}

export function RepositoryGitlabDeployments({ settings, syncStatus, onSyncSettled, view, onChangeView }: {
  settings: GitlabSettings;
  syncStatus: GitlabSyncStatus | null;
  onSyncSettled: () => Promise<GitlabSyncStatus | null>;
  view: GitlabDeploymentView;
  onChangeView: ChangeGitlabDeploymentView;
}) {
  const headingId = useId();
  const { projectIds, version, baseUrl } = settings;
  const repositoryId = projectIds.find(id => id === view.repositoryId) ?? projectIds[0];
  const unavailableRepository = view.repositoryId !== undefined && view.repositoryId !== repositoryId;
  useEffect(() => {
    if (baseUrl && repositoryId !== undefined && unavailableRepository) onChangeView({ ...view, repositoryId, offset: 0 }, 'replace', view);
  }, [baseUrl, onChangeView, repositoryId, unavailableRepository, view]);
  const changeListing = useCallback((listing: GitlabDeploymentListing, mode: 'push' | 'replace') => {
    onChangeView({ ...listing, repositoryId }, mode, view);
  }, [onChangeView, repositoryId, view]);
  if (!baseUrl || repositoryId === undefined) return null;
  const attempt = syncStatus?.repositories.find(repository => repository.repositoryId === repositoryId)?.deployments ?? null;
  return <section className={cn(cardSurface, cardPadding, 'mb-6 grid gap-2 text-base')} aria-labelledby={headingId}>
    <DeploymentHistory path="/integrations/gitlab/deployments" repositoryId={repositoryId} settingsVersion={version}
      listing={unavailableRepository ? { ...view, offset: 0 } : view} onChangeListing={changeListing}
      heading={<><h2 id={headingId} className={cn(headingClass, 'text-lg')}><Rocket size={18} aria-hidden="true" />GitLab 배포 기록</h2>
        <label className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-secondary">배포 저장소
          <NativeSelect wrapperClassName="max-w-full" value={repositoryId} onChange={event => onChangeView({
            ...view, repositoryId: Number(event.currentTarget.value), offset: 0,
          }, 'push')}>
            {projectIds.map(id => <option key={id} value={id}>저장소 #{id}</option>)}
          </NativeSelect>
        </label></>}
      description="선택한 저장소의 배포 웹훅과 GitLab에서 동기화한 배포를 확인합니다."
      onRefresh={() => void onSyncSettled()}
      renderSyncControl={refreshPage => <DeploymentSync key={`${baseUrl}:${version}:${repositoryId}`} repositoryId={repositoryId}
        settingsVersion={version} attempt={attempt} statusAvailable={syncStatus !== null} refreshPage={refreshPage} onSyncSettled={onSyncSettled} />}
      empty="이 저장소에 저장된 GitLab 배포가 없습니다." />
  </section>;
}
