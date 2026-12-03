'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FileText, ListFilter, SlidersHorizontal, X } from 'lucide-react';
import { documentLabelKey, MAX_DOCUMENT_LABEL_LENGTH, MAX_DOCUMENT_LABELS, normalizeDocumentLabel, normalizeDocumentLabels } from '../../shared/document-labels';
import {
  DOCUMENT_LABEL_LIST_DEFAULTS, MAX_DOCUMENT_LABEL_LIST_LIMIT, MAX_DOCUMENT_LABEL_LIST_TITLE_LENGTH,
  normalizeDocumentLabelListOptions, type DocumentLabelListOptions,
} from '../../shared/document-label-list';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import {
  blockCheckboxesClass, blockCheckboxLabelClass, blockFieldClass, blockFieldsClass, blockSettingsActionsClass,
  blockSettingsClass, blockSettingsErrorClass, nodeViewCheckboxClass,
} from './document-block-ui';
import './document-label-list.css';

type Props = {
  attrs?: Record<string, unknown>;
  data: WorkspaceSnapshot;
  documentId: string | null;
  openDocument?: (id: string) => void;
  renderLimit?: number;
  onChange?: (attributes: Partial<DocumentLabelListOptions>) => void;
  onDelete?: () => void;
  onSettingsDraftChange?: (dirty: boolean) => void;
};

type Draft = Omit<DocumentLabelListOptions, 'limit'> & { limit: string };
const pageSize = 25;
const titleSort = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
const number = new Intl.NumberFormat('ko');

function matchingDocuments(documents: DocPage[], options: DocumentLabelListOptions, documentId: string | null) {
  if (!options.labels.length) return [];
  const keys = options.labels.map(documentLabelKey);
  const matching = documents.filter(document => {
    if (document.projectId !== options.projectId || (options.excludeCurrent && document.id === documentId)) return false;
    const labels = new Set((document.labels ?? []).map(documentLabelKey));
    return options.match === 'all' ? keys.every(key => labels.has(key)) : keys.some(key => labels.has(key));
  });
  const dateField = options.sort === 'created' ? 'createdAt' : 'updatedAt';
  const titleOrder = options.sort === 'title';
  return matching.map(document => ({ document, time: titleOrder ? 0 : Date.parse(document[dateField]) || 0 }))
    .sort((a, b) => {
      const order = titleOrder ? titleSort.compare(a.document.title, b.document.title) : a.time - b.time;
      if (order) return options.descending ? -order : order;
      if (a.document.id === b.document.id) return 0;
      return a.document.id < b.document.id ? -1 : 1;
    })
    .map(({ document }) => document);
}

function suggestedLabels(documents: DocPage[], projectId: string | null, labels: string[], query: string) {
  const search = documentLabelKey(query.trim());
  if (!search) return [];
  const seen = new Set(labels.map(documentLabelKey));
  const suggestions: string[] = [];
  for (const document of documents) {
    if (document.projectId !== projectId) continue;
    for (const label of document.labels ?? []) {
      const key = documentLabelKey(label);
      if (seen.has(key) || key === search || !key.includes(search)) continue;
      seen.add(key);
      suggestions.push(label);
      if (suggestions.length === 5) return suggestions.sort(titleSort.compare);
    }
  }
  return suggestions.sort(titleSort.compare);
}

