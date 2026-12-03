'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react';
import type { ApiKeyCreated, ApiKeyIssuanceInput, ApiKeyIssuanceResult, ApiKeyRecord, FeatureProps, Project } from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation, isSettingsSectionNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { SettingsCard, SettingsCardHeading, SettingsCardTitle } from './settings-card';

const fieldLabel = 'flex flex-col gap-1.5 text-xs text-fg-tertiary';
const errorBox = 'rounded-sm border border-danger-border bg-danger-subtle p-3 text-xs leading-[1.8] text-danger-fg';

export interface ApiKeysSettingsProps { actorId: string; projects: Project[]; restoreGeneration?: string; refreshWorkspace: FeatureProps['refresh']; notify: FeatureProps['notify'] }
type IssuanceDraft = { input: ApiKeyIssuanceInput; expiry: string };
const definitiveIssuanceReasons = new Set(['workspace_changed', 'request_conflict', 'invalid_request', 'invalid_settings']);
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '없음';

export function ApiKeysSettings(props: ApiKeysSettingsProps) {
  return <ActorApiKeysSettings key={props.actorId} {...props} />;
}
function ActorApiKeysSettings({ actorId, projects, restoreGeneration, refreshWorkspace, notify }: ApiKeysSettingsProps) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [scope, setScope] = useState<'selected' | 'all'>('selected');
  const [projectIds, setProjectIds] = useState<string[]>(projects[0] ? [projects[0].id] : []);
  const [expiry, setExpiry] = useState('90');
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [issuance, setIssuance] = useState<IssuanceDraft | null>(null);
  const issuanceRef = useRef<IssuanceDraft | null>(null);
  const issuancePersisted = useRef(false);
  const [unrecoverable, setUnrecoverable] = useState<ApiKeyRecord | null>(null);
  const [issuanceError, setIssuanceError] = useState('');
  const [draftReady, setDraftReady] = useState(false);
  const createdRef = useRef<ApiKeyCreated | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const secretInput = useRef<HTMLInputElement>(null);
  const recoveryAction = useRef<HTMLButtonElement>(null);
  const ownerRef = useRef(actorId);
  const activeRef = useRef(true);
  const loadSequence = useRef(0);
  const storageKey = `donefac:api-key-issuance:${actorId}`;
  const selectedProjects = projectIds.filter(id => projects.some(project => project.id === id));
  const fieldsLocked = creating || !draftReady || Boolean(issuance);

  const rememberIssuance = useCallback((draft: IssuanceDraft | null) => {
    issuanceRef.current = draft;
    setIssuance(draft);
    try {
      if (draft) sessionStorage.setItem(storageKey, JSON.stringify(draft));
      else sessionStorage.removeItem(storageKey);
      issuancePersisted.current = Boolean(draft);
    } catch { issuancePersisted.current = false; }
  }, [storageKey]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try {
        const saved = sessionStorage.getItem(storageKey);
        const draft = issuanceRef.current ?? (saved ? JSON.parse(saved) as IssuanceDraft : null);
        if (!draft) return;
        const { input } = draft;
        if (!input || typeof input.name !== 'string' || !['read', 'write'].includes(input.access) ||
            (input.projectIds !== null && !Array.isArray(input.projectIds)) || !['30', '90', '365', 'never'].includes(draft.expiry)) {
          rememberIssuance(null);
          return;
        }
        if (input.restoreGeneration !== restoreGeneration) {
          rememberIssuance(null);
          setUnrecoverable(null);
          setIssuanceError('작업 공간이 복원되어 이전 발급 요청은 만료되었습니다.');
          return;
        }
        rememberIssuance(draft);
        setName(input.name);
        setAccess(input.access);
        setScope(input.projectIds === null ? 'all' : 'selected');
        setProjectIds(input.projectIds ?? []);
        setExpiry(draft.expiry);
      } catch { rememberIssuance(null); }
      finally { setDraftReady(true); }
    });
    return () => { active = false; };
  }, [rememberIssuance, restoreGeneration, storageKey]);

  useEffect(() => {
    if (unrecoverable && !creating) recoveryAction.current?.focus();
  }, [unrecoverable, creating]);

  const load = useCallback(async () => {
    if (!activeRef.current || ownerRef.current !== actorId) return;
    const sequence = ++loadSequence.current;
    try {
      const result = await api<ApiKeyRecord[]>('/api-keys', { headers: { 'X-Actor-Id': actorId } });
      if (activeRef.current && ownerRef.current === actorId && sequence === loadSequence.current) { setKeys(result); setClock(Date.now()); setError(''); }
    } catch (cause) { if (activeRef.current && ownerRef.current === actorId && sequence === loadSequence.current) setError(cause instanceof Error ? cause.message : 'API 키를 불러오지 못했습니다.'); }
    finally { if (activeRef.current && ownerRef.current === actorId && sequence === loadSequence.current) setLoading(false); }
  }, [actorId]);

  useEffect(() => {
    ownerRef.current = actorId;
    activeRef.current = true;
    const sequence = ++loadSequence.current;
    void api<ApiKeyRecord[]>('/api-keys', { headers: { 'X-Actor-Id': actorId } })
      .then(result => { if (activeRef.current && sequence === loadSequence.current) { setKeys(result); setClock(Date.now()); setError(''); } })
      .catch(cause => { if (activeRef.current && sequence === loadSequence.current) setError(cause instanceof Error ? cause.message : 'API 키를 불러오지 못했습니다.'); })
      .finally(() => { if (activeRef.current && sequence === loadSequence.current) setLoading(false); });
    return () => { activeRef.current = false; };
  }, [actorId]);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 60_000); return () => clearInterval(timer); }, []);

  function clearSecret() { createdRef.current = null; setCreated(null); setCopied(false); }
  function dismissSecret() {
    if (!window.confirm('이 창을 닫으면 API 키 전체 값을 다시 확인할 수 없습니다. 필요한 곳에 복사했나요?')) return;
    clearSecret();
  }
  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented) return;
      if (creatingRef.current) { event.preventDefault(); notify('API 키 발급이 끝난 후 이동해주세요.', 'error'); return; }
      if (issuanceRef.current && !issuancePersisted.current) {
        event.preventDefault(); notify('이 화면에서 API 키 발급 결과를 확인해 주세요.', 'error'); return;
      }
      if (isSettingsSectionNavigation(event)) return;
      if (createdRef.current) {
        if (!window.confirm('발급한 API 키를 복사했나요? 이동하면 전체 값을 다시 확인할 수 없습니다.')) event.preventDefault();
        else afterAcceptedNavigation(event, () => { createdRef.current = null; setCreated(null); setCopied(false); });
      }
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (createdRef.current || creatingRef.current || (issuanceRef.current && !issuancePersisted.current)) {
        event.preventDefault(); event.returnValue = '';
      }
    };
    const imported = () => {
      createdRef.current = null; setCreated(null); setCopied(false);
      rememberIssuance(null); setUnrecoverable(null); setIssuanceError('');
      void load();
    };
    window.addEventListener('donefac:navigate', navigate);
    window.addEventListener('beforeunload', unload);
    window.addEventListener('donefac:workspace-imported', imported);
    return () => { window.removeEventListener('donefac:navigate', navigate); window.removeEventListener('beforeunload', unload); window.removeEventListener('donefac:workspace-imported', imported); };
  }, [load, notify, rememberIssuance]);

  async function createKey(event: React.FormEvent) {
    event.preventDefault();
    if (!actorId || !restoreGeneration || !draftReady || creatingRef.current || unrecoverable) return;
    const previous = issuanceRef.current;
    if (!previous && (!name.trim() || (scope === 'selected' && !selectedProjects.length))) return;
    const draft: IssuanceDraft = previous ?? { expiry, input: { name: name.trim(), access, requestId: newRequestId(), restoreGeneration,
      projectIds: scope === 'all' ? null : selectedProjects, expiresAt: expiry === 'never' ? null : new Date(Date.now() + Number(expiry) * 86_400_000).toISOString() } };
    creatingRef.current = true; setCreating(true); setIssuanceError('');
    rememberIssuance(draft);
    try {
      const result = await api<ApiKeyIssuanceResult>('/api-keys', { method: 'POST', headers: { 'X-Actor-Id': actorId }, body: JSON.stringify(draft.input) });
      if (!activeRef.current || issuanceRef.current !== draft) return;
      if (typeof result?.key?.id !== 'string' || result.key.actorId !== actorId || !Number.isSafeInteger(result.key.version)) {
        throw new Error('API 키 발급 결과를 읽을 수 없습니다.');
      }
      if ('token' in result && /^ts_[A-Za-z0-9_-]{43}$/.test(result.token) && result.token.startsWith(result.key.prefix)) {
        createdRef.current = result; setCreated(result); setCopied(false); setName('');
        rememberIssuance(null);
      } else if ('duplicate' in result && result.duplicate && result.key.revokedAt) {
        rememberIssuance(null);
        notify('이전 API 키는 폐기되었습니다. 같은 설정으로 다시 발급할 수 있습니다.');
      } else if ('duplicate' in result && result.duplicate) {
        setUnrecoverable(result.key);
      } else {
        throw new Error('API 키 발급 결과를 읽을 수 없습니다.');
      }
      await load();
    } catch (cause) {
      if (!activeRef.current || issuanceRef.current !== draft) return;
      const reason = cause instanceof ApiError ? (cause.details as { reason?: string } | undefined)?.reason : undefined;
      if (cause instanceof ApiError && reason && definitiveIssuanceReasons.has(reason)) {
        rememberIssuance(null);
        setIssuanceError(cause.message);
        if (reason === 'workspace_changed') {
          try { await refreshWorkspace(); }
          catch { setIssuanceError(`${cause.message} 화면을 새로고침해 주세요.`); }
          await load();
        }
      } else {
        setIssuanceError('API 키 발급 결과를 확인할 수 없습니다. 같은 요청으로 다시 확인해 주세요.');
      }
    }
    finally { creatingRef.current = false; setCreating(false); }
  }

  async function copyToken() {
    if (!createdRef.current) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(createdRef.current.token);
      else {
        secretInput.current?.select();
        if (!document.execCommand('copy')) throw new Error('복사 기능을 사용할 수 없습니다. 키 값을 직접 선택해 복사해주세요.');
      }
      setCopied(true);
    } catch { secretInput.current?.select(); notify('키 값을 직접 선택해 복사해주세요.', 'error'); }
  }

  async function revokeKey(key: ApiKeyRecord) {
    if (revoking || !window.confirm(`“${key.name}” API 키를 폐기할까요? 이 키를 사용하는 자동화는 즉시 접근할 수 없게 됩니다.`)) return;
    setRevoking(key.id);
    try {
      await api(`/api-keys/${encodeURIComponent(key.id)}/revoke`, { method: 'POST', headers: { 'X-Actor-Id': actorId }, body: JSON.stringify({ expectedVersion: key.version }) });
      if (!activeRef.current || ownerRef.current !== actorId) return;
      await load(); notify('API 키를 폐기했습니다.', 'success');
    } catch (cause) { await load(); setError(cause instanceof Error ? cause.message : 'API 키를 폐기하지 못했습니다.'); }
    finally { setRevoking(null); }
  }

  async function revokeUnrecoverable() {
    const draft = issuanceRef.current;
    const key = unrecoverable;
    if (!draft || !key || creatingRef.current || revoking) return;
    creatingRef.current = true; setCreating(true); setIssuanceError('');
    try {
      const result = await api<ApiKeyRecord>(`/api-keys/${encodeURIComponent(key.id)}/revoke`, { method: 'POST',
        headers: { 'X-Actor-Id': actorId }, body: JSON.stringify({ expectedVersion: key.version, restoreGeneration: draft.input.restoreGeneration }) });
      if (!activeRef.current || issuanceRef.current !== draft) return;
      if (result?.id !== key.id || result.actorId !== actorId || !result.revokedAt) throw new Error('키 폐기 결과를 읽을 수 없습니다.');
      setUnrecoverable(null);
      rememberIssuance(null);
      await load();
      notify('API 키를 폐기했습니다. 같은 설정으로 다시 발급할 수 있습니다.');
    } catch (cause) {
      if (!activeRef.current || issuanceRef.current !== draft) return;
      const reason = cause instanceof ApiError ? (cause.details as { reason?: string } | undefined)?.reason : undefined;
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
        setUnrecoverable(null);
        setIssuanceError(reason === 'workspace_changed' ? cause.message : '현재 API 키 정보를 다시 확인해 주세요.');
      } else {
        setIssuanceError('API 키 폐기 결과를 확인할 수 없습니다. 같은 키의 폐기를 다시 확인해 주세요.');
      }
    } finally { creatingRef.current = false; setCreating(false); }
  }

  return <SettingsCard className="api-keys-settings" aria-labelledby="api-keys-title">
    <SettingsCardHeading><SettingsCardTitle id="api-keys-title"><KeyRound size={17} /> 개인 API 키</SettingsCardTitle><Button variant="ghost" size="icon" className="text-fg-tertiary" aria-label="API 키 목록 새로고침" disabled={loading} onClick={() => { setLoading(true); setError(''); void load(); }}><RefreshCw size={14} className={loading ? 'animate-spin' : undefined} /></Button></SettingsCardHeading>
    <p className="m-0 text-xs leading-[1.9] text-fg-tertiary">현재 선택한 작업자의 자동화 키입니다. 외부 자동화는 <code className="font-mono text-xs">/api/v1</code> 주소와 Bearer 키를 사용합니다.</p>
    <form className="api-key-form my-6 flex max-w-[620px] flex-col gap-4" onSubmit={createKey}>
      <label className={fieldLabel}>키 이름<Input aria-label="API 키 이름" value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="예: 주간 보고 자동화" required disabled={fieldsLocked} /></label>
      <div className="grid grid-cols-2 gap-3 max-[600px]:grid-cols-1"><label className={fieldLabel}>권한<NativeSelect wrapperClassName="w-full" aria-label="API 키 권한" value={access} disabled={fieldsLocked} onChange={event => setAccess(event.target.value as 'read' | 'write')}><option value="read">읽기 전용</option><option value="write">읽기·쓰기</option></NativeSelect></label><label className={fieldLabel}>만료<NativeSelect wrapperClassName="w-full" aria-label="API 키 만료" value={expiry} disabled={fieldsLocked} onChange={event => setExpiry(event.target.value)}><option value="30">30일 후</option><option value="90">90일 후</option><option value="365">365일 후</option><option value="never">만료 없음</option></NativeSelect></label></div>
      <label className={fieldLabel}>프로젝트 범위<NativeSelect wrapperClassName="w-full" aria-label="API 키 프로젝트 범위" value={scope} disabled={fieldsLocked} onChange={event => setScope(event.target.value as 'selected' | 'all')}><option value="selected">선택한 프로젝트</option><option value="all">전체 워크스페이스 · 공통 문서 포함</option></NativeSelect></label>
      {scope === 'selected' && <fieldset className="m-0 flex min-w-0 flex-wrap gap-3 rounded-md border border-border-subtle p-3" disabled={fieldsLocked}><legend className="px-1 text-xs text-fg-tertiary">허용할 프로젝트</legend>{projects.map(project => <label key={project.id} className="flex items-center gap-2 text-xs text-fg-tertiary"><Checkbox aria-label={`${project.name} API 접근 허용`} disabled={fieldsLocked} checked={projectIds.includes(project.id)} onCheckedChange={checked => setProjectIds(previous => checked === true ? [...previous, project.id] : previous.filter(id => id !== project.id))} /><span>{project.name}</span></label>)}</fieldset>}
      {unrecoverable ? <div role="status" className="text-sm">
        <p><strong>{unrecoverable.name}</strong> (<code className="font-mono text-xs">{unrecoverable.prefix}…</code>) 키가 발급되었습니다. 전체 값은 다시 표시할 수 없습니다.</p>
        <Button ref={recoveryAction} type="button" variant="destructive" disabled={creating || Boolean(revoking)} onClick={() => void revokeUnrecoverable()}>이 키 폐기</Button>
      </div> : <div className="flex items-center justify-between gap-4 max-[600px]:flex-col max-[600px]:items-start"><span className="flex items-center gap-1.5 text-xs text-fg-tertiary"><ShieldCheck size={13} /> {issuance ? '확인할 발급 요청이 있습니다.' : '키는 선택한 작업자의 이름으로 동작합니다.'}</span>
        <Button type="submit" className="max-[600px]:self-end" disabled={!actorId || !restoreGeneration || !draftReady || creating || (!issuance && (!name.trim() || (scope === 'selected' && !selectedProjects.length)))}>
          {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} {issuance ? '발급 결과 다시 확인' : 'API 키 발급'}
        </Button>
      </div>}
    </form>
    {issuanceError && <p className={errorBox} role="alert">{issuanceError}</p>}
    {error && <p className={errorBox} role="alert">{error}</p>}
    <div className="mt-6 border-t border-border-subtle" aria-label="발급한 API 키 목록">{loading && !keys.length ? <p className="text-xs text-fg-tertiary">API 키를 불러오는 중…</p> : !keys.length ? <div className="flex flex-col items-center gap-3 pt-7.5 pb-2.5 text-fg-tertiary"><KeyRound size={24} /><p className="m-0 text-xs">아직 발급한 API 키가 없습니다.</p></div> : keys.map(key => {
      const expired = key.expiresAt !== null && Date.parse(key.expiresAt) <= clock;
      const inactive = Boolean(key.revokedAt) || expired;
      return <article className="api-key-row relative border-b border-border-subtle py-5 pr-15 last:border-b-0 max-[600px]:pr-10" key={key.id}><div className="flex flex-wrap items-center gap-2"><strong className="text-sm font-semibold [overflow-wrap:anywhere] text-fg-secondary">{key.name}</strong><span className={cn('rounded-sm px-1.5 py-0.5 text-2xs', inactive ? 'bg-layer-1 text-fg-tertiary' : 'bg-success-subtle text-success-fg')}>{key.revokedAt ? '폐기됨' : expired ? '만료됨' : '사용 가능'}</span><code className="font-mono text-xs text-fg-tertiary">{key.prefix}…</code><span className="text-xs text-fg-tertiary">{key.access === 'read' ? '읽기 전용' : '읽기·쓰기'}</span></div><p className="my-2 text-xs text-fg-tertiary">{key.projectIds === null ? '전체 워크스페이스' : key.projectIds.map(id => projects.find(project => project.id === id)?.name || '삭제된 프로젝트').join(', ')}</p><div className="flex flex-wrap gap-3.5 text-xs text-fg-tertiary max-[600px]:flex-col max-[600px]:gap-1.5"><span>발급 {timestamp(key.createdAt)}</span><span>만료 {timestamp(key.expiresAt)}</span><span>최근 사용 {key.lastUsedAt ? timestamp(key.lastUsedAt) : '사용 기록 없음'}</span></div>{!key.revokedAt && <Button variant="ghost" size="sm" className="absolute top-4 right-0 text-danger-fg hover:text-danger-fg" aria-label={`${key.name} API 키 폐기`} disabled={Boolean(revoking)} onClick={() => void revokeKey(key)}>{revoking === key.id ? <Loader2 size={12} className="animate-spin" /> : '폐기'}</Button>}</article>;
    })}</div>
    <Dialog open={Boolean(created)} onOpenChange={open => { if (!open) dismissSecret(); }}>
      {created && <DialogContent showCloseButton={false} aria-describedby={undefined} className="gap-0 p-6 sm:max-w-[590px] max-[680px]:p-5"
        onOpenAutoFocus={event => { event.preventDefault(); secretInput.current?.focus(); }}
        onEscapeKeyDown={event => { event.preventDefault(); dismissSecret(); }}
        onInteractOutside={event => event.preventDefault()}>
        <div className="flex items-center justify-between gap-2.5"><DialogTitle>API 키를 복사해주세요</DialogTitle><Button variant="ghost" size="icon" className="text-fg-tertiary" aria-label="발급한 API 키 창 닫기" onClick={dismissSecret}><X size={18} /></Button></div>
        <p className="mt-3 mb-5.5 text-xs leading-[1.9] text-fg-tertiary">전체 키는 지금 한 번만 표시됩니다. 창을 닫으면 다시 확인할 수 없습니다.</p>
        <label className="block text-xs text-fg-tertiary">발급한 API 키<Input ref={secretInput} className="mt-2 font-mono text-xs text-fg-secondary max-[600px]:text-2xs" aria-label="발급한 API 키" readOnly value={created.token} onFocus={event => event.target.select()} autoComplete="off" spellCheck={false} /></label>
        <div className="mt-6 flex justify-end gap-2"><Button variant="outline" onClick={() => void copyToken()}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? '복사됨' : '키 복사'}</Button><Button onClick={dismissSecret}>확인하고 닫기</Button></div>
      </DialogContent>}
    </Dialog>
  </SettingsCard>;
}
