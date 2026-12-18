import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, LockKeyhole } from 'lucide-react';
import type { FeatureProps, User, WorkspaceMember } from '../../shared/types';
import { NATIVE_BACKUP_SCHEMA_VERSION, supportsNativeBackupVersion } from '../../shared/native-backup';
import { api, post } from '../lib/api';
import { cn } from '@/src/lib/utils';
import { scrollEdgeMask, useScrollEdges } from '@/src/components/navigation/use-scroll-edges';
import { clearGanttDateDrafts } from './gantt-date-draft-storage';
import { clearIssueBodyDrafts } from './issue-body-draft';
import { WorkspaceMemberEmailDialog } from './WorkspaceMemberEmailDialog';
import { WorkspaceMembersCard } from './WorkspaceMembersCard';
import type { PrepareMigration } from './MigrationApplySettings';
import { SETTINGS_SECTIONS, type SettingsSectionId } from './workspace-settings-sections';
import { SettingsCard, SettingsCardHeading, SettingsCardTitle } from './settings-card';
import { Badge } from '@/src/components/ui/badge';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/src/components/ui/dialog';
const WorkflowSettings = lazy(() => import('./WorkflowSettings').then(module => ({default: module.WorkflowSettings})));
const IssueAssignmentRules = lazy(() => import('./IssueAssignmentRules').then(module => ({default: module.IssueAssignmentRules})));
const IssueSchemaSettings = lazy(() => import('./IssueSchemaSettings').then(module => ({default: module.IssueSchemaSettings})));
const IssueTemplateSettings = lazy(() => import('./IssueTemplateSettings').then(module => ({default: module.IssueTemplateSettings})));
const RecurringIssueSettings = lazy(() => import('./RecurringIssueSettings').then(module => ({default: module.RecurringIssueSettings})));
const CalendarSettings = lazy(() => import('./CalendarSettings').then(module => ({default: module.CalendarSettings})));
const DeadlineReminderSettings = lazy(() => import('./DeadlineReminderSettings').then(module => ({default: module.DeadlineReminderSettings})));
const MigrationApplySettings = lazy(() => import('./MigrationApplySettings').then(module => ({default:module.MigrationApplySettings})));
const LegacyImportSettings = lazy(() => import('./LegacyImportSettings').then(module => ({default:module.LegacyImportSettings})));
const ApiKeysSettings = lazy(() => import('./ApiKeysSettings').then(module => ({default: module.ApiKeysSettings})));

type WorkspaceSettingsProps = FeatureProps & {
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
};

/*
 * Every section stays mounted and inactive ones are only hidden, so unsaved
 * drafts, open dialogs and the legacy-import → migration wiring survive
 * switching sections.
 */
function SettingsSection({ id, active, children }: { id: SettingsSectionId; active: SettingsSectionId; children: ReactNode }) {
  const label = SETTINGS_SECTIONS.find(section => section.id === id)!.label;
  return <div id={`settings-section-${id}`} data-settings-section={id} hidden={id !== active}>
    <h2 id={`settings-section-${id}-title`} className="mb-4 text-xl font-semibold text-fg-primary">{label}</h2>
    {children}
  </div>;
}

