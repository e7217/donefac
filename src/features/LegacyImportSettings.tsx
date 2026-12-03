'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Archive, ChevronLeft, ChevronRight, FileSearch, Loader2, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react';
import type { FeatureProps, LegacyDiagnosticPage, LegacyPackageDetail, LegacyPackageSummary, LegacyRecord, LegacyRecordKind, LegacyRecordPage } from '../../shared/types';
import { api } from '../lib/api';
import { afterAcceptedNavigation, isSettingsSectionNavigation } from '../lib/navigation';
import { LegacyRecordDetail, legacyRecordKindLabels as KINDS } from './LegacyRecordDetail';
import { LegacyImportBatch } from './LegacyImportBatch';
import { LEGACY_FILE_ACCEPT, MAX_LEGACY_FILE_BYTES, MAX_LEGACY_INSTANCE_LENGTH, legacyFileProblem, legacySizeLabel as sizeLabel, uploadLegacyFile, type LegacyImportProduct as Product } from './legacy-import-upload';
import './legacy-import.css';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';

const PAGE_SIZE = 50;
type Tab = 'records' | 'diagnostics' | 'files';
const message = (cause: unknown) => cause instanceof Error ? cause.message : '원본 분석 요청을 처리하지 못했습니다.';
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString('ko-KR') : '원본에 없음';

type Props = FeatureProps & {
  onPackageInventoryChange: () => void;
  onPrepareMigration: (packages: LegacyPackageSummary[]) => boolean;
};

