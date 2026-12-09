import assert from 'node:assert/strict';
import test from 'node:test';
import { getExtensionField } from '@tiptap/core';
import { EditorState, TextSelection, type Plugin } from '@tiptap/pm/state';
import { createEditorExtensions, createEditorSchema } from '../../shared/editor-schema.js';
import { MAX_DOCUMENT_LABEL_LISTS } from '../../shared/document-label-list.js';
import type { RichContent } from '../../shared/types.js';
import {
  blockCommentRange, blockConversions, deleteBlock, documentBlockAt, documentBlockIndexAt, duplicateBlock, duplicateBlocker,
  moveBlockTransaction,
} from '../../src/features/document-block-actions.js';

const schema = createEditorSchema();
const text = (value: string): RichContent => ({ type: 'text', text: value });
const paragraph = (value?: string): RichContent => ({ type: 'paragraph', content: value ? [text(value)] : undefined });
const heading = (value: string, sectionId?: string): RichContent => ({ type: 'heading', attrs: { level: 2, sectionId }, content: [text(value)] });
const task = (value: string, id: string): RichContent => ({
  type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false, checklistItemId: id }, content: [paragraph(value)] }],
});

function stateOf(...content: RichContent[]) {
  const plugins = createEditorExtensions()
    .filter(extension => extension.name === 'headingSections' || extension.name === 'checklistItemIdentity')
    .flatMap(extension => getExtensionField<() => Plugin[]>(extension, 'addProseMirrorPlugins')());
  return EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content }), plugins });
}
/* applyTransaction runs the identity plugins' appendTransaction, like the editor. */
const run = (state: EditorState, tr: import('@tiptap/pm/state').Transaction | null) => {
  assert.ok(tr);
  return state.applyTransaction(tr).state;
};
const texts = (state: EditorState) => state.doc.content.content.map(node => node.textContent);

test('top-level blocks exclude the trailing empty input paragraphs', () => {
  const state = stateOf(paragraph('하나'), paragraph('둘'), paragraph(), paragraph());
  assert.equal(documentBlockAt(state.doc, 1)?.node.textContent, '둘');
  assert.equal(documentBlockAt(state.doc, 1)?.lastIndex, 1);
  assert.equal(documentBlockAt(state.doc, 2), null);
  const second = documentBlockAt(state.doc, 1)!;
  assert.equal(documentBlockIndexAt(state.doc, second.offset + 2), 1);
  assert.equal(documentBlockIndexAt(state.doc, state.doc.content.size - 1), null);
});

test('a block moves any number of places and keeps the caret inside it', () => {
  const state = stateOf(paragraph('A'), paragraph('B'), paragraph('C'), paragraph('D'));
  const caret = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
  const down = run(caret, moveBlockTransaction(caret, 0, 3));
  assert.deepEqual(texts(down), ['B', 'C', 'D', 'A']);
  assert.equal(down.doc.resolve(down.selection.from).parent.textContent, 'A');
  const up = run(down, moveBlockTransaction(down, 3, 1));
  assert.deepEqual(texts(up), ['B', 'A', 'C', 'D']);
  assert.equal(moveBlockTransaction(up, 1, 1), null);
  assert.equal(moveBlockTransaction(up, 1, 4), null);
});

test('duplicating a block places the copy after it with fresh heading and checklist identities', () => {
  const state = stateOf(heading('결정', 'decision'), task('확인할 일', 'check-1'), paragraph('끝'));
  const headingCopy = run(state, duplicateBlock(state, 0));
  assert.deepEqual(texts(headingCopy), ['결정', '결정', '확인할 일', '끝']);
  assert.equal(headingCopy.doc.child(0).attrs.sectionId, 'decision');
  assert.notEqual(headingCopy.doc.child(1).attrs.sectionId, 'decision');
  assert.equal(headingCopy.doc.resolve(headingCopy.selection.from).parent, headingCopy.doc.child(1));

  const taskCopy = run(state, duplicateBlock(state, 1));
  const ids = [1, 2].map(index => taskCopy.doc.child(index).firstChild!.attrs.checklistItemId);
  assert.equal(ids[0], 'check-1');
  assert.ok(ids[1] && ids[1] !== 'check-1');
});

test('limited blocks cannot be duplicated past their limits', () => {
  const excerpt: RichContent = { type: 'documentExcerpt', attrs: { hidden: false }, content: [paragraph('발췌')] };
  const withExcerpt = stateOf(excerpt, paragraph('본문'));
  assert.equal(duplicateBlocker(withExcerpt.doc, withExcerpt.doc.child(0)), '이 문서에 이미 발췌 구역이 있습니다.');
  assert.equal(duplicateBlock(withExcerpt, 0), null);
  assert.equal(duplicateBlocker(withExcerpt.doc, withExcerpt.doc.child(1)), null);

  const list: RichContent = { type: 'documentLabelList', attrs: { projectId: null } };
  const full = stateOf(...Array.from({ length: MAX_DOCUMENT_LABEL_LISTS }, () => list));
  assert.equal(duplicateBlocker(full.doc, full.doc.child(0)), `라벨별 문서 목록은 문서당 ${MAX_DOCUMENT_LABEL_LISTS}개까지 넣을 수 있습니다.`);
  const room = stateOf(list, paragraph('본문'));
  assert.equal(duplicateBlocker(room.doc, room.doc.child(0)), null);
});

test('deleting the only block leaves an empty paragraph', () => {
  const state = stateOf(paragraph('A'), paragraph('B'));
  assert.deepEqual(texts(run(state, deleteBlock(state, 0))), ['B']);
  const single = stateOf(paragraph('하나'));
  const emptied = run(single, deleteBlock(single, 0));
  assert.equal(emptied.doc.childCount, 1);
  assert.equal(emptied.doc.child(0).type.name, 'paragraph');
  assert.equal(emptied.doc.child(0).textContent, '');
});

test('block conversions depend on the block type', () => {
  const state = stateOf(paragraph('본문'), heading('제목'), task('할 일', 'task-1'), { type: 'blockquote', content: [paragraph('인용')] },
    { type: 'documentToc', attrs: {} });
  const ids = (index: number) => blockConversions(state.doc.child(index)).map(item => `${item.id}${item.active ? '*' : ''}`);
  assert.deepEqual(ids(0), ['paragraph*', 'heading1', 'heading2', 'heading3', 'bulletList', 'orderedList', 'taskList', 'blockquote']);
  assert.deepEqual(ids(1), ['paragraph', 'heading1', 'heading2*', 'heading3', 'bulletList', 'orderedList', 'taskList', 'blockquote']);
  assert.deepEqual(ids(2), ['paragraph', 'bulletList', 'orderedList', 'taskList*']);
  assert.deepEqual(ids(3), ['paragraph', 'blockquote*']);
  assert.deepEqual(ids(4), []);
});

test('a block comment uses the same text range as a selection comment', () => {
  const state = stateOf(paragraph('첫 문단'), task('할 일', 'task-1'), { type: 'documentToc', attrs: {} });
  const first = blockCommentRange(state.doc, 0)!;
  assert.deepEqual(first, { from: 1, to: 5, text: '첫 문단' });
  assert.equal(blockCommentRange(state.doc, 1)?.text, '할 일');
  assert.equal(blockCommentRange(state.doc, 2), null);
});

