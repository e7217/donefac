'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link2, X } from 'lucide-react';
import type { DocumentIssueLinkResult, FeatureProps } from '../../shared/types';
import { issueSearchAliasLabel, matchingIssueSearchAliases, normalizeWorkspaceSearchKey } from '../../shared/workspace-search';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import type { DecisionLinkAttempt, DecisionLinkSource } from './document-decision-link-attempt';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { RadioGroup, RadioGroupItem } from '@/src/components/ui/radio-group';
import { decisionLinkDialogClass, keepEscapeInside } from './document-ui';
import './document-decision-link.css';

type Props = Pick<FeatureProps, 'data' | 'actorId' | 'refresh' | 'notify'> & {
  source: DecisionLinkSource;
  generation: string;
  initialAttempt?: DecisionLinkAttempt;
  onAttemptChange: (attempt: DecisionLinkAttempt, next: DecisionLinkAttempt | null) => void;
  onClose: () => void;
  reloadComments: () => void;
};

const RESULTS_LIMIT = 40;
const UNKNOWN_RESULT = '연결 결과를 확인하지 못했습니다. 같은 요청으로 결과를 다시 확인해 주세요.';
const REFRESH_NEEDED = '결정 근거를 연결했습니다. 목록을 다시 불러와 결과를 확인해 주세요.';
const outcomeMessage = (attempt: DecisionLinkAttempt) => attempt.confirmedIssueKey ? REFRESH_NEEDED : UNKNOWN_RESULT;

