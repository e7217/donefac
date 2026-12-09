'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Editor } from '@tiptap/react';
import { Selection, TextSelection } from '@tiptap/pm/state';
import {
  ArrowDown, ArrowUp, Copy, GripVertical, Heading1, Heading2, Heading3, Link2, List, ListChecks, ListOrdered, MessageSquare, Pilcrow,
  Quote, Trash2,
} from 'lucide-react';
import type { DocumentSourceSelection } from '../../shared/types';
import {
  blockCommentRange, blockConversions, deleteBlock, documentBlockAt, documentBlockIndexAt, duplicateBlock, duplicateBlocker,
  type BlockConversionId,
} from './document-block-actions';
import { blockMovesAvailable, caretBlockIndex, convertBlock, moveTopLevelBlock } from './document-block-commands';
import { Button } from '@/src/components/ui/button';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/src/components/ui/dropdown-menu';

/* Notion-style block handle (⋮⋮) for the document body's top-level blocks. Dragging it moves the block; pressing it,
   right-clicking it or Ctrl/⌘+Shift+\ opens the block menu. Moves go through moveTopLevelBlock, so a collaborative
   document records them in its block order and peers keep their edits and carets inside the block. */

const DRAG_THRESHOLD = 4;
const HOVER_GRACE_MS = 250;
const CONVERSION_ICONS: Record<BlockConversionId, typeof Pilcrow> = {
  paragraph: Pilcrow, heading1: Heading1, heading2: Heading2, heading3: Heading3,
  bulletList: List, orderedList: ListOrdered, taskList: ListChecks, blockquote: Quote,
};

type Props = {
  editor: Editor;
  collaborative: boolean;
  /* The block menu is opened from the keyboard by bumping this number. */
  menuRequest: number;
  commentUnavailable?: string;
  onComment: (range: DocumentSourceSelection, opener: HTMLButtonElement) => void;
  sectionLink?: { pending: (sectionId: string) => boolean; copy: (sectionId: string) => void };
  notify: (message: string, kind?: 'success' | 'error') => void;
};

/* Follows a block's start through edits (a peer's typing or move) while the menu is open or the block is dragged. */
function useTrackedBlock(editor: Editor) {
  const [offset, setOffset] = useState<number | null>(null);
  const current = useRef<number | null>(null);
  useEffect(() => {
    const follow = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
      if (current.current === null || !transaction.docChanged) return;
      const mapped = transaction.mapping.mapResult(current.current, 1);
      current.current = mapped.deleted ? null : mapped.pos;
      setOffset(current.current);
    };
    editor.on('transaction', follow);
    return () => { editor.off('transaction', follow); };
  }, [editor]);
  const track = useCallback((index: number | null) => {
    const block = index === null ? null : documentBlockAt(editor.state.doc, index);
    current.current = block ? block.offset : null;
    setOffset(current.current);
  }, [editor]);
  const index = offset === null || offset >= editor.state.doc.content.size ? null : documentBlockIndexAt(editor.state.doc, offset);
  return { index, track, lost: offset === null };
}

/* The editor's positioned wrapper (`.docs-editor-wrap`); the handle and drop line are placed inside it. */
function editorWrap(editor: Editor): HTMLElement | null {
  return editor.view.dom.closest<HTMLElement>('.docs-editor-wrap');
}

function blockElement(editor: Editor, index: number): HTMLElement | null {
  const block = documentBlockAt(editor.state.doc, index);
  const dom = block ? editor.view.nodeDOM(block.offset) : null;
  return dom instanceof HTMLElement ? dom : null;
}

/* The handle sits beside the block's first line, so headings and paragraphs line up with their text. */
function handleTop(editor: Editor, index: number): number | null {
  const block = documentBlockAt(editor.state.doc, index);
  const element = blockElement(editor, index);
  const wrap = editorWrap(editor);
  if (!block || !element || !wrap) return null;
  const wrapTop = wrap.getBoundingClientRect().top;
  const first = Selection.findFrom(editor.state.doc.resolve(block.offset), 1, true);
  if (first instanceof TextSelection && first.from < block.offset + block.node.nodeSize) {
    const line = editor.view.coordsAtPos(first.from);
    return (line.top + line.bottom) / 2 - wrapTop;
  }
  return element.getBoundingClientRect().top - wrapTop + 12;
}

