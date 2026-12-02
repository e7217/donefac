'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import {
  Bold, Code, Code2, FileCode2, Heading1, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered,
  Minus, Pilcrow, Quote, Strikethrough, Table2, type LucideIcon,
} from 'lucide-react';
import { issueContentToMarkdown, issueMarkdownToContent, isIssueMarkdownEditable } from '../../shared/issue-description-markdown';
import { inlineAttachmentIdFromUrl } from '../../shared/inline-attachment';
import { confluenceMigratedDocumentAddress, type MigratedConfluenceDocumentTarget } from '../../shared/confluence-migration-address';
import { isDocumentSectionId } from '../../shared/document-sections';
import { isRelationId } from '../../shared/issue-relations';
import type { IssueDescriptionFormat, RichContent } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { cn } from '@/src/lib/utils';
import { api } from '../lib/api';
import { attachmentFileUrl, isInlineAttachmentImage, MAX_ATTACHMENT_BYTES } from './Attachments';
import { clipboardImageFiles, trackClipboardImagePosition } from './document-clipboard-image';
import { isSavedIssueImageSrc, issueBodyExtensions } from './issue-body-extensions';
import { IssueBodyUploadContext } from './IssueBodyImageView';
import { IssueDescriptionEditor, safeLink, type IssueDescriptionEditorProps } from './IssueDescriptionEditor';
import './issue-body-editor.css';

export interface IssueBodyEditorProps {
  value: string;
  format: IssueDescriptionFormat;
  disabled?: boolean;
  onChange(next: { description: string; descriptionFormat: 'markdown' }): void;
  onBlur?(): void;
  uploadImage(file: File): Promise<{ attachmentId: string; filename: string }>;
  onUploadingChange(uploading: boolean): void;
  openMigratedDocument?: IssueDescriptionEditorProps['migratedDocuments'];
}

export const ISSUE_BODY_PLACEHOLDER = '설명을 입력하세요';
export const ISSUE_BODY_SOURCE_NOTICE = '이 설명은 원문 형식을 보존하기 위해 Markdown으로 편집합니다.';
const extensions = issueBodyExtensions({ placeholder: ISSUE_BODY_PLACEHOLDER });

let nextUploadNumber = 0;

type Synced = { value: string; format: IssueDescriptionFormat };
type UploadResult = { src: string; alt: string } | 'failed';

function contentFor(value: string, format: IssueDescriptionFormat): RichContent {
  const content = issueMarkdownToContent(value, format);
  return content.content?.length ? content : { type: 'doc', content: [{ type: 'paragraph' }] };
}

/** Pending, failed or foreign images never reach the stored Markdown. */
function savedContent(node: RichContent): RichContent | null {
  if (node.type === 'image') {
    const src = node.attrs?.src;
    return !node.attrs?.uploadState && isSavedIssueImageSrc(src) ? node : null;
  }
  if (!node.content) return node;
  const content = node.content.map(savedContent).filter((child): child is RichContent => child !== null);
  if (!content.length && node.content.length && node.type !== 'doc') {
    return { ...node, content: [{ type: 'paragraph' }] };
  }
  return { ...node, content };
}

/**
 * Pasted or dropped HTML may carry images the body cannot store (other sites, previews of uploads in progress).
 * Web images become links so nothing silently disappears; local-only sources keep their alt text.
 */
function keepForeignImagesAsLinks(html: string): { html: string; linked: number; dropped: number } {
  if (!html.includes('<img')) return { html, linked: 0, dropped: 0 };
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  let linked = 0;
  let dropped = 0;
  for (const image of Array.from(parsed.body.querySelectorAll('img'))) {
    const src = image.getAttribute('src') ?? '';
    if (isSavedIssueImageSrc(src)) continue;
    const alt = image.getAttribute('alt')?.trim() ?? '';
    const href = /^https?:\/\//iu.test(src.trim()) ? safeLink(src) : undefined;
    if (href) {
      // Inside an existing link the link already keeps the address; only the caption is needed.
      if (image.closest('a')) image.replaceWith(parsed.createTextNode(alt || href));
      else {
        const link = parsed.createElement('a');
        link.href = href;
        link.textContent = alt || href;
        image.replaceWith(link);
      }
      linked += 1;
    } else {
      image.replaceWith(parsed.createTextNode(alt));
      dropped += 1;
    }
  }
  return { html: parsed.body.innerHTML, linked, dropped };
}

