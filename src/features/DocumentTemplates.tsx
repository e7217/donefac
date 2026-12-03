'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Archive, FileStack, Plus, RotateCcw, X } from 'lucide-react';
import type { DocPage, DocumentTemplateSummary, FeatureProps, WorkspaceSnapshot } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import { DocumentTemplatePreview } from './DocumentTemplatePreview';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { Toggle } from '@/src/components/ui/toggle';
import {
  templateActionsClass, templateDialogClass, templateDialogHeaderClass, templateDialogTextClass, templateDialogTitleClass,
  templateFieldLabelClass, templateStatusClass,
} from './document-block-ui';
import './document-templates.css';

type TemplateSource = Pick<DocPage, 'id' | 'title' | 'version' | 'projectId'>;
type CatalogResult = { projectId: string | null; revision: number } & (
  { state: 'ready'; templates: DocumentTemplateSummary[] } | { state: 'error'; message: string }
);
type Attempt = { actorId: string; body: string };
const RECHECK_REGISTRATION = '저장 결과를 확인할 수 없습니다. 같은 요청으로 다시 확인해 주세요.';
const TEMPLATE_NAME_LIMIT = 100;

export function templateErrorReason(error: ApiError): unknown {
  if (error.details && typeof error.details === 'object' && 'reason' in error.details) return error.details.reason;
}

export function isDefiniteTemplateFailure(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 403, 408, 425, 429, 499].includes(error.status);
}

export function useDocumentTemplates(projectId: string | null, enabled: boolean, includeArchived = false) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<CatalogResult | null>(null);
  const reload = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const query = new URLSearchParams();
    if (projectId !== null) query.set('projectId', projectId);
    if (includeArchived) query.set('includeArchived', '1');
    const suffix = query.size ? `?${query}` : '';
    void api<DocumentTemplateSummary[]>(`/document-templates${suffix}`, { signal: request.signal, cache: 'no-store' }).then(templates => {
      if (!request.signal.aborted) setResult({ projectId, revision, state: 'ready', templates });
    }).catch(error => {
      if (!request.signal.aborted) setResult({ projectId, revision, state: 'error', message: error instanceof Error ? error.message : '템플릿을 불러오지 못했습니다.' });
    });
    return () => request.abort();
  }, [enabled, includeArchived, projectId, revision]);

  // During a scope or revision change, a late response must not be selectable in the next scope.
  const current = result?.projectId === projectId && result.revision === revision ? result : null;
  return { catalog: current, reload };
}

export function DocumentTemplatePicker({ catalog, reload, value, projectId, projectName, data, disabled, onChoose }: {
  catalog: ReturnType<typeof useDocumentTemplates>['catalog'];
  reload: () => void;
  value: DocumentTemplateSummary | null;
  projectId: string | null;
  projectName?: string;
  data: WorkspaceSnapshot;
  disabled: boolean;
  onChoose: (template: DocumentTemplateSummary | null) => void;
}) {
  const templates = catalog?.state === 'ready' ? catalog.templates : [];
  const selected = value && templates.find(template => template.id === value.id);
  const commonNames = new Set(templates.filter(template => template.projectId === null).map(template => template.name.normalize('NFC').toLowerCase()));
  const projectNames = new Set(templates.filter(template => template.projectId !== null).map(template => template.name.normalize('NFC').toLowerCase()));
  if (catalog?.state === 'error' && !disabled) return <div className={templateStatusClass}>
    <span role="status">{catalog.message}</span><Button type="button" variant="outline" size="sm" onClick={reload}>팀 템플릿 다시 불러오기</Button>
  </div>;
  if (!templates.length && !value) return null;
  return <div className="mb-3.5">
    <label className={templateFieldLabelClass}>팀 템플릿
      <NativeSelect wrapperClassName="w-full" value={value?.id ?? ''} disabled={disabled || !catalog} onChange={event => {
        onChoose(templates.find(template => template.id === event.target.value) ?? null);
      }}>
        <NativeSelectOption value="">선택하세요</NativeSelectOption>
        {value && !selected && <NativeSelectOption value={value.id} disabled>{catalog ? '현재 사용할 수 없는 템플릿' : '템플릿 확인 중…'}</NativeSelectOption>}
        {templates.map(template => {
          const key = template.name.normalize('NFC').toLowerCase();
          const disambiguated = commonNames.has(key) && projectNames.has(key);
          const scope = template.projectId === null ? '팀 공통' : projectName ?? '프로젝트';
          return <NativeSelectOption value={template.id} key={template.id}>{template.name}{disambiguated ? ` · ${scope}` : ''}</NativeSelectOption>;
        })}
      </NativeSelect>
    </label>
    {value && selected?.version === value.version && <DocumentTemplatePreview key={JSON.stringify([projectId, value.id, value.version])}
      template={value} projectId={projectId} data={data} disabled={disabled} reloadCatalog={reload} />}
  </div>;
}