export function DocumentDecisionLinkDialog({ source, generation, initialAttempt, onAttemptChange,
  data, actorId, refresh, notify, onClose, reloadComments }: Props) {
  const searchInput = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const attempt = useRef<DecisionLinkAttempt | null>(initialAttempt ?? null);
  const [project, setProject] = useState(source.projectId ?? '');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(initialAttempt?.issueId ?? '');
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState(() => initialAttempt ? initialAttempt.confirmedIssueKey ? 'workspace' : 'request' : null);
  const recovering = recovery !== null;
  const [replayRejected, setReplayRejected] = useState(false);
  const [sourceConflict, setSourceConflict] = useState(false);
  const [issueConflict, setIssueConflict] = useState<{ issueId: string; message: string } | null>(null);
  const [error, setError] = useState(() => initialAttempt ? outcomeMessage(initialAttempt) : '');
  const excerpt = 'comment' in source ? source.comment.source : source.sourceSelection;

  const matches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const keyQuery = normalizeWorkspaceSearchKey(query);
    return data.issues.flatMap(issue => {
      if (project && issue.projectId !== project) return [];
      const aliases = matchingIssueSearchAliases(data, issue.id, keyQuery);
      const currentKey = normalizeWorkspaceSearchKey(issue.key);
      if (search && !`${issue.key} ${issue.title}`.toLocaleLowerCase().includes(search) &&
          !(keyQuery && currentKey.includes(keyQuery)) && !aliases.length) return [];
      const exact = currentKey === keyQuery ? 2 : Number(issue.title.toLocaleLowerCase() === search ||
        aliases.some(alias => normalizeWorkspaceSearchKey(alias.key) === keyQuery));
      return [{ issue, aliases, exact }];
    }).sort((a, b) => b.exact - a.exact || a.issue.key.localeCompare(b.issue.key, undefined, { numeric: true }));
  }, [data, project, query]);
  const selected = data.issues.find(issue => issue.id === selectedId);
  const issueError = issueConflict?.issueId === selectedId ? issueConflict.message : '';
  const displayedError = error || issueError;
  const choices = matches.slice(0, RESULTS_LIMIT);
  if (selected && !choices.some(({ issue }) => issue.id === selected.id)) {
    choices.unshift(matches.find(({ issue }) => issue.id === selected.id) ?? { issue: selected, aliases: [], exact: 0 });
  }
  const linked = new Map(data.resourceLinks.filter(link => link.documentId === source.id).map(link => [link.issueId, link]));
  const projects = new Map(data.projects.map(value => [value.id, value.name]));

  useEffect(() => {
    function guard(event: Event) {
      if (event.defaultPrevented) return;
      if (pending.current) {
        event.preventDefault();
        notify('연결 결과를 확인한 뒤 이동해 주세요.', 'error');
      } else if (attempt.current && !window.confirm('연결이 저장됐을 수 있습니다. 이 탭에서 문서로 돌아와 결과를 확인할 수 있습니다. 이동할까요?')) {
        event.preventDefault();
      } else {
        afterAcceptedNavigation(event, onClose);
      }
    }
    function unload(event: BeforeUnloadEvent) {
      if (pending.current || attempt.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [notify, onClose]);

  function close() {
    if (pending.current) return;
    if (attempt.current && !window.confirm('연결 결과는 이 탭에서 문서를 다시 열어 확인할 수 있습니다. 창을 닫을까요?')) return;
    onClose();
  }

  function endRecovery() {
    const request = attempt.current;
    if (!request || pending.current || !window.confirm('연결이 저장됐을 수 있습니다. 이 요청의 결과 확인을 종료할까요?')) return;
    attempt.current = null;
    onAttemptChange(request, null);
    onClose();
    void refresh().catch(() => notify('연결 목록을 불러오지 못했습니다. 문서를 다시 열어 확인해 주세요.', 'error'));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || sourceConflict || replayRejected || (!attempt.current && (!selected || issueError))) return;
    const replay = Boolean(attempt.current);
    let request = attempt.current;
    if (!request) {
      if (!selected) return;
      request = { actorId, source, expectedRestoreGeneration: generation, issueId: selectedId,
        issueLabel: `${selected.key} ${selected.title}`, requestId: newRequestId() };
    }
    pending.current = true;
    attempt.current = request;
    onAttemptChange(request, request);
    setBusy(true);
    setError('');
    try {
      if (!request.confirmedIssueKey) {
        const { requestId, issueId, expectedRestoreGeneration } = request;
        const result = await api<DocumentIssueLinkResult>(`/documents/${encodeURIComponent(source.id)}/decision-links`, {
          method: 'POST', headers: { 'X-Actor-Id': request.actorId }, signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({ requestId, expectedDocumentVersion: source.version, expectedRestoreGeneration, issueId,
            ...('comment' in source ? { sourceComment: { commentId: source.comment.id, revisionId: source.comment.source.revisionId } }
              : { sourceSelection: source.sourceSelection }) }),
        });
        const saved = result?.link?.documentSource;
        const { from, to, text } = excerpt;
        if (result?.issue?.id !== issueId || !result.issue.key || result.link?.issueId !== issueId || result.link.documentId !== source.id
          || !saved?.revisionId || saved.from !== from || saved.to !== to || saved.text !== text
          || ('comment' in source && saved.revisionId !== source.comment.source.revisionId)) throw new Error(UNKNOWN_RESULT);
        request = { ...request, confirmedIssueKey: result.issue.key };
        attempt.current = request;
        onAttemptChange(request, request);
      }
      await refresh();
      attempt.current = null;
      onAttemptChange(request, null);
      onClose();
      notify(`${request.confirmedIssueKey} 업무에 결정 근거를 연결했습니다.`, 'success');
    } catch (cause) {
      const knownFailure = !request.confirmedIssueKey && cause instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(cause.status);
      if (knownFailure) {
        attempt.current = null;
        onAttemptChange(request, null);
        setRecovery(null);
        const details = cause.details as { currentVersion?: number; reason?: string } | undefined;
        const unavailableComment = details?.reason === 'comment_source_unavailable';
        const staleSource = unavailableComment || (cause.status === 409 &&
          (Number.isSafeInteger(details?.currentVersion) || details?.reason === 'source_selection_changed' || details?.reason === 'workspace_restored'));
        if (staleSource) setSourceConflict(true);
        if (replay) setReplayRejected(true);
        if (!staleSource && !replay && (cause.status === 409 || cause.status === 404)) {
          setIssueConflict({ issueId: request.issueId, message: cause.message });
        } else if (unavailableComment || details?.reason === 'workspace_restored') {
          setError(cause.message);
        } else if (staleSource) {
          setError('comment' in source ? '문서의 저장본이 변경됐습니다. 최신 문서의 댓글에서 다시 열어 주세요.'
            : '문서의 저장본이 변경됐습니다. 문서에서 본문을 다시 선택해 주세요.');
        } else {
          setError(replay ? `${cause.message} 문서의 연결 목록을 확인해 주세요.` : cause.message);
        }
        if (unavailableComment) reloadComments();
        if (staleSource) await refresh().catch(() => {});
      } else {
        setRecovery(request.confirmedIssueKey ? 'workspace' : 'request');
        setError(outcomeMessage(request));
        requestAnimationFrame(() => submitButton.current?.focus({ preventScroll: true }));
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} className={decisionLinkDialogClass}
      onOpenAutoFocus={event => { event.preventDefault(); (initialAttempt ? submitButton.current : searchInput.current)?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={keepEscapeInside} onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); }
      }}>
      <form onSubmit={submit}>
        <header className="flex items-start justify-between gap-2">
          <div><DialogTitle className="text-xl leading-snug">기존 업무에 결정 근거 연결</DialogTitle>
            <DialogDescription className="mt-1 text-base text-fg-secondary [overflow-wrap:anywhere]">{source.title} · {'comment' in source ? '댓글의 원문 저장본' : `버전 ${source.version}`}</DialogDescription></div>
          <Button type="button" variant="ghost" size="icon" aria-label="닫기" disabled={busy} onClick={close}><X aria-hidden="true" /></Button>
        </header>
        <section className="document-decision-link-excerpt" aria-label={'comment' in source ? '댓글이 달린 본문' : '선택한 본문'}>
          <blockquote tabIndex={0}>{excerpt.text}</blockquote>
        </section>
        {initialAttempt && !selected && <p className="document-decision-link-empty">연결을 요청한 업무 · {initialAttempt.issueLabel}</p>}
        <fieldset disabled={busy || recovering || sourceConflict || replayRejected} className="document-decision-link-controls">
          <div className="document-decision-link-filters">
            <label>프로젝트<NativeSelect wrapperClassName="w-full" className="max-[440px]:text-lg" value={project} onChange={event => { setProject(event.target.value); setSelectedId(''); setError(''); }}>
              <NativeSelectOption value="">모든 프로젝트</NativeSelectOption>
              {data.projects.map(value => <NativeSelectOption key={value.id} value={value.id}>{value.name}</NativeSelectOption>)}
            </NativeSelect></label>
            <label>업무 키 또는 제목 검색<Input ref={searchInput} className="max-[440px]:text-lg" placeholder="현재·이전 업무 키 또는 제목" value={query} onChange={event => setQuery(event.target.value)} /></label>
          </div>
          <fieldset className="document-decision-link-results">
            <legend>연결할 업무</legend>
            {choices.length ? <RadioGroup name="decision-link-issue" value={selectedId} className="document-decision-link-choices gap-0"
              onValueChange={value => { setSelectedId(value); setError(''); }}>
              {choices.map(({ issue, aliases }) => {
                const link = linked.get(issue.id);
                return <label key={issue.id} className={`document-decision-link-choice${selectedId === issue.id ? ' is-selected' : ''}`}>
                  <RadioGroupItem value={issue.id} className="mt-0.5" aria-label={`${issue.key} ${issue.title}`} />
                  <span><span className="document-decision-link-key">{issue.key}</span> {issue.title}
                    <small>{projects.get(issue.projectId)}{link && (link.documentSource ? ' · 결정 근거 연결됨' : ' · 문서 연결됨')}</small>
                    {aliases.length > 0 && <small>{aliases.map(issueSearchAliasLabel).join(' · ')}</small>}
                  </span>
                </label>;
              })}
            </RadioGroup> : <p className="document-decision-link-empty">검색 조건에 맞는 업무가 없습니다.</p>}
            {matches.length > RESULTS_LIMIT && <p className="document-decision-link-empty">검색 결과 {matches.length}개 중 {RESULTS_LIMIT}개를 표시합니다.</p>}
          </fieldset>
        </fieldset>
        {displayedError && <p className="document-decision-link-error" role="alert">{displayedError}</p>}
        <footer className="flex flex-wrap justify-end gap-2">
          {recovering && <Button type="button" variant="ghost" disabled={busy} onClick={endRecovery}>결과 확인 종료</Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>취소</Button>
          <Button ref={submitButton} type="submit"
            disabled={busy || sourceConflict || replayRejected || (!recovering && (!selected || Boolean(issueError)))}>
            <Link2 aria-hidden="true" />{busy ? '연결 중…' : recovery === 'workspace' ? '연결 목록 다시 불러오기' : recovering ? '연결 결과 다시 확인' : '선택한 업무에 연결'}
          </Button>
        </footer>
      </form>
    </DialogContent>
  </Dialog>;
}