function exportMarkdown(editor: Editor): string {
  return issueContentToMarkdown(savedContent(editor.getJSON() as RichContent) ?? { type: 'doc', content: [] });
}

function findUpload(editor: Editor, uploadId: string) {
  let found: { pos: number; attrs: Record<string, unknown> } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name === 'image' && node.attrs.uploadId === uploadId) found = { pos, attrs: node.attrs };
  });
  return found as { pos: number; attrs: Record<string, unknown> } | null;
}

type SlashItem = { id: string; label: string; keywords: string; icon: LucideIcon; run(editor: Editor): void };
const SLASH_ITEMS: SlashItem[] = [
  { id: 'paragraph', label: '본문', keywords: 'text paragraph 문단 텍스트', icon: Pilcrow, run: editor => editor.chain().focus().setParagraph().run() },
  { id: 'h1', label: '제목 1', keywords: 'h1 heading 제목', icon: Heading1, run: editor => editor.chain().focus().setHeading({ level: 1 }).run() },
  { id: 'h2', label: '제목 2', keywords: 'h2 heading 제목', icon: Heading2, run: editor => editor.chain().focus().setHeading({ level: 2 }).run() },
  { id: 'h3', label: '제목 3', keywords: 'h3 heading 제목', icon: Heading3, run: editor => editor.chain().focus().setHeading({ level: 3 }).run() },
  { id: 'bullet', label: '글머리 목록', keywords: 'bullet list ul 목록', icon: List, run: editor => editor.chain().focus().toggleBulletList().run() },
  { id: 'ordered', label: '번호 목록', keywords: 'ordered number list ol 목록 번호', icon: ListOrdered, run: editor => editor.chain().focus().toggleOrderedList().run() },
  { id: 'task', label: '체크리스트', keywords: 'task todo check 할 일 체크', icon: ListChecks, run: editor => editor.chain().focus().toggleTaskList().run() },
  { id: 'quote', label: '인용', keywords: 'quote blockquote 인용', icon: Quote, run: editor => editor.chain().focus().toggleBlockquote().run() },
  { id: 'code', label: '코드 블록', keywords: 'code block 코드', icon: FileCode2, run: editor => editor.chain().focus().toggleCodeBlock().run() },
  { id: 'table', label: '표', keywords: 'table 표', icon: Table2, run: editor => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: 'divider', label: '구분선', keywords: 'divider hr rule 구분선', icon: Minus, run: editor => editor.chain().focus().setHorizontalRule().run() },
  { id: 'image', label: '이미지', keywords: 'image picture 이미지 그림 사진', icon: ImagePlus, run: () => {} },
];

