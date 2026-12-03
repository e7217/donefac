'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Link2, RefreshCw, SquareChartGantt } from 'lucide-react';
import { isCalendarDate } from '../../shared/calendar';
import { buildDocumentLinkedWork } from '../../shared/document-linked-work';
import type { DocPage, FeatureProps, WorkspaceSnapshot } from '../../shared/types';
import { issueSearchAliases, normalizeWorkspaceSearchKey, WORKSPACE_SEARCH_QUERY_LIMIT } from '../../shared/workspace-search';
import type { OpenIssueForReview } from '../lib/issue-review';
import { DocumentDecisionRevision } from './DocumentBlocks';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import './document-linked-work.css';

type StatusFilter = 'all' | 'open' | 'closed';

interface Props {
  data: WorkspaceSnapshot;
  document: Pick<DocPage, 'id' | 'title' | 'projectId'>;
  openIssue: (id: string) => void;
  onOpenIssueForReview?: OpenIssueForReview;
  onOpenIssueSchedule?: (id: string) => boolean;
  refresh: () => Promise<void>;
  notify: FeatureProps['notify'];
  issueDrawerOpen?: boolean;
  children?: ReactNode;
}

export function DocumentLinkedWork({ data, document, openIssue, onOpenIssueForReview, onOpenIssueSchedule,
  refresh, notify, issueDrawerOpen = false, children }: Props) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const statusControl = useRef<HTMLSelectElement>(null);
  const refreshControl = useRef<HTMLButtonElement>(null);
  const issueOpener = useRef<HTMLButtonElement | null>(null);
  const mounted = useRef(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [evidenceOnly, setEvidenceOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const { rows, counts } = useMemo(() => buildDocumentLinkedWork(data, document.id), [data, document.id]);
  const terms = normalizeWorkspaceSearchKey(query).split(' ').filter(Boolean);
  const visible = rows.filter(({ closed, issue, link, projectName }) => {
    if ((statusFilter !== 'all' && closed !== (statusFilter === 'closed')) || (evidenceOnly && !link?.documentSource)) return false;
    if (!terms.length) return true;
    const aliases = issueSearchAliases(data, issue.id).map(alias => alias.key);
    const text = normalizeWorkspaceSearchKey([issue.key, issue.title, projectName, ...aliases].join(' '));
    return terms.every(term => text.includes(term));
  });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (issueDrawerOpen || !issueOpener.current) return;
    const opener = issueOpener.current;
    issueOpener.current = null;
    (opener.isConnected ? opener : statusControl.current ?? refreshControl.current)?.focus({ preventScroll: true });
  }, [issueDrawerOpen]);

  async function reload() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(false);
    try {
      await refresh();
      if (mounted.current) notify('연결된 업무를 새로고쳤습니다.');
    } catch {
      if (mounted.current) setRefreshError(true);
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }

  return <section className="document-linked-work" aria-labelledby={titleId}>
    <div className="document-linked-work-header mb-3">
      <h3 id={titleId} ref={heading} tabIndex={-1} className="m-0 mb-1.5 text-sm font-semibold text-fg-secondary">연결된 업무</h3>
      <div className="document-linked-work-actions">
        {children}
        <Button type="button" variant="ghost" size="sm" ref={refreshControl} disabled={refreshing}
          aria-label="연결된 업무 새로고침" onClick={() => void reload()}>
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />
          {refreshing ? '새로고치는 중…' : '새로고침'}
        </Button>
      </div>
    </div>
    {refreshError && <p className="text-xs leading-relaxed text-danger-fg" role="alert">연결된 업무를 새로고치지 못했습니다.</p>}
    {(rows.length > 0 || query || statusFilter !== 'all' || evidenceOnly) && <div className="mb-3 grid gap-2">
      <Input type="search" aria-label="연결된 업무 검색" placeholder="업무 키, 제목, 프로젝트"
        maxLength={WORKSPACE_SEARCH_QUERY_LIMIT} value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <NativeSelect ref={statusControl} wrapperClassName="w-full" aria-label="연결된 업무 상태" value={statusFilter}
        onChange={event => setStatusFilter(event.currentTarget.value as StatusFilter)}>
        <NativeSelectOption value="all">전체 {rows.length}개</NativeSelectOption>
        <NativeSelectOption value="open">미완료 {counts.open}개</NativeSelectOption>
        <NativeSelectOption value="closed">종료 {counts.closed}개</NativeSelectOption>
      </NativeSelect>
      <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-xs leading-normal text-fg-secondary">
        <label className="inline-flex cursor-pointer items-center gap-1.5"><Checkbox checked={evidenceOnly} onCheckedChange={checked => setEvidenceOnly(checked === true)} />결정 근거가 있는 업무만</label>
        <span>결정 근거 {counts.evidence}개</span>
      </div>
      {terms.length > 0 && visible.length > 0 && <span className="document-linked-work-search-count" role="status">검색 결과 {visible.length}개</span>}
    </div>}
    {visible.length ? <ul className="document-linked-work-list">{visible.map(({ issue, link, referenceCount, projectName, assigneeName, status, deadline }) => <li key={issue.id}>
      <button type="button" className="docs-linked-issue" data-issue-review-id={issue.id} onClick={event => {
        const opener = event.currentTarget;
        if (onOpenIssueForReview) {
          onOpenIssueForReview(issue.id, { issueIds: visible.map(row => row.issue.id), opener, fallback: heading.current, projectScope: null });
        } else {
          issueOpener.current = opener;
          openIssue(issue.id);
        }
      }}>
        <span className="docs-linked-issue-key">
          <span>
            {issue.key}
            {link?.kind === '후속 업무' && <span className="document-linked-work-kind">후속 업무</span>}
            {referenceCount > 0 && <span className="document-linked-work-kind document-linked-work-reference">본문 참조 {referenceCount}곳</span>}
          </span>
          <ChevronRight size={12} aria-hidden="true" />
        </span>
        <strong>{issue.title}</strong>
        <span className="docs-linked-issue-meta">
          {projectName && issue.projectId !== document.projectId && <span>{projectName}</span>}
          <span className="docs-linked-issue-status"><i style={{ backgroundColor: status.color }} aria-hidden="true" />{status.label}</span>
          <span>{assigneeName || '담당자 미지정'}</span>
          <span>{deadline ? <>{deadline.source === 'dueDate' ? '목표 마감일' : '계획 종료일'} <time dateTime={deadline.value}>{deadline.value}</time></> : '기한 없음'}</span>
        </span>
      </button>
      {onOpenIssueSchedule && <Button variant="ghost" size="sm" className="mt-1 max-[560px]:h-11" type="button"
        onClick={() => onOpenIssueSchedule(issue.id)}>
        <SquareChartGantt aria-hidden="true" />
        {isCalendarDate(issue.startDate) && isCalendarDate(issue.endDate) ? '간트에서 일정 보기' : '간트에서 날짜 입력'}
      </Button>}
      {link?.documentSource && <section className="document-linked-work-evidence" aria-label={`${issue.key} 결정 근거`}>
        <h4>결정 근거</h4>
        <blockquote>{link.documentSource.text}</blockquote>
        <DocumentDecisionRevision key={link.documentSource.revisionId} data={data} documentId={document.id}
          revisionId={link.documentSource.revisionId} label={document.title} selection={link.documentSource} />
      </section>}
    </li>)}</ul> : <div className="flex flex-col items-center pt-3 pb-3.5 text-center text-fg-disabled [&_strong]:mt-3 [&_strong]:mb-1.5 [&_strong]:text-sm [&_strong]:font-medium [&_strong]:text-fg-tertiary" role="status">
      <Link2 size={21} aria-hidden="true" /><strong>{rows.length ? '조건에 맞는 업무가 없습니다.' : '연결된 업무가 없습니다.'}</strong>
    </div>}
  </section>;
}
