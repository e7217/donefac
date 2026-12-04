'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, FileText, ListTodo, MessageSquare, Paperclip, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import type { FeatureProps, TrashEntrySummary, TrashItemPage, TrashItemSummary, TrashItemType, TrashPage, TrashResourceType, TrashRestoreResult } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import './trash.css';

const filterLabelClass = 'grid min-w-0 gap-1.5 text-sm font-semibold text-fg-secondary max-[680px]:flex-[1_1_120px]';

type Criteria = {
  resourceType: TrashResourceType | TrashItemType | 'all';
  scope: 'all' | 'project' | 'common';
  projectId: string;
  offset: number;
};
type TrashEntry = TrashEntrySummary | TrashItemSummary;
type ListedPage = Omit<TrashPage, 'items'> & { items: TrashEntry[] };
type Result = { entry: TrashEntry; restored: TrashRestoreResult | TrashItemSummary | null };
const resourceLabels = { issue: '업무', document: '문서' } as const;
const itemLabels = { comment: '댓글', attachment: '첨부파일' } as const;
const icons = { issue: ListTodo, document: FileText, comment: MessageSquare, attachment: Paperclip };
const timestamp = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const isItem = (entry: TrashEntry): entry is TrashItemSummary => 'itemType' in entry;

export function Trash(props: FeatureProps) {
  return <TrashList key={`${props.actorId}:${props.projectId}`} {...props} />;
}

