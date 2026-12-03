'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { IssueChangeHistoryEntry, IssueChangeHistoryPage } from '../../shared/types';
import { api } from '../lib/api';
import { Button } from '@/src/components/ui/button';
import { issueFormError, issueSectionEmpty } from './issue-form-classes';

type ChangeValue = IssueChangeHistoryEntry['changes'][number]['before'];
type PageRequest = { issueVersion: number; beforeVersion?: number };
type ReadResult = { request: PageRequest; page?: IssueChangeHistoryPage; failed?: true };

function valueText({ display, value }: ChangeValue) {
  if (display !== null) return display || '값 없음';
  if (Array.isArray(value)) return value.join(', ') || '값 없음';
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  return value === null || value === '' ? '값 없음' : String(value);
}

function HistoryValue({ label, value }: { label: string; value: ChangeValue }) {
  return <div>
    <dt className="text-xs text-fg-secondary">{label}</dt>
    <dd className="m-0 mt-0.5 text-sm whitespace-pre-wrap text-fg-primary">{valueText(value)}{value.truncated && <small className="mt-1 block text-xs text-fg-secondary">일부만 표시</small>}</dd>
  </div>;
}

export function IssueChangeHistory({ issueId, issueVersion }: { issueId: string; issueVersion: number }) {
  const [request, setRequest] = useState<PageRequest>({ issueVersion });
  const [result, setResult] = useState<ReadResult | null>(null);
  if (request.issueVersion !== issueVersion) setRequest({ issueVersion });

  const pending = result?.request !== request;
  const page = result?.request.issueVersion === issueVersion ? result?.page : undefined;
  const failed = !pending && result?.failed;

  useEffect(() => {
    const controller = new AbortController();
    const query = request.beforeVersion === undefined ? '' : `?beforeVersion=${request.beforeVersion}`;
    void api<IssueChangeHistoryPage>(`/issues/${encodeURIComponent(issueId)}/change-history${query}`, {
      signal: controller.signal,
      cache: 'no-store',
    }).then(response => {
      if (controller.signal.aborted) return;
      setResult(previous => {
        const earlier = request.beforeVersion !== undefined && previous?.request.issueVersion === request.issueVersion ? previous.page : undefined;
        return { request, page: earlier ? { ...response, entries: [...earlier.entries, ...response.entries] } : response };
      });
    }).catch(() => {
      if (!controller.signal.aborted) setResult(previous => ({ request, page: previous?.request.issueVersion === request.issueVersion ? previous.page : undefined, failed: true }));
    });
    return () => controller.abort();
  }, [issueId, request]);

  useEffect(() => {
    function reloadAfterImport() {
      setResult(null);
      setRequest({ issueVersion });
    }
    window.addEventListener('donefac:workspace-imported', reloadAfterImport);
    return () => window.removeEventListener('donefac:workspace-imported', reloadAfterImport);
  }, [issueVersion]);

  const touch = 'max-[480px]:h-11';
  return <section className="mb-4.5 border-b border-border-subtle pb-4 [overflow-wrap:anywhere]" aria-label="필드 변경 기록">
    <header className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
      <h3 className="m-0 text-base text-fg-secondary">필드 변경 기록</h3>
      <Button type="button" variant="ghost" className={touch} aria-label="필드 변경 새로고침" disabled={pending}
        onClick={() => setRequest({ issueVersion })}><RefreshCw size={14} aria-hidden="true" />새로고침</Button>
    </header>
    {pending && <p className={issueSectionEmpty} role="status">필드 변경 기록을 불러오는 중…</p>}
    {failed && <div className="grid justify-items-start gap-2">
      <p className={`${issueFormError} m-0`} role="alert">필드 변경 기록을 불러오지 못했습니다.</p>
      <Button type="button" variant="outline" className={touch} onClick={() => setRequest({ ...request })}>다시 불러오기</Button>
    </div>}
    {!pending && !failed && !page?.entries.length && <p className={issueSectionEmpty}>기록된 필드 변경이 없습니다.</p>}
    {!!page?.entries.length && <ol className="m-0 list-none p-0" role="list" aria-label="필드 변경 목록" aria-busy={pending}>
      {page.entries.map(entry => <li className="mt-2.5 border-t border-border-subtle pt-3" key={entry.id}>
        <div className="issue-field-history-meta flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 text-sm text-fg-secondary">
          <strong className="text-fg-primary">{entry.actorName || '시스템'}</strong>
          <span>{entry.origin === 'automation' ? '자동화' : '사용자 변경'}</span>
          <time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString('ko-KR')}</time>
        </div>
        {entry.changes.map(change => <div key={change.field} className="mt-2.5 rounded-md bg-layer-1 px-2.5 py-2">
          <h4 className="m-0 text-base text-fg-secondary">{change.label}</h4>
          <dl className="m-0 mt-1 grid grid-cols-2 gap-x-3 gap-y-1.5 max-[480px]:grid-cols-1">
            <HistoryValue label="변경 전" value={change.before} />
            <HistoryValue label="변경 후" value={change.after} />
          </dl>
        </div>)}
      </li>)}
    </ol>}
    {page && page.nextBeforeVersion !== null && <Button type="button" variant="ghost" className={`mt-2.5 ${touch}`} disabled={pending}
      onClick={() => {
        if (page.nextBeforeVersion !== null) setRequest({ issueVersion, beforeVersion: page.nextBeforeVersion });
      }}>이전 변경 더 보기</Button>}
  </section>;
}