function DocumentLabelListSettings({ options, data, onApply, onClose, onDraftChange }: {
  options: DocumentLabelListOptions | null;
  data: WorkspaceSnapshot;
  onApply: NonNullable<Props['onChange']>;
  onClose: () => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const [baseline] = useState(options);
  const [draft, setDraft] = useState<Draft>(() => {
    const value = options ?? DOCUMENT_LABEL_LIST_DEFAULTS;
    return { ...value, limit: String(value.limit) };
  });
  const [labelInput, setLabelInput] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const outdated = JSON.stringify(baseline) !== JSON.stringify(options);
  const missingProject = draft.projectId !== null && !data.projects.some(project => project.id === draft.projectId);
  const suggestions = useMemo(() => suggestedLabels(data.documents, draft.projectId, draft.labels, labelInput),
    [data.documents, draft.projectId, draft.labels, labelInput]);
  const startingOptions = baseline ?? DOCUMENT_LABEL_LIST_DEFAULTS;
  const dirty = Boolean(labelInput.trim()) || JSON.stringify(draft) !== JSON.stringify({ ...startingOptions, limit: String(startingOptions.limit) });

  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    onDraftChange(dirty);
    return () => onDraftChange(false);
  }, [dirty, onDraftChange]);

  function setOption<Key extends keyof Draft>(key: Key, value: Draft[Key]) {
    setDraft(previous => ({ ...previous, [key]: value }));
    setError('');
  }

  function labelsWithInput(value = labelInput) {
    if (!value.trim()) return draft.labels;
    const label = normalizeDocumentLabel(value);
    if (!label) {
      setError(`라벨은 ${MAX_DOCUMENT_LABEL_LENGTH}자 이내로 입력해 주세요.`);
      return null;
    }
    if (draft.labels.some(value => documentLabelKey(value) === documentLabelKey(label))) {
      setError('이미 추가한 라벨입니다.');
      return null;
    }
    const labels = normalizeDocumentLabels([...draft.labels, label]);
    if (!labels) setError(`라벨은 ${MAX_DOCUMENT_LABELS}개까지 추가할 수 있습니다.`);
    return labels;
  }

  function addLabel(value = labelInput) {
    if (!value.trim()) return;
    const labels = labelsWithInput(value);
    if (!labels) return;
    setOption('labels', labels);
    setLabelInput('');
    input.current?.focus({ preventScroll: true });
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (outdated || missingProject) return;
    const labels = labelsWithInput();
    if (labels === null) return;
    const updated = normalizeDocumentLabelListOptions({ ...draft, labels, limit: Number(draft.limit) });
    if (!updated) {
      setError('문서 목록 제목과 최대 문서 수를 확인해 주세요.');
      return;
    }
    const changes = Object.fromEntries(Object.entries(updated).filter(([key, value]) =>
      !baseline || JSON.stringify(baseline[key as keyof DocumentLabelListOptions]) !== JSON.stringify(value))) as Partial<DocumentLabelListOptions>;
    if (Object.keys(changes).length) onApply(changes);
    onClose();
  }

  return <form className={blockSettingsClass} aria-label="문서 목록 설정" onSubmit={apply} onKeyDown={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-1.5">
      <label className={blockFieldClass}>목록 라벨
        <Input ref={input} value={labelInput} onChange={event => { setLabelInput(event.target.value); setError(''); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            addLabel();
          }} />
      </label>
      <Button type="button" variant="outline" onClick={() => addLabel()} disabled={!labelInput.trim()}>목록 라벨 추가</Button>
      {!!suggestions.length && <div className="col-span-full flex flex-wrap gap-1" role="group" aria-label="기존 라벨 추천">
        {suggestions.map(label => <Button key={label} type="button" variant="ghost" size="sm" className="h-auto min-h-7 max-w-full whitespace-normal [overflow-wrap:anywhere]" onClick={() => addLabel(label)}>{label}</Button>)}
      </div>}
      {!!draft.labels.length && <ul className="doc-label-list-chips col-span-full" aria-label="목록 라벨 조건">
        {draft.labels.map(label => <li key={label}>
          <span>{label}</span>
          <Button type="button" variant="ghost" size="icon-xs" className="rounded-xs text-current hover:bg-brand-subtle-hover hover:text-current" aria-label={`목록 라벨 ${label} 삭제`} onClick={() => {
            setOption('labels', draft.labels.filter(value => value !== label));
            input.current?.focus({ preventScroll: true });
          }}><X className="size-[13px]" aria-hidden="true" /></Button>
        </li>)}
      </ul>}
    </div>
    <div className={blockFieldsClass}>
      <label className={blockFieldClass}>문서 목록 범위<NativeSelect wrapperClassName="w-full" value={draft.projectId ?? ''} onChange={event => setOption('projectId', event.target.value || null)}>
        <NativeSelectOption value="">팀 공통 문서</NativeSelectOption>
        {missingProject && <NativeSelectOption value={draft.projectId ?? ''}>찾을 수 없는 프로젝트</NativeSelectOption>}
        {data.projects.map(project => <NativeSelectOption key={project.id} value={project.id}>{project.name}</NativeSelectOption>)}
      </NativeSelect></label>
      <label className={blockFieldClass}>라벨 일치 방식<NativeSelect wrapperClassName="w-full" value={draft.match} onChange={event => setOption('match', event.target.value === 'all' ? 'all' : 'any')}>
        <NativeSelectOption value="any">하나라도 일치</NativeSelectOption><NativeSelectOption value="all">모두 일치</NativeSelectOption>
      </NativeSelect></label>
      <label className={blockFieldClass}>문서 목록 정렬<NativeSelect wrapperClassName="w-full" value={draft.sort} onChange={event => {
        const { value } = event.target;
        if (value === 'title' || value === 'created' || value === 'updated') setOption('sort', value);
      }}><NativeSelectOption value="updated">수정일</NativeSelectOption><NativeSelectOption value="created">작성일</NativeSelectOption><NativeSelectOption value="title">제목</NativeSelectOption></NativeSelect></label>
      <label className={blockFieldClass}>최대 문서 수<Input type="number" min={1} max={MAX_DOCUMENT_LABEL_LIST_LIMIT} step={1} required value={draft.limit}
        onChange={event => setOption('limit', event.target.value)} /></label>
      <label className={`${blockFieldClass} col-span-full`}>목록 제목<Input value={draft.title} maxLength={MAX_DOCUMENT_LABEL_LIST_TITLE_LENGTH}
        onChange={event => setOption('title', event.target.value)} /></label>
    </div>
    <div className={blockCheckboxesClass}>
      <label className={blockCheckboxLabelClass}><Checkbox className={nodeViewCheckboxClass} checked={draft.descending} onCheckedChange={checked => setOption('descending', checked === true)} />내림차순</label>
      <label className={blockCheckboxLabelClass}><Checkbox className={nodeViewCheckboxClass} checked={draft.showLabels} onCheckedChange={checked => setOption('showLabels', checked === true)} />문서 라벨 표시</label>
      <label className={blockCheckboxLabelClass}><Checkbox className={nodeViewCheckboxClass} checked={draft.showSpace} onCheckedChange={checked => setOption('showSpace', checked === true)} />공간 이름 표시</label>
      <label className={blockCheckboxLabelClass}><Checkbox className={nodeViewCheckboxClass} checked={draft.excludeCurrent} onCheckedChange={checked => setOption('excludeCurrent', checked === true)} />현재 문서 제외</label>
    </div>
    {(outdated || error) && <p className={blockSettingsErrorClass} role="alert">{outdated ? '목록 설정이 변경되었습니다. 창을 닫고 다시 열어 주세요.' : error}</p>}
    <div className={blockSettingsActionsClass}>
      <Button type="button" variant="ghost" onClick={onClose}>취소</Button>
      <Button type="submit" disabled={outdated || missingProject}>목록 설정 적용</Button>
    </div>
  </form>;
}