function blockIndexAtPoint(editor: Editor, clientX: number, clientY: number): number | null {
  const box = editor.view.dom.getBoundingClientRect();
  if (clientY < box.top || clientY > box.bottom) return null;
  // The gutter left of the text belongs to the block beside it.
  const left = Math.min(Math.max(clientX, box.left + 4), box.right - 4);
  const found = editor.view.posAtCoords({ left, top: clientY });
  if (!found) return null;
  return documentBlockIndexAt(editor.state.doc, found.inside >= 0 ? found.inside : Math.min(found.pos, editor.state.doc.content.size - 1));
}

/* Where a dragged block would land: the gap before block `slot` (or after the last block). */
function dropSlot(editor: Editor, clientY: number): { slot: number; top: number } | null {
  const last = documentBlockAt(editor.state.doc, 0)?.lastIndex ?? -1;
  if (last < 0) return null;
  for (let index = 0; index <= last; index++) {
    const rect = blockElement(editor, index)?.getBoundingClientRect();
    if (rect && clientY < rect.top + rect.height / 2) return { slot: index, top: rect.top };
  }
  const rect = blockElement(editor, last)?.getBoundingClientRect();
  return rect ? { slot: last + 1, top: rect.bottom } : null;
}

export function DocumentBlockHandle({ editor, collaborative, menuRequest, commentUnavailable, onComment, sectionLink, notify }: Props) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  // Touch layouts show the handle for the caret block only while the body has focus.
  const focusedCaretBlock = useCallback(() => editor.isFocused ? caretBlockIndex(editor) : null, [editor]);
  const [caretIndex, setCaretIndex] = useState<number | null>(focusedCaretBlock);
  const [touchLayout, setTouchLayout] = useState(false);
  const [menuOpen, setOpen] = useState(false);
  const [drop, setDrop] = useState<{ slot: number; top: number } | null>(null);
  const [, setRevision] = useState(0);
  const menuBlock = useTrackedBlock(editor);
  const dragBlock = useTrackedBlock(editor);
  const button = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<number | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; dragging: boolean } | null>(null);
  const handledRequest = useRef(menuRequest);
  const pendingAction = useRef<(() => void) | null>(null);

  useEffect(() => {
    const media = window.matchMedia('(pointer: coarse), (max-width: 800px)');
    const update = () => setTouchLayout(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const update = () => { setCaretIndex(focusedCaretBlock()); setRevision(value => value + 1); };
    editor.on('transaction', update);
    editor.on('focus', update);
    editor.on('blur', update);
    return () => { editor.off('transaction', update); editor.off('focus', update); editor.off('blur', update); };
  }, [editor, focusedCaretBlock]);

  // Desktop shows the handle for the block under the pointer, like Notion; touch layouts show it for the caret block.
  useEffect(() => {
    const area = editorWrap(editor);
    if (!area || touchLayout) return;
    const clear = () => { if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); hoverTimer.current = null; };
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || drag.current) return;
      if (button.current?.contains(event.target as Node)) { clear(); return; }
      const index = blockIndexAtPoint(editor, event.clientX, event.clientY);
      if (index === null) return;
      clear();
      setHoverIndex(index);
    };
    const leave = () => {
      clear();
      hoverTimer.current = window.setTimeout(() => setHoverIndex(null), HOVER_GRACE_MS);
    };
    area.addEventListener('pointermove', move);
    area.addEventListener('pointerleave', leave);
    return () => { clear(); area.removeEventListener('pointermove', move); area.removeEventListener('pointerleave', leave); };
  }, [editor, touchLayout]);

  // A peer removing the block closes its menu instead of acting on another block.
  const open = menuOpen && !menuBlock.lost;
  const visibleIndex = open ? menuBlock.index : drop ? dragBlock.index : touchLayout ? caretIndex : hoverIndex;
  const editable = editor.isEditable;

  // The editor's DOM is current when React renders after an editor transaction, so the position is read here.
  const top = visibleIndex !== null && editable ? handleTop(editor, visibleIndex) : null;

  const openMenu = useCallback((index: number | null) => {
    if (index === null || !editor.isEditable) return;
    menuBlock.track(index);
    setOpen(true);
  }, [editor, menuBlock]);

  // Ctrl/⌘+Shift+\ in the editor asks for the caret block's menu.
  useEffect(() => {
    if (menuRequest === handledRequest.current) return;
    handledRequest.current = menuRequest;
    openMenu(caretBlockIndex(editor));
  }, [menuRequest, editor, openMenu]);

  const finishDrag = (commit: boolean, clientY?: number) => {
    const state = drag.current;
    drag.current = null;
    setDrop(null);
    if (!state?.dragging || !commit || clientY === undefined) return;
    const from = dragBlock.index;
    const target = dropSlot(editor, clientY);
    dragBlock.track(null);
    if (from === null) { notify('옮기던 블록이 다른 편집으로 바뀌어 이동을 취소했습니다.', 'error'); return; }
    if (!target) return;
    const to = target.slot > from ? target.slot - 1 : target.slot;
    if (to === from) return;
    if (!blockMovesAvailable(editor, collaborative)) { notify('이 문서의 블록 이동 기록이 한도에 도달했습니다.', 'error'); return; }
    moveTopLevelBlock(editor, from, to, collaborative);
  };

  useEffect(() => {
    if (!drop) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finishDrag(false);
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  });

  function pointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || visibleIndex === null) return;
    // Keep the editor's selection and stop the menu trigger from opening on press: a press opens it on release.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
    dragBlock.track(visibleIndex);
  }

  function pointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (!state.dragging) {
      if (Math.hypot(event.clientX - state.x, event.clientY - state.y) < DRAG_THRESHOLD || touchLayout) return;
      state.dragging = true;
    }
    const area = editorWrap(editor);
    const scroller = area?.closest('.docs-paper-scroll');
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      if (event.clientY < box.top + 40) scroller.scrollBy(0, -16);
      else if (event.clientY > box.bottom - 40) scroller.scrollBy(0, 16);
    }
    const target = dropSlot(editor, event.clientY);
    const box = area?.getBoundingClientRect();
    setDrop(target && box ? { slot: target.slot, top: target.top - box.top } : null);
  }

  function pointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (state.dragging) finishDrag(true, event.clientY);
    else {
      drag.current = null;
      const index = dragBlock.index;
      dragBlock.track(null);
      openMenu(index);
    }
  }

  const index = menuBlock.index;
  const block = open && index !== null ? documentBlockAt(editor.state.doc, index) : null;
  const movesAvailable = blockMovesAvailable(editor, collaborative);
  const duplicateReason = block ? duplicateBlocker(editor.state.doc, block.node) : null;
  const conversions = block ? blockConversions(block.node) : [];
  const commentRange = block ? blockCommentRange(editor.state.doc, block.index) : null;
  const sectionId = block?.node.type.name === 'heading' && typeof block.node.attrs.sectionId === 'string' ? block.node.attrs.sectionId as string : null;
  const dispatch = (create: (state: typeof editor.state) => import('@tiptap/pm/state').Transaction | null) => {
    const tr = create(editor.state);
    if (tr) { editor.view.dispatch(tr); editor.view.focus(); }
  };

  if (!editable) return null;
  return <>
    {drop && <div className="docs-block-drop-line" style={{ top: drop.top }} aria-hidden="true" />}
    <DropdownMenu open={open} onOpenChange={next => { if (next) openMenu(visibleIndex ?? caretBlockIndex(editor)); else setOpen(false); }}>
      <DropdownMenuTrigger asChild>
        <Button ref={button} type="button" variant="ghost" size="icon-xs" aria-label="블록 메뉴" title="끌어서 옮기기 · 눌러서 메뉴 열기"
          aria-keyshortcuts="Control+Shift+Backslash Meta+Shift+Backslash"
          className="docs-block-handle text-fg-tertiary" data-touch={touchLayout || undefined} data-dragging={drop ? '' : undefined}
          style={{ top: top ?? 0, visibility: top === null && !open ? 'hidden' : undefined }} tabIndex={-1}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
          onPointerCancel={() => finishDrag(false)} onLostPointerCapture={() => { if (drag.current?.dragging) finishDrag(false); }}
          onContextMenu={event => { event.preventDefault(); openMenu(visibleIndex); }}>
          <GripVertical aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="left" sideOffset={6} aria-label="블록 메뉴"
        className="w-56 max-h-[min(80vh,560px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
        onCloseAutoFocus={event => {
          const action = pendingAction.current;
          pendingAction.current = null;
          event.preventDefault();
          if (action) action();
          else editor.view.focus();
        }}>
        {block && <>
          <DropdownMenuItem disabled={!movesAvailable || block.index === 0} title={movesAvailable ? undefined : '이 문서의 블록 이동 기록이 한도에 도달했습니다.'}
            onSelect={() => { pendingAction.current = () => moveTopLevelBlock(editor, block.index, block.index - 1, collaborative); }}><ArrowUp aria-hidden="true" />위로 이동</DropdownMenuItem>
          <DropdownMenuItem disabled={!movesAvailable || block.index === block.lastIndex} title={movesAvailable ? undefined : '이 문서의 블록 이동 기록이 한도에 도달했습니다.'}
            onSelect={() => { pendingAction.current = () => moveTopLevelBlock(editor, block.index, block.index + 1, collaborative); }}><ArrowDown aria-hidden="true" />아래로 이동</DropdownMenuItem>
          <DropdownMenuItem disabled={Boolean(duplicateReason)} title={duplicateReason ?? undefined}
            onSelect={() => { pendingAction.current = () => dispatch(state => duplicateBlock(state, block.index)); }}><Copy aria-hidden="true" />복제</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => { pendingAction.current = () => dispatch(state => deleteBlock(state, block.index)); }}><Trash2 aria-hidden="true" />삭제</DropdownMenuItem>
          {conversions.length > 0 && <>
            <DropdownMenuSeparator />
            <div className="px-2 pt-1 pb-0.5 text-xs text-fg-tertiary" aria-hidden="true">블록 전환</div>
            {conversions.map(conversion => {
              const Icon = CONVERSION_ICONS[conversion.id];
              return <DropdownMenuCheckboxItem key={conversion.id} checked={conversion.active} aria-label={`${conversion.label}(으)로 전환`}
                onSelect={() => { pendingAction.current = () => { if (!conversion.active) convertBlock(editor, block.index, conversion.id); }; }}>
                <Icon aria-hidden="true" />{conversion.label}
              </DropdownMenuCheckboxItem>;
            })}
          </>}
          {(sectionId && sectionLink || commentRange) && <DropdownMenuSeparator />}
          {sectionId && sectionLink && <DropdownMenuItem disabled={sectionLink.pending(sectionId)}
            title={sectionLink.pending(sectionId) ? '절 링크 저장 후 복사할 수 있습니다.' : undefined}
            onSelect={() => { pendingAction.current = () => sectionLink.copy(sectionId); }}><Link2 aria-hidden="true" />절 링크 복사</DropdownMenuItem>}
          {commentRange && <DropdownMenuItem disabled={Boolean(commentUnavailable)} title={commentUnavailable}
            onSelect={() => { pendingAction.current = () => { if (button.current) onComment(commentRange, button.current); }; }}><MessageSquare aria-hidden="true" />이 블록에 댓글</DropdownMenuItem>}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}