export function LegacyImportSettings(props: Props) { return <ActorLegacyImportSettings key={props.actorId} {...props} />; }
function ActorLegacyImportSettings({ actorId, notify, onPackageInventoryChange, onPrepareMigration }: Props) {
  const [packages, setPackages] = useState<LegacyPackageSummary[]>([]), [loading, setLoading] = useState(true), [listError, setListError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null), [detail, setDetail] = useState<LegacyPackageDetail | null>(null), [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState('');
  const [file, setFile] = useState<File | null>(null), [instanceKey, setInstanceKey] = useState(''), [product, setProduct] = useState<Product>('auto');
  const [baseline, setBaseline] = useState<{ instanceKey: string; product: Product }>({ instanceKey: '', product: 'auto' });
  const [pending, setPending] = useState(false), [actionError, setActionError] = useState(''), [refreshKey, setRefreshKey] = useState(0);
  const [batchPending, setBatchPending] = useState(false);
  const [tab, setTab] = useState<Tab>('records'), [kind, setKind] = useState(''), [query, setQuery] = useState(''), [appliedQuery, setAppliedQuery] = useState(''), [recordOffset, setRecordOffset] = useState(0);
  const [recordPage, setRecordPage] = useState<LegacyRecordPage | null>(null), [recordLoading, setRecordLoading] = useState(false), [recordError, setRecordError] = useState(''), [selectedRecord, setSelectedRecord] = useState<LegacyRecord | null>(null);
  const [recordDetailLoading, setRecordDetailLoading] = useState(false), [recordDetailError, setRecordDetailError] = useState('');
  const [severity, setSeverity] = useState(''), [diagnosticOffset, setDiagnosticOffset] = useState(0), [diagnosticPage, setDiagnosticPage] = useState<LegacyDiagnosticPage | null>(null), [diagnosticLoading, setDiagnosticLoading] = useState(false), [diagnosticError, setDiagnosticError] = useState('');
  const [fileOffset, setFileOffset] = useState(0);
  const active = useRef(true), busy = useRef(false), dirty = useRef(false), fileInput = useRef<HTMLInputElement>(null), listSequence = useRef(0), detailSequence = useRef(0), recordSequence = useRef(0), diagnosticSequence = useRef(0), recordDetailSequence = useRef(0);
  const batchDraft = useRef<(() => void) | null>(null);
  const trackBatchDraft = useCallback((changed: boolean, discard: () => void) => { batchDraft.current = changed ? discard : null; }, []);
  const beginBatch = useCallback(() => {
    if (busy.current) return false;
    busy.current = true;
    setBatchPending(true);
    return true;
  }, []);
  const finishBatch = useCallback(() => {
    busy.current = false;
    if (active.current) setBatchPending(false);
  }, []);
  const rememberPackage = useCallback((summary: LegacyPackageSummary) => {
    if (!active.current) return;
    listSequence.current++;
    setLoading(false);
    setPackages(values => [summary, ...values.filter(value => value.id !== summary.id)]);
    onPackageInventoryChange();
  }, [onPackageInventoryChange]);
  const inputsLocked = pending || batchPending;
  const isDirty = Boolean(file || instanceKey !== baseline.instanceKey || product !== baseline.product);
  useEffect(() => { dirty.current = isDirty; }, [isDirty]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const loadPackages = useCallback(async () => {
    const sequence = ++listSequence.current; setLoading(true);
    try { const values = await api<LegacyPackageSummary[]>('/legacy-import/packages'); if (active.current && sequence === listSequence.current) { setPackages(values); setListError(''); return values; } }
    catch (cause) { if (active.current && sequence === listSequence.current) setListError(message(cause)); }
    finally { if (active.current && sequence === listSequence.current) setLoading(false); }
  }, []);
  useEffect(() => { const timer = setTimeout(() => { void loadPackages(); }, 0); return () => clearTimeout(timer); }, [loadPackages, refreshKey]);
  useEffect(() => {
    const sequence = ++detailSequence.current;
    if (!selectedId) return;
    const timer = setTimeout(() => {
      setDetailLoading(true);
      void api<LegacyPackageDetail>(`/legacy-import/packages/${encodeURIComponent(selectedId)}`).then(value => {
        if (active.current && sequence === detailSequence.current) { setDetail(value); setDetailError(''); }
      }).catch(cause => { if (active.current && sequence === detailSequence.current) setDetailError(message(cause)); }).finally(() => { if (active.current && sequence === detailSequence.current) setDetailLoading(false); });
    }, 0); return () => clearTimeout(timer);
  }, [selectedId, refreshKey]);
  useEffect(() => {
    const sequence = ++recordSequence.current;
    if (!selectedId || tab !== 'records') return;
    const params = new URLSearchParams({ offset: String(recordOffset), limit: String(PAGE_SIZE), ...(kind ? { kind } : {}), ...(appliedQuery ? { q: appliedQuery } : {}) });
    const timer = setTimeout(() => {
      setRecordLoading(true);
      void api<LegacyRecordPage>(`/legacy-import/packages/${encodeURIComponent(selectedId)}/records?${params}`).then(value => { if (active.current && sequence === recordSequence.current) { setRecordPage(value); setRecordError(''); } }).catch(cause => { if (active.current && sequence === recordSequence.current) setRecordError(message(cause)); }).finally(() => { if (active.current && sequence === recordSequence.current) setRecordLoading(false); });
    }, 0); return () => clearTimeout(timer);
  }, [selectedId, tab, kind, appliedQuery, recordOffset, refreshKey]);
  useEffect(() => {
    const sequence = ++diagnosticSequence.current;
    if (!selectedId || tab !== 'diagnostics') return;
    const params = new URLSearchParams({ offset: String(diagnosticOffset), limit: String(PAGE_SIZE), ...(severity ? { severity } : {}) });
    const timer = setTimeout(() => {
      setDiagnosticLoading(true);
      void api<LegacyDiagnosticPage>(`/legacy-import/packages/${encodeURIComponent(selectedId)}/diagnostics?${params}`).then(value => { if (active.current && sequence === diagnosticSequence.current) { setDiagnosticPage(value); setDiagnosticError(''); } }).catch(cause => { if (active.current && sequence === diagnosticSequence.current) setDiagnosticError(message(cause)); }).finally(() => { if (active.current && sequence === diagnosticSequence.current) setDiagnosticLoading(false); });
    }, 0); return () => clearTimeout(timer);
  }, [selectedId, tab, severity, diagnosticOffset, refreshKey]);
  const resetDraft = useCallback(() => { setFile(null); if (fileInput.current) fileInput.current.value = ''; setInstanceKey(baseline.instanceKey); setProduct(baseline.product); setActionError(''); dirty.current = false; }, [baseline]);
  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented) return;
      if (busy.current) { event.preventDefault(); notify('원본 분석·삭제가 끝난 뒤 이동해 주세요.', 'error'); return; }
      if (isSettingsSectionNavigation(event)) return;
      if (dirty.current || batchDraft.current) {
        if (!window.confirm('선택한 원본 파일과 입력 중인 분석 설정을 버리고 이동할까요?')) event.preventDefault();
        else afterAcceptedNavigation(event, () => { resetDraft(); batchDraft.current?.(); });
      }
    };
    const unload = (event: BeforeUnloadEvent) => { if (busy.current || dirty.current || batchDraft.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', navigate); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('donefac:navigate', navigate); window.removeEventListener('beforeunload', unload); };
  }, [notify, resetDraft]);
  function clearRecord() { recordDetailSequence.current++; setSelectedRecord(null); setRecordDetailError(''); setRecordDetailLoading(false); }
  function choosePackage(id: string) { if (id === selectedId) return; setSelectedId(id); setDetail(null); setRecordPage(null); setDiagnosticPage(null); clearRecord(); setRecordOffset(0); setDiagnosticOffset(0); setFileOffset(0); setDetailError(''); setRecordError(''); setDiagnosticError(''); setKind(''); setQuery(''); setAppliedQuery(''); setSeverity(''); }
  async function openRecord(id: string) {
    if (!selectedId) return;
    const sequence = ++recordDetailSequence.current; setSelectedRecord(null); setRecordDetailLoading(true); setRecordDetailError('');
    try { const value = await api<LegacyRecord>(`/legacy-import/packages/${encodeURIComponent(selectedId)}/records/${encodeURIComponent(id)}`); if (active.current && sequence === recordDetailSequence.current) setSelectedRecord(value); }
    catch (cause) { if (active.current && sequence === recordDetailSequence.current) setRecordDetailError(message(cause)); }
    finally { if (active.current && sequence === recordDetailSequence.current) setRecordDetailLoading(false); }
  }
  async function upload(event: FormEvent) {
    event.preventDefault(); if (!file || !instanceKey.trim() || busy.current) return;
    const invalid = legacyFileProblem(file);
    if (invalid) { setActionError(`${invalid} 선택한 파일과 입력은 유지됩니다.`); return; }
    busy.current = true; setPending(true); setActionError('');
    try {
      const { summary, reused } = await uploadLegacyFile(file, instanceKey, product, actorId);
      if (!active.current) return;
      rememberPackage(summary); setFile(null); if (fileInput.current) fileInput.current.value = '';
      const saved = { instanceKey: instanceKey.trim(), product }; setInstanceKey(saved.instanceKey); setBaseline(saved); dirty.current = false;
      choosePackage(summary.id); setTab('records'); setRefreshKey(value => value + 1);
      notify(reused ? '동일한 원본 분석 패키지를 다시 열었습니다.' : '원본 분석을 저장했습니다. 현재 업무·문서는 변경되지 않았습니다.');
    } catch (cause) { if (active.current) setActionError(`${message(cause)} 선택한 파일과 입력은 유지됩니다.`); }
    finally { busy.current = false; if (active.current) setPending(false); }
  }
  async function deletePackage() {
    if (!detail || busy.current || !window.confirm('이 원본 분석 패키지를 삭제할까요? 현재 업무·문서는 변경되지 않습니다.')) return;
    busy.current = true; setPending(true); setActionError('');
    try {
      await api(`/legacy-import/packages/${encodeURIComponent(detail.summary.id)}?expectedVersion=${detail.summary.version}`, { method: 'DELETE', headers: { 'X-Actor-Id': actorId } });
      if (!active.current) return;
      listSequence.current++;
      setLoading(false);
      setPackages(values => values.filter(value => value.id !== detail.summary.id)); setSelectedId(null); setDetail(null); clearRecord(); notify('원본 분석 패키지를 삭제했습니다.');
      onPackageInventoryChange();
    } catch (cause) { if (active.current) setActionError(`${message(cause)} 기존 미리보기와 입력은 유지됩니다. 새로고침으로 최신 버전을 확인하세요.`); }
    finally { busy.current = false; if (active.current) setPending(false); }
  }
  const selectedDetail = detail?.summary.id === selectedId ? detail : null;
  return <Card role="region" aria-label="기존 도구 원본 분석" className="legacy-import-settings mb-5 block p-6 max-[760px]:p-4.5">
    <header className="legacy-card-heading"><div><h2><Archive size={20} />기존 도구 원본 분석</h2><p>Jira·Confluence 내보내기 파일을 읽고 이관할 원본과 누락 항목을 확인합니다.</p></div><Button variant="ghost" aria-label="원본 분석 새로고침" disabled={loading || inputsLocked} onClick={() => setRefreshKey(value => value + 1)}><RefreshCw size={16} />새로고침</Button></header>
    <p className="legacy-analysis-notice"><strong>원본을 분석하고 누락 항목을 확인하세요.</strong> 분석을 마치면 아래 실제 데이터 이관에서 적용 대상과 매핑을 검토할 수 있습니다.</p>
    <form className="legacy-upload-form" aria-label="원본 파일 분석" onSubmit={event => void upload(event)}><fieldset disabled={inputsLocked}>
      <label>원본 파일<Input ref={fileInput} className="py-0.5 file:mr-2 file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-fg-primary" type="file" accept={LEGACY_FILE_ACCEPT} aria-label="Jira·Confluence 원본 파일" onChange={event => { setFile(event.target.files?.[0] || null); setActionError(''); }} /></label>
      <label>원본 인스턴스 식별값<Input aria-label="원본 인스턴스 식별값" value={instanceKey} onChange={event => setInstanceKey(event.target.value)} maxLength={MAX_LEGACY_INSTANCE_LENGTH} placeholder="예: jira-team-original" required /></label>
      <label>원본 도구<NativeSelect wrapperClassName="w-full" aria-label="원본 도구" value={product} onChange={event => setProduct(event.target.value as Product)}><option value="auto">자동 판별</option><option value="jira">Jira</option><option value="confluence">Confluence</option></NativeSelect></label>
      <p className="legacy-upload-help">파일을 로컬에서 분석합니다. 같은 서버의 새 내보내기 파일에는 처음 이관 때 입력한 원본 인스턴스 식별값을 사용하세요. ZIP·XML·CSV·JSON, 최대 64 MiB.</p>
      {file && <p className="legacy-file-selected">{file.name} · {sizeLabel(file.size)}{file.size > MAX_LEGACY_FILE_BYTES && <strong> · 64 MiB 한도 초과</strong>}</p>}
      <div className="legacy-upload-actions"><Button variant="ghost" className="max-[760px]:flex-1" type="button" disabled={!isDirty} onClick={() => { if (window.confirm('선택한 파일과 분석 설정 입력을 초기화할까요?')) resetDraft(); }}><X size={15} />입력 초기화</Button><Button className="max-[760px]:flex-1" type="submit" disabled={!file || file.size > MAX_LEGACY_FILE_BYTES || !instanceKey.trim()}>{pending ? <Loader2 size={16} className="spin" /> : <Upload size={16} />}{pending ? '처리 중…' : '원본 분석 시작'}</Button></div>
    </fieldset></form>
    <LegacyImportBatch actorId={actorId} disabled={pending} packages={packages} defaults={baseline}
      onBegin={beginBatch} onEnd={finishBatch} onDraftChange={trackBatchDraft} onConfirmed={rememberPackage} readInventory={loadPackages}
      onOpenPackage={id => { choosePackage(id); setTab('records'); }} onPrepareMigration={onPrepareMigration} />
    {pending && <p className="legacy-pending" role="status">원본 파일을 분석하거나 패키지를 정리하는 중입니다. 처리 결과가 나올 때까지 기다려 주세요.</p>}
    {actionError && <p className="legacy-error" role="alert">{actionError}</p>}{listError && <p className="legacy-error" role="alert">{listError} 기존 목록은 유지됩니다.</p>}
    <div className="legacy-package-layout"><aside className="legacy-package-list" aria-label="원본 분석 패키지 목록"><h3>보관한 분석</h3>{loading && !packages.length ? <p className="muted">목록을 불러오는 중…</p> : !packages.length ? <p className="muted">아직 분석한 원본 파일이 없습니다.</p> : packages.map(value => <button type="button" key={value.id} className={`legacy-package-item ${selectedId === value.id ? 'is-selected' : ''}`} disabled={inputsLocked} onClick={() => choosePackage(value.id)}><strong>{value.filename}</strong><span>{value.source.product === 'jira' ? 'Jira' : 'Confluence'} · {value.source.instanceKey}</span><small>객체 {Object.values(value.counts).reduce((sum, count) => sum + (count || 0), 0).toLocaleString()} · 오류 {value.errors} · 경고 {value.warnings}</small><small>{dateLabel(value.createdAt)}</small></button>)}</aside>
      <div className="legacy-package-preview">{detailLoading && <p className="muted">분석 상세를 불러오는 중…</p>}{detailError && <p className="legacy-error" role="alert">{detailError}</p>}{!selectedId && <div className="legacy-preview-empty"><FileSearch size={30} /><p>패키지를 선택하면 원본 객체·진단·파일 목록을 볼 수 있습니다.</p></div>}
        {selectedDetail && <><header className="legacy-summary-heading"><div><h3>{selectedDetail.summary.filename}</h3><p>{selectedDetail.summary.source.format} · {selectedDetail.summary.source.instanceKey}</p></div><Button variant="ghost" aria-label="선택한 원본 분석 삭제" disabled={inputsLocked || detailLoading} onClick={() => void deletePackage()}><Trash2 size={15} />분석 삭제</Button></header>
          <div className="legacy-summary-counts" aria-label="원본 분석 요약">{Object.entries(selectedDetail.summary.counts).map(([key, count]) => <span key={key}>{KINDS[key as LegacyRecordKind] || key} <strong>{count}</strong></span>)}<span>오류 <strong>{selectedDetail.summary.errors}</strong></span><span>경고 <strong>{selectedDetail.summary.warnings}</strong></span><span>파일 <strong>{selectedDetail.summary.fileCount}</strong></span></div>
          <dl className="legacy-summary-metadata"><dt>원본 도구 버전</dt><dd>{selectedDetail.summary.source.declaredVersion || '원본에 없음'}</dd><dt>원본 시간대</dt><dd>{selectedDetail.summary.source.timezone || '원본에 없음'}</dd><dt>파일 크기 / 해제 크기</dt><dd>{sizeLabel(selectedDetail.summary.size)} / {sizeLabel(selectedDetail.summary.expandedBytes)}</dd><dt>SHA-256</dt><dd><code>{selectedDetail.summary.sha256}</code></dd></dl>
          {selectedDetail.unsupported.length > 0 && <div className="legacy-unsupported"><strong>지원하지 않는 원본 객체</strong><ul>{selectedDetail.unsupported.map(value => <li key={value.type}>{value.type} · {value.count}개</li>)}</ul></div>}
          <Tabs value={tab} onValueChange={value => setTab(value as Tab)} className="mt-5 gap-4"><TabsList className="flex w-full" aria-label="원본 패키지 자료">{([['records', '원본 객체'], ['diagnostics', '분석 진단'], ['files', '파일 목록']] as const).map(([value, label]) => <TabsTrigger value={value} key={value} className="h-10">{label}</TabsTrigger>)}</TabsList>
          <TabsContent value="records"><form className="legacy-filters" onSubmit={(event: FormEvent) => { event.preventDefault(); setAppliedQuery(query.trim()); setRecordOffset(0); clearRecord(); }}><label>객체 종류<NativeSelect wrapperClassName="w-full" aria-label="원본 객체 종류" value={kind} onChange={event => { setKind(event.target.value); setRecordOffset(0); clearRecord(); }}><option value="">전체 종류</option>{Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</NativeSelect></label><label>원본 객체 검색<Input aria-label="원본 객체 검색" value={query} maxLength={500} onChange={event => setQuery(event.target.value)} placeholder="제목·식별자·본문 검색" /></label><Button variant="outline" type="submit"><Search size={15} />검색</Button></form>
            {recordError && <p className="legacy-error" role="alert">{recordError}</p>}{recordLoading && <p role="status">원본 객체를 불러오는 중…</p>}
            {recordPage && <><div className="legacy-record-list" aria-label="원본 객체 목록">{recordPage.records.length ? recordPage.records.map(value => <button className={`legacy-record-item ${selectedRecord?.id === value.id ? 'is-selected' : ''}`} type="button" key={value.id} onClick={() => void openRecord(value.id)}><span>{KINDS[value.kind]}</span><strong>{value.title || '(제목 없음)'}</strong><small>{value.sourceId}</small></button>) : <p className="muted">조건에 맞는 원본 객체가 없습니다.</p>}</div><Pagination label="원본 객체" offset={recordOffset} total={recordPage.total} loading={recordLoading} onChange={value => { setRecordOffset(value); clearRecord(); }} /></>}
            {recordDetailLoading && <p role="status">원본 객체 상세를 불러오는 중…</p>}{recordDetailError && <p className="legacy-error" role="alert">{recordDetailError}</p>}{selectedRecord && <LegacyRecordDetail record={selectedRecord} onClose={clearRecord} />}
          </TabsContent>
          <TabsContent value="diagnostics"><div className="legacy-filters"><label>진단 심각도<NativeSelect wrapperClassName="w-full" aria-label="분석 진단 심각도" value={severity} onChange={event => { setSeverity(event.target.value); setDiagnosticOffset(0); }}><option value="">전체 진단</option><option value="error">오류</option><option value="warning">경고</option><option value="info">안내</option></NativeSelect></label></div>{diagnosticError && <p className="legacy-error" role="alert">{diagnosticError}</p>}{diagnosticLoading && <p role="status">진단을 불러오는 중…</p>}{diagnosticPage && <><ul className="legacy-diagnostics">{diagnosticPage.diagnostics.map(value => <li key={value.id}><div><span className={`legacy-severity is-${value.severity}`}>{value.severity === 'error' ? '오류' : value.severity === 'warning' ? '경고' : '안내'}</span><code>{value.code}</code></div><p>{value.message}</p>{value.recordId && <small>원본 객체: {value.recordId}</small>}{value.path && <small>파일: {value.path}</small>}</li>)}</ul>{!diagnosticPage.total && <p className="muted">이 조건에 해당하는 진단이 없습니다.</p>}<Pagination label="진단" offset={diagnosticOffset} total={diagnosticPage.total} loading={diagnosticLoading} onChange={setDiagnosticOffset} /></>}</TabsContent>
          <TabsContent value="files"><Table className="text-base"><TableHeader><TableRow className="hover:bg-transparent"><TableHead>파일 경로</TableHead><TableHead>크기</TableHead><TableHead>SHA-256</TableHead></TableRow></TableHeader><TableBody>{selectedDetail.files.slice(fileOffset, fileOffset + PAGE_SIZE).map(value => <TableRow key={value.path}><TableCell className="min-w-45 [overflow-wrap:anywhere]">{value.path}</TableCell><TableCell className="whitespace-nowrap">{sizeLabel(value.size)}</TableCell><TableCell><code className="text-sm break-all">{value.sha256}</code></TableCell></TableRow>)}</TableBody></Table><Pagination label="파일" offset={fileOffset} total={selectedDetail.files.length} loading={false} onChange={setFileOffset} /></TabsContent></Tabs>
        </>}
      </div>
    </div>
  </Card>;
}
function Pagination({ label, offset, total, loading, onChange }: { label: string; offset: number; total: number; loading: boolean; onChange: (offset: number) => void }) {
  return <div className="legacy-pagination"><span>{total ? `${offset + 1}–${Math.min(total, offset + PAGE_SIZE)} / ${total.toLocaleString()}개` : '0개'}</span><Button variant="ghost" type="button" aria-label={`${label} 이전 페이지`} disabled={loading || offset === 0} onClick={() => onChange(Math.max(0, offset - PAGE_SIZE))}><ChevronLeft size={16} />이전</Button><Button variant="ghost" type="button" aria-label={`${label} 다음 페이지`} disabled={loading || offset + PAGE_SIZE >= total} onClick={() => onChange(offset + PAGE_SIZE)}><ChevronRight size={16} />다음</Button></div>;
}
