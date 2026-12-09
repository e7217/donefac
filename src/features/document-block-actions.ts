import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { MAX_DOCUMENT_CHILD_LISTS } from '../../shared/document-child-list';
import { MAX_DOCUMENT_LABEL_LISTS } from '../../shared/document-label-list';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENT_ISSUE_BLOCKS, MAX_DOCUMENT_NODES } from '../../shared/document-nodes';
import { MAX_DOCUMENT_PROPERTY_BLOCKS } from '../../shared/document-properties';
import { documentSelectionText } from '../../shared/document-selection';
import type { DocumentSourceSelection } from '../../shared/types';

/* Block actions for the document body's top-level blocks: the block handle, its menu, the move shortcut
   and the toolbar's move buttons share these. Everything here works on editor state, without a view. */

export type DocumentBlock = { node: ProseMirrorNode; offset: number; index: number; lastIndex: number };

/* The editor keeps empty input paragraphs after the authored blocks; they are not blocks to act on. */
function lastAuthoredIndex(doc: ProseMirrorNode) {
  const blank = doc.type.schema.nodes.paragraph.create();
  let lastIndex = doc.childCount - 1;
  while (lastIndex >= 0 && doc.child(lastIndex).eq(blank)) lastIndex--;
  return lastIndex;
}

export function documentBlockAt(doc: ProseMirrorNode, index: number): DocumentBlock | null {
  const lastIndex = lastAuthoredIndex(doc);
  if (!Number.isInteger(index) || index < 0 || index > lastIndex) return null;
  let offset = 0;
  for (let child = 0; child < index; child++) offset += doc.child(child).nodeSize;
  return { node: doc.child(index), offset, index, lastIndex };
}

/* The top-level block that holds a document position, if it is an authored block. */
export function documentBlockIndexAt(doc: ProseMirrorNode, pos: number): number | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= doc.content.size) return null;
  const index = doc.resolve(pos).index(0);
  return index <= lastAuthoredIndex(doc) ? index : null;
}

/* Moves block `from` to stand at index `to`, keeping a selection that was inside it. */
export function moveBlockTransaction(state: EditorState, from: number, to: number): Transaction | null {
  const block = documentBlockAt(state.doc, from), target = documentBlockAt(state.doc, to);
  if (!block || !target || from === to) return null;
  const { node, offset } = block;
  const end = offset + node.nodeSize;
  const destination = to > from ? target.offset + target.node.nodeSize : target.offset;
  const { selection, storedMarks } = state;
  const tr = state.tr.delete(offset, end);
  const insertion = tr.mapping.map(destination);
  tr.insert(insertion, node);
  if (selection.from >= offset && selection.to <= end) {
    // Moving an intact node keeps its nested content and attributes. Keep the selection's offset inside it.
    const shift = insertion - offset;
    tr.setSelection(selection instanceof NodeSelection ? NodeSelection.create(tr.doc, selection.anchor + shift)
      : selection instanceof CellSelection ? CellSelection.create(tr.doc, selection.$anchorCell.pos + shift, selection.$headCell.pos + shift)
        : TextSelection.create(tr.doc, selection.anchor + shift, selection.head + shift));
  }
  return closeHistory(tr.setStoredMarks(storedMarks));
}

type Limit = { types: readonly string[]; max: number; message: (max: number) => string };
const LIMITS: readonly Limit[] = [
  { types: ['documentExcerpt'], max: 1, message: () => '이 문서에 이미 발췌 구역이 있습니다.' },
  { types: ['documentLabelList'], max: MAX_DOCUMENT_LABEL_LISTS, message: max => `라벨별 문서 목록은 문서당 ${max}개까지 넣을 수 있습니다.` },
  { types: ['documentChildList'], max: MAX_DOCUMENT_CHILD_LISTS, message: max => `하위 문서 목록은 문서당 ${max}개까지 넣을 수 있습니다.` },
  { types: ['documentProperties', 'documentPropertyReport'], max: MAX_DOCUMENT_PROPERTY_BLOCKS,
    message: max => `속성과 속성 보고서는 한 문서에 합계 ${max}개까지 넣을 수 있습니다.` },
  { types: ['issueList', 'issueSummary'], max: MAX_DOCUMENT_ISSUE_BLOCKS, message: max => `업무 목록과 업무 현황은 문서당 합계 ${max}개까지 추가할 수 있습니다.` },
];

function countTypes(node: ProseMirrorNode, types: readonly string[], self: boolean) {
  let count = self && types.includes(node.type.name) ? 1 : 0;
  node.descendants(child => { if (types.includes(child.type.name)) count++; });
  return count;
}