function TrashList({ data, projectId, actorId, refresh, openIssue, openDocument }: FeatureProps) {
  const [criteria, setCriteria] = useState<Criteria>({ resourceType: 'all', scope: 'all', projectId, offset: 0 });
  const [page, setPage] = useState<ListedPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [actionError, setActionError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [pending, setPending] = useState(false);
  const listRequest = useRef<AbortController | null>(null);
  const actionRequest = useRef<AbortController | null>(null);
  const announcement = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setLoading(true);
    setListError('');
    const query = new URLSearchParams({ scope: criteria.scope, offset: String(criteria.offset) });
    const itemType = criteria.resourceType === 'comment' || criteria.resourceType === 'attachment' ? criteria.resourceType : null;
    if (itemType) query.set('itemType', itemType);
    else if (criteria.resourceType !== 'all') query.set('resourceType', criteria.resourceType);
    if (criteria.scope === 'project') query.set('projectId', criteria.projectId);
    try {
      const next = await api<TrashPage | TrashItemPage>(`/trash${itemType ? '/items' : ''}?${query}`, { signal: request.signal, headers: { 'X-Actor-Id': actorId } });
      if (request.signal.aborted) return;
      if (criteria.offset && criteria.offset >= next.total) {
        const offset = Math.max(0, Math.floor((next.total - 1) / next.limit) * next.limit);
        setCriteria(value => ({ ...value, offset }));
      } else setPage(next);
    } catch (error) {
      if (!request.signal.aborted) setListError(message(error, '휴지통을 불러오지 못했습니다.'));
    } finally {
      if (!request.signal.aborted) setLoading(false);
      if (listRequest.current === request) listRequest.current = null;
    }
  }, [actorId, criteria]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => { clearTimeout(timer); listRequest.current?.abort(); };
  }, [load]);
  useEffect(() => {
    const changed = () => { if (!actionRequest.current) void load(); };
    window.addEventListener('donefac:trash-changed', changed);
    return () => window.removeEventListener('donefac:trash-changed', changed);
  }, [load]);
  useEffect(() => () => actionRequest.current?.abort(), []);
  useEffect(() => { if (result) announcement.current?.focus(); }, [result]);

  function filter(next: Partial<Criteria>) {
    listRequest.current?.abort();
    setPage(null);
    setLoading(true);
    setListError('');
    setActionError('');
    setCriteria(previous => ({ ...previous, offset: 0, ...next }));
  }

  async function refreshWorkspace(request: AbortController) {
    try { await refresh(); }
    catch (error) {
      if (!request.signal.aborted) setRefreshError(message(error, '워크스페이스를 불러오지 못했습니다.'));
    }
  }

  async function retryRefresh() {
    if (actionRequest.current) return;
    const request = new AbortController();
    actionRequest.current = request;
    setPending(true);
    setRefreshError('');
    await refreshWorkspace(request);
    actionRequest.current = null;
    if (!request.signal.aborted) setPending(false);
  }

  async function change(entry: TrashEntry, action: 'restore' | 'purge') {
    if (actionRequest.current) return;
    if (action === 'restore' && isItem(entry) && !entry.ownerAvailable) return;
    if (action === 'purge') {
      const related = isItem(entry) ? '' : ' 이 항목의 댓글과 첨부파일도 함께 지웁니다.';
      if (!window.confirm(`“${entry.title}” 항목을 영구 삭제할까요?${related} 이 작업은 되돌릴 수 없습니다.`)) return;
    }
    const request = new AbortController();
    actionRequest.current = request;
    setPending(true);
    setResult(null);
    setRefreshError('');
    setActionError('');
    const path = `/trash${isItem(entry) ? '/items' : ''}/${encodeURIComponent(entry.id)}`;
    const options = { signal: request.signal, headers: { 'X-Actor-Id': actorId } };
    try {
      let restored: Result['restored'] = null;
      if (action === 'restore') restored = await api<NonNullable<Result['restored']>>(`${path}/restore`, { ...options, method: 'POST', body: '{}' });
      else await api(path, { ...options, method: 'DELETE' });
      if (request.signal.aborted) return;
      setPage(previous => previous && { ...previous, total: Math.max(0, previous.total - 1), items: previous.items.filter(item => item.id !== entry.id) });
      setResult({ entry, restored });
      window.dispatchEvent(new Event('donefac:trash-changed'));
      const reloading = load();
      if (restored) await refreshWorkspace(request);
      await reloading;
    } catch (error) {
      if (request.signal.aborted) return;
      setActionError(message(error, '휴지통 항목을 처리하지 못했습니다.'));
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) await load();
    } finally {
      if (actionRequest.current === request) actionRequest.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  }

  const restored = result?.restored;
  const restoredOwner = restored && ('itemType' in restored
    ? { type: restored.ownerType, id: restored.ownerId, label: `원래 ${resourceLabels[restored.ownerType]} 열기` }
    : { type: restored.resourceType, id: restored.resourceId, label: `복원한 ${resourceLabels[restored.resourceType]} 열기` });
  const ready = restoredOwner && (restoredOwner.type === 'issue' ? data.issues : data.documents)
    .some(item => item.id === restoredOwner.id);
  const subject = result && (isItem(result.entry) ? `${itemLabels[result.entry.itemType]}을` : `${resourceLabels[result.entry.resourceType]}를`);
  const warnings = restored && 'warnings' in restored ? restored.warnings : [];
  const count = page ? `${page.total.toLocaleString('ko-KR')}개` : '';

  return (
    <section className="page trash-page" aria-labelledby="trash-heading">
      <header className="trash-heading flex justify-end">
        <h1 id="trash-heading" className="sr-only">휴지통</h1>
        <Button variant="ghost" type="button" disabled={pending || loading} onClick={() => void load()} aria-label="휴지통 새로고침">
          <RefreshCw aria-hidden="true" /> 새로고침
        </Button>
      </header>

      <div className="mb-4 flex flex-wrap gap-3">
        <label className={filterLabelClass}>항목 종류
          <NativeSelect wrapperClassName="max-w-full max-[680px]:w-full" value={criteria.resourceType} disabled={pending}
            onChange={event => filter({ resourceType: event.target.value as Criteria['resourceType'] })}>
            <NativeSelectOption value="all">전체 업무·문서</NativeSelectOption><NativeSelectOption value="issue">업무</NativeSelectOption><NativeSelectOption value="document">문서</NativeSelectOption>
            <NativeSelectOption value="comment">댓글</NativeSelectOption><NativeSelectOption value="attachment">첨부파일</NativeSelectOption>
          </NativeSelect>
        </label>
        <label className={filterLabelClass}>휴지통 범위
          <NativeSelect wrapperClassName="max-w-full max-[680px]:w-full" value={criteria.scope} disabled={pending}
            onChange={event => filter({ scope: event.target.value as Criteria['scope'], projectId: criteria.projectId || data.projects[0]?.id || '' })}>
            <NativeSelectOption value="all">전체 워크스페이스</NativeSelectOption>
            <NativeSelectOption value="project" disabled={!data.projects.length}>프로젝트</NativeSelectOption>
            <NativeSelectOption value="common">공통 문서</NativeSelectOption>
          </NativeSelect>
        </label>
        {criteria.scope === 'project' && <label className={filterLabelClass}>프로젝트
          <NativeSelect wrapperClassName="max-w-full max-[680px]:w-full" value={criteria.projectId} disabled={pending}
            onChange={event => filter({ projectId: event.target.value })}>
            {data.projects.map(project => <NativeSelectOption key={project.id} value={project.id}>{project.name}</NativeSelectOption>)}
          </NativeSelect>
        </label>}
      </div>

      {actionError && <p className="trash-error" role="alert">{actionError}</p>}
      {result && <div className="trash-result" tabIndex={-1} ref={announcement}>
        <div role="status">{subject} {result.restored ? '복원했습니다.' : '영구 삭제했습니다.'} <strong>{result.entry.title}</strong></div>
        {!!warnings.length && <ul className="trash-warnings">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        {restoredOwner && <Button variant="secondary" type="button" disabled={pending || !ready}
          onClick={() => restoredOwner.type === 'issue' ? openIssue(restoredOwner.id) : openDocument(restoredOwner.id)}>
          {restoredOwner.label} <ArrowUpRight aria-hidden="true" />
        </Button>}
        {refreshError && <><p className="trash-error" role="alert">{refreshError}</p><Button variant="outline" type="button" disabled={pending} onClick={() => void retryRefresh()}>워크스페이스 다시 불러오기</Button></>}
      </div>}

      <Card className="trash-list gap-0 py-0" aria-busy={loading || pending}>
        {listError && <p className="trash-error" role="alert">{listError}</p>}
        {!page && loading && <p className="trash-empty">휴지통을 불러오는 중입니다.</p>}
        {page && <>
          {page.items.length === 0 && !loading && <div className="trash-empty"><p>이 범위의 휴지통이 비어 있습니다.</p></div>}
          <ul className="trash-entries" aria-label="휴지통 항목">
            {page.items.map(entry => {
              const child = isItem(entry);
              const Icon = icons[child ? entry.itemType : entry.resourceType];
              const label = child ? itemLabels[entry.itemType] : resourceLabels[entry.resourceType];
              const issueKey = child ? null : entry.issueKey;
              const blocked = child && !entry.ownerAvailable;
              const project = entry.projectId === null ? '공통 문서' : data.projects.find(item => item.id === entry.projectId)?.name ?? '프로젝트';
              const person = data.users.find(user => user.id === entry.deletedById)?.name ?? '팀원';
              return <li key={entry.id} className="trash-entry">
                <span className="trash-entry-icon"><Icon size={18} aria-hidden="true" /></span>
                <div className="trash-entry-content">
                  <h2>{issueKey && <span className="trash-entry-key">{issueKey} </span>}{entry.title}</h2>
                  {child && <p className="trash-entry-owner"><span>원래 {resourceLabels[entry.ownerType]} · {entry.ownerIssueKey && `${entry.ownerIssueKey} `}{entry.ownerTitle}</span></p>}
                  <p><span>{label} · {project}{child && entry.versionCount !== null && ` · 버전 ${entry.versionCount}개`}</span><span>{person} · <time dateTime={entry.deletedAt}>{timestamp.format(new Date(entry.deletedAt))}</time></span></p>
                  {blocked && <p className="trash-entry-blocked">원래 {resourceLabels[entry.ownerType]}를 먼저 복원해 주세요.</p>}
                </div>
                <div className="trash-entry-actions">
                  <Button variant="secondary" type="button" disabled={pending || loading || blocked} onClick={() => void change(entry, 'restore')}><RotateCcw aria-hidden="true" />복원</Button>
                  <Button variant="ghost" className="text-danger-fg hover:bg-danger-subtle hover:text-danger-fg" type="button" disabled={pending || loading} onClick={() => void change(entry, 'purge')}><Trash2 aria-hidden="true" />영구 삭제</Button>
                </div>
              </li>;
            })}
          </ul>
          {page.items.length > 0 && <nav className="trash-pagination" aria-label="휴지통 페이지">
            <span>{page.offset + 1}–{page.offset + page.items.length} / {count}</span>
            <div>
              <Button variant="ghost" type="button" aria-label="휴지통 이전 페이지" disabled={pending || loading || page.offset === 0}
                onClick={() => filter({ offset: Math.max(0, page.offset - page.limit) })}><ChevronLeft aria-hidden="true" />이전</Button>
              <Button variant="ghost" type="button" aria-label="휴지통 다음 페이지" disabled={pending || loading || page.offset + page.limit >= page.total}
                onClick={() => filter({ offset: page.offset + page.limit })}>다음<ChevronRight aria-hidden="true" /></Button>
            </div>
          </nav>}
        </>}
      </Card>
    </section>
  );
}