function DocumentLabelListRows({ documents, space, options, openDocument, limit }: {
  documents: DocPage[];
  space: string;
  options: DocumentLabelListOptions;
  openDocument: Props['openDocument'];
  limit: number;
}) {
  const [visible, setVisible] = useState(pageSize);
  const shown = documents.slice(0, Math.min(visible, limit));
  return <>
    {!!shown.length && <ul className="doc-label-list-rows">
      {shown.map(document => {
        const title = document.title || '제목 없는 문서';
        const row = <>
          <FileText size={14} aria-hidden="true" />
          <span className="doc-label-list-row-body">
            <span className="doc-label-list-document-name"><strong>{title}</strong>{options.showSpace && <small>{space}</small>}</span>
            {options.showLabels && !!document.labels?.length && <span className="doc-label-list-row-labels">
              {document.labels.map(label => <span key={label}>{label}</span>)}
            </span>}
          </span>
        </>;
        return <li key={document.id}>{openDocument ? <button type="button" className="doc-label-list-row" aria-label={`목록 문서 열기 ${title}`}
          onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); openDocument(document.id); }}>{row}</button>
          : <div className="doc-label-list-row">{row}</div>}</li>;
      })}
    </ul>}
    {shown.length < documents.length && <footer className="doc-label-list-footer">
      <span>{number.format(documents.length)}개 중 {number.format(shown.length)}개 표시</span>
      {shown.length < Math.min(limit, documents.length) && <Button type="button" variant="ghost" size="sm" onClick={() => setVisible(previous => previous + pageSize)}>문서 더 보기</Button>}
    </footer>}
  </>;
}

