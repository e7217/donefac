'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { FileInput, Loader2, X } from 'lucide-react';
import {
  MAX_MARKDOWN_ARCHIVE_BYTES, type DocumentMarkdownArchivePreview, type DocumentMarkdownArchiveResult,
} from '../../shared/document-markdown-archive';
import type { DocPage, FeatureProps, Project } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { docsZipControlClass, docsZipDialogClass, keepEscapeInside } from './document-ui';
import './document-offline-export.css';
import './document-markdown-archive.css';

export type ArchiveImportNavigation = 'ready' | 'edited' | 'busy' | 'uncertain';

type Props = Pick<FeatureProps, 'actorId' | 'refresh' | 'openDocument'> & {
  projects: readonly Project[];
  documents: readonly DocPage[];
  initialProjectId: string | null;
  onNavigationChange: (state: ArchiveImportNavigation) => void;
  onClose: () => void;
};

type RequestPhase = 'preview' | 'apply' | 'refresh';

const phaseLabels: Record<RequestPhase, string> = {
  preview: 'ZIP 안의 문서와 첨부를 확인하는 중입니다.',
  apply: '문서와 첨부를 저장하는 중입니다.',
  refresh: '저장한 문서 목록을 불러오는 중입니다.',
};
const formatLabels: Record<DocumentMarkdownArchivePreview['format'], string> = {
  donefac: 'Donefac Markdown ZIP', docmost: 'Docmost Markdown ZIP', markdown: 'Markdown ZIP',
};

export function confirmMarkdownArchiveClose(state: ArchiveImportNavigation) {
  if (state === 'uncertain') return window.confirm('문서가 저장됐을 수 있습니다. 적용 결과 확인을 닫을까요?');
  return state === 'ready' || state === 'edited' && window.confirm('선택한 ZIP과 미리보기를 닫을까요?');
}

function hasUncertainApplyError(cause: unknown) {
  return !(cause instanceof ApiError) || cause.status >= 500 || [408, 425, 429, 499].includes(cause.status);
}

