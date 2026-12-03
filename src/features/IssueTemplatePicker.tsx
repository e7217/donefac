'use client';

import { useEffect, useRef, useState } from 'react';
import type { IssueTemplate } from '../../shared/types';
import { api } from '../lib/api';
import { Button } from '@/src/components/ui/button';
import { NativeSelect } from '@/src/components/ui/native-select';
import { issueFormLabel } from './issue-form-classes';

export function IssueTemplatePicker({ projectId, applied, error, notice, onApply, onDetach }: {
  projectId: string;
  applied: IssueTemplate | null;
  error: string;
  notice: string;
  onApply: (template: IssueTemplate) => void;
  onDetach: () => void;
}) {
  const [templates, setTemplates] = useState<IssueTemplate[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [request, setRequest] = useState(0);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const selected = templates?.find(template => template.id === selectedId);

  useEffect(() => {
    const controller = new AbortController();
    api<IssueTemplate[]>(`/projects/${encodeURIComponent(projectId)}/issue-templates`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setTemplates(result); })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [projectId, request]);

  useEffect(() => {
    if (error) errorMessage.current?.focus();
  }, [error]);

  function reload() {
    setLoadError(false);
    setTemplates(null);
    setRequest(previous => previous + 1);
  }

  if (!templates?.length && !loadError && !applied && !error) return null;
  const text = 'm-0 text-sm leading-normal [overflow-wrap:anywhere]';
  return <div className="grid min-w-0 gap-3 rounded-lg border border-border-subtle bg-layer-1 p-3.5">
    {Boolean(templates?.length) && <div className="flex flex-wrap items-end gap-2">
      <label className={`${issueFormLabel} flex-[1_1_140px]`}>업무 템플릿
        <NativeSelect wrapperClassName="w-full" value={selected ? selectedId : ''} onChange={event => {
          event.stopPropagation();
          setSelectedId(event.currentTarget.value);
        }}>
          <option value="">템플릿 선택</option>
          {templates?.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
        </NativeSelect>
      </label>
      <Button type="button" variant="outline" disabled={!selected} onClick={() => selected && onApply(selected)}>템플릿 적용</Button>
    </div>}
    {applied && <div className="flex flex-wrap items-center gap-2">
      <span className={text} role="status">적용한 템플릿 <strong>{applied.name}</strong> · 버전 {applied.version}</span>
      <Button type="button" variant="ghost" onClick={onDetach}>템플릿 연결 해제</Button>
    </div>}
    {notice && <p className={text} role="status">{notice}</p>}
    {error && <p className={`${text} text-danger-fg`} ref={errorMessage} tabIndex={-1} role="alert">{error}</p>}
    {loadError && <p className={`${text} text-danger-fg`} role="alert">업무 템플릿을 불러오지 못했습니다.</p>}
    {(loadError || error) && <Button type="button" variant="ghost" className="justify-self-start" disabled={!templates && !loadError} onClick={reload}>
      최신 템플릿 불러오기
    </Button>}
    {!templates && !loadError && <p className={text} role="status">업무 템플릿을 불러오는 중입니다.</p>}
    {templates?.length === 0 && applied && error && <p className={text} role="status">사용할 수 있는 템플릿이 없습니다.</p>}
  </div>;
}