/* A saved template row: an aria-pressed toggle that spans two lines of detail. */
const templateRowClass = 'h-auto w-full justify-start gap-2.5 rounded-lg border border-transparent bg-layer-1 px-2.5 py-2 text-left font-normal whitespace-normal text-fg-primary hover:text-fg-primary data-[state=on]:border-brand-border data-[state=on]:text-fg-primary disabled:opacity-65 [&>span]:min-w-0 [&>span]:[overflow-wrap:anywhere] [&_small]:mt-0.5 [&_small]:block [&_small]:text-xs [&_small]:text-fg-tertiary [&_strong]:block [&_strong]:text-base';

type ManagerProps = Pick<FeatureProps, 'actorId' | 'refresh' | 'notify'> & {
  projectId: string | null;
  scopeLabel: string;
  source?: TemplateSource;
  latestSource?: TemplateSource;
  onClose: () => void;
};

export function DocumentTemplatesManager({ projectId, scopeLabel, source, latestSource, actorId, refresh, notify, onClose }: ManagerProps) {
  const nameInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const dirty = useRef(false);
  const [approvedSource, setApprovedSource] = useState(source);
  const [selected, setSelected] = useState<DocumentTemplateSummary | null>(null);
  const [name, setName] = useState(source?.title.slice(0, TEMPLATE_NAME_LIMIT).toWellFormed() ?? '');
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [reviewSource, setReviewSource] = useState(false);
  const [reviewTemplate, setReviewTemplate] = useState(false);
  const [registrationRejected, setRegistrationRejected] = useState(false);
  const [error, setError] = useState('');
  const { catalog, reload } = useDocumentTemplates(projectId, true, true);

  const templates = catalog?.state === 'ready' ? catalog.templates.filter(template => template.projectId === projectId) : [];
  const currentTemplate = templates.find(template => template.id === selected?.id);
  const sourceAvailable = Boolean(approvedSource && latestSource?.id === approvedSource.id && latestSource.projectId === projectId);
  const canReviewSource = Boolean(approvedSource && latestSource && sourceAvailable && latestSource.version !== approvedSource.version);
  const sourceChanged = Boolean(approvedSource && (!sourceAvailable || reviewSource || canReviewSource));
  const templateChanged = Boolean(selected && (reviewTemplate || (catalog?.state === 'ready' && currentTemplate?.version !== selected.version)));
  const normalizedName = name.trim().normalize('NFC');
  const nameChanged = normalizedName !== (selected?.name ?? approvedSource?.title.slice(0, TEMPLATE_NAME_LIMIT).toWellFormed().trim().normalize('NFC') ?? '');
  useLayoutEffect(() => { dirty.current = nameChanged; }, [nameChanged]);

  useEffect(() => {
    if (recovering && !busy) submitButton.current?.focus({ preventScroll: true });
  }, [busy, recovering]);

  const confirmDiscard = useCallback(() => {
    if (attempt.current) return window.confirm('템플릿이 저장됐을 수 있습니다. 템플릿 목록에서 확인할 수 있습니다. 계속할까요?');
    return !dirty.current || window.confirm('작성 중인 템플릿 이름을 버릴까요?');
  }, []);

  useEffect(() => {
    function guard(event: Event) {
      if (event.defaultPrevented) return;
      if (pending.current) {
        event.preventDefault();
        notify('템플릿을 저장한 뒤 이동해 주세요.', 'error');
      } else if (!confirmDiscard()) event.preventDefault();
      else afterAcceptedNavigation(event, onClose);
    }
    function unload(event: BeforeUnloadEvent) {
      if (!pending.current && !attempt.current && !dirty.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [confirmDiscard, notify, onClose]);

  function close() {
    if (!pending.current && confirmDiscard()) onClose();
  }

  function choose(template: DocumentTemplateSummary | null) {
    if (pending.current || !confirmDiscard()) return;
    setSelected(template);
    setName(template?.name ?? approvedSource?.title.slice(0, TEMPLATE_NAME_LIMIT).toWellFormed() ?? '');
    setError('');
    setReviewTemplate(false);
    setRegistrationRejected(false);
  }

  function setSavedTemplate(template: DocumentTemplateSummary, preserveName = false) {
    setSelected(template);
    if (!preserveName) setName(template.name);
    setReviewTemplate(false);
    reload();
  }

  function acceptLatestTemplate() {
    if (!currentTemplate) return;
    if (!nameChanged) setName(currentTemplate.name);
    setSelected(currentTemplate);
    setReviewTemplate(false);
    setError('');
  }

  function acceptLatestSource() {
    if (!latestSource || !canReviewSource) return;
    setApprovedSource(latestSource);
    setReviewSource(false);
    setError('');
  }

  async function updateTemplate(changes: { name?: string; archived?: boolean; sourceDocumentId?: string; expectedDocumentVersion?: number }) {
    if (!selected || templateChanged || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api<DocumentTemplateSummary>(`/document-templates/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH', headers: { 'X-Actor-Id': actorId }, body: JSON.stringify({ expectedVersion: selected.version, ...changes }),
      });
      if (result?.id !== selected.id || !Number.isSafeInteger(result.version)) throw new Error(RECHECK_REGISTRATION);
      setSavedTemplate(result, changes.name === undefined && nameChanged);
      notify('문서 템플릿을 변경했습니다.', 'success');
    } catch (cause) {
      if (cause instanceof ApiError) {
        const reason = templateErrorReason(cause);
        if (reason === 'template_version_conflict' || reason === 'template_not_found') { setReviewTemplate(true); reload(); }
        if (reason === 'source_version_conflict' || reason === 'source_not_found') {
          setReviewSource(true);
          await refresh().catch(() => {});
        }
      }
      if (!isDefiniteTemplateFailure(cause)) reload();
      setError(cause instanceof Error ? cause.message : '템플릿을 변경하지 못했습니다.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!normalizedName || pending.current) return;
    if (selected) {
      if (nameChanged) await updateTemplate({ name: normalizedName });
      return;
    }
    if (!approvedSource || registrationRejected || (sourceChanged && !attempt.current)) return;
    const replay = Boolean(attempt.current);
    const request = attempt.current ?? { actorId, body: JSON.stringify({ requestId: newRequestId(), name: normalizedName,
      sourceDocumentId: approvedSource.id, expectedDocumentVersion: approvedSource.version }) };
    attempt.current = request;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api<DocumentTemplateSummary>('/document-templates', { method: 'POST', headers: { 'X-Actor-Id': request.actorId }, body: request.body });
      if (!result?.id || result.projectId !== projectId || !Number.isSafeInteger(result.version)) throw new Error(RECHECK_REGISTRATION);
      attempt.current = null;
      setRecovering(false);
      setSavedTemplate(result);
      notify(replay ? '템플릿 저장 결과를 확인했습니다.' : '팀 템플릿을 저장했습니다.', 'success');
    } catch (cause) {
      if (!isDefiniteTemplateFailure(cause)) {
        setRecovering(true);
        setError(RECHECK_REGISTRATION);
      } else {
        const reason = templateErrorReason(cause);
        attempt.current = null;
        setRecovering(false);
        setError(cause.message);
        if (reason === 'source_version_conflict' || reason === 'source_not_found') {
          setReviewSource(true);
          await refresh().catch(() => {});
        }
        if (replay && (reason === 'request_conflict' || reason === 'request_unavailable')) {
          setRegistrationRejected(true);
          reload();
        }
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} className={templateDialogClass}
      onOpenAutoFocus={event => { event.preventDefault(); (source ? nameInput.current : closeButton.current)?.focus({ preventScroll: true }); }}
      onInteractOutside={event => event.preventDefault()}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); }
      }}>
    <header className={templateDialogHeaderClass}>
      <div><DialogTitle className={templateDialogTitleClass}>팀 문서 템플릿</DialogTitle><DialogDescription className={templateDialogTextClass}>{scopeLabel}</DialogDescription></div>
      <Button ref={closeButton} variant="ghost" size="icon" type="button" aria-label="닫기" disabled={busy} onClick={close}><X className="size-[18px]" aria-hidden="true" /></Button>
    </header>
    {approvedSource && <p className={templateDialogTextClass}>{approvedSource.title} · 저장본 {approvedSource.version}</p>}
    {(approvedSource || selected) && <form className="mt-4" onSubmit={submit}>
      <label className={`${templateFieldLabelClass} mb-2.5`}>템플릿 이름
        <Input ref={nameInput} maxLength={TEMPLATE_NAME_LIMIT} required value={name}
          onChange={event => setName(event.target.value)} disabled={busy || recovering} />
      </label>
      <div className={templateActionsClass}>
        <Button ref={submitButton} size="sm" type="submit" disabled={busy || !normalizedName || registrationRejected ||
          (selected ? !nameChanged || templateChanged : !recovering && sourceChanged)}>
          {busy ? '저장 중…' : recovering ? '저장 다시 확인' : selected ? '이름 저장' : '템플릿 저장'}
        </Button>
        {selected && <>
          {approvedSource && <Button variant="outline" size="sm" type="button" disabled={busy || templateChanged || sourceChanged} onClick={() => {
            if (window.confirm('이 템플릿 본문을 현재 문서의 저장본으로 교체할까요?')) {
              void updateTemplate({ sourceDocumentId: approvedSource.id, expectedDocumentVersion: approvedSource.version });
            }
          }}>저장본으로 본문 교체</Button>}
          <Button variant="outline" size="sm" type="button" disabled={busy || templateChanged} onClick={() => void updateTemplate({ archived: !selected.archived })}>
            {selected.archived ? <RotateCcw aria-hidden="true" /> : <Archive aria-hidden="true" />}{selected.archived ? '복원' : '보관'}
          </Button>
          {approvedSource && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => choose(null)}><Plus aria-hidden="true" />새 템플릿 등록</Button>}
        </>}
      </div>
    </form>}
    {error && <p className="document-template-error" role="alert">{error}</p>}
    {sourceChanged && !recovering && <div className={templateStatusClass}>
      <span>{sourceAvailable ? '서버의 최신 문서 저장본을 다시 확인해 주세요.' : '현재 공간에서 원본 문서를 찾을 수 없습니다.'}</span>
      {canReviewSource ? <Button type="button" variant="outline" size="sm" disabled={busy} onClick={acceptLatestSource}>최신 저장본 사용</Button>
        : sourceAvailable && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refresh().catch(cause => {
          setError(cause instanceof Error ? cause.message : '원본 문서를 새로 불러오지 못했습니다.');
        })}>문서 다시 불러오기</Button>}
    </div>}
    {templateChanged && <div className={templateStatusClass}>
      <span>{currentTemplate ? `템플릿이 버전 ${currentTemplate.version}으로 변경됐습니다.` : '현재 템플릿을 다시 확인해 주세요.'}</span>
      {currentTemplate && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={acceptLatestTemplate}>최신 템플릿 사용</Button>}
    </div>}
    <section className="mt-4 border-t border-border-subtle pt-3 [&>p]:my-1.5 [&>p]:text-sm [&>p]:text-fg-secondary" aria-label="저장한 템플릿">
      {catalog?.state === 'error' && <div className={templateStatusClass}>
        <span role="status">{catalog.message}</span><Button variant="outline" size="sm" type="button" onClick={reload}>템플릿 다시 불러오기</Button>
      </div>}
      {!catalog && <p role="status">템플릿을 불러오는 중…</p>}
      {catalog?.state === 'ready' && (templates.length ? <ul className="m-0 grid list-none gap-1 p-0">{templates.map(template => <li key={template.id}>
        <Toggle className={templateRowClass} type="button" aria-label={template.name} pressed={selected?.id === template.id}
          disabled={busy || recovering} onPressedChange={() => choose(template)}>
          <FileStack size={16} aria-hidden="true" /><span><strong>{template.name}</strong><small>버전 {template.version}{template.archived ? ' · 보관' : ''}</small>
            <small>{template.sourceTitle} · 저장본 {template.sourceVersion}{(template.attachmentCount ?? 0) > 0 ? ` · 첨부 ${template.attachmentCount}개` : ''}</small></span>
        </Toggle>
      </li>)}</ul> : <p>이 공간에 저장한 템플릿이 없습니다.</p>)}
    </section>
    </DialogContent>
  </Dialog>;
}