export function DocumentLabelListCard({ attrs, data, documentId, openDocument, renderLimit, onChange, onDelete, onSettingsDraftChange }: Props) {
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsDirty = useRef(false);
  const trackDraft = useCallback((dirty: boolean) => {
    settingsDirty.current = dirty;
    onSettingsDraftChange?.(dirty);
  }, [onSettingsDraftChange]);
  const options = useMemo(() => normalizeDocumentLabelListOptions(attrs), [attrs]);
  const space = options?.projectId === null ? '팀 공통' : data.projects.find(project => project.id === options?.projectId)?.name;
  const matching = useMemo(() => options && space !== undefined ? matchingDocuments(data.documents, options, documentId) : [], [data.documents, documentId, options, space]);
  const limit = Math.min(options?.limit ?? 0, renderLimit === undefined ? Infinity : Math.max(0, Math.floor(renderLimit)));
  const editable = Boolean(onChange);

  function closeSettings() {
    setSettingsOpen(false);
    settingsButton.current?.focus({ preventScroll: true });
  }

  return <section className="doc-label-list" aria-label="라벨별 문서 목록">
    <header className="doc-label-list-heading">
      <ListFilter size={16} aria-hidden="true" />
      <strong>{options?.title || '라벨별 문서 목록'}</strong>
      {options && options.labels.length > 0 && space !== undefined && <span className="doc-label-list-count">{number.format(matching.length)}개</span>}
      {(editable || onDelete) && <div className="doc-label-list-actions">
        {editable && <Button ref={settingsButton} type="button" variant="ghost" size="icon" aria-label="문서 목록 설정" aria-expanded={settingsOpen}
          title="문서 목록 설정" onClick={() => {
            if (!settingsOpen) setSettingsOpen(true);
            else if (!settingsDirty.current || window.confirm('적용하지 않은 문서 목록 설정을 버릴까요?')) closeSettings();
          }}><SlidersHorizontal className="size-3.5" aria-hidden="true" /></Button>}
        {onDelete && <Button type="button" variant="ghost" size="icon" aria-label="문서 목록 삭제" title="문서 목록 삭제"
          onMouseDown={event => event.preventDefault()} onClick={onDelete}><X className="size-3.5" aria-hidden="true" /></Button>}
      </div>}
    </header>
    {settingsOpen && onChange && <DocumentLabelListSettings options={options} data={data} onApply={onChange} onClose={closeSettings} onDraftChange={trackDraft} />}
    {!options ? <p className="doc-label-list-message">문서 목록 설정을 확인해 주세요.</p>
      : space === undefined ? <p className="doc-label-list-message">목록의 프로젝트를 찾을 수 없습니다.</p>
        : !options.labels.length ? <p className="doc-label-list-message">목록에 표시할 문서의 라벨을 지정해 주세요.</p>
          : !matching.length ? <p className="doc-label-list-message">조건에 맞는 문서가 없습니다.</p>
            : <DocumentLabelListRows key={JSON.stringify(options)} documents={matching} space={space} options={options} openDocument={openDocument} limit={limit} />}
  </section>;
}
