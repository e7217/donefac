'use client';

import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Link2, Search } from 'lucide-react';
import type { Project, WorkspaceSnapshot } from '../../shared/types';
import { issueSearchAliasLabel, searchIssueCandidates } from '../../shared/workspace-search';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { Toggle } from '@/src/components/ui/toggle';
import './resource-link-picker.css';

const filterLabelClass = 'grid min-w-0 flex-[1_1_115px] gap-1 text-xs font-semibold text-fg-secondary';
/* A search result: an aria-pressed row that the confirm button below links. */
const resultRowClass = 'h-auto min-h-10 w-full justify-between gap-2 rounded-md border border-border-default bg-surface-1 px-2 py-[5px] text-start font-normal whitespace-normal text-fg-primary hover:bg-layer-1-hover hover:text-fg-primary data-[state=on]:border-brand-border data-[state=on]:bg-selected data-[state=on]:text-fg-primary disabled:opacity-65 [&>span]:grid [&>span]:min-w-0 [&>span]:gap-0.5 [&>span]:[overflow-wrap:anywhere] [&>svg]:text-brand-fg';

export type ResourceLinkCandidate = {
  id: string;
  title: string;
  projectId: string | null;
  key?: string;
  context?: string;
};

type Props = {
  kind: 'document' | 'issue';
  items: readonly ResourceLinkCandidate[];
  projects: readonly Pick<Project, 'id' | 'key' | 'name'>[];
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  busy?: boolean;
  onLink: (id: string) => void | boolean | Promise<void | boolean>;
};

const PAGE_SIZE = 5;
const ALL_SCOPES = '';
const COMMON_SCOPE = 'common';
const sortLabels = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' }).compare;

const projectScope = (projectId: string) => `project:${projectId}`;
const normalizeSearch = (text: string) => text.trim().normalize('NFKC').toLocaleLowerCase('ko');