export function WorkspaceSettings({ section, onSectionChange, ...props }: WorkspaceSettingsProps) {
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [memberError, setMemberError] = useState(false);
  const memberRequest = useRef<AbortController | null>(null);
  const loadMembers = useCallback(async () => {
    memberRequest.current?.abort();
    const controller = new AbortController();
    memberRequest.current = controller;
    setMemberError(false);
    try {
      const next = await api<WorkspaceMember[]>('/workspace-members', { signal: controller.signal });
      if (!controller.signal.aborted) setMembers(next);
    } catch {
      if (!controller.signal.aborted) {
        setMembers(null);
        setMemberError(true);
      }
    }
  }, []);
  useEffect(() => {
    void loadMembers();
    return () => memberRequest.current?.abort();
  }, [loadMembers, props.data.users, props.actorId, section]);
  const retryMembers = memberError && <div role="alert" className="my-3 flex flex-wrap items-center gap-2 text-sm">
    팀원 권한을 확인할 수 없습니다.
    <Button variant="outline" onClick={() => void loadMembers()}>다시 시도</Button>
  </div>;
  const canBackUp = members?.some(member => member.userId === props.actorId && member.role === 'admin' && !member.disabledAt);
  const administrators = props.data.users.filter(user => members?.some(member =>
    member.userId === user.id && member.role === 'admin' && !member.disabledAt));
  const [busy,setBusy]=useState(false);const [importData,setImportData]=useState<unknown>(null);const [importName,setImportName]=useState('');
  const [emailEdit, setEmailEdit] = useState<{ user: User; restoreGeneration?: string; opener: HTMLButtonElement } | null>(null);
  const [packageInventoryVersion, setPackageInventoryVersion] = useState(0);
  const prepareMigrationRef = useRef<PrepareMigration>(null);
  const { ref: sectionNavRef, edges: sectionNavEdges } = useScrollEdges<HTMLElement>();
  useEffect(() => {
    const nav = sectionNavRef.current;
    if (nav && nav.scrollWidth > nav.clientWidth) {
      nav.querySelector('[aria-current="page"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [section, sectionNavRef]);
  const packageInventoryChanged = useCallback(() => setPackageInventoryVersion(version => version + 1), []);
  const prepareMigration: PrepareMigration = packages => {
    if (prepareMigrationRef.current) return prepareMigrationRef.current(packages);
    props.notify('이관 매핑 화면을 불러온 뒤 다시 선택해 주세요.', 'error');
    return false;
  };
  async function restoreWorkspace() {
    setBusy(true);
    try {
      await post('/import', { data: importData });
      try { clearGanttDateDrafts(window.sessionStorage); } catch { /* The new restore generation also fences these drafts. */ }
      clearIssueBodyDrafts(window.localStorage);
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('donefac:document-draft:') || key.startsWith('donefac:document-comment-draft:') ||
          key.startsWith('donefac:document-selection-comment-draft:')) localStorage.removeItem(key);
      }
      await props.refresh();
      window.dispatchEvent(new Event('donefac:workspace-imported'));
      setImportData(null);
      props.notify('백업 데이터를 가져왔습니다. 기존 API 키는 회수되었습니다.');
    } catch (error) { props.notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }
  return <div className="page settings-page"><h1 className="sr-only">워크스페이스 설정</h1>
    <div className="grid gap-6 min-[901px]:grid-cols-[176px_minmax(0,1fr)]">
      <nav ref={sectionNavRef} aria-label="설정 섹션" className={cn("-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 pb-1 min-[901px]:sticky min-[901px]:top-6 min-[901px]:mx-0 min-[901px]:flex-col min-[901px]:self-start min-[901px]:overflow-visible min-[901px]:px-0", scrollEdgeMask(sectionNavEdges))}>
        {SETTINGS_SECTIONS.map(item => <button key={item.id} type="button" aria-current={item.id === section ? 'page' : undefined}
          aria-controls={`settings-section-${item.id}`} onClick={() => onSectionChange(item.id)}
          className={cn('shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-left text-base text-fg-secondary transition-colors hover:bg-layer-1-hover hover:text-fg-primary',
            item.id === section && 'bg-selected font-medium text-brand-fg hover:bg-selected-hover hover:text-brand-fg')}>{item.label}</button>)}
      </nav>
      <div className="min-w-0">
    <SettingsSection id="general" active={section}>
    {retryMembers}
    <WorkspaceMembersCard members={members} load={loadMembers} data={props.data} actorId={props.actorId} refresh={props.refresh} notify={props.notify}
      onEditEmail={(user, opener) => setEmailEdit({ user, restoreGeneration: props.data.restoreGeneration, opener })}/>
    {emailEdit && <WorkspaceMemberEmailDialog user={emailEdit.user} restoreGeneration={emailEdit.restoreGeneration}
      actorId={props.actorId} refresh={props.refresh} notify={props.notify}
      onClose={() => {
        const { opener } = emailEdit;
        setEmailEdit(null);
        requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); });
      }}/>}
    {props.actorId && <Suspense fallback={<SettingsCard><p className="m-0 text-xs">종료일 알림 설정을 불러오는 중입니다.</p></SettingsCard>}>
      <DeadlineReminderSettings key={props.actorId} actorId={props.actorId}
        actorName={props.data.users.find(user => user.id === props.actorId)?.name ?? '현재 작업자'} notify={props.notify}/>
    </Suspense>}
    </SettingsSection>
    <SettingsSection id="work" active={section}>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">프로젝트 워크플로를 불러오는 중입니다.</p></SettingsCard>}><WorkflowSettings {...props}/></Suspense>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">담당자 배정 규칙을 불러오는 중입니다.</p></SettingsCard>}><IssueAssignmentRules {...props}/></Suspense>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">업무 양식을 불러오는 중입니다.</p></SettingsCard>}><IssueSchemaSettings {...props}/></Suspense>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">업무 템플릿을 불러오는 중입니다.</p></SettingsCard>}><IssueTemplateSettings {...props}/></Suspense>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">반복 업무를 불러오는 중입니다.</p></SettingsCard>}><RecurringIssueSettings {...props}/></Suspense>
    </SettingsSection>
    <SettingsSection id="calendar" active={section}>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">업무 달력을 불러오는 중입니다.</p></SettingsCard>}><CalendarSettings {...props}/></Suspense>
    </SettingsSection>
    <SettingsSection id="integrations" active={section}>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">API 키를 불러오는 중입니다.</p></SettingsCard>}><ApiKeysSettings actorId={props.actorId}
      projects={props.data.projects} restoreGeneration={props.data.restoreGeneration} refreshWorkspace={props.refresh} notify={props.notify}/></Suspense>
    </SettingsSection>
    <SettingsSection id="migration" active={section}>
    <Suspense fallback={<SettingsCard><p className="m-0 text-xs">원본 이관 분석을 불러오는 중입니다.</p></SettingsCard>}>
      <LegacyImportSettings {...props} onPackageInventoryChange={packageInventoryChanged} onPrepareMigration={prepareMigration}/>
    </Suspense>
    <Suspense fallback={null}>
      <MigrationApplySettings {...props} packageInventoryVersion={packageInventoryVersion} prepareMigrationRef={prepareMigrationRef}/>
    </Suspense>
    </SettingsSection>
    <SettingsSection id="data" active={section}>
    <SettingsCard><SettingsCardHeading><SettingsCardTitle>데이터 내보내기 · 가져오기</SettingsCardTitle><ArrowDownToLine size={19}/></SettingsCardHeading><p className="m-0 text-xs text-fg-tertiary">티켓·문서·관계, 문서 검토·발행 기록, 휴지통, 개인 즐겨찾기, 팀 알림과 개인 종료일 알림 설정, 작업 시간과 보고서 보관본, 변경 이력을 자체 JSON 형식으로 보관합니다. API 키, GitLab 토큰과 외부 웹훅 설정·비밀값·전송 기록은 포함되지 않습니다.</p>
      {memberError ? retryMembers : !members ? <p role="status" className="mt-4 text-sm">백업 권한을 확인하는 중입니다.</p>
        : !canBackUp ? <div className="mt-5 flex items-start gap-3 rounded-lg bg-surface-2 p-4">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-brand-fg" aria-hidden="true"/>
          <div><strong>관리자만 백업을 관리할 수 있습니다.</strong>
            <p className="mt-1 text-sm text-fg-secondary">내보내기나 복원이 필요하면 워크스페이스 관리자에게 요청하세요.</p>
            {administrators.length > 0 && <p className="mt-3 text-sm">관리자 · {administrators.map(user => user.name).join(', ')}</p>}
          </div>
        </div> : <div className="mt-5 flex gap-2.5 max-[680px]:flex-col"><Button variant="secondary" onClick={async()=>{try{const payload=await api('/export');const url=URL.createObjectURL(new Blob([JSON.stringify(payload)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`donefac-${new Date().toISOString().slice(0,10)}.json`;a.click();URL.revokeObjectURL(url);props.notify('데이터를 내보냈습니다.');}catch(e){props.notify((e as Error).message,'error');}}}><ArrowDownToLine size={16}/>전체 데이터 내보내기</Button><Button asChild variant="ghost"><label><ArrowUpFromLine size={16}/>백업 가져오기<input className="sr-only" type="file" accept="application/json,.json" onChange={async e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>64*1024*1024-1024){props.notify('가져오기 파일은 64MB 미만이어야 합니다.','error');e.target.value='';return;}try{const parsed=JSON.parse(await file.text());if(!parsed || typeof parsed!=='object' || !supportsNativeBackupVersion(parsed.schemaVersion))throw new Error(`Donefac 내보내기 파일(schemaVersion 1~${NATIVE_BACKUP_SCHEMA_VERSION})을 선택해주세요.`);setImportData(parsed);setImportName(file.name);}catch(error){props.notify(error instanceof SyntaxError ? '올바른 JSON 파일이 아닙니다.' : (error as Error).message,'error');}e.target.value='';}}/></label></Button></div>}
    </SettingsCard>
    <SettingsCard><SettingsCardHeading><SettingsCardTitle>이 개발 버전의 범위</SettingsCardTitle><Badge>개발 중</Badge></SettingsCardHeading><p className="text-xs">팀원은 각자의 계정으로 로그인합니다. 프로젝트별 워크플로와 공유 보기, 문서별 공동 편집, 팀 보고서와 주간 문서를 사용할 수 있습니다.</p><p className="m-0 text-xs text-fg-tertiary">실제 Jira·Confluence 파일 이관 리허설, 운영 GitLab 연결과 팀 사용 검증이 남아 있습니다.</p></SettingsCard>
    <Dialog open={Boolean(canBackUp) && importData !== null} onOpenChange={open => { if (!open && !busy) setImportData(null); }}>
      <DialogContent showCloseButton={false} aria-label="백업 가져오기 확인" aria-labelledby={undefined} aria-describedby={undefined}
        className="w-[470px] gap-0 p-6 max-[680px]:p-5" onInteractOutside={event => event.preventDefault()}>
      <DialogTitle className="mb-4 text-xl">백업을 가져올까요?</DialogTitle><p className="text-sm text-fg-tertiary"><strong className="text-fg-primary">{importName}</strong></p><p className="text-sm text-fg-tertiary">현재 워크스페이스의 티켓·문서·계획·관계·첨부·작업 시간·보고서·팀 알림·개인 종료일 알림 설정·개인 즐겨찾기와 휴지통 데이터를 이 백업으로 교체하고 이 브라우저의 임시 문서·댓글·간트 날짜 및 종료일 알림 설정 초안도 초기화합니다. 업무 양식·업무 템플릿·티켓 필드 변경 기록·기준 계획·마일스톤·업무 달력도 교체하며 백업에 없는 항목은 초기화됩니다. GitLab 자동화 규칙은 비활성으로 복원됩니다. 반복 업무는 백업의 활성 상태·다음 실행과 최근 실행 기록을 적용합니다. 외부 웹훅 설정과 대기 전송은 초기화되고 기존 API 키는 모두 회수되며 필요한 키는 다시 발급해야 합니다. 먼저 현재 데이터를 내보내어 보관해주세요.</p><DialogFooter className="mt-6"><Button variant="ghost" onClick={()=>setImportData(null)}>취소</Button><Button variant="destructive" disabled={busy} onClick={restoreWorkspace}>확인하고 가져오기</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    </SettingsSection>
      </div>
    </div>
  </div>;
}
