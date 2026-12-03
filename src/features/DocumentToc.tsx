'use client';

import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { NodeViewWrapper, type Editor, type NodeViewProps } from '@tiptap/react';
import { DOCUMENT_HEADING_LEVELS, documentTocOptions, isDocumentTocLayout, isDocumentTocLevel, type DocumentTocOptions } from '../../shared/document-nodes';
import { editorHeadings, useOutlineDocument } from './DocumentEditorOutline';
import { Button } from '@/src/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { jumpToReadonlyHeading, OutlineEntries, revealDocumentTarget, type DocumentOutlineEntry } from './DocumentOutline';

const headingPageSize = 100;
const tocFieldClass = 'grid max-w-full gap-1';

const preserveSelection = (event: MouseEvent<HTMLElement>) => event.preventDefault();

function DocumentToc<Target extends string | number>({ entries, options, navigate, controls, editable }: {
  entries: DocumentOutlineEntry<Target>[];
  options: DocumentTocOptions;
  navigate: (target: Target) => void;
  controls?: ReactNode;
  editable?: boolean;
}) {
  const [limit, setLimit] = useState(headingPageSize);
  const { minLevel, maxLevel, layout } = options;
  const selected = entries.filter(entry => entry.title && entry.level >= minLevel && entry.level <= maxLevel);
  return <>
    <div className="document-toc-header"><strong>본문 목차</strong>{controls}</div>
    {selected.length ? <OutlineEntries entries={selected} label="본문 목차" layout={layout} limit={limit}
      onNavigate={navigate} onMouseDown={editable ? preserveSelection : undefined} />
      : <p className="document-toc-empty">선택한 단계에 제목이 없습니다.</p>}
    {selected.length > limit && <Button type="button" variant="ghost" className="mx-2 mb-2"
      onMouseDown={editable ? preserveSelection : undefined} onClick={() => setLimit(current => current + headingPageSize)}>
      목차 제목 더 보기 ({limit.toLocaleString()} / {selected.length.toLocaleString()})
    </Button>}
  </>;
}

export function ReadonlyDocumentToc({ entries, attrs, routeHeading }: {
  entries: DocumentOutlineEntry[];
  attrs?: Record<string, unknown>;
  routeHeading?: (target: string) => boolean;
}) {
  const marker = useRef<HTMLElement>(null);
  function navigate(target: string) {
    if (routeHeading?.(target)) return;
    const root = marker.current?.closest<HTMLElement>('[data-document-outline-root]');
    if (root) jumpToReadonlyHeading(root, target);
  }
  return <aside ref={marker} className="document-toc" data-donefac-node="documentToc">
    <DocumentToc entries={entries} options={documentTocOptions(attrs)} navigate={navigate} />
  </aside>;
}

export function DocumentTocNodeView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const content = useOutlineDocument(editor);
  const options = documentTocOptions(node.attrs);
  const entries = content ? editorHeadings(content) : [];
  function navigate(position: number) {
    if (editor.isDestroyed || editor.state.doc !== content) return;
    const heading = editor.view.nodeDOM(position);
    if (heading instanceof HTMLElement) revealDocumentTarget(heading, editor.view.dom);
  }
  return <NodeViewWrapper as="aside" className={`document-toc${selected ? ' is-selected' : ''}`} data-donefac-node="documentToc" contentEditable={false}>
    <DocumentToc entries={entries} options={options} navigate={navigate} editable controls={editor.isEditable && <details className="document-toc-settings">
      <summary>목차 설정</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className={tocFieldClass}>시작 제목 단계
          <NativeSelect value={options.minLevel} onChange={event => {
            const minLevel = Number(event.target.value);
            if (editor.isEditable && isDocumentTocLevel(minLevel) && minLevel <= options.maxLevel) updateAttributes({ minLevel });
          }}>{DOCUMENT_HEADING_LEVELS.filter(level => level <= options.maxLevel).map(level => <NativeSelectOption key={level} value={level}>제목 {level}</NativeSelectOption>)}</NativeSelect>
        </label>
        <label className={tocFieldClass}>끝 제목 단계
          <NativeSelect value={options.maxLevel} onChange={event => {
            const maxLevel = Number(event.target.value);
            if (editor.isEditable && isDocumentTocLevel(maxLevel) && maxLevel >= options.minLevel) updateAttributes({ maxLevel });
          }}>{DOCUMENT_HEADING_LEVELS.filter(level => level >= options.minLevel).map(level => <NativeSelectOption key={level} value={level}>제목 {level}</NativeSelectOption>)}</NativeSelect>
        </label>
        <label className={tocFieldClass}>목차 배치
          <NativeSelect value={options.layout} onChange={event => {
            const { value } = event.target;
            if (editor.isEditable && isDocumentTocLayout(value)) updateAttributes({ layout: value });
          }}><NativeSelectOption value="list">세로 목록</NativeSelectOption><NativeSelectOption value="flat">가로 목록</NativeSelectOption></NativeSelect>
        </label>
        <Button type="button" variant="ghost" onClick={() => { if (editor.isEditable) deleteNode(); }}>목차 블록 삭제</Button>
      </div>
    </details>} />
  </NodeViewWrapper>;
}

export function insertDocumentToc(editor: Editor | null) {
  if (!editor?.isEditable) return false;
  return editor.chain().focus().insertContent([{ type: 'documentToc' }, { type: 'paragraph' }]).run();
}
