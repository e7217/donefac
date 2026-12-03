'use client';

import { lazy, memo, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { ArrowUpRight, BookOpen, X } from 'lucide-react';
import { documentReadingHash, savedDocumentSectionTitle } from '../../shared/document-sections';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';
import './issue-document-preview.css';

type DocumentReaderProps = {
  data: WorkspaceSnapshot;
  actorId: string;
  document: DocPage;
  openIssue: (id: string) => void;
  openDocument: (id: string) => void;
  referenceIssueId?: string;
};

const DocumentReader = lazy(async () => {
  const { DocumentBlocksProvider, ReadonlyDocumentContent } = await import('./DocumentBlocks');
  const DocumentReader = memo(function DocumentReader({ data, actorId, document, openIssue, openDocument, referenceIssueId, onReady }: DocumentReaderProps & {
    onReady: () => void;
  }) {
    useLayoutEffect(onReady, [onReady]);
    return <DocumentBlocksProvider data={data} actorId={actorId} documentId={document.id} content={document.content}
      openIssue={openIssue} openDocument={openDocument}>
      <ReadonlyDocumentContent content={document.content} documentId={document.id} nodeBudget={30_000} showOutline referenceIssueId={referenceIssueId} />
    </DocumentBlocksProvider>;
  });
  return { default: DocumentReader };
});

const outlineRoot = '[data-document-outline-root]';
const outlineHeading = '[data-document-outline-target]';

function sectionBeforeReference(reference: HTMLElement) {
  const root = reference.closest(outlineRoot);
  if (!root) return undefined;
  let sectionId: string | undefined;
  for (const heading of root.querySelectorAll<HTMLElement>(outlineHeading)) {
    if (heading.closest(outlineRoot) !== root) continue;
    if (!(heading.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    sectionId = heading.dataset.documentSectionId;
  }
  return sectionId;
}

export function IssueDocumentPreview({ data, actorId, projectId, document, onClose, onOpenDocument, openIssue, openDocument, referenceIssueId }: DocumentReaderProps & {
  projectId: string;
  onClose: () => void;
  onOpenDocument: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const activeReference = useRef<HTMLButtonElement | null>(null);
  const [bodyReady, setBodyReady] = useState(false);
  const [readingSectionId, setReadingSectionId] = useState<string>();
  const [navigation, setNavigation] = useState<{ version: number; issueId: string; message: string }>();
  const markBodyReady = useCallback(() => setBodyReady(true), []);
  const readingSectionTitle = useMemo(() => readingSectionId ? savedDocumentSectionTitle(document.content, readingSectionId) : undefined,
    [document.content, readingSectionId]);
  const readingHref = documentReadingHash(document.id, document.projectId ?? projectId,
    readingSectionTitle === undefined ? undefined : readingSectionId);

  useLayoutEffect(() => {
    activeReference.current?.removeAttribute('aria-current');
    activeReference.current = null;
  }, [document.version, referenceIssueId]);

  function moveToNextReference() {
    const container = body.current;
    if (!container || !referenceIssueId) return;
    const references = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-preview-issue-reference]'));
    const previous = activeReference.current;
    if (!references.length) {
      setReadingSectionId(undefined);
      setNavigation({ version: document.version, issueId: referenceIssueId, message: '미리보기에서 참조 위치를 표시할 수 없습니다.' });
      return;
    }
    const index = previous ? (references.indexOf(previous) + 1) % references.length : 0;
    const reference = references[index];
    previous?.removeAttribute('aria-current');
    reference.setAttribute('aria-current', 'location');
    activeReference.current = reference;
    for (let parent = reference.parentElement; parent && parent !== container; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    for (let parent = reference.parentElement; parent; parent = parent.parentElement) {
      if (parent.scrollWidth > parent.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowX)) {
        const target = reference.getBoundingClientRect();
        const bounds = parent.getBoundingClientRect();
        parent.scrollLeft += target.left < bounds.left || target.width > parent.clientWidth
          ? target.left - bounds.left
          : Math.max(0, target.right - bounds.left - parent.clientWidth);
      }
      if (parent === container) break;
    }
    const target = reference.getBoundingClientRect();
    container.scrollTop += target.top - container.getBoundingClientRect().top + (target.height - container.clientHeight) / 2;
    setReadingSectionId(sectionBeforeReference(reference));
    setNavigation({ version: document.version, issueId: referenceIssueId, message: `${references.length}곳 중 ${index + 1}번째 본문 참조` });
  }

  const footerButton = 'min-h-10';
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined}
      className="flex max-h-[min(760px,calc(100dvh-24px))] w-[min(720px,calc(100%-24px))] max-w-none flex-col gap-0 overflow-hidden border-border-default p-0 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); closeButton.current?.focus({ preventScroll: true }); }}
      // IssuePanel restores focus itself (requestAnimationFrame); Radix's own restore would race it.
      onCloseAutoFocus={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === 'Escape') event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && ['k', 's'].includes(event.key.toLowerCase())) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <DialogTitle className="sr-only">연결 문서 미리보기</DialogTitle>
      <header className="flex flex-none items-start justify-between gap-3 border-b border-border-subtle px-5 py-4 max-[480px]:px-3.5">
        <div className="min-w-0">
          <p className="m-0 mb-1 text-sm text-fg-tertiary">현재 저장본 · 버전 {document.version} · 읽기 전용</p>
          <h2 className="m-0 text-xl leading-snug [overflow-wrap:anywhere]">{document.title || '제목 없는 문서'}</h2>
        </div>
        <Button ref={closeButton} type="button" variant="ghost" size="icon" className="size-10 flex-none" aria-label="문서 미리보기 닫기" onClick={onClose}>
          <X size={19} aria-hidden="true" />
        </Button>
      </header>
      {/* `issue-document-preview-body` scopes the reference highlight inside the read-only document content. */}
      <div ref={body} className="issue-document-preview-body min-h-0 min-w-0 overflow-auto overscroll-contain px-5 pt-4 pb-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand max-[480px]:px-3.5 [&>.document-outline]:mt-0"
        role="region" aria-label="미리보기 본문" tabIndex={0}
        onFocusCapture={event => {
          const target = event.target;
          if (target instanceof HTMLElement && target.matches(outlineHeading) && target.closest(outlineRoot)?.parentElement === event.currentTarget) {
            setReadingSectionId(target.dataset.documentSectionId);
          }
        }}>
        <Suspense fallback={<p role="status">문서를 불러오는 중…</p>}>
          <DocumentReader data={data} actorId={actorId} document={document} openIssue={openIssue} openDocument={openDocument}
            referenceIssueId={referenceIssueId} onReady={markBodyReady} />
        </Suspense>
      </div>
      <footer className="flex flex-none flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface-1 px-5 py-2.5 max-[480px]:px-3.5">
        {readingSectionTitle !== undefined && <p className="m-0 w-full text-sm text-fg-tertiary [overflow-wrap:anywhere]">이어서 읽을 절 <strong>{readingSectionTitle || '제목 없는 절'}</strong></p>}
        {referenceIssueId && <>
          <span className="w-full text-sm text-fg-tertiary empty:absolute" role="status">
            {navigation?.version === document.version && navigation.issueId === referenceIssueId ? navigation.message : ''}
          </span>
          <Button type="button" variant="outline" className={footerButton} disabled={!bodyReady} onClick={moveToNextReference}>본문 참조로 이동</Button>
        </>}
        <Button asChild variant="outline" className={footerButton}>
          <a href={readingHref} target="_blank" rel="noopener noreferrer">
            <BookOpen size={15} aria-hidden="true" />새 탭에서 저장본 읽기
          </a>
        </Button>
        <Button type="button" variant="outline" className={footerButton} onClick={onOpenDocument}>
          문서 공간에서 열기 <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
      </footer>
    </DialogContent>
  </Dialog>;
}
