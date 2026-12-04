'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { BarChart3, Bookmark, Check, Link2, LoaderCircle, Pencil, Plus, Save, SquareChartGantt, Trash2, X } from 'lucide-react';
import type { PlanningItem, Project, SavedView, SavedViewState, User, WorkflowStatus } from '../../shared/types';
import { issuePriorityLabelFilterLabels, issueViewStatusCriteria, issueViewStatusIds } from '../../shared/issue-view';
import { api, patch, post, remove } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { issuePlanningFilterLabels } from './issue-planning-filter-labels';
import { ISSUE_GITLAB_FILTER_LABELS } from './IssueGitlabSummary';
import { issueReporterFilterLabel } from './IssueReporterSelect';
import { issueStatusFilterLabel } from './IssueStatusFilter';
import { issueViewSortLabels } from './IssueViewSort';
import { JiraSavedViewDialog } from './JiraSavedViewDialog';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';

const savedViewError = 'flex w-full items-center gap-2.5 text-xs text-danger-fg';
const chip = 'max-w-full rounded-sm border border-border-subtle bg-layer-1 px-1.5 py-0.5 text-2xs whitespace-pre-wrap [overflow-wrap:anywhere] text-fg-tertiary';

type Props = {
  projectId: string;
  project?: Pick<Project, 'id' | 'key' | 'name'>;
  actorId: string;
  planningItems: readonly PlanningItem[];
  statuses: readonly WorkflowStatus[];
  users: readonly User[];
  views: SavedView[];
  selectedId: string | null;
  current: SavedViewState;
  latestConditionsPending: boolean;
  onSelect?: (id: string | null) => boolean;
  onApply: (view: SavedView) => void;
  onOpenGantt?: (viewId: string) => void;
  onOpenFieldBreakdown?: (viewId: string) => void;
  onViewsLoaded: (views: SavedView[]) => void;
  onViewsChanged: () => Promise<void>;
  notify: (message: string, kind?: 'success' | 'error') => void;
  /* Incremented by the issue toolbar's overflow menu to open the Jira filter import. */
  jiraRequest?: number;
  onJiraAvailableChange?: (available: boolean) => void;
};
type ViewEditor = { mode: 'create'; state: SavedViewState } | { mode: 'update'; state: SavedViewState; target: SavedView };

function viewState({ layout, boardGrouping, filters, sort }: SavedViewState): SavedViewState {
  const { status, statusIds, ...otherFilters } = filters;
  const statusCriteria = issueViewStatusCriteria(issueViewStatusIds({ status, statusIds }));
  return { layout, ...(layout === 'board' && boardGrouping ? { boardGrouping } : {}),
    ...(sort?.length ? { sort } : {}), filters: { ...otherFilters, ...statusCriteria } };
}

export function savedViewDefinitionKey(value: SavedViewState) {
  return JSON.stringify(viewState(value), (_name, part: unknown) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return part;
    const object = part as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]));
  });
}

export function SavedViews(props: Props) {
  return <ProjectSavedViews key={props.projectId} {...props}/>;
}