export function DocumentMarkdownArchiveImport({ projects, documents, initialProjectId, actorId, refresh, openDocument, onNavigationChange, onClose }: Props) {
  const uid = useId();
  const scopeInput = useRef<HTMLSelectElement>(null);
  const appliedHeading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const [projectId, setProjectId] = useState(initialProjectId ?? '');
  const [parentId, setParentId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<DocumentMarkdownArchivePreview | null>(null);
  const [result, setResult] = useState<DocumentMarkdownArchiveResult | null>(null);
  const [refreshPending, setRefreshPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [phase, setPhase] = useState<RequestPhase | null>(null);
  const [error, setError] = useState('');

  const parents = documents.filter(page => (page.projectId ?? '') === projectId);
  const missingDestination = Boolean((projectId && !projects.some(project => project.id === projectId)) ||
    (parentId && !parents.some(page => page.id === parentId)));
  const inputsLocked = Boolean(phase || uncertain || result);

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    onNavigationChange('ready');
  }, [onNavigationChange]);

  useEffect(() => {
    if (result) appliedHeading.current?.focus({ preventScroll: true });
  }, [result]);

  function invalidatePreview() {
    setPreview(null);
    setError('');
  }

  function selectFile(next: File | null) {
    invalidatePreview();
    const problem = next && (!next.size ? '내용이 있는 ZIP 파일을 선택해 주세요.'
      : !/\.zip$/iu.test(next.name) ? 'ZIP 파일을 선택해 주세요.'
        : next.size > MAX_MARKDOWN_ARCHIVE_BYTES ? 'ZIP 파일은 64 MiB 이하여야 합니다.' : '');
    const accepted = problem ? null : next;
    setFile(accepted);
    setError(problem || '');
    onNavigationChange(accepted ? 'edited' : 'ready');
  }

  function begin(nextPhase: RequestPhase) {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    onNavigationChange('busy');
    setError('');
    setPhase(nextPhase);
    return controller;
  }

  function finish(controller: AbortController, nextState: ArchiveImportNavigation) {
    if (request.current !== controller) return;
    request.current = null;
    onNavigationChange(nextState);
    setPhase(null);
  }

  function sendArchive<T>(action: 'preview' | 'apply', params: URLSearchParams, body: File, signal: AbortSignal) {
    return api<T>(`/document-markdown-import/${action}?${params}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Actor-Id': actorId }, body, signal,
    });
  }

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || inputsLocked || missingDestination) return;
    const controller = begin('preview');
    if (!controller) return;
    setPreview(null);
    try {
      const next = await sendArchive<DocumentMarkdownArchivePreview>('preview', new URLSearchParams({ projectId, parentId }), file, controller.signal);
      if (!controller.signal.aborted) setPreview(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : 'ZIP 미리보기를 불러오지 못했습니다. 다시 시도해 주세요.');
    } finally { finish(controller, 'edited'); }
  }

  async function refreshImported(controller: AbortController) {
    try {
      await refresh();
      if (!controller.signal.aborted) setRefreshPending(false);
    } catch {
      if (!controller.signal.aborted) setError('문서는 저장됐습니다. 문서 목록을 다시 불러와 주세요.');
    }
  }

  async function apply() {
    if (!file || !preview || result || (missingDestination && !uncertain)) return;
    const controller = begin('apply');
    if (!controller) return;
    let nextState: ArchiveImportNavigation = 'edited';
    try {
      const applied = await sendArchive<DocumentMarkdownArchiveResult>('apply', new URLSearchParams({ previewId: preview.id }), file, controller.signal);
      if (controller.signal.aborted) return;
      nextState = 'ready';
      setUncertain(false);
      setResult(applied);
      setRefreshPending(true);
      setPhase('refresh');
      await refreshImported(controller);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const recheck = uncertain || hasUncertainApplyError(cause);
      setUncertain(recheck);
      nextState = recheck ? 'uncertain' : 'edited';
      setError(cause instanceof ApiError ? cause.message : '응답을 확인하지 못했습니다. 같은 ZIP으로 적용 결과를 다시 확인해 주세요.');
      if (!recheck) setPreview(null);
    } finally { finish(controller, nextState); }
  }

  async function retryRefresh() {
    const controller = begin('refresh');
    if (!controller) return;
    try { await refreshImported(controller); }
    finally { finish(controller, 'ready'); }
  }

  function close() {
    if (request.current) return;
    const state = uncertain ? 'uncertain' : file && !result ? 'edited' : 'ready';
    if (confirmMarkdownArchiveClose(state)) onClose();
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined}
      className={`${docsZipDialogClass} document-markdown-archive-import w-[min(620px,calc(100vw-28px))]`}
      onOpenAutoFocus={event => { event.preventDefault(); scopeInput.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={keepEscapeInside}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <header className="flex items-start justify-between gap-2">
        <DialogTitle className="text-2xl leading-snug max-[480px]:text-xl">Markdown ZIP 가져오기</DialogTitle>
        <Button type="button" variant="ghost" size="icon" className="max-[480px]:size-11" aria-label="가져오기 닫기" disabled={Boolean(phase)} onClick={close}>
          <X aria-hidden="true" />
        </Button>
      </header>
      {!result && <form className="document-offline-export-form" onSubmit={analyze}>
        <fieldset className="document-markdown-archive-fields" disabled={inputsLocked}>
          <div>
            <label htmlFor={`${uid}-project`}>가져올 문서 공간</label>
            <NativeSelect id={`${uid}-project`} wrapperClassName="w-full" className={docsZipControlClass} ref={scopeInput} value={projectId}
              onChange={event => { setProjectId(event.currentTarget.value); setParentId(''); invalidatePreview(); }}>
              <NativeSelectOption value="">팀 공통</NativeSelectOption>
              {projectId && !projects.some(project => project.id === projectId) && <NativeSelectOption value={projectId} disabled>현재 문서 공간 없음</NativeSelectOption>}
              {projects.map(project => <NativeSelectOption key={project.id} value={project.id}>{project.name}</NativeSelectOption>)}
            </NativeSelect>
          </div>
          <div>
            <label htmlFor={`${uid}-parent`}>상위 문서</label>
            <NativeSelect id={`${uid}-parent`} wrapperClassName="w-full" className={docsZipControlClass} value={parentId}
              onChange={event => { setParentId(event.currentTarget.value); invalidatePreview(); }}>
              <NativeSelectOption value="">공간의 최상위</NativeSelectOption>
              {parentId && !parents.some(parent => parent.id === parentId) && <NativeSelectOption value={parentId} disabled>현재 상위 문서 없음</NativeSelectOption>}
              {parents.map(parent => <NativeSelectOption key={parent.id} value={parent.id}>{parent.title}</NativeSelectOption>)}
            </NativeSelect>
          </div>
          <div>
            <label htmlFor={`${uid}-file`}>가져올 ZIP 파일</label>
            <Input id={`${uid}-file`} type="file" accept=".zip,application/zip" aria-describedby={`${uid}-limit`}
              className="h-auto min-h-8 overflow-hidden py-1 file:mr-2 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-fg-primary"
              onChange={event => selectFile(event.currentTarget.files?.[0] ?? null)} />
            <p id={`${uid}-limit`}>Markdown 문서와 첨부가 담긴 ZIP, 최대 64 MiB</p>
          </div>
        </fieldset>
        <div className="document-offline-export-actions">
          <Button type="submit" variant="outline" className="max-[480px]:h-11" disabled={!file || inputsLocked || missingDestination}>ZIP 미리보기</Button>
        </div>
      </form>}
      {phase && <p className="document-offline-export-status" role="status"><Loader2 size={14} className="inline animate-spin" aria-hidden="true" /> {phaseLabels[phase]}</p>}
      {error && <p className="document-offline-export-error" role="alert">{error}</p>}
      {!result && preview && <section className="document-markdown-archive-review" aria-label="ZIP 가져오기 미리보기">
        <h3>{formatLabels[preview.format]}</h3>
        <p role="status">문서 {preview.pages.length}개 · 첨부 {preview.attachmentCount}개</p>
        <ul className="document-markdown-archive-pages" aria-label="가져올 문서 목록">
          {preview.pages.map(item => <li key={item.path}>
            <strong>{item.title}</strong>
            <small>{item.path}{item.attachmentCount > 0 && ` · 첨부 ${item.attachmentCount}개`}</small>
          </li>)}
        </ul>
        {preview.warnings.length > 0 && <details className="document-markdown-archive-warnings" open><summary>확인할 항목 {preview.warnings.length}개</summary>
          <ul>{preview.warnings.map((warning, index) => <li key={index}>{warning.path && <strong>{warning.path} </strong>}{warning.message}</li>)}</ul>
        </details>}
        <div className="document-offline-export-actions">
          <Button type="button" className="max-[480px]:h-11" disabled={Boolean(phase) || (missingDestination && !uncertain)} onClick={() => void apply()}>
            <FileInput aria-hidden="true" />{uncertain ? '적용 결과 다시 확인' : '문서와 첨부 가져오기'}
          </Button>
        </div>
      </section>}
      {result && <section className="document-markdown-archive-review" aria-labelledby={`${uid}-applied`}>
        <h3 ref={appliedHeading} id={`${uid}-applied`} tabIndex={-1}>가져오기 완료</h3>
        <p>문서 {result.documentIds.length}개 · 첨부 {result.attachmentCount}개</p>
        {!refreshPending && <ul className="document-markdown-archive-pages" aria-label="가져온 최상위 문서">
          {result.rootIds.flatMap(id => {
            const page = documents.find(document => document.id === id);
            return page ? [<li key={id}><Button type="button" variant="ghost" className="h-auto min-h-8 text-left whitespace-normal" onClick={() => openDocument(id)}>{page.title} 열기</Button></li>] : [];
          })}
        </ul>}
        {refreshPending && !phase && <div className="document-offline-export-actions">
          <Button type="button" variant="outline" className="max-[480px]:h-11" onClick={() => void retryRefresh()}>문서 목록 다시 불러오기</Button>
        </div>}
      </section>}
    </DialogContent>
  </Dialog>;
}
