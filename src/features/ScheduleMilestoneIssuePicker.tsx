'use client';

import { useId, useMemo, useRef, useState } from 'react';
import type { Issue, WorkspaceSnapshot } from '../../shared/types';
import { issueSearchAliasLabel, searchIssueCandidates, WORKSPACE_SEARCH_QUERY_LIMIT } from '../../shared/workspace-search';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';

const PAGE_SIZE = 20;

type Props = {
  issues: readonly Issue[];
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  selectedIds: readonly string[];
  onChange: (next: string[]) => void;
  onOpenIssue: (id: string, opener: HTMLButtonElement, issueIds: readonly string[]) => void;
};

export function ScheduleMilestoneIssuePicker({ issues, issueAliases, selectedIds, onChange, onOpenIssue }: Props) {
  const headingId = useId();
  const resultList = useRef<HTMLUListElement>(null);
  const selectionFilter = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [page, setPage] = useState(0);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const candidateIds = useMemo(() => new Set(issues.map(issue => issue.id)), [issues]);
  const unavailableCount = selectedIds.filter(id => !candidateIds.has(id)).length;
  const matches = useMemo(() => searchIssueCandidates({ issueAliases },
    selectedOnly ? issues.filter(issue => selected.has(issue.id)) : issues, query), [issueAliases, issues, query, selected, selectedOnly]);
  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * PAGE_SIZE;
  const visibleCandidates = matches.slice(offset, offset + PAGE_SIZE);

  function goToPage(next: number) {
    setPage(next);
    if (resultList.current) resultList.current.scrollTop = 0;
  }

  const touch = 'max-[760px]:min-h-11';
  return <section className="col-span-full min-w-0 text-sm text-fg-tertiary" aria-labelledby={headingId}>
    <h3 id={headingId} className="mt-0 mb-2 text-base text-fg-primary">이정표 연결 업무 선택</h3>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex min-w-0 flex-[1_1_15rem] flex-col gap-1 text-xs">이정표 연결 업무 검색
        <Input className={touch} type="search" value={query} maxLength={WORKSPACE_SEARCH_QUERY_LIMIT}
          placeholder="업무 키, 이전 키 또는 제목" onChange={event => { setQuery(event.currentTarget.value); goToPage(0); }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
      </label>
      <label className={`flex min-h-8.5 items-center gap-2 ${touch}`}>
        <Checkbox ref={selectionFilter} checked={selectedOnly}
          onCheckedChange={checked => { setSelectedOnly(checked === true); goToPage(0); }} />선택한 업무만
      </label>
      <span role="status">선택 {selectedIds.length.toLocaleString('ko-KR')}개</span>
    </div>
    {unavailableCount > 0 && <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
      <p className="mb-0">현재 프로젝트에서 확인할 수 없는 선택 업무 {unavailableCount.toLocaleString('ko-KR')}개</p>
      <Button type="button" variant="ghost" className={touch} onClick={() => {
        onChange(selectedIds.filter(id => candidateIds.has(id)));
        selectionFilter.current?.focus({ preventScroll: true });
      }}>연결할 수 없는 선택 해제</Button>
    </div>}
    {visibleCandidates.length ? <ul className="mt-1 mb-0 max-h-[min(17rem,45dvh)] list-none overflow-auto border-y border-border-subtle py-0 pr-0 pl-0.5" aria-label="이정표 연결 후보" role="list" ref={resultList}>
      {visibleCandidates.map(({ issue, matchedAliases }) => <li key={issue.id} data-issue-id={issue.id} className="flex min-w-0 items-center justify-between gap-2 py-0.5 pr-1 [&+li]:border-t [&+li]:border-border-subtle">
        <label className={`flex min-h-8.5 min-w-0 flex-1 items-center gap-2 text-fg-primary ${touch}`}>
          <Checkbox aria-label={`${issue.key} 이정표 연결`} checked={selected.has(issue.id)}
            onCheckedChange={checked => onChange(checked === true ? [...selectedIds, issue.id] : selectedIds.filter(id => id !== issue.id))} />
          <span className="[overflow-wrap:anywhere]">
            <strong>{issue.key}</strong>{' '}{issue.title}
            {matchedAliases.map(alias => <small key={`${alias.source}:${alias.key}`} className="mt-0.5 block text-fg-tertiary">{issueSearchAliasLabel(alias)}</small>)}
          </span>
        </label>
        <Button type="button" variant="ghost" className={touch} aria-label={`${issue.key} 상세`}
          onClick={event => onOpenIssue(issue.id, event.currentTarget, matches.map(match => match.issue.id))}>상세</Button>
      </li>)}
    </ul> : <p className="mt-1.5 mb-0" role="status">
      {selectedOnly && !selected.size ? '선택한 업무가 없습니다.' : '조건에 맞는 업무가 없습니다.'}
    </p>}
    {lastPage > 0 && <nav className="mt-1 flex flex-wrap items-center justify-end gap-x-3 gap-y-1" aria-label="이정표 연결 후보 페이지">
      <span aria-live="polite">{offset + 1}–{offset + visibleCandidates.length} / {matches.length.toLocaleString('ko-KR')}개</span>
      <Button type="button" variant="ghost" className={touch} aria-label="이정표 연결 후보 이전 페이지" disabled={currentPage === 0}
        onClick={() => goToPage(currentPage - 1)}>이전</Button>
      <Button type="button" variant="ghost" className={touch} aria-label="이정표 연결 후보 다음 페이지" disabled={currentPage === lastPage}
        onClick={() => goToPage(currentPage + 1)}>다음</Button>
    </nav>}
  </section>;
}