function ProjectSavedViews({projectId, project, actorId, planningItems, statuses, users, views, selectedId, current, latestConditionsPending, onSelect, onApply, onOpenGantt, onOpenFieldBreakdown, onViewsLoaded, onViewsChanged, notify, jiraRequest = 0, onJiraAvailableChange}: Props) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [workspaceRefreshFailed, setWorkspaceRefreshFailed] = useState(false);
  const [editing, setEditing] = useState<ViewEditor | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);
  const [name, setName] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  const [copyFallback, setCopyFallback] = useState<{ id: string; href: string } | null>(null);
  const selected = views.find(view => view.id === selectedId);
  const copyInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const copyRequest = useRef(0);
  const mounted = useRef(true);
  const navigationEpoch = useRef(0);
  const openViewRequest = useRef<symbol | null>(null);
  const submittedEditor = useRef<ViewEditor | null>(null);
  const savedEditor = useRef<ViewEditor | null>(null);
  const editorReload = useRef<Event | null>(null);
  const captureViewsPublisher = useEffectEvent(() => onViewsLoaded);
  const readEditor = useEffectEvent(() => {
    if (!editing || editing === savedEditor.current) return null;
    return { editing, dirty: name !== (editing.mode === 'update' ? editing.target.name : '') };
  });
  const notifyPending = useEffectEvent(() => notify('보기 저장이 끝난 뒤 이동해 주세요.', 'error'));
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const onNavigate = (event: Event) => {
      if (event.defaultPrevented) return;
      const request = openViewRequest.current;
      const editor = readEditor();
      const reloading = editorReload.current === event;
      if (editor && !reloading) {
        if (editor.editing === submittedEditor.current) {
          event.preventDefault();
          notifyPending();
          return;
        }
        if (editor.dirty && !window.confirm('저장하지 않은 업무 보기 변경을 버리고 이동할까요?')) {
          event.preventDefault();
          return;
        }
      }
      afterAcceptedNavigation(event, () => {
        if (!mounted.current) return;
        navigationEpoch.current++;
        copyRequest.current++;
        setCopyFallback(null);
        if (editor && !reloading) setEditing(current => current === editor.editing ? null : current);
        if (request && openViewRequest.current === request) openViewRequest.current = null;
      });
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      const editor = readEditor();
      if (editor && (editor.dirty || editor.editing === submittedEditor.current)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('donefac:navigate', onNavigate);
    window.addEventListener('beforeunload', onUnload);
    if (projectId && projectId !== 'all') {
      const publish = captureViewsPublisher();
      api<SavedView[]>(`/views?projectId=${encodeURIComponent(projectId)}`, {signal:controller.signal}).then(values => {
        if (!controller.signal.aborted) { publish(values); setError(''); }
      }).catch(cause => {
        if (!controller.signal.aborted) setError((cause as Error).message);
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }
    return () => {
      mounted.current = false;
      controller.abort();
      openViewRequest.current = null;
      window.removeEventListener('donefac:navigate', onNavigate);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [projectId]);
  const jiraAvailable = Boolean(project && !loading && !busy && !editing);
  const handledJiraRequest = useRef(jiraRequest);
  useEffect(() => {
    if (jiraRequest === handledJiraRequest.current) return;
    handledJiraRequest.current = jiraRequest;
    if (jiraAvailable) setJiraOpen(true);
  }, [jiraRequest, jiraAvailable]);
  useEffect(() => { onJiraAvailableChange?.(jiraAvailable); }, [jiraAvailable, onJiraAvailableChange]);
  useEffect(() => {
    if (!copyFallback || copyFallback.id !== selectedId) return;
    copyInput.current?.focus();
    copyInput.current?.select();
  }, [copyFallback, selectedId]);

  const openEditor = (mode: 'create' | 'update') => {
    if (mode === 'update' && (!selected || latestConditionsPending)) return;
    const editor: ViewEditor = mode === 'update' && selected ? { mode, state: current, target: selected } : { mode: 'create', state: current };
    setName(editor.mode === 'update' ? editor.target.name : '');
    setDialogError('');setConflicted(false);setEditing(editor);
  };
  const reload = async () => {
    const list = await api<SavedView[]>(`/views?projectId=${encodeURIComponent(projectId)}`);
    if (mounted.current) {onViewsLoaded(list);setError('');}
  };
  const refreshWorkspace = async () => {
    try {
      await onViewsChanged();
      if (mounted.current) setWorkspaceRefreshFailed(false);
      return true;
    } catch {
      if (mounted.current) setWorkspaceRefreshFailed(true);
      return false;
    }
  };
  const registerSavedView = (view: SavedView) => {
    onViewsLoaded([...views.filter(existing => existing.id !== view.id), view].sort((a, b) => a.name.localeCompare(b.name, 'ko')));
    setError('');
  };
  const acceptJiraView = async (view: SavedView) => {
    if (!mounted.current) return;
    const origin = window.location.hash;
    const navigation = navigationEpoch.current;
    setJiraOpen(false);
    registerSavedView(view);
    notify('Jira 필터를 공유 보기로 저장했습니다.');
    setBusy(true);
    try {
      await refreshWorkspace();
      if (mounted.current && origin === window.location.hash && navigation === navigationEpoch.current) {
        if (onSelect) onSelect(view.id);
        else onApply(view);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const retryWorkspace = async () => {
    if (busy) return;
    setBusy(true);
    await refreshWorkspace();
    if (mounted.current) setBusy(false);
  };
  const openSavedView = async (open: (viewId: string) => void) => {
    if (!selected || busy || openViewRequest.current) return;
    const request = Symbol('open saved view');
    const origin = window.location.hash;
    openViewRequest.current = request;
    setBusy(true);
    const ready = await refreshWorkspace();
    if (!mounted.current) return;
    setBusy(false);
    if (openViewRequest.current !== request) return;
    openViewRequest.current = null;
    if (ready && window.location.hash === origin) open(selected.id);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();if (busy || !editing || submittedEditor.current) return;setBusy(true);setDialogError('');
    submittedEditor.current = editing;
    const origin = window.location.hash;
    const navigation = navigationEpoch.current;
    try {
      const value = editing.mode === 'update'
        ? await patch<SavedView>(`/views/${encodeURIComponent(editing.target.id)}`, {
          name, ...editing.state, boardGrouping: editing.state.boardGrouping ?? null, sort: editing.state.sort ?? null, filters: {
            ...editing.state.filters, planning: editing.state.filters.planning ?? {}, gitlab: editing.state.filters.gitlab ?? null,
            priorities: editing.state.filters.priorities ?? [], labels: editing.state.filters.labels ?? {},
            assignee: editing.state.filters.assignee ?? null, reporter: editing.state.filters.reporter ?? null, statusIds: editing.state.filters.statusIds ?? [],
          }, expectedVersion: editing.target.version,
        })
        : await post<SavedView>('/views', {projectId, name, ...editing.state});
      savedEditor.current = editing;
      if (mounted.current) {
        registerSavedView(value);
        setEditing(null);notify('업무 보기를 저장했습니다.');
      }
      await refreshWorkspace();
      if (editing.mode === 'create' && mounted.current && origin === window.location.hash && navigation === navigationEpoch.current) onSelect?.(value.id);
    } catch (error) {
      if (mounted.current) {setDialogError((error as Error).message);setConflicted(editing.mode === 'update' && (error as {status?:number}).status === 409);}
    } finally {
      submittedEditor.current = null;
      if (mounted.current) setBusy(false);
    }
  };
  const deleteView = async () => {
    if (busy || !selected || !window.confirm(`“${selected.name}” 보기를 삭제할까요? 업무 데이터는 유지됩니다.`)) return;
    setBusy(true);
    const origin = window.location.hash;
    const navigation = navigationEpoch.current;
    try {
      await remove(`/views/${encodeURIComponent(selected.id)}?expectedVersion=${selected.version}`);
      if (mounted.current) {
        onViewsLoaded(views.filter(view => view.id !== selected.id));
        if (origin === window.location.hash && navigation === navigationEpoch.current) onSelect?.(null);
        notify('저장된 보기를 삭제했습니다.');
      }
      await refreshWorkspace();
    } catch (error) {
      if (mounted.current) {notify((error as Error).message,'error');await reload().catch(() => {});}
    } finally {if (mounted.current) setBusy(false);}
  };
  const copyViewLink = async (value: SavedView) => {
    const query = new URLSearchParams({ savedView: value.id });
    const address = new URL(window.location.href);
    address.search = '';
    address.hash = `/${encodeURIComponent(projectId)}/issues?${query}`;
    const href = address.href;
    const request = ++copyRequest.current;
    setCopyFallback(null);
    try {
      await navigator.clipboard.writeText(href);
      if (mounted.current && copyRequest.current === request) notify('보기 링크를 복사했습니다.');
    } catch {
      if (mounted.current && copyRequest.current === request) setCopyFallback({ id: value.id, href });
    }
  };
  const reapplySelected = () => {
    if (selected && window.dispatchEvent(new Event('donefac:navigate', {cancelable:true}))) onApply(selected);
  };
  const reloadConflicted = async () => {
    if (editing?.mode !== 'update') return;
    if (!window.confirm('입력한 보기 이름을 버리고 최신 보기 설정을 적용할까요?')) return;
    const confirmation = new Event('donefac:navigate', {cancelable:true});
    editorReload.current = confirmation;
    const accepted = window.dispatchEvent(confirmation);
    editorReload.current = null;
    if (!accepted) return;
    const origin = window.location.hash;
    // The guard records accepted navigation after the complete event dispatch.
    await Promise.resolve();
    const navigation = navigationEpoch.current;
    setBusy(true);
    try {
      const list = await api<SavedView[]>(`/views?projectId=${encodeURIComponent(projectId)}`);
      if (!mounted.current) return;
      onViewsLoaded(list);
      if (origin !== window.location.hash || navigation !== navigationEpoch.current) {setEditing(null);return;}
      const latest = list.find(view => view.id === editing.target.id);
      if (!latest) {savedEditor.current = editing;onSelect?.(null);setEditing(null);notify('이 보기는 삭제되었습니다.','error');return;}
      setEditing({ mode: 'update', state: viewState(latest), target: latest });
      setName(latest.name);onApply(latest);setConflicted(false);setDialogError('');
    } catch (cause) {
      if (mounted.current) setDialogError((cause as Error).message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const changed = selected && savedViewDefinitionKey(selected) !== savedViewDefinitionKey(current);
  const editorState = editing?.state;
  if (!projectId || projectId === 'all') return null;
  return <div className="flex flex-wrap items-center gap-2 text-xs text-fg-tertiary max-[680px]:gap-1.5">
    <div className="flex items-center gap-1.5 text-fg-tertiary"><Bookmark size={15} aria-hidden="true"/><NativeSelect aria-label="저장된 업무 보기"
      className="max-w-[250px] min-w-40 max-[680px]:max-w-[190px] max-[680px]:min-w-[140px]" disabled={loading || busy} value={selectedId ?? ''} onChange={event => {
      const id = event.target.value || null;
      if (id === selectedId) reapplySelected();
      else if (onSelect?.(id)) setCopyFallback(null);
    }}><option value="">{loading ? '보기를 불러오는 중…' : '저장된 보기 선택'}</option>{selectedId && !selected && <option value={selectedId}>열 수 없는 공유 보기</option>}{views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}</NativeSelect></div>
    {selectedId && !selected && <div className={savedViewError} role="status">
      <span>이 프로젝트에서 공유 보기를 열 수 없습니다.</span>
      <Button variant="ghost" type="button" disabled={busy} onClick={() => onSelect?.(null)}>공유 보기 해제</Button>
    </div>}
    {selected && <>
      <span className="inline-flex items-center gap-1 text-xs text-fg-tertiary max-[680px]:hidden" aria-live="polite">{latestConditionsPending ? '공유 보기 갱신됨 · 현재 조건 유지' : changed ? '조건이 변경됨' : <><Check size={12}/> 저장된 조건</>}</span>
      {(changed || latestConditionsPending) && <Button variant="ghost" type="button" disabled={busy} onClick={reapplySelected}>
        {latestConditionsPending ? '최신 보기 조건 적용' : '저장된 조건 다시 적용'}
      </Button>}
      {onOpenGantt && <Button variant="ghost" type="button" disabled={busy} onClick={() => void openSavedView(onOpenGantt)}
        title="선택한 보기의 저장된 조건과 정렬을 적용합니다."><SquareChartGantt aria-hidden="true" /> 간트에서 열기</Button>}
      {onOpenFieldBreakdown && <Button variant="ghost" type="button" disabled={busy} onClick={() => void openSavedView(onOpenFieldBreakdown)}
        title="선택한 보기의 저장된 조건으로 집계 범위를 지정합니다."><BarChart3 aria-hidden="true" /> 필드 집계에서 열기</Button>}
      <Button variant="ghost" type="button" disabled={busy} onClick={() => void copyViewLink(selected)}
        title="저장된 조건을 여는 주소를 복사합니다."><Link2 aria-hidden="true" />보기 링크 복사</Button>
      <Button variant="ghost" type="button" disabled={busy || latestConditionsPending} onClick={() => openEditor('update')}
        title={latestConditionsPending ? '최신 조건을 적용하거나 현재 조건을 새 보기로 저장하세요.' : '현재 조건으로 보기 수정'}><Pencil aria-hidden="true"/> 보기 수정</Button>
      <Button variant="ghost" size="icon" type="button" disabled={busy} onClick={deleteView} aria-label="선택한 보기 삭제"><Trash2 aria-hidden="true"/></Button>
    </>}
    {copyFallback && copyFallback.id === selected?.id && <label className="grid max-w-[420px] min-w-0 flex-[1_0_100%] gap-1">
      보기 링크 주소<Input ref={copyInput} readOnly value={copyFallback.href} onFocus={event => event.currentTarget.select()} />
    </label>}
    <Button variant="ghost" type="button" className="ml-auto max-[680px]:ml-0" disabled={loading || busy} onClick={() => openEditor('create')}><Plus aria-hidden="true"/> 현재 보기 저장</Button>
    {error && <span className={savedViewError} role="alert">{error}<Button variant="link" size="xs" type="button" className="h-auto px-0 text-fg-tertiary"
      onClick={() => reload().catch(e => notify(e.message,'error'))}>다시 불러오기</Button></span>}
    {workspaceRefreshFailed && <div className={savedViewError} role="status"><span>작업 공간의 보기 목록을 갱신하지 못했습니다.</span>
      <Button variant="link" size="xs" className="h-auto px-0 text-fg-tertiary" type="button" disabled={busy} onClick={() => void retryWorkspace()}>작업 공간 다시 불러오기</Button>
    </div>}
    {jiraOpen && project && <JiraSavedViewDialog project={project} actorId={actorId} currentLayout={current.layout} notify={notify}
      onClose={() => setJiraOpen(false)} onSaved={view => { void acceptJiraView(view); }} />}
    {editing && editorState && <Dialog open onOpenChange={open => { if (!open && !busy) setEditing(null); }}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} className="block w-[440px] p-5 sm:max-w-[calc(100%-2rem)]"
        onOpenAutoFocus={event => { event.preventDefault(); nameInput.current?.focus(); }}
        /* As before, only 닫기/취소 close the editor, so a typed view name is never dropped silently. */
        onEscapeKeyDown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
      <form onSubmit={save}>
      <div className="mb-3.5 flex items-center justify-between gap-2.5"><DialogTitle>{editing.mode === 'create' ? '업무 보기 저장' : '저장된 보기 수정'}</DialogTitle><Button type="button" variant="ghost" size="icon" disabled={busy} onClick={() => setEditing(null)} aria-label="보기 저장 닫기"><X aria-hidden="true"/></Button></div>
      <p className="m-0 text-xs text-fg-tertiary">적용된 검색어, 필터, 정렬을 {editorState.layout === 'board' ? '보드' : '목록'} 보기로 저장해 프로젝트에서 공유합니다.</p>
      <label className="my-4.5 grid gap-1.5 text-xs font-medium text-fg-tertiary">보기 이름<Input ref={nameInput} aria-label="보기 이름" value={name} onChange={event => setName(event.target.value)} disabled={busy} required maxLength={80} placeholder="예: 이번 주 검토할 업무"/></label>
      <div className="mt-3 mb-4.5 flex flex-wrap gap-1.5"><span className={chip}>{editorState.layout === 'board' ? '보드' : '목록'}</span>{editorState.boardGrouping === 'assignee' && <span className={chip}>담당자별</span>}<span className={chip}>{issueStatusFilterLabel(editorState.filters, statuses) ?? '모든 상태'}</span>{editorState.filters.query && <span className={chip}>검색: {editorState.filters.query}</span>}{editorState.filters.type !== 'all' && <span className={chip}>유형: {editorState.filters.type}</span>}{editorState.filters.fieldFilter && <span className={chip}>사용자 정의 필드 {editorState.filters.fieldFilter.rules.length}개</span>}
        {issuePlanningFilterLabels(editorState.filters.planning, planningItems).map(label => <span key={label} className={chip}>{label}</span>)}
        {editorState.filters.assignee?.kind === 'current-user' && <span className={chip}>담당자 · 현재 사용자</span>}
        {editorState.filters.reporter && <span className={chip}>{issueReporterFilterLabel(editorState.filters.reporter, users)}</span>}
        {editorState.filters.gitlab && <span className={chip}>{ISSUE_GITLAB_FILTER_LABELS[editorState.filters.gitlab]}</span>}
        {issuePriorityLabelFilterLabels(editorState.filters).map(label => <span key={label} className={chip}>{label}</span>)}
        {editorState.sort?.length ? <span className={chip}>정렬 · {issueViewSortLabels(editorState.sort).join(' → ')}</span> : null}
      </div>
      {dialogError && <p className="text-sm text-danger-fg" role="alert">{dialogError}</p>}
      {conflicted && <Button type="button" variant="outline" disabled={busy} onClick={() => void reloadConflicted()}>최신 보기 불러오기</Button>}
      <div className="mt-6 flex justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>취소</Button><Button type="submit" disabled={busy || conflicted || !name.trim()}>{busy ? <LoaderCircle className="animate-spin"/> : <Save/>} 저장</Button></div>
      </form>
      </DialogContent>
    </Dialog>}
  </div>;
}