export function ResourceLinkPicker({ kind, items, projects, issueAliases, busy = false, onLink }: Props) {
  const documentPicker = kind === 'document';
  const label = documentPicker ? '문서' : '업무';
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState(ALL_SCOPES);
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const focusAfterLink = useRef<HTMLButtonElement | null>(null);
  const disabled = busy || submitting;
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const scopeOptions = useMemo(() => [...projects].sort((a, b) => sortLabels(a.name, b.name) || sortLabels(a.key, b.key)), [projects]);
  const candidates = useMemo(() => items.map(item => {
    const project = item.projectId === null ? undefined : projectById.get(item.projectId);
    const projectLabel = item.projectId === null ? '팀 공통 문서' : project?.name ?? '프로젝트';
    const title = item.title.trim() || `제목 없는 ${label}`;
    return {
      ...item,
      key: item.key ?? '',
      title,
      meta: [projectLabel, item.context].filter(Boolean).join(' › '),
      scope: item.projectId === null ? COMMON_SCOPE : projectScope(item.projectId),
      searchText: normalizeSearch([item.key, title, project?.key, projectLabel, item.context].filter(Boolean).join(' ')),
    };
  }).sort((a, b) => sortLabels(a.title, b.title) || sortLabels(a.meta, b.meta) ||
    sortLabels(a.key, b.key) || sortLabels(a.id, b.id)), [items, label, projectById]);
  const knownScope = (documentPicker && scope === COMMON_SCOPE) || scopeOptions.some(project => projectScope(project.id) === scope);
  const activeScope = knownScope ? scope : ALL_SCOPES;
  const matches = useMemo(() => {
    const scoped = activeScope ? candidates.filter(candidate => candidate.scope === activeScope) : candidates;
    if (!documentPicker) {
      return searchIssueCandidates({ issueAliases }, scoped, query, issue => issue.searchText)
        .map(({ issue, matchedAliases }) => ({ ...issue, matchedAliases }));
    }
    const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
    return scoped.filter(candidate => terms.every(term => candidate.searchText.includes(term)))
      .map(candidate => ({ ...candidate, matchedAliases: [] }));
  }, [activeScope, candidates, documentPicker, issueAliases, query]);
  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const selected = matches.find(item => item.id === selectedId);
  const resultStatus = visible.length
    ? `검색 결과 ${matches.length}개${lastPage ? ` · ${currentPage + 1}/${lastPage + 1} 페이지` : ''}`
    : documentPicker ? '연결할 수 있는 문서가 없습니다.' : '연결할 수 있는 업무가 없습니다.';

  useEffect(() => {
    const trigger = focusAfterLink.current;
    if (disabled || !trigger) return;
    focusAfterLink.current = null;
    if (document.activeElement === document.body || document.activeElement === trigger) {
      const target = trigger.disabled ? search.current : trigger;
      target?.focus({ preventScroll: true });
    }
  }, [disabled]);

  function resetResults() {
    setPage(0);
    setSelectedId(null);
    setError('');
  }

  async function confirmLink(event: MouseEvent<HTMLButtonElement>) {
    if (!selected || disabled || pending.current) return;
    const trigger = event.currentTarget;
    pending.current = true;
    setSubmitting(true);
    setError('');
    try {
      if (await onLink(selected.id) !== false) {
        setSelectedId(null);
      }
    } catch {
      setError('연결을 저장하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      focusAfterLink.current = trigger;
      pending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="resource-link-picker" aria-label={`연결할 ${label} 선택`} aria-busy={disabled}>
      <div className="flex flex-wrap gap-2">
        <label className={`${filterLabelClass} flex-[2_1_136px]`}>
          <span>연결할 {label} 검색</span>
          <span className="relative block">
            <Search size={15} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-[9px] -translate-y-1/2 text-fg-tertiary" />
            <Input ref={search} className="pl-[29px]" type="search" value={query} disabled={disabled}
              placeholder={documentPicker ? '제목 또는 상위 문서' : '번호·이전 키·제목'}
              onChange={event => { setQuery(event.target.value); resetResults(); }}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
          </span>
        </label>
        <label className={filterLabelClass}>
          <span>{documentPicker ? '문서 공간' : '업무 프로젝트'}</span>
          <NativeSelect wrapperClassName="w-full" value={activeScope} disabled={disabled}
            onChange={event => { setScope(event.target.value); resetResults(); }}>
            <NativeSelectOption value={ALL_SCOPES}>{documentPicker ? '모든 공간' : '모든 프로젝트'}</NativeSelectOption>
            {documentPicker && <NativeSelectOption value={COMMON_SCOPE}>팀 공통 문서</NativeSelectOption>}
            {scopeOptions.map(project => (
              <NativeSelectOption value={projectScope(project.id)} key={project.id}>{project.key} · {project.name}</NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      </div>
      <p className="resource-link-result-status" role="status">{resultStatus}</p>
      {visible.length > 0 && <ul className="resource-link-results" aria-label={`${label} 검색 결과`} role="list">
        {visible.map(item => (
          <li key={item.id}>
            <Toggle type="button" className={resultRowClass} pressed={item.id === selectedId} disabled={disabled}
              onPressedChange={pressed => { setSelectedId(pressed ? item.id : null); setError(''); }}>
              <span>
                <strong>{item.key && <><span>{item.key}</span>{' · '}</>}{item.title}</strong>
                <small>{item.meta}</small>
                {item.matchedAliases.map(alias => <small key={`${alias.source}:${alias.key}`}>{issueSearchAliasLabel(alias)}</small>)}
              </span>
              {item.id === selectedId && <Check className="size-[15px]" aria-hidden="true" />}
            </Toggle>
          </li>
        ))}
      </ul>}
      {lastPage > 0 && <nav className="flex items-center justify-between gap-2" aria-label={`${label} 검색 결과 페이지`}>
        <Button variant="ghost" type="button" aria-label={`${label} 이전 페이지`} disabled={disabled || currentPage === 0}
          onClick={() => setPage(currentPage - 1)}><ArrowLeft aria-hidden="true" />이전</Button>
        <Button variant="ghost" type="button" aria-label={`${label} 다음 페이지`} disabled={disabled || currentPage === lastPage}
          onClick={() => setPage(currentPage + 1)}>다음<ArrowRight aria-hidden="true" /></Button>
      </nav>}
      {error && <p className="resource-link-error" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {selected && <div className="resource-link-selection">
          <small>선택한 {label}</small>
          <strong>{selected.key && `${selected.key} · `}{selected.title}</strong>
          <small>{selected.meta}</small>
          {selected.matchedAliases.map(alias => <small key={`${alias.source}:${alias.key}`}>{issueSearchAliasLabel(alias)}</small>)}
        </div>}
        <Button className="ms-auto" type="button" disabled={disabled || !selected} onClick={event => void confirmLink(event)}>
          <Link2 aria-hidden="true" />{disabled && selected ? '연결 중…' : `${label} 연결`}
        </Button>
      </div>
    </section>
  );
}
