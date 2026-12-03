'use client';

import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { DocPage, DocumentTreeMovePreview, Project } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { documentDestinationLabel, documentParentLabels } from './document-utils';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import {
  docsDialogBodyClass, docsDialogClass, docsDialogFooterClass, docsDialogHeaderClass, docsDialogTitleClass, docsFieldLabelClass, keepEscapeInside,
} from './document-ui';

interface Props {
  document: DocPage;
  documents: DocPage[];
  projects: Project[];
  destination?: Pick<DocPage, 'projectId' | 'parentId'>;
  refreshWorkspace?: () => Promise<void>;
  onClose: () => void;
  onMoved: () => void;
  beforeApply?: () => string | null;
}

type RequestKind = 'preview' | 'apply';
const PREVIEW_PAGE_SIZE = 50;

function subtreeIds(rootId: string, documents: DocPage[]) {
  const children = new Map<string, string[]>();
  for (const page of documents) {
    if (page.parentId === null) continue;
    const siblings = children.get(page.parentId);
    if (siblings) siblings.push(page.id);
    else children.set(page.parentId, [page.id]);
  }
  const ids = new Set([rootId]);
  for (const id of ids) {
    for (const childId of children.get(id) ?? []) ids.add(childId);
  }
  return ids;
}

export function DocumentTreeMove({
  document: page, documents, projects, destination, refreshWorkspace, onClose, onMoved, beforeApply,
}: Props) {
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement);
  const spaceInput = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [projectId, setProjectId] = useState(() => destination ? destination.projectId : page.projectId);
  const [parentId, setParentId] = useState(() => destination ? destination.parentId : page.parentId);
  const [preview, setPreview] = useState<DocumentTreeMovePreview | null>(null);
  const [previewPage, setPreviewPage] = useState(0);
  const [busy, setBusy] = useState<RequestKind | null>(null);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const subtree = useMemo(() => subtreeIds(page.id, documents), [page.id, documents]);
  const parents = useMemo(() => documents.filter(document => document.projectId === projectId && !subtree.has(document.id)), [documents, projectId, subtree]);
  const parentLabels = useMemo(() => documentParentLabels(parents, documents), [documents, parents]);
  const projectUnavailable = projectId !== null && !projects.some(project => project.id === projectId);
  const parentUnavailable = parentId !== null && !parents.some(parent => parent.id === parentId);
  const pageCount = Math.ceil((preview?.documents.length ?? 0) / PREVIEW_PAGE_SIZE);
  const dirty = Boolean(preview?.changed || uncertain || projectId !== page.projectId || parentId !== page.parentId);
  const discardMessage = uncertain
    ? '문서 이동 결과를 아직 확인하지 못했습니다. 창을 닫을까요?'
    : '선택한 위치와 이동 미리보기를 버리고 닫을까요?';
  const path = `/documents/${encodeURIComponent(page.id)}`;

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }, [opener]);

  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (pending.current || (dirty && !window.confirm(discardMessage))) event.preventDefault();
      else afterAcceptedNavigation(event, onClose);
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!pending.current && !dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    window.addEventListener('donefac:workspace-imported', onClose);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('donefac:workspace-imported', onClose);
    };
  }, [dirty, discardMessage, onClose]);

  function close() {
    if (pending.current || (dirty && !window.confirm(discardMessage))) return;
    onClose();
  }

  async function run(kind: RequestKind, token?: string) {
    if (pending.current || projectUnavailable || parentUnavailable) return;
    if (kind === 'apply') {
      const reason = beforeApply?.();
      if (reason) { setError(reason); return; }
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(kind);
    setError('');
    if (kind === 'preview') {
      setPreview(null);
      setPreviewPage(0);
    }
    let moved = false;
    try {
      const result = await api<DocumentTreeMovePreview>(`${path}/${kind === 'preview' ? 'move-preview' : 'move'}`, {
        method: 'POST', signal: controller.signal, body: JSON.stringify({ projectId, parentId, token }),
      });
      if (controller.signal.aborted) return;
      setUncertain(false);
      if (kind === 'preview') {
        setPreview(result);
        if (!result.changed && (uncertain || page.projectId !== result.sourceProjectId || page.parentId !== result.sourceParentId)) {
          try { await refreshWorkspace?.(); }
          catch {
            if (!controller.signal.aborted) setError('현재 위치를 확인했습니다. 작업 공간을 새로고침해 최신 문서 목록을 확인해 주세요.');
          }
        }
      } else moved = true;
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
        setPreview(null);
        setUncertain(false);
        setError('문서 또는 이동 위치가 변경되었습니다. 이동 미리보기를 다시 확인해 주세요.');
        try { await refreshWorkspace?.(); }
        catch {
          if (!controller.signal.aborted) setError('최신 문서 위치를 불러오지 못했습니다. 이동 미리보기를 다시 확인해 주세요.');
        }
      } else if (kind === 'apply' && (!(cause instanceof ApiError) || cause.status >= 500)) {
        setPreview(null);
        setUncertain(true);
        setError('이동 결과를 확인하지 못했습니다. 현재 위치를 확인하려면 이동 미리보기를 다시 실행해 주세요.');
      } else {
        setError(cause instanceof Error ? cause.message : '문서 이동 요청을 처리하지 못했습니다.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
    if (moved) onMoved();
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run('preview');
  }

  function discardPreview() {
    setPreview(null);
    setError('');
    setUncertain(false);
  }

  function locationName(spaceId: string | null, containerId: string | null) {
    const space = spaceId === null ? '팀 공통 문서' : projects.find(project => project.id === spaceId)?.name ?? '프로젝트';
    const parent = containerId === null ? '최상위 문서' : documents.find(document => document.id === containerId)?.title || '상위 문서';
    return `${space} / ${parent}`;
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} aria-describedby={undefined} className={docsDialogClass} aria-busy={Boolean(busy)}
      onOpenAutoFocus={event => { event.preventDefault(); spaceInput.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={keepEscapeInside}>
      <header className={docsDialogHeaderClass}>
        <DialogTitle className={docsDialogTitleClass}>문서 이동</DialogTitle>
        <Button variant="ghost" size="icon" type="button" aria-label="문서 이동 닫기" disabled={Boolean(busy)} onClick={close}>
          <X aria-hidden="true" />
        </Button>
      </header>
      <form className={docsDialogBodyClass} onSubmit={review}>
        <p className="m-0 mb-2.5 leading-normal [overflow-wrap:anywhere]"><strong>{page.title || '제목 없는 문서'}</strong>의 새 위치를 선택하세요.</p>
        <fieldset className="my-3 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3 border-0 p-0" disabled={Boolean(busy)}>
          <label className={docsFieldLabelClass}>이동할 공간
            <NativeSelect wrapperClassName="w-full" className="text-sm" ref={spaceInput} value={projectId ?? ''} onChange={event => {
              setProjectId(event.currentTarget.value || null);
              setParentId(null);
              discardPreview();
            }}>
              <NativeSelectOption value="">팀 공통 문서</NativeSelectOption>
              {projectUnavailable && <NativeSelectOption value={projectId ?? ''} disabled>선택한 공간을 찾을 수 없음</NativeSelectOption>}
              {projects.map(project => <NativeSelectOption value={project.id} key={project.id}>{project.name}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          <label className={docsFieldLabelClass}>이동할 상위 문서
            <NativeSelect wrapperClassName="w-full" className="text-sm" value={parentId ?? ''} onChange={event => {
              setParentId(event.currentTarget.value || null);
              discardPreview();
            }}>
              <NativeSelectOption value="">최상위 문서</NativeSelectOption>
              {parentUnavailable && <NativeSelectOption value={parentId ?? ''} disabled>선택한 상위 문서를 찾을 수 없음</NativeSelectOption>}
              {parents.map(parent => <NativeSelectOption key={parent.id} value={parent.id}>{parentLabels.get(parent.id)}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          <Button type="submit" variant="outline" className="justify-self-start" disabled={projectUnavailable || parentUnavailable}>
            {busy === 'preview' ? '미리보기 확인 중…' : '이동 미리보기'}
          </Button>
        </fieldset>
        {error && <p className="m-0 text-sm text-danger-fg" role="alert">{error}</p>}
        {preview && <section className="mt-3.5 border-t border-border-subtle pt-3 [&_p]:m-0 [&_p]:mb-2.5 [&_p]:leading-normal" aria-label="이동 대상 문서">
          {!preview.changed ? <p role="status">선택한 위치가 현재 문서 위치와 같습니다.</p> : <>
            <h3 className="m-0 mb-2 text-md [overflow-wrap:anywhere]">{locationName(preview.sourceProjectId, preview.sourceParentId)} → {documentDestinationLabel(preview.destination, parentLabels)}</h3>
            <p role="status"><strong>문서 {preview.documents.length}개를 이동합니다.</strong> 하위 문서의 계층은 유지됩니다.</p>
            <ul className="m-0 mb-2.5 ps-5 leading-relaxed [overflow-wrap:anywhere]">
              {preview.documents.slice(previewPage * PREVIEW_PAGE_SIZE, (previewPage + 1) * PREVIEW_PAGE_SIZE)
                .map(document => <li key={document.id}>{document.title || '제목 없는 문서'}</li>)}
            </ul>
            {pageCount > 1 && <div className="flex items-center justify-between gap-2">
              <Button variant="outline" type="button" disabled={previewPage === 0 || Boolean(busy)} onClick={() => setPreviewPage(value => value - 1)}>이전 문서 목록</Button>
              <span aria-live="polite">{previewPage + 1} / {pageCount}</span>
              <Button variant="outline" type="button" disabled={previewPage + 1 === pageCount || Boolean(busy)} onClick={() => setPreviewPage(value => value + 1)}>다음 문서 목록</Button>
            </div>}
            {preview.sourceProjectId !== preview.projectId && preview.archivedCount > 0 &&
              <p>휴지통 문서 {preview.archivedCount}개는 복원할 때 현재 상위 문서의 위치를 따릅니다.</p>}
          </>}
        </section>}
      </form>
      <footer className={docsDialogFooterClass}>
        <Button variant="ghost" type="button" disabled={Boolean(busy)} onClick={close}>취소</Button>
        <Button type="button" disabled={Boolean(busy) || !preview?.changed || projectUnavailable || parentUnavailable}
          onClick={() => { if (preview?.changed) void run('apply', preview.token); }}>
          {busy === 'apply' ? '문서 이동 중…' : '문서 이동 적용'}
        </Button>
      </footer>
    </DialogContent>
  </Dialog>;
}
