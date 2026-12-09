'use client';

import { useEditorState, type Editor } from '@tiptap/react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { documentBlockAt } from './document-block-actions';
import { blockMovesAvailable, caretBlockIndex, moveTopLevelBlock } from './document-block-commands';
import { Button } from '@/src/components/ui/button';
import { docsToolbarButtonClass } from './document-ui';

/* The toolbar's move buttons for the block that holds the caret. The block handle menu and
   Ctrl/⌘+Shift+↑/↓ use the same commands. */
export function DocumentBlockOrder({ editor, collaborative }: { editor: Editor; collaborative: boolean }) {
  const available = useEditorState({ editor, selector: ({ editor: instance }) => {
    const index = caretBlockIndex(instance);
    const block = index === null || !instance ? null : documentBlockAt(instance.state.doc, index);
    if (!block || block.lastIndex < 1 || !instance) return null;
    const atLimit = !blockMovesAvailable(instance, collaborative);
    return { index: block.index, up: !atLimit && block.index > 0, down: !atLimit && block.index < block.lastIndex, atLimit };
  } });
  if (!available) return null;

  return <span role="group" aria-label="본문 블록 순서" className="inline-flex items-center">
    <Button type="button" variant="ghost" size="icon-sm" className={docsToolbarButtonClass} aria-label="블록 위로 이동" title="블록 위로 이동" disabled={!available.up}
      onMouseDown={event => event.preventDefault()} onClick={() => moveTopLevelBlock(editor, available.index, available.index - 1, collaborative)}>
      <ArrowUp aria-hidden="true" />
    </Button>
    <Button type="button" variant="ghost" size="icon-sm" className={docsToolbarButtonClass} aria-label="블록 아래로 이동" title="블록 아래로 이동" disabled={!available.down}
      onMouseDown={event => event.preventDefault()} onClick={() => moveTopLevelBlock(editor, available.index, available.index + 1, collaborative)}>
      <ArrowDown aria-hidden="true" />
    </Button>
    {available.atLimit && <span role="status">이 문서의 블록 이동 기록이 한도에 도달했습니다.</span>}
  </span>;
}
