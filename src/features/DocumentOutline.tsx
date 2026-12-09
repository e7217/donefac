'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { Copy, Link2 } from 'lucide-react';
import type { DocumentTocLayout } from '../../shared/document-nodes';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import './document-outline.css';

/* Copy/create section link buttons: a 36px column beside each entry; a disabled one keeps its title hint. */
const outlineLinkClass = 'h-auto w-9 flex-none rounded-sm text-brand-fg hover:text-brand-fg disabled:pointer-events-auto disabled:cursor-default max-[560px]:w-11';

export type DocumentOutlineEntry<Target extends string | number = string> = {
  target: Target;
  level: number;
  title: string;
  sectionId?: string;
  sectionLinkPending?: boolean;
};

export function revealDocumentTarget(target: HTMLElement, contentRoot: HTMLElement, moveFocus = false) {
  if (!contentRoot.contains(target)) return;
  for (let parent = target.parentElement; parent && parent !== contentRoot; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  target.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (moveFocus) target.focus({ preventScroll: true });
}

export function jumpToReadonlyHeading(root: HTMLElement, target: string): boolean {
  const heading = Array.from(root.querySelectorAll<HTMLElement>(`[data-document-outline-target="${CSS.escape(target)}"]`))
    .find(element => element.closest('[data-document-outline-root]') === root);
  if (!heading) return false;
  revealDocumentTarget(heading, root, true);
  return true;
}

export function OutlineEntries<Target extends string | number>({ entries, onNavigate, onMouseDown, onCreateSectionLink, onCopySectionLink, label = '문서 제목', layout = 'list', limit = entries.length, activeTarget }: {
  entries: DocumentOutlineEntry<Target>[];
  activeTarget?: Target;
  onNavigate: (target: Target) => void;
  onMouseDown?: (event: MouseEvent<HTMLElement>) => void;
  onCreateSectionLink?: (target: Target) => void;
  onCopySectionLink?: (sectionId: string) => void;
  label?: string;
  layout?: DocumentTocLayout;
  limit?: number;
}) {
  const titleCounts = new Map<string, number>();
  for (const { title } of entries) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return <nav className="document-outline-navigation" aria-label={label} data-outline-layout={layout}>
    <ol className="document-outline-entries" role="list">
      {entries.slice(0, limit).map(({ target, level, title, sectionId, sectionLinkPending }) => {
        const occurrence = (occurrences.get(title) ?? 0) + 1;
        const total = titleCounts.get(title) ?? 1;
        occurrences.set(title, occurrence);
        const label = total > 1 ? `${title} (${occurrence}/${total})` : title;
        return <li key={target} data-heading-level={level}>
          <button className="document-outline-entry" type="button" aria-current={target === activeTarget ? 'location' : undefined}
            onMouseDown={onMouseDown} onClick={() => onNavigate(target)}>
            {label}
          </button>
          {sectionId && onCopySectionLink && <Button variant="ghost" size="icon-sm" className={outlineLinkClass} type="button"
            aria-label={`절 링크 복사 ${label}`} title={sectionLinkPending ? '절 링크 저장 후 복사할 수 있습니다.' : '절 링크 복사'}
            disabled={sectionLinkPending} onMouseDown={onMouseDown} onClick={() => onCopySectionLink(sectionId)}>
            <Copy className="size-[15px]" aria-hidden="true" />
          </Button>}
          {!sectionId && onCreateSectionLink && <Button variant="ghost" size="icon-sm" className={outlineLinkClass} type="button"
            aria-label={`절 링크 만들기 ${label}`} title="절 링크 만들기"
            onMouseDown={onMouseDown} onClick={() => onCreateSectionLink(target)}>
            <Link2 className="size-[15px]" aria-hidden="true" />
          </Button>}
        </li>;
      })}
    </ol>
  </nav>;
}

type SectionLinkFeedback = { copied: true } | { copied: false; href: string } | null;

/* Copies a section link; when the clipboard is refused, the address is shown in a selected input instead. */
function useSectionLinkCopy(shown: boolean) {
  const [feedback, setFeedback] = useState<SectionLinkFeedback>(null);
  const fallback = useRef<HTMLInputElement>(null);
  const copyRequest = useRef(0);
  useEffect(() => {
    if (!shown || feedback?.copied !== false) return;
    fallback.current?.focus();
    fallback.current?.select();
  }, [shown, feedback]);
  async function copy(getHref: (sectionId: string) => string, sectionId: string) {
    const href = new URL(getHref(sectionId), window.location.href).href;
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(href);
      if (copyRequest.current === request) setFeedback({ copied: true });
    } catch {
      if (copyRequest.current === request) setFeedback({ copied: false, href });
    }
  }
  return { feedback, fallback, copy };
}

