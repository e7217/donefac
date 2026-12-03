'use client';

import { useCallback, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { ArrowRight, Save, X } from 'lucide-react';
import type { Issue, SchedulePreview } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { cn } from '@/src/lib/utils';
import { issueDialogBody, issueDialogContent, issueDialogFooter, issueDialogHeader, issueDialogTitle, issueFormError, issueSectionEmpty, issueWarningBox } from './issue-form-classes';

type Props = {
  preview: SchedulePreview;
  issues: readonly Issue[];
  issueId: string;
  busy: boolean;
  staleMessage?: string;
  onClose: () => void;
  onReviewAgain: () => void;
  onSave: () => void;
};

/**
 * A review step over the issue panel. The panel restores focus itself when the step closes, so Radix
 * does not move focus on open or close; Escape closes unless busy, and an outside click does nothing.
 */
function ReviewDialog({ busy, onClose, content, focus, children }: {
  busy: boolean; onClose: () => void; content: RefObject<HTMLDivElement | null>; focus: () => void; children: ReactNode;
}) {
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent ref={content} showCloseButton={false} aria-describedby={undefined} aria-busy={busy} className={cn(issueDialogContent, 'min-w-0')}
      onOpenAutoFocus={event => { event.preventDefault(); focus(); }} onCloseAutoFocus={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onInteractOutside={event => event.preventDefault()}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
      {children}
    </DialogContent>
  </Dialog>;
}

export function IssueScheduleSaveReview({ preview, issues, issueId, busy, staleMessage, onClose, onReviewAgain, onSave }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);

  // The portal mounts after the first commit, so the first focus happens in onOpenAutoFocus.
  const focus = useCallback(() => {
    const target = staleMessage && !busy ? reviewButton.current : dialog.current;
    target?.focus({ preventScroll: true });
  }, [busy, staleMessage]);
  useLayoutEffect(focus, [focus, preview]);

  const change = preview.changes.find(row => row.id === issueId);
  const dates = change ? [
    { label: '시작일', from: change.fromStart, to: change.toStart },
    { label: '종료일', from: change.fromEnd, to: change.toEnd },
    { label: '목표 마감일', from: change.fromDue ?? null, to: change.toDue ?? null },
  ].filter(({ from, to }) => from !== to) : [];
  const warnings = [...new Set([...preview.warnings, ...(preview.teamBlockerWarnings ?? [])])];
  const relatedNames = new Map(issues.filter(issue => issue.id !== issueId).map(issue => [issue.key, issue.title]));
  const blocking = preview.blocking ?? [];
  const action = staleMessage ? onReviewAgain : onSave;

  return <ReviewDialog busy={busy} onClose={onClose} content={dialog} focus={focus}>
    <header className={issueDialogHeader}><DialogTitle className={issueDialogTitle}>일정 변경 검토</DialogTitle>
      <Button variant="ghost" size="icon-sm" type="button" onClick={onClose} disabled={busy} aria-label="일정 검토 닫기"><X size={20} /></Button>
    </header>
    <div className={issueDialogBody}>
      {staleMessage && <div className={issueFormError} role="alert">{staleMessage}</div>}
      {dates.length > 0 && <dl className="m-0 grid gap-2 text-sm">
        {dates.map(({ label, from, to }) => <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1" key={label}>
          <dt>{label}</dt>
          <dd className="m-0 flex items-center gap-1.5"><span>{from ?? '미정'}</span><ArrowRight size={14} role="img" aria-label="에서" /><strong>{to ?? '미정'}</strong></dd>
        </div>)}
      </dl>}
      {warnings.length > 0 && <div className={issueWarningBox}><ul className="my-0.5 grid gap-1.5 pl-4 [overflow-wrap:anywhere]">
        {warnings.map(message => {
          const keys = new Set(message.match(/[A-Z][A-Z0-9_]*-\d+/gu));
          const names = [...keys].flatMap(key => {
            const title = relatedNames.get(key);
            return title ? [`${key} ${title}`] : [];
          });
          return <li key={message}>{message}{names.length > 0 && <small className="mt-0.5 block">{names.join(' · ')}</small>}</li>;
        })}
      </ul></div>}
      {blocking.length > 0 && <div className={issueFormError} role="alert">{blocking.map(message => <p className="m-0" key={message}>{message}</p>)}</div>}
      {!staleMessage && !warnings.length && !blocking.length && <p className={issueSectionEmpty}>확인된 일정 충돌이 없습니다.</p>}
    </div>
    <footer className={issueDialogFooter}>
      <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>날짜 다시 편집</Button>
      <Button ref={reviewButton} type="button" onClick={action}
        disabled={busy || !staleMessage && (!preview.previewId || blocking.length > 0)}>
        {!staleMessage && <Save size={15} aria-hidden="true" />}{busy ? '처리 중…' : staleMessage ? '다시 검토' : '검토한 날짜로 저장'}
      </Button>
    </footer>
  </ReviewDialog>;
}

export function IssueSaveRecovery({ busy, onClose, onRetry }: { busy: boolean; onClose: () => void; onRetry: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const focus = useCallback(() => (busy ? dialog.current : retry.current)?.focus({ preventScroll: true }), [busy]);
  useLayoutEffect(focus, [focus]);
  return <ReviewDialog busy={busy} onClose={onClose} content={dialog} focus={focus}>
    <header className={issueDialogHeader}><DialogTitle className={issueDialogTitle}>업무 저장 결과 확인</DialogTitle></header>
    <div className={issueDialogBody}>저장 응답을 받지 못했습니다. 같은 요청으로 결과를 확인할 수 있습니다.</div>
    <footer className={issueDialogFooter}>
      <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>닫기</Button>
      <Button ref={retry} type="button" onClick={onRetry} disabled={busy}>
        {busy ? '확인 중…' : '저장 결과 다시 확인'}
      </Button>
    </footer>
  </ReviewDialog>;
}
