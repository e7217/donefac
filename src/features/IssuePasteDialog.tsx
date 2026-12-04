'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { DEPENDENCY_LABELS } from '../../shared/schedule-dependencies';
import {
  PRIORITY, type FeatureProps, type IssuePasteDependencyPreview, type IssuePastePreview, type IssuePasteResult, type Project,
} from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Textarea } from '@/src/components/ui/textarea';
import './issue-paste.css';

const errorBox = 'm-0 rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger-fg';

type Props = Pick<FeatureProps, 'actorId' | 'refresh' | 'notify'> & {
  project: Project;
  onClose: () => void;
  onCreated?: (result: IssuePasteResult) => void;
  /** Where focus returns on close when the dialog opens from a menu item that unmounts. */
  opener?: HTMLElement | null;
};
type Pending = 'preview' | 'apply';
type Recovery = { kind: 'request' } | { kind: 'refresh'; receipt: IssuePasteResult } | { kind: 'unavailable' };

const example = [
  ['임시 키', '제목', '시작일', '종료일', '선행 업무', '연결 유형', '근무일 간격'],
  ['review', '요구사항 검토', '2027-01-12', '2027-01-15', '', '', ''],
  ['', '검토 결과 공유', '2027-01-18', '2027-01-19', 'new:review', 'FS', '0'],
].map(cells => cells.join('\t')).join('\n');

function issueAndLinkCounts(issues: number, links: number) {
  return links ? `업무 ${issues}개와 선후행 연결 ${links}개` : `업무 ${issues}개`;
}

function matchesReviewedLinks(review: IssuePastePreview, result: IssuePasteResult, expectedCount: number): boolean {
  if (!expectedCount) return result.dependencies === undefined || (Array.isArray(result.dependencies) && !result.dependencies.length);
  if (!Array.isArray(result.dependencies) || result.dependencies.length !== expectedCount) return false;
  const issuesByLine = new Map(review.rows.map((row, index) => [row.line, result.issues[index].id]));
  const edge = (predecessorId: string | undefined, successorId: string | undefined, type: string, lagDays: number) =>
    JSON.stringify([predecessorId, successorId, type, lagDays]);
  const expected = new Set(review.rows.flatMap(row => (row.predecessors ?? []).map(({ predecessor, type, lagDays }) => {
    const predecessorId = predecessor.kind === 'existing' ? predecessor.issueId : issuesByLine.get(predecessor.line);
    return edge(predecessorId, issuesByLine.get(row.line), type, lagDays);
  })));
  const seenIds = new Set<string>();
  return expected.size === expectedCount && result.dependencies.every(dependency => {
    if (!dependency || typeof dependency.id !== 'string' || !dependency.id || seenIds.has(dependency.id)) return false;
    seenIds.add(dependency.id);
    return expected.delete(edge(dependency.predecessorId, dependency.successorId, dependency.type, dependency.lagDays));
  });
}

function PredecessorPreview({ line, predecessors }: { line: number; predecessors: IssuePasteDependencyPreview[] }) {
  return <ul className="issue-paste-predecessors" aria-label={`${line}행 선행 업무 연결`}>
    {predecessors.map(({ predecessor, type, lagDays, warning }) => <li key={predecessor.kind === 'new' ? `new:${predecessor.line}` : predecessor.issueId}>
      <p><strong>{predecessor.title}</strong><small>{predecessor.kind === 'new' ? `new:${predecessor.temporaryKey} · ${predecessor.line}행` : predecessor.key}</small></p>
      <p>{type} · {DEPENDENCY_LABELS[type]} · {lagDays > 0 ? '+' : ''}{lagDays}근무일</p>
      {warning && <p className="issue-paste-warning"><strong>일정 경고</strong> · {warning}</p>}
    </li>)}
  </ul>;
}