const MARKS = [
  { id: 'bold', label: '굵게', icon: Bold, run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { id: 'italic', label: '기울임', icon: Italic, run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { id: 'strike', label: '취소선', icon: Strikethrough, run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { id: 'code', label: '인라인 코드', icon: Code, run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
] as const;

type LinkStatus = 'pending' | 'missing' | 'failed' | null;

export function IssueBodyEditor(props: IssueBodyEditorProps): JSX.Element {
  const { value, format, disabled = false, onChange, onBlur, uploadImage, onUploadingChange, openMigratedDocument } = props;
  const [mode, setMode] = useState<'rich' | 'source'>(() => isIssueMarkdownEditable(value, format) ? 'rich' : 'source');
  const [initialContent] = useState(() => mode === 'rich' ? contentFor(value, format) : undefined);
  const [message, setMessage] = useState('');
  const [slash, setSlash] = useState<{ query: string; index: number; top: number; left: number } | null>(null);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [linkStatus, setLinkStatus] = useState<LinkStatus>(null);
  // The original address of the migrated link last looked up, offered when it cannot be opened here.
  const [linkHref, setLinkHref] = useState<string | null>(null);
  const [uploadsSettled, setUploadsSettled] = useState(0);
  const synced = useRef<Synced>({ value, format });
  const lastEmitted = useRef<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const sourceBox = useRef<HTMLDivElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const uploads = useRef(new Map<string, { file: File; preview: string }>());
  const results = useRef(new Map<string, UploadResult>());
  const inFlight = useRef(new Set<string>());
  const disposed = useRef(false);
  const linkRequest = useRef<AbortController | null>(null);
  const latest = useRef<{
    emit(instance: Editor): void; updateSlash(instance: Editor): void; reconcileOrphans(): void; blur(): void; syncFromProps(): void;
    startUploads(files: File[]): void; slashKey(event: KeyboardEvent): boolean; openLink(href: string): Promise<void>;
    retryUpload(uploadId: string): void; removeUpload(uploadId: string): void; uploadingChanged(uploading: boolean): void;
    notify(message: string): void;
  } | null>(null);
  const slashRef = useRef(slash);
  useEffect(() => { slashRef.current = slash; }, [slash]);

  function emit(instance: Editor) {
    const markdown = exportMarkdown(instance);
    if (markdown === lastEmitted.current) return;
    lastEmitted.current = markdown;
    synced.current = { value: markdown, format: 'markdown' };
    onChange({ description: markdown, descriptionFormat: 'markdown' });
  }
  function reportUploading(uploading: boolean) { if (!disposed.current) onUploadingChange(uploading); }
  function updateSlash(instance: Editor) {
    const { $from, empty } = instance.state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset, '', '￼');
    const match = instance.isFocused && instance.isEditable && empty && !$from.parent.type.spec.code && before.match(/^\/([^\s/]*)$/);
    if (!match || !wrapper.current) { if (slashRef.current) setSlash(null); return; }
    const coordinates = instance.view.coordsAtPos($from.pos);
    const box = wrapper.current.getBoundingClientRect();
    const next = { query: match[1], index: slashRef.current?.query === match[1] ? slashRef.current.index : 0,
      top: coordinates.bottom - box.top + 6, left: Math.max(0, Math.min(coordinates.left - box.left, box.width - 224)) };
    setSlash(next);
  }
  const slashItems = useMemo(() => {
    const query = slash?.query.toLowerCase() ?? '';
    return SLASH_ITEMS.filter(item => !query || item.label.toLowerCase().includes(query) || item.keywords.includes(query));
  }, [slash?.query]);
  const slashItemsRef = useRef(slashItems);
  useEffect(() => { slashItemsRef.current = slashItems; }, [slashItems]);

  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    content: initialContent ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    editable: !disabled,
    editorProps: {
      attributes: { class: 'issue-body-prose', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '본문' },
      handlePaste: (_view, event) => {
        if (!event.clipboardData) return false;
        const files = clipboardImageFiles(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        latest.current?.startUploads(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !event.dataTransfer) return false;
        const files = clipboardImageFiles(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        const target = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (target) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(target.pos))));
        latest.current?.startUploads(files);
        return true;
      },
      transformPastedHTML: html => {
        const result = keepForeignImagesAsLinks(html);
        if (result.linked || result.dropped) latest.current?.notify(result.dropped
          ? '이 이미지는 본문에 저장할 수 없어 넣지 않았습니다. 이미지 파일을 붙여넣거나 끌어다 놓아 주세요.'
          : '다른 곳의 이미지는 본문에 링크로 넣었습니다. 이미지로 넣으려면 파일을 붙여넣거나 끌어다 놓아 주세요.');
        return result.html;
      },
      handleKeyDown: (_view, event) => latest.current?.slashKey(event) ?? false,
      handleDOMEvents: {
        click: (view, event) => {
          const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
          if (!anchor || !view.dom.contains(anchor)) return false;
          if (view.editable && !event.metaKey && !event.ctrlKey) { event.preventDefault(); return false; }
          event.preventDefault();
          void latest.current?.openLink(anchor.getAttribute('href') ?? '');
          return true;
        },
      },
    },
    onCreate: ({ editor: instance }) => {
      if (lastEmitted.current === null) lastEmitted.current = exportMarkdown(instance);
    },
    onUpdate: ({ editor: instance }) => {
      latest.current?.emit(instance);
      latest.current?.updateSlash(instance);
      queueMicrotask(() => latest.current?.reconcileOrphans());
    },
    onSelectionUpdate: ({ editor: instance }) => latest.current?.updateSlash(instance),
    onBlur: () => latest.current?.blur(),
  });

  const toolbar = useEditorState({
    editor,
    selector: ({ editor: instance }) => instance ? {
      bold: instance.isActive('bold'), italic: instance.isActive('italic'), strike: instance.isActive('strike'),
      code: instance.isActive('code'), link: instance.isActive('link'), href: instance.getAttributes('link').href as string | undefined,
    } : null,
  });

  // Loads a value from outside (another tab's save, latest version) unless the user is typing in the editor
  // or an image is still uploading (its placeholder would be lost). Blur and the end of uploads check again.
  function syncFromProps() {
    if (value === synced.current.value && format === synced.current.format) return;
    if (inFlight.current.size) return;
    if (mode === 'rich' && editor?.isFocused) return;
    if (mode === 'source' && sourceBox.current?.contains(document.activeElement)) return;
    if (!isIssueMarkdownEditable(value, format)) {
      synced.current = { value, format };
      setMode('source');
      return;
    }
    if (!editor || editor.isDestroyed) return;
    editor.commands.setContent(contentFor(value, format), { emitUpdate: false });
    lastEmitted.current = exportMarkdown(editor);
    synced.current = { value, format };
    setMode('rich');
  }
  useEffect(() => { latest.current?.syncFromProps(); }, [value, format, editor, uploadsSettled]);

  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable === disabled) editor.setEditable(!disabled, false);
  }, [editor, disabled]);

  useEffect(() => {
    disposed.current = false;
    const live = uploads.current;
    const active = inFlight.current;
    return () => {
      if (active.size) latest.current?.uploadingChanged(false);
      disposed.current = true;
      linkRequest.current?.abort();
      for (const { preview } of live.values()) URL.revokeObjectURL(preview);
      live.clear();
    };
  }, []);

  function setInFlight(uploadId: string, active: boolean) {
    const before = inFlight.current.size;
    if (active) inFlight.current.add(uploadId); else inFlight.current.delete(uploadId);
    const after = inFlight.current.size;
    if ((before === 0) !== (after === 0)) reportUploading(after > 0);
    // Check for a value that arrived during the upload once the parent has rendered the final Markdown.
    if (before > 0 && after === 0 && !disposed.current) setUploadsSettled(count => count + 1);
  }

  function updateUpload(uploadId: string, attrs: Record<string, unknown>): boolean {
    if (!editor || editor.isDestroyed) return false;
    const found = findUpload(editor, uploadId);
    if (!found) return false;
    const tr = editor.state.tr.setNodeMarkup(found.pos, undefined, { ...found.attrs, ...attrs });
    // The swap is not an edit of its own: undo goes back past the inserted image instead.
    editor.view.dispatch(tr.setMeta('addToHistory', false));
    return true;
  }

  function finishUpload(uploadId: string, result: UploadResult) {
    const applied = result === 'failed'
      ? updateUpload(uploadId, { uploadState: 'error' })
      : updateUpload(uploadId, { src: result.src, alt: result.alt, uploadId: null, uploadState: null });
    if (applied && result !== 'failed') forget(uploadId);
    // An undone placeholder can come back with redo; remember the outcome for it.
    else if (!applied) results.current.set(uploadId, result);
  }

  function forget(uploadId: string) {
    const entry = uploads.current.get(uploadId);
    if (entry) URL.revokeObjectURL(entry.preview);
    uploads.current.delete(uploadId);
    results.current.delete(uploadId);
  }

  async function runUpload(uploadId: string) {
    const entry = uploads.current.get(uploadId);
    if (!entry) return;
    setInFlight(uploadId, true);
    let result: UploadResult;
    try {
      const uploaded = await uploadImage(entry.file);
      const src = attachmentFileUrl(uploaded.attachmentId, true);
      result = inlineAttachmentIdFromUrl(src) ? { src, alt: uploaded.filename } : 'failed';
    } catch {
      result = 'failed';
    }
    if (!disposed.current) finishUpload(uploadId, result);
    setInFlight(uploadId, false);
  }

  function reconcileOrphans() {
    if (!editor || editor.isDestroyed) return;
    editor.state.doc.descendants(node => {
      const uploadId = node.attrs.uploadId as string | null;
      if (node.type.name !== 'image' || node.attrs.uploadState !== 'uploading' || !uploadId || inFlight.current.has(uploadId)) return;
      const known = results.current.get(uploadId);
      queueMicrotask(() => finishUpload(uploadId, known ?? 'failed'));
    });
  }

  function startUploads(files: File[]) {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const accepted = files.filter(file => isInlineAttachmentImage(file.type) && file.size <= MAX_ATTACHMENT_BYTES);
    setMessage(accepted.length === files.length ? ''
      : files.some(file => !isInlineAttachmentImage(file.type)) ? 'PNG, JPEG, GIF, WebP 이미지를 넣을 수 있습니다.' : '이미지는 한 파일당 20 MB까지 넣을 수 있습니다.');
    if (!accepted.length) return;
    const anchor = trackClipboardImagePosition(editor);
    if (!anchor) { setMessage('이미지를 넣을 문단에 커서를 놓고 다시 시도해 주세요.'); return; }
    const placeholders = accepted.map(file => {
      // crypto.randomUUID needs a secure context; self-hosted servers may run over plain HTTP.
      const uploadId = `upload-${Date.now().toString(36)}-${(nextUploadNumber += 1)}`;
      const preview = URL.createObjectURL(file);
      uploads.current.set(uploadId, { file, preview });
      return { uploadId, file, image: { src: preview, alt: file.name || '붙여넣은 이미지', uploadId, uploadState: 'uploading' } };
    });
    // Mark the upload before the placeholder appears so the parent never saves around it; runUpload keeps the mark.
    for (const { uploadId } of placeholders) setInFlight(uploadId, true);
    const inserted = anchor.insert(placeholders.map(placeholder => placeholder.image));
    anchor.stop();
    if (!inserted) {
      for (const { uploadId } of placeholders) { setInFlight(uploadId, false); forget(uploadId); }
      setMessage('이미지를 넣을 문단에 커서를 놓고 다시 시도해 주세요.');
      return;
    }
    for (const { uploadId } of placeholders) void runUpload(uploadId);
  }

  function retryUpload(uploadId: string) {
      if (!updateUpload(uploadId, { uploadState: 'uploading' })) return;
      results.current.delete(uploadId);
    void runUpload(uploadId);
  }

  function removeUpload(uploadId: string) {
      if (!editor || editor.isDestroyed) return;
      const found = findUpload(editor, uploadId);
      if (found) editor.view.dispatch(editor.state.tr.delete(found.pos, found.pos + 1));
      forget(uploadId);
      editor.commands.focus();
  }
  const uploadActions = useMemo(() => ({
    retry: (uploadId: string) => latest.current?.retryUpload(uploadId),
    remove: (uploadId: string) => latest.current?.removeUpload(uploadId),
  }), []);

  function runSlash(item: SlashItem) {
    const current = slashRef.current;
    if (!editor || !current) return;
    const { $from } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: $from.pos - current.query.length - 1, to: $from.pos }).run();
    setSlash(null);
    if (item.id === 'image') filePicker.current?.click();
    else item.run(editor);
  }

  function slashKey(event: KeyboardEvent): boolean {
    const current = slashRef.current;
    const items = slashItemsRef.current;
    // ProseMirror swallows Escape; leaving the editor instead lets a second Escape close the issue panel.
    if (!current && event.key === 'Escape' && !event.isComposing && editor) { editor.commands.blur(); return true; }
    if (!current) return false;
    if (event.key === 'Escape') { setSlash(null); return true; }
    if (!items.length) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSlash({ ...current, index: (current.index + step + items.length) % items.length });
      return true;
    }
    if (event.key === 'Enter') {
      runSlash(items[Math.min(current.index, items.length - 1)]);
      return true;
    }
    return false;
  }

  async function openLink(raw: string) {
    const href = safeLink(raw);
    if (!href) return;
    const address = openMigratedDocument && confluenceMigratedDocumentAddress(href);
    if (!openMigratedDocument || !address || !openMigratedDocument.origins.includes(`${address.origin}${address.contextPath}`)) {
      window.open(href, href.startsWith('/#/') ? '_self' : '_blank', 'noopener,noreferrer');
      return;
    }
    linkRequest.current?.abort();
    const controller = new AbortController();
    linkRequest.current = controller;
    setLinkHref(href);
    setLinkStatus('pending');
    try {
      const { target } = await api<{ target: MigratedConfluenceDocumentTarget | null }>(
        `/atlassian-links/resolve-migrated-document?${new URLSearchParams({ url: href })}`, { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) return;
      const expectsSection = Boolean(address.fragment);
      if (!target || !isRelationId(target.documentId) || (expectsSection ? !isDocumentSectionId(target.sectionId) : target.sectionId !== undefined)) {
        setLinkStatus('missing');
        return;
      }
      await openMigratedDocument.open(target, controller.signal);
      if (!controller.signal.aborted) setLinkStatus(null);
    } catch {
      if (!controller.signal.aborted) setLinkStatus('failed');
    }
  }

  function applyLink() {
    if (!editor || linkDraft === null) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkDraft(null);
      return;
    }
    const href = safeLink(/^[a-z][a-z\d+.-]*:|^\//iu.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (!href) { setMessage('http, https, mailto 주소나 /로 시작하는 주소를 입력해 주세요.'); return; }
    setMessage('');
    const chain = editor.chain().focus().extendMarkRange('link');
    if (editor.state.selection.empty && !editor.isActive('link')) {
      chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).unsetMark('link').run();
    } else chain.setLink({ href }).run();
    setLinkDraft(null);
  }

  function switchToRich() {
    if (!editor || editor.isDestroyed) return;
    let content: RichContent;
    try { content = contentFor(value, format); } catch {
      setMessage('이 설명은 서식 편집기로 열 수 없습니다.');
      return;
    }
    editor.commands.setContent(content, { emitUpdate: false });
    const markdown = exportMarkdown(editor);
    lastEmitted.current = markdown;
    synced.current = { value: markdown, format: 'markdown' };
    setMode('rich');
    setMessage('');
    if (markdown !== value || format !== 'markdown') onChange({ description: markdown, descriptionFormat: 'markdown' });
    requestAnimationFrame(() => { if (!editor.isDestroyed) editor.commands.focus('end'); });
  }

  useLayoutEffect(() => {
    latest.current = {
      emit, updateSlash, reconcileOrphans, syncFromProps, startUploads, slashKey, openLink, retryUpload, removeUpload,
      uploadingChanged: onUploadingChange,
      notify: (text: string) => setMessage(text),
      blur: () => { setSlash(null); onBlur?.(); syncFromProps(); },
    };
  });

  if (mode === 'source') {
    return <div ref={sourceBox} className="flex flex-col gap-2" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { onBlur?.(); latest.current?.syncFromProps(); }
    }}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2" role="note">
        <p className="m-0 min-w-0 flex-1 text-sm text-info-fg">{ISSUE_BODY_SOURCE_NOTICE}</p>
        <Button type="button" size="sm" variant="outline" disabled={disabled || !editor} onClick={switchToRich}>서식 편집기로 바꾸기</Button>
      </div>
      {message && <p className="m-0 text-sm text-danger-fg" role="status">{message}</p>}
      <IssueDescriptionEditor value={value} format="markdown" sourceLabel="본문 Markdown" disabled={disabled} migratedDocuments={openMigratedDocument}
        onChange={text => {
          synced.current = { value: text, format: 'markdown' };
          onChange({ description: text, descriptionFormat: 'markdown' });
        }} />
    </div>;
  }

  return <IssueBodyUploadContext.Provider value={uploadActions}>
    <div className="relative flex flex-col gap-1.5" ref={wrapper}>
      {!disabled && <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="본문 서식">
        {MARKS.map(({ id, label, icon: Icon, run }) => <Button key={id} type="button" size="icon-sm" variant="ghost" aria-label={label} title={label}
          aria-pressed={Boolean(toolbar?.[id])} className={cn(toolbar?.[id] && 'bg-layer-1-hover text-fg-primary')}
          onMouseDown={event => event.preventDefault()} onClick={() => editor && run(editor)}><Icon aria-hidden="true" /></Button>)}
        <Button type="button" size="icon-sm" variant="ghost" aria-label="링크" title="링크" aria-pressed={Boolean(toolbar?.link)}
          aria-expanded={linkDraft !== null} className={cn(toolbar?.link && 'bg-layer-1-hover text-fg-primary')}
          onMouseDown={event => event.preventDefault()}
          onClick={() => setLinkDraft(linkDraft === null ? toolbar?.href ?? '' : null)}><Link2 aria-hidden="true" /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="코드 블록" title="코드 블록" onMouseDown={event => event.preventDefault()}
          onClick={() => editor?.chain().focus().toggleCodeBlock().run()}><Code2 aria-hidden="true" /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="이미지 넣기" title="이미지 넣기" onMouseDown={event => event.preventDefault()}
          onClick={() => filePicker.current?.click()}><ImagePlus aria-hidden="true" /></Button>
      </div>}
      {linkDraft !== null && <form className="flex items-center gap-1.5" onSubmit={event => { event.preventDefault(); applyLink(); }}>
        <Input autoFocus aria-label="링크 주소" placeholder="https://" value={linkDraft} className="max-w-md"
          onChange={event => setLinkDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setLinkDraft(null); editor?.commands.focus(); } }} />
        <Button type="submit" size="sm">적용</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setLinkDraft(null); editor?.commands.focus(); }}>취소</Button>
      </form>}
      <EditorContent editor={editor} className={cn('rounded-md', disabled && 'opacity-80')} />
      <input ref={filePicker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden tabIndex={-1} aria-hidden="true"
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length) startUploads(files);
        }} />
      {slash && slashItems.length > 0 && <div role="listbox" aria-label="블록 추가"
        className="absolute z-20 flex max-h-72 w-56 flex-col overflow-y-auto rounded-lg border border-border-subtle bg-surface-1 p-1 shadow-md"
        style={{ top: slash.top, left: slash.left }}>
        {slashItems.map((item, index) => {
          const Icon = item.icon;
          return <button key={item.id} type="button" role="option" aria-selected={index === slash.index}
            className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-fg-primary hover:bg-layer-1-hover',
              index === slash.index && 'bg-layer-1-hover')}
            onMouseDown={event => event.preventDefault()} onClick={() => runSlash(item)}>
            <Icon className="size-4 text-fg-tertiary" aria-hidden="true" />{item.label}
          </button>;
        })}
      </div>}
      {linkStatus && <p className="m-0 flex flex-wrap gap-2 text-sm text-fg-secondary" role="status">
        {linkStatus === 'pending' ? '이관된 문서를 확인하는 중…' : linkStatus === 'missing' ? '이관된 문서를 확인할 수 없습니다.' : '이관된 문서를 조회하지 못했습니다.'}
        {linkStatus !== 'pending' && linkHref && <a className="text-brand-fg underline" href={linkHref} target="_blank" rel="noopener noreferrer">원본 열기</a>}
      </p>}
      {message && <p className="m-0 text-sm text-danger-fg" role="status">{message}</p>}
    </div>
  </IssueBodyUploadContext.Provider>;
}