function SectionLinkFeedbackLines({ pending, feedback, fallback }: {
  pending: boolean;
  feedback: SectionLinkFeedback;
  fallback: RefObject<HTMLInputElement | null>;
}) {
  return <>
    {pending && <p className="document-outline-link-feedback" role="status">
      문서를 저장하거나 동기화하면 절 링크를 복사할 수 있습니다.
    </p>}
    {feedback?.copied === true && <p className="document-outline-link-feedback" role="status">절 링크를 복사했습니다.</p>}
    {feedback?.copied === false && <div className="document-outline-link-feedback">
      <label>절 링크 주소<Input ref={fallback} className="mt-1" readOnly value={feedback.href} onFocus={event => event.currentTarget.select()} /></label>
    </div>}
  </>;
}

export function DocumentOutline<Target extends string | number>({ entries, onNavigate, preservePointerSelection = false, onCreateSectionLink, sectionLinkHref }: {
  entries: DocumentOutlineEntry<Target>[];
  onNavigate: (target: Target) => void;
  preservePointerSelection?: boolean;
  onCreateSectionLink?: (target: Target) => void;
  sectionLinkHref?: (sectionId: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const { feedback, fallback, copy } = useSectionLinkCopy(expanded);
  if (!entries.length) return null;
  const onMouseDown = preservePointerSelection ? (event: MouseEvent<HTMLElement>) => event.preventDefault() : undefined;
  return <details className="document-outline" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="document-outline-summary" onMouseDown={onMouseDown}>문서 목차</summary>
    {expanded && <>
      <OutlineEntries entries={entries} onNavigate={onNavigate} onMouseDown={onMouseDown} onCreateSectionLink={onCreateSectionLink}
        onCopySectionLink={sectionLinkHref && (sectionId => { void copy(sectionLinkHref, sectionId); })} />
      <SectionLinkFeedbackLines pending={entries.some(entry => entry.sectionLinkPending)} feedback={feedback} fallback={fallback} />
    </>}
  </details>;
}

const railDashLimit = 40;
const hoverOpenDelay = 120;
const hoverCloseDelay = 200;

/* Like Notion's floating table of contents: short dashes on the right edge of the page mark the headings
   (the current one darker); hovering them, or pressing them, opens the heading list. */
export function FloatingDocumentOutline<Target extends string | number>({ entries, activeTarget, onNavigate, onCreateSectionLink, sectionLinkHref }: {
  entries: DocumentOutlineEntry<Target>[];
  activeTarget?: Target;
  onNavigate: (target: Target) => void;
  onCreateSectionLink?: (target: Target) => void;
  sectionLinkHref?: (sectionId: string) => string;
}) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const { feedback, fallback, copy } = useSectionLinkCopy(open);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    if (!pinned) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setPinned(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [pinned]);
  if (!entries.length) return null;
  // Keep the editor's selection when the list is used with a pointer.
  const keepSelection = (event: MouseEvent<HTMLElement>) => event.preventDefault();
  function closeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setPinned(false);
    setHovered(false);
    rail.current?.focus({ preventScroll: true });
  }
  const activeIndex = activeTarget === undefined ? -1 : entries.findIndex(entry => entry.target === activeTarget);
  return <div ref={root} className="document-floating-outline" data-open={open || undefined} onKeyDown={closeWithKeyboard}
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse') return;
      // A short delay, so a pointer passing over the dashes, or pressing them right away, does not open the list by hover.
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = window.setTimeout(() => setHovered(true), hoverOpenDelay);
    }}
    onPointerLeave={event => {
      if (event.pointerType !== 'mouse') return;
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = window.setTimeout(() => setHovered(false), hoverCloseDelay);
    }}>
    <button ref={rail} type="button" className="document-floating-outline-rail" aria-label="문서 목차" title="문서 목차"
      aria-expanded={open} onMouseDown={keepSelection} onClick={() => setPinned(value => !value)}>
      {entries.slice(0, railDashLimit).map((entry, index) => <span key={entry.target} aria-hidden="true"
        data-heading-level={Math.min(entry.level, 4)} data-active={index === activeIndex || undefined} />)}
    </button>
    {open && <div className="document-floating-outline-panel">
      <OutlineEntries entries={entries} activeTarget={activeTarget} onNavigate={onNavigate} onMouseDown={keepSelection}
        onCreateSectionLink={onCreateSectionLink}
        onCopySectionLink={sectionLinkHref && (sectionId => { void copy(sectionLinkHref, sectionId); })} />
      <SectionLinkFeedbackLines pending={entries.some(entry => entry.sectionLinkPending)} feedback={feedback} fallback={fallback} />
    </div>}
  </div>;
}