function allowDiscard(text: string, recovery: Recovery | null, prompt: string) {
  if (recovery?.kind === 'request') return window.confirm(`업무가 이미 생성됐을 수 있습니다. 목록에서 결과를 확인할 수 있습니다. ${prompt}`);
  if (recovery?.kind === 'refresh') return window.confirm(`업무를 만들었습니다. 목록을 다시 불러오면 확인할 수 있습니다. ${prompt}`);
  return !text || recovery?.kind === 'unavailable' || window.confirm(`붙여넣은 입력이 삭제됩니다. ${prompt}`);
}

export function IssuePasteDialog({ actorId, project, refresh, notify, onClose, onCreated, opener: openerProp }: Props) {
  const titleId = useId();
  const inputId = `${titleId}-input`;
  const [opener] = useState(() => openerProp ?? (typeof document === 'undefined' ? null : document.activeElement));
  const input = useRef<HTMLTextAreaElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [text, setText] = useState('');
  const [review, setReview] = useState<IssuePastePreview | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [error, setError] = useState('');
  const locked = Boolean(pending || recovery);
  const canApply = Boolean(review?.previewId && review.rows.length && !review.errors.length);
  const linkCount = review?.rows.reduce((count, row) => count + (row.predecessors?.length ?? 0), 0) ?? 0;
  const route = `/projects/${encodeURIComponent(project.id)}/issues`;

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }, [opener]);

  useEffect(() => {
    function guard(event: Event) {
      if (event.defaultPrevented) return;
      if (request.current) {
        event.preventDefault();
        notify('업무 붙여넣기 요청이 끝난 뒤 이동해 주세요.', 'error');
      } else if (allowDiscard(text, recovery, '이동할까요?')) {
        afterAcceptedNavigation(event, onClose);
      } else {
        event.preventDefault();
      }
    }
    function unload(event: BeforeUnloadEvent) {
      if (!request.current && (!text || recovery?.kind === 'unavailable')) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [notify, onClose, recovery, text]);

  useEffect(() => {
    if (pending) return;
    if (recovery?.kind === 'unavailable') errorNotice.current?.focus();
    else if (recovery) {
      errorNotice.current?.scrollIntoView({ block: 'nearest' });
      retryButton.current?.focus();
    }
    else if (review) reviewHeading.current?.focus();
    else if (error) input.current?.focus();
  }, [error, pending, recovery, review]);

  function close() {
    if (request.current || !allowDiscard(text, recovery, '창을 닫을까요?')) return;
    onClose();
    if (recovery) {
      void refresh().catch(() => notify('최신 업무 목록을 불러오지 못했습니다.', 'error'));
    }
  }

  function changeInput(value: string) {
    setText(value);
    setReview(null);
    setError('');
  }

  function send<T>(action: 'paste-preview' | 'paste-apply', body: object, signal: AbortSignal) {
    return api<T>(`${route}/${action}`, { method: 'POST', body: JSON.stringify(body), signal, headers: { 'X-Actor-Id': actorId } });
  }

  async function run(kind: Pending, action: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(kind);
    setError('');
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '업무 붙여넣기 요청을 처리하지 못했습니다.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || locked) return;
    void run('preview', async signal => {
      setReview(null);
      const result = await send<IssuePastePreview>('paste-preview', { text }, signal);
      if (!signal.aborted) setReview(result);
    });
  }

  function apply() {
    const previewId = review?.previewId;
    if (!previewId || !canApply || recovery?.kind === 'unavailable') return;
    void run('apply', async signal => {
      let receipt: IssuePasteResult;
      if (recovery?.kind === 'refresh') {
        receipt = recovery.receipt;
      } else {
        try {
          const result = await send<IssuePasteResult>('paste-apply', { previewId }, signal);
          if (typeof result?.duplicate !== 'boolean' || !Array.isArray(result.issues) || result.issues.length !== review.rows.length
            || !result.issues.every(issue => issue?.projectId === project.id && typeof issue.id === 'string' && typeof issue.key === 'string')
            || !matchesReviewedLinks(review, result, linkCount)) {
            throw new Error('업무 생성 응답을 해석하지 못했습니다.');
          }
          receipt = result;
        } catch (cause) {
          if (signal.aborted) return;
          if (cause instanceof ApiError && cause.status === 409) {
            const reason = (cause.details as { reason?: string } | undefined)?.reason;
            if (reason === 'result_unavailable') {
              setRecovery({ kind: 'unavailable' });
              setError(cause.message);
              return;
            }
            if (recovery?.kind === 'request') {
              setRecovery({ kind: 'unavailable' });
              setError(`${cause.message} 업무가 이미 생성됐을 수 있습니다. 다시 붙여넣기 전에 목록에서 앞선 요청의 결과를 확인해 주세요.`);
              return;
            }
            setReview(null);
            setRecovery(null);
            setError(cause.message);
          } else if (cause instanceof ApiError && [400, 401, 403, 404, 422].includes(cause.status) && !recovery) {
            setReview(null);
            setError(cause.message);
          } else {
            setRecovery({ kind: 'request' });
            setError('업무 생성 결과를 확인하지 못했습니다. 같은 요청으로 결과를 다시 확인해 주세요.');
          }
          return;
        }
      }
      if (signal.aborted) return;
      try {
        await refresh();
      } catch {
        if (!signal.aborted) {
          setRecovery({ kind: 'refresh', receipt });
          setError(`${issueAndLinkCounts(receipt.issues.length, receipt.dependencies?.length ?? 0)}를 만들었습니다. 최신 목록을 불러오지 못했습니다. 결과를 다시 확인해 주세요.`);
        }
        return;
      }
      if (signal.aborted) return;
      onClose();
      notify(`${issueAndLinkCounts(receipt.issues.length, receipt.dependencies?.length ?? 0)}를 만들었습니다.`);
      onCreated?.(receipt);
    });
  }

  /* Focus goes back to the opener in the unmount cleanup above. */
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined}
      className="flex max-h-[calc(100dvh-24px)] w-[min(680px,calc(100%-24px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()}
      onInteractOutside={event => event.preventDefault()}>
    <header className="flex-none border-b border-border-subtle px-5 py-3.5 max-[520px]:px-3">
      <DialogTitle className="text-xl leading-snug">업무 붙여넣기</DialogTitle>
      <p className="mt-1 mb-0 text-sm leading-normal [overflow-wrap:anywhere] text-fg-tertiary"><strong>{project.key} · {project.name}</strong>에 표의 행마다 새 업무를 만들고 선행 업무를 연결할 수 있습니다.</p>
    </header>
    <div className="issue-paste-content grid min-h-0 flex-auto gap-3.5 overflow-auto overscroll-contain px-5 py-3.5 [overflow-wrap:anywhere] max-[520px]:px-3">
      <form className="grid min-w-0 gap-2" onSubmit={preview}>
        <label htmlFor={inputId} className="text-sm font-semibold">붙여넣을 업무</label>
        <p id={`${inputId}-help`} className="m-0 text-sm leading-normal text-fg-tertiary">첫 행에 열 이름이 있는 TSV 또는 CSV를 붙여넣으세요. 제목은 필수이며 날짜는 YYYY-MM-DD 형식입니다. 한 번에 최대 100행을 만들 수 있습니다.</p>
        <Textarea id={inputId} ref={input} rows={5} className="max-h-48 min-h-[108px] px-2.5 py-2 text-base leading-[1.45] [tab-size:4]" aria-describedby={`${inputId}-help`}
          disabled={locked} value={text} onChange={event => changeInput(event.target.value)} spellCheck={false} />
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2.5 [&_details_p]:m-0 [&_details_p]:text-sm [&_details_p]:leading-normal [&_details_p]:text-fg-tertiary">
          <details>
            <summary className="cursor-pointer py-[7px] text-sm text-fg-secondary">TSV 예시</summary>
            <pre tabIndex={0} aria-label="업무 붙여넣기 예시" className="m-0 mb-2 max-w-full overflow-auto rounded-md bg-layer-1 p-2 text-sm leading-normal [tab-size:4]">{example}</pre>
            <p>같은 표에서 만들 업무는 <code>new:review</code>처럼 임시 키 앞에 <code>new:</code>를 붙이세요. 이미 저장된 업무는 현재 프로젝트의 업무 키로 연결하고, 선행 업무가 여럿이면 쉼표로 구분하세요.</p>
            <p>연결 유형은 FS, SS, FF, SF를 씁니다. 유형과 근무일 간격은 모두에 적용할 값 하나를 적거나, 선행 업무 순서대로 쉼표로 구분하세요. 비워두면 FS와 0근무일을 사용합니다.</p>
            <p>설명, 유형, 상태, 우선순위, 담당자, 목표 마감일, 라벨 열도 추가할 수 있습니다. 담당자는 이름이나 이메일을 입력하고 라벨은 쉼표로 구분하세요. CSV에서 쉼표가 들어간 셀은 큰따옴표로 감싸세요.</p>
            <Button type="button" variant="ghost" className="mt-1.5" disabled={locked || Boolean(text)} onClick={() => { changeInput(example); input.current?.focus(); }}>예시 넣기</Button>
          </details>
          <Button type="submit" variant="outline" disabled={locked || !text.trim()}>미리보기</Button>
        </div>
      </form>
      {pending && <p role="status" className="m-0 text-sm text-fg-secondary">{pending === 'preview' ? '입력한 업무를 검토 중입니다.' : '업무 생성 결과를 확인 중입니다.'}</p>}
      {error && <p role="alert" className={errorBox} ref={errorNotice} tabIndex={-1}>{error}</p>}
      {review && <section className="issue-paste-review" aria-label="새 업무 미리보기">
        <h3 ref={reviewHeading} tabIndex={-1}>미리보기 · 업무 {review.rows.length}개</h3>
        {linkCount > 0 && <p className="issue-paste-link-count">선후행 연결 {linkCount}개</p>}
        {!!review.errors.length && <div className={errorBox} role="alert">
          <strong>업무를 만들려면 입력 오류 {review.errors.length}건을 수정하세요.</strong>
          <ul>{review.errors.map(({ line, message }, index) => <li key={index}>{line !== null && `${line}행 · `}{message}</li>)}</ul>
        </div>}
        {!!review.rows.length && <ol className="issue-paste-rows">{review.rows.map(row => <li key={row.line}>
          <h4><small>{row.line}행</small> {row.title}</h4>
          <dl>
            <div><dt>유형</dt><dd>{row.typeName}</dd></div>
            <div><dt>상태</dt><dd>{row.statusLabel}</dd></div>
            <div><dt>우선순위</dt><dd>{PRIORITY[row.priority]}</dd></div>
            <div><dt>담당자</dt><dd>{row.assigneeLabel ?? '미지정'}</dd></div>
            <div><dt>시작일</dt><dd>{row.startDate ?? '미정'}</dd></div>
            <div><dt>종료일</dt><dd>{row.endDate ?? '미정'}</dd></div>
            <div><dt>목표 마감일</dt><dd>{row.dueDate ?? '미정'}</dd></div>
            {!!row.labels.length && <div><dt>라벨</dt><dd>{row.labels.join(', ')}</dd></div>}
            {row.temporaryKey && <div><dt>임시 키</dt><dd>{row.temporaryKey}</dd></div>}
          </dl>
          {row.predecessors?.length ? <PredecessorPreview line={row.line} predecessors={row.predecessors} /> : null}
          {row.description && <details><summary>설명</summary><p>{row.description}</p></details>}
        </li>)}</ol>}
      </section>}
    </div>
    <footer className="flex flex-none flex-wrap justify-end gap-2 border-t border-border-subtle px-5 py-3.5 max-[520px]:px-3">
      <Button type="button" variant="ghost" disabled={Boolean(pending)} onClick={close}>닫기</Button>
      {recovery && recovery.kind !== 'unavailable' ? <Button type="button" ref={retryButton}
        disabled={Boolean(pending)} onClick={apply}>적용 결과 다시 확인</Button>
        : !recovery && review?.rows.length ? <Button type="button"
          disabled={Boolean(pending) || !canApply} onClick={apply}>{issueAndLinkCounts(review.rows.length, linkCount)} 만들기</Button> : null}
    </footer>
    </DialogContent>
  </Dialog>;
}