/* Why the document cannot take one more block of `type`, or null. Insert actions and duplication share the limits. */
export function documentBlockLimit(doc: ProseMirrorNode, type: string): string | null {
  const limit = LIMITS.find(item => item.types.includes(type));
  return limit && countTypes(doc, limit.types, false) + 1 > limit.max ? limit.message(limit.max) : null;
}

/* Why `node` (a block of `doc`) cannot be copied into the same document, or null. */
export function duplicateBlocker(doc: ProseMirrorNode, node: ProseMirrorNode): string | null {
  for (const limit of LIMITS) {
    const adding = countTypes(node, limit.types, true);
    if (adding && countTypes(doc, limit.types, false) + adding > limit.max) return limit.message(limit.max);
  }
  let nodes = 0;
  doc.descendants(() => { nodes++; });
  node.descendants(() => { nodes++; });
  if (nodes + 1 > MAX_DOCUMENT_NODES ||
      new TextEncoder().encode(JSON.stringify(doc.toJSON())).byteLength + new TextEncoder().encode(JSON.stringify(node.toJSON())).byteLength > MAX_DOCUMENT_BYTES) {
    return '문서가 커서 이 블록을 복제할 수 없습니다.';
  }
  return null;
}

/* Inserts a copy right after the block and puts the caret in it. Heading and checklist identities of the copy
   are renewed by the editor's identity plugins, so the original keeps its links. */
export function duplicateBlock(state: EditorState, index: number): Transaction | null {
  const block = documentBlockAt(state.doc, index);
  if (!block || duplicateBlocker(state.doc, block.node)) return null;
  const end = block.offset + block.node.nodeSize;
  const tr = state.tr.insert(end, block.node);
  const copy = tr.doc.nodeAt(end);
  tr.setSelection(copy?.isAtom ? NodeSelection.create(tr.doc, end) : Selection.near(tr.doc.resolve(end + 1)));
  return closeHistory(tr.scrollIntoView());
}

export function deleteBlock(state: EditorState, index: number): Transaction | null {
  const block = documentBlockAt(state.doc, index);
  if (!block) return null;
  const end = block.offset + block.node.nodeSize;
  const tr = state.doc.childCount === 1
    ? state.tr.replaceWith(0, state.doc.content.size, state.schema.nodes.paragraph.create())
    : state.tr.delete(block.offset, end);
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(block.offset, tr.doc.content.size)), 1));
  return closeHistory(tr.scrollIntoView());
}

export type BlockConversionId = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote';
export type BlockConversion = { id: BlockConversionId; label: string; active: boolean };

const CONVERSION_LABELS: Record<BlockConversionId, string> = {
  paragraph: '본문', heading1: '제목 1', heading2: '제목 2', heading3: '제목 3',
  bulletList: '글머리 목록', orderedList: '번호 목록', taskList: '체크리스트', blockquote: '인용',
};
const LISTS = ['bulletList', 'orderedList', 'taskList'] as const;

/* What a block can turn into, like Notion's "Turn into". Text blocks take every form; lists switch kind or unwrap;
   a quote unwraps. Donefac blocks and tables have no conversion. */
export function blockConversions(node: ProseMirrorNode): BlockConversion[] {
  const name = node.type.name;
  const current: BlockConversionId | null = name === 'paragraph' ? 'paragraph'
    : name === 'heading' && [1, 2, 3].includes(node.attrs.level) ? `heading${node.attrs.level as 1 | 2 | 3}`
      : (LISTS as readonly string[]).includes(name) || name === 'blockquote' ? name as BlockConversionId : null;
  const ids: BlockConversionId[] = name === 'paragraph' || name === 'heading'
    ? ['paragraph', 'heading1', 'heading2', 'heading3', ...LISTS, 'blockquote']
    : (LISTS as readonly string[]).includes(name) ? ['paragraph', ...LISTS]
      : name === 'blockquote' ? ['paragraph', 'blockquote'] : [];
  return ids.map(id => ({ id, label: CONVERSION_LABELS[id], active: id === current }));
}

/* The block's own text as a selection comment range, or null for blocks without commentable text. */
export function blockCommentRange(doc: ProseMirrorNode, index: number): DocumentSourceSelection | null {
  const block = documentBlockAt(doc, index);
  if (!block || block.node.isAtom) return null;
  const end = block.offset + block.node.nodeSize;
  const start = Selection.findFrom(doc.resolve(block.offset), 1, true);
  const finish = Selection.findFrom(doc.resolve(end), -1, true);
  if (!(start instanceof TextSelection) || !(finish instanceof TextSelection) || start.from < block.offset || finish.to > end) return null;
  const text = documentSelectionText(doc, start.from, finish.to);
  return text === null ? null : { from: start.from, to: finish.to, text };
}
