'use client';

import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, CircleDot, Search } from 'lucide-react';
import type { FeatureProps, WorkspaceSnapshot } from '../../shared/types';
import { statusMeta } from '../../shared/workflow-helpers';
import {
  DEFAULT_WORKSPACE_SEARCH_FILTERS, WORKSPACE_SEARCH_INPUT_LIMIT, issueSearchAliasLabel, normalizeWorkspaceSearchInput,
  searchWorkspace, workspaceSearchLabels, type WorkspaceSearchFilters,
} from '../../shared/workspace-search';
import { useAtlassianSearch } from '../lib/use-atlassian-search';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import {
  searchIssueKey, searchResultArrow, searchResultButton, searchResultContent, searchResultExcerpt, searchResultLabel, searchResultLabels,
  searchResultList, searchResultPath, searchResultsHeading, searchResultsTitle, searchResultTitle,
} from './search-result-styles';

const filterLabel = 'grid min-w-0 gap-1.5 text-sm font-semibold text-fg-secondary';
const filterControl = 'font-normal max-[520px]:h-11';

type Props = Pick<FeatureProps, 'refresh'> & {
  data: WorkspaceSnapshot;
  filters: WorkspaceSearchFilters;
  onChange: (next: WorkspaceSearchFilters) => boolean;
  openIssue: (id: string, commentId?: string) => void;
  openDocument: (id: string, sectionId?: string, commentId?: string) => void;
};

type Criteria = Omit<WorkspaceSearchFilters, 'page'>;

function criteria({ query, kind, scope, label }: WorkspaceSearchFilters): Criteria {
  return { query, kind, scope, label };
}

function sameCriteria(left: Criteria, right: Criteria): boolean {
  return left.query === right.query && left.kind === right.kind && left.scope === right.scope && left.label === right.label;
}

const sortProjects = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

