import { Selection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { collaborationBlockMoveCapacity } from '../../shared/collaboration-block-order';
import { moveCollaborationEditorBlock } from '../lib/collaboration-order-binding';
import { documentBlockAt, documentBlockIndexAt, moveBlockTransaction, type BlockConversionId } from './document-block-actions';

/* Editor commands behind the block handle, its menu, the move shortcut and the toolbar's move buttons. */

/* The top-level block that holds the caret, when the editor can act on it. */
export function caretBlockIndex(editor: Editor | null): number | null {
  if (!editor || editor.isDestroyed || !editor.isEditable || editor.view.composing) return null;
  const { selection, doc } = editor.state;
  const from = documentBlockIndexAt(doc, selection.from);
  const to = documentBlockIndexAt(doc, Math.max(selection.from, selection.to - 1));
  return from !== null && from === to ? from : null;
}

/* False when a collaborative document has used up its block move records. */
export function blockMovesAvailable(editor: Editor, collaborative: boolean): boolean {
  const sync = collaborative ? ySyncPluginKey.getState(editor.state) : undefined;
  return !sync || collaborationBlockMoveCapacity(sync.type) > 0;
}

/* Moves block `from` to index `to`. A collaborative document records the move in its block order so peers keep
   their edits and carets inside the block; the manual editor moves the node in one transaction. */
export function moveTopLevelBlock(editor: Editor, from: number, to: number, collaborative: boolean): boolean {
  if (!editor.isEditable || editor.view.composing || !documentBlockAt(editor.state.doc, from) || !documentBlockAt(editor.state.doc, to)) return false;
  if (collaborative) {
    const moved = moveCollaborationEditorBlock(editor, from, to);
    if (moved) editor.view.focus();
    return moved;
  }
  const tr = moveBlockTransaction(editor.state, from, to);
  if (!tr) return false;
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/* Turns the block into another form with the editor's own commands, as the toolbar does. */
export function convertBlock(editor: Editor, index: number, target: BlockConversionId): boolean {
  const block = documentBlockAt(editor.state.doc, index);
  if (!block || !editor.isEditable) return false;
  const { doc } = editor.state;
  const end = block.offset + block.node.nodeSize;
  const start = Selection.findFrom(doc.resolve(block.offset), 1, true);
  const finish = Selection.findFrom(doc.resolve(end), -1, true);
  if (!(start instanceof TextSelection) || !(finish instanceof TextSelection)) return false;
  const chain = editor.chain().focus().setTextSelection({ from: start.from, to: finish.to });
  const current = block.node.type.name;
  switch (target) {
    case 'paragraph':
      if (current === 'blockquote') return chain.lift('blockquote').run();
      if (current === 'bulletList') return chain.toggleBulletList().run();
      if (current === 'orderedList') return chain.toggleOrderedList().run();
      if (current === 'taskList') return chain.toggleTaskList().run();
      return chain.setParagraph().run();
    case 'heading1': return chain.setHeading({ level: 1 }).run();
    case 'heading2': return chain.setHeading({ level: 2 }).run();
    case 'heading3': return chain.setHeading({ level: 3 }).run();
    // A list item starts with a paragraph, so a heading becomes body text before it is wrapped.
    case 'bulletList': return current === 'bulletList' || (current === 'heading' ? chain.setParagraph() : chain).toggleBulletList().run();
    case 'orderedList': return current === 'orderedList' || (current === 'heading' ? chain.setParagraph() : chain).toggleOrderedList().run();
    case 'taskList': return current === 'taskList' || (current === 'heading' ? chain.setParagraph() : chain).toggleTaskList().run();
    case 'blockquote': return current === 'blockquote' || chain.setParagraph().wrapIn('blockquote').run();
  }
}