export function WorkspaceSearch({ data, filters, onChange, openIssue, openDocument, refresh }: Props) {
  const resultsId = useId();
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const [applied, setApplied] = useState(() => criteria(filters));
  const [draft, setDraft] = useState(applied);
  if (!sameCriteria(applied, filters)) {
    const next = criteria(filters);
    setApplied(next);
    setDraft(next);
  }

  const projects = useMemo(() => [...data.projects].sort((left, right) => sortProjects.compare(left.name, right.name)
    || sortProjects.compare(left.key, right.key)), [data.projects]);
  const projectsById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const labels = useMemo(() => workspaceSearchLabels(data, draft.scope), [data, draft.scope]);
  const lookup = useAtlassianSearch(filters.query, data, refresh);
  const results = useMemo(() => searchWorkspace(data, filters, lookup.matches), [data, filters, lookup.matches]);
  const missingScope = draft.scope && draft.scope !== 'common' && !projects.some(project => draft.scope === `project:${project.id}`);
  const missingLabel = draft.label && !labels.some(label => label.key === draft.label);
  const hasSearchTerm = Boolean(filters.query || filters.label);

  function focusResults() {
    requestAnimationFrame(() => resultsHeading.current?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { ...draft, query: normalizeWorkspaceSearchInput(draft.query), page: DEFAULT_WORKSPACE_SEARCH_FILTERS.page };
    if (onChange(next)) {
      if (lookup.label && next.query === filters.query) lookup.retry();
      setDraft(criteria(next));
      focusResults();
    }
  }

  function changeScope(scope: string) {
    const label = draft.label && workspaceSearchLabels(data, scope).some(entry => entry.key === draft.label) ? draft.label : '';
    setDraft({ ...draft, scope, label });
  }

  function movePage(page: number) {
    if (page < DEFAULT_WORKSPACE_SEARCH_FILTERS.page || page > results.pageCount || page === results.page) return;
    if (onChange({ ...filters, page })) focusResults();
  }

  return <div className="page max-w-[1120px]!">
    <div className="page-heading"><h1>업무·문서 검색</h1></div>
    <form data-slot="card" className="grid grid-cols-[minmax(0,1.7fr)_repeat(3,minmax(0,1fr))_auto] items-end gap-2.5 rounded-xl border border-border-subtle bg-surface-1 px-4 py-3.5 shadow-xs max-[900px]:grid-cols-[repeat(3,minmax(0,1fr))_auto] max-[520px]:grid-cols-2 max-[520px]:p-3" aria-label="업무·문서 검색 조건" onSubmit={submit}>
      <label className={`${filterLabel} max-[900px]:col-span-full`}>검색어
        <Input className={filterControl} type="search" value={draft.query} maxLength={WORKSPACE_SEARCH_INPUT_LIMIT}
          placeholder="업무 번호, 제목, 본문, 원본 주소"
          onChange={event => setDraft({ ...draft, query: event.currentTarget.value })} />
      </label>
      <label className={filterLabel}>검색 대상
        <NativeSelect wrapperClassName="w-full" className={filterControl} value={draft.kind} onChange={event => {
          const kind = event.currentTarget.value === 'issue' ? 'issue' : event.currentTarget.value === 'document' ? 'document' : 'all';
          setDraft({ ...draft, kind, label: kind === 'document' ? draft.label : '' });
        }}>
          <option value="all">전체</option>
          <option value="issue">업무</option>
          <option value="document">문서</option>
        </NativeSelect>
      </label>
      <label className={filterLabel}>검색 공간
        <NativeSelect wrapperClassName="w-full" className={filterControl} value={draft.scope} onChange={event => changeScope(event.currentTarget.value)}>
          <option value="">전체 공간</option>
          <option value="common">팀 공통</option>
          {missingScope && <option value={draft.scope} disabled>현재 목록에 없는 공간</option>}
          {projects.map(project => <option key={project.id} value={`project:${project.id}`}>{project.name}</option>)}
        </NativeSelect>
      </label>
      <label className={filterLabel}>문서 라벨
        <NativeSelect wrapperClassName="w-full" className={filterControl} value={draft.label} disabled={draft.kind === 'issue'}
          onChange={event => {
            const label = event.currentTarget.value;
            setDraft({ ...draft, label, kind: label ? 'document' : draft.kind });
          }}>
          <option value="">모든 라벨</option>
          {missingLabel && <option value={draft.label} disabled>{draft.label} (현재 목록에 없음)</option>}
          {labels.map(label => <option key={label.key} value={label.key}>{label.name}</option>)}
        </NativeSelect>
      </label>
      <Button className="max-[520px]:h-11" type="submit"><Search size={16} aria-hidden="true" />검색</Button>
    </form>
    <section data-slot="card" className="mt-3.5 min-w-0 rounded-xl border border-border-subtle bg-surface-1 shadow-xs" aria-labelledby={resultsId}>
      <header className={searchResultsHeading}>
        <h2 id={resultsId} tabIndex={-1} ref={resultsHeading} className={searchResultsTitle}>검색 결과</h2>
        <p role="status" className="m-0 text-sm text-fg-tertiary tabular-nums">{lookup.pending ? '원본 주소를 찾는 중…' : lookup.failed ? '' :
          `검색 결과 ${results.total.toLocaleString('ko-KR')}건`}</p>
      </header>
      {results.items.length > 0 ? <ul className={searchResultList} role="list">
        {results.items.map((result, index) => {
          const detailId = `${resultsId}-${index}`;
          if (result.kind === 'issue') {
            const { issue, excerpt, matchedAliases, matchedGitlab, commentId } = result;
            const project = projectsById.get(issue.projectId);
            const status = statusMeta(data, issue.projectId, issue.status);
            return <li key={`issue:${issue.id}`}>
              <button type="button" className={searchResultButton} aria-label={commentId ? `${issue.key} ${issue.title} 댓글 열기` : `${issue.key} 업무 열기`}
                aria-describedby={detailId} onClick={() => openIssue(issue.id, commentId)}>
                <CircleDot size={18} style={{ color: status.color }} aria-hidden="true" />
                <span className={searchResultContent} id={detailId}>
                  <span className={searchResultTitle}><span className={searchIssueKey}>{issue.key}</span><strong>{issue.title}</strong></span>
                  <span className={searchResultPath}>{project?.name ?? '프로젝트'} · {status.label}</span>
                  {(matchedAliases || matchedGitlab || lookup.label) && <span className={searchResultLabels}>
                    {matchedAliases?.map(alias => <span key={`${alias.source}:${alias.key}`} className={searchResultLabel}>{issueSearchAliasLabel(alias)}</span>)}
                    {matchedGitlab && <span className={searchResultLabel}>{matchedGitlab}</span>}
                    {lookup.label && <span className={searchResultLabel}>{lookup.label}</span>}
                  </span>}
                  {excerpt && <span className={searchResultExcerpt}>{excerpt}</span>}
                </span>
                <ChevronRight size={16} aria-hidden="true" className={searchResultArrow} />
              </button>
            </li>;
          }
          const { document, parentTitles, excerpt, sectionId, commentId } = result;
          const title = document.title || '제목 없는 문서';
          const space = document.projectId === null ? '팀 공통' : projectsById.get(document.projectId)?.name ?? '프로젝트';
          const path = [space, ...parentTitles].join(' › ');
          return <li key={`document:${document.id}`}>
            <button type="button" className={searchResultButton} aria-label={`${title} ${commentId ? '댓글' : '문서'} 열기 · ${path}`}
              aria-describedby={excerpt ? detailId : undefined} onClick={() => openDocument(document.id, sectionId, commentId)}>
              <BookOpen size={18} aria-hidden="true" />
              <span className={searchResultContent}>
                <span className={searchResultTitle}><strong>{title}</strong></span>
                <span className={searchResultPath}>{path}</span>
                {excerpt && <span className={searchResultExcerpt} id={detailId}>{excerpt}</span>}
                {document.labels?.length || lookup.label ? <span className={searchResultLabels}>
                  {lookup.label && <span className={searchResultLabel}>{lookup.label}</span>}
                  {document.labels?.map(label => <span key={label} className={searchResultLabel}>{label}</span>)}
                </span> : null}
              </span>
              <ChevronRight size={16} aria-hidden="true" className={searchResultArrow} />
            </button>
          </li>;
        })}
      </ul> : !lookup.pending && !lookup.failed && <p className="m-0 border-t border-border-subtle px-4 py-5.5 text-base text-fg-tertiary">{hasSearchTerm ? '조건에 맞는 업무나 문서가 없습니다.' : '검색어를 입력하거나 문서 라벨을 선택하세요.'}</p>}
      {lookup.failed && <div className="border-t border-border-subtle px-4 py-5.5 text-base text-fg-tertiary">
        <p role="alert">원본 주소를 확인하지 못했습니다.</p>
        <Button variant="outline" type="button" onClick={lookup.retry}>다시 검색</Button>
      </div>}
      {results.pageCount > 1 && <nav className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t border-border-subtle px-4 py-3" aria-label="검색 결과 페이지">
        <Button variant="outline" className="max-[520px]:h-11" type="button" disabled={results.page <= DEFAULT_WORKSPACE_SEARCH_FILTERS.page}
          aria-label="검색 결과 이전 페이지" onClick={() => movePage(results.page - 1)}><ChevronLeft size={15} aria-hidden="true" />이전</Button>
        <span className="text-sm text-fg-tertiary tabular-nums">{results.page} / {results.pageCount} 페이지</span>
        <Button variant="outline" className="max-[520px]:h-11" type="button" disabled={results.page >= results.pageCount}
          aria-label="검색 결과 다음 페이지" onClick={() => movePage(results.page + 1)}>다음<ChevronRight size={15} aria-hidden="true" /></Button>
      </nav>}
    </section>
  </div>;
}
