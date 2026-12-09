import { useState, type ComponentProps, type PointerEventHandler, type ReactNode } from 'react';
import { BarChart3, BookOpen, CalendarRange, ChevronDown, ChevronRight, CircleDot, ClipboardList, Command, GitBranch, KeyRound,
  Inbox, LayoutDashboard, ListTodo, MoreHorizontal, Plus, Search, Settings2, Star, Trash2, X, type LucideIcon } from 'lucide-react';
import type { Project } from '@/shared/types';
import { Button } from '@/src/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/src/components/ui/collapsible';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupLabel, SidebarHeader, SidebarMenu,
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubItem, SidebarResizeHandle, SidebarTrigger, useSidebar,
} from '@/src/components/ui/sidebar';
import { cn } from '@/src/lib/utils';
import { activeMoreView, activeNavTab, navGroupOf, MORE_NAV_ITEMS, type MoreNavView, type NavGroupId, type NavLocation } from './nav-groups';
import { DocumentTreeSlot } from './document-tree-slot';
import { LAYER_1_HEX, mixHex, readableTint, SURFACE_HEX } from '@/shared/readable-color';

export type SidebarView = 'teamoverview' | 'mywork' | 'favorites' | 'trash' | 'settings' | 'overview' | 'intake' | MoreNavView;

type WorkspaceSidebarProps = {
  inert: boolean;
  onOpenSearch: () => void;
  projects: readonly Project[];
  selectedProjectId: string;
  hasProject: boolean;
  location: NavLocation;
  myWorkCount: number;
  issueCount: number;
  environmentLabel: string;
  pilotAccess: boolean;
  onNavigate: (view: SidebarView) => void;
  onOpenGroup: (group: NavGroupId) => void;
  onSelectProject: (id: string) => void;
  onCreateProject: () => void;
  onGanttPointerDown: PointerEventHandler<HTMLButtonElement>;
  /** Review requests assigned to the actor; null while unknown. */
  publicationCount: number | null;
  onOpenPublication: () => void;
  /** The 알림 menu item and its panel; receives a callback that closes the mobile sheet. */
  notifications: ((closeMobile: () => void) => ReactNode) | null;
  /** The current user and actor switcher, shown at the bottom. */
  user: ReactNode;
};

/* Sub-navigation stays visible as icons in the collapsed sidebar, so 업무·문서 remain one click away. */
const iconModeSub = 'group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:m-0 group-data-[collapsible=icon]:border-l-0 group-data-[collapsible=icon]:p-0';

/** `nav-item`, `nav-count` and aria-current are selected on by specs and code. */
function NavItem({ icon: Icon, label, active = false, count, className, children, ...props }:
  Omit<ComponentProps<typeof SidebarMenuButton>, 'children'> & { icon: LucideIcon; label: string; active?: boolean; count?: ReactNode; children?: ReactNode }) {
  return <SidebarMenuButton type="button" isActive={active} aria-current={active ? 'page' : undefined} tooltip={label}
    className={cn('nav-item', className)} {...props}>
    <Icon aria-hidden="true"/><span className="min-w-0 flex-1 truncate">{label}</span>
    {count !== undefined && <SidebarMenuBadge className="nav-count">{count}</SidebarMenuBadge>}
    {children}
  </SidebarMenuButton>;
}

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const { location, hasProject, onNavigate, onOpenGroup, onGanttPointerDown } = props;
  const { isMobile, setOpenMobile, state } = useSidebar();
  const documentTreeShown = location.view === 'documents' && !isMobile && state === 'expanded';
  const ganttView = location.view === 'gantt';
  const group = navGroupOf(activeNavTab(location))?.id ?? null;
  const moreView = activeMoreView(location);
  const [moreOpen, setMoreOpen] = useState(false);
  const [lastMoreView, setLastMoreView] = useState<MoreNavView | null>(null);
  // Opening one of its views expands the disclosure; afterwards the user's toggle is kept.
  if ((moreView ?? null) !== lastMoreView) {
    setLastMoreView(moreView ?? null);
    if (moreView) setMoreOpen(true);
  }
  const moreExpanded = moreOpen;
  const ganttFocus = (enabled: boolean) => ({
    'data-gantt-focus-control': enabled ? '' : undefined,
    onPointerDown: enabled ? onGanttPointerDown : undefined,
  });
  // The mobile sheet is modal: close it before opening another dialog so focus can move there.
  const closeMobile = () => { if (isMobile) setOpenMobile(false); };
  const selectedProject = props.projects.find(project => project.id === props.selectedProjectId);
  return <Sidebar collapsible="icon" className="sidebar" inert={props.inert}>
    <SidebarHeader className="gap-3 px-3 pt-4 pb-2 group-data-[collapsible=icon]:px-2">
      <div className="flex items-center gap-2.5 px-1 group-data-[collapsible=icon]:px-0">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand text-fg-on-color"><Command size={18} aria-hidden="true"/></span>
        <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden"><strong className="block truncate text-lg font-bold tracking-tight text-fg-primary">Donefac</strong></div>
        {isMobile ? <Button variant="ghost" size="icon-sm" onClick={() => setOpenMobile(false)} aria-label="메뉴 닫기"><X size={18}/></Button>
          : <SidebarTrigger className="size-8 shrink-0 group-data-[collapsible=icon]:hidden" {...ganttFocus(ganttView)}/>}
      </div>
      {!isMobile && state === 'collapsed' && <SidebarMenu><SidebarMenuItem>
        <SidebarTrigger className="size-8" {...ganttFocus(ganttView)}/>
      </SidebarMenuItem></SidebarMenu>}
      {/* Narrow screens open search from the slim top bar instead. */}
      {!isMobile && <SidebarMenu><SidebarMenuItem>
        <SidebarMenuButton type="button" variant="outline" tooltip="통합 검색" onClick={() => { closeMobile(); props.onOpenSearch(); }}
          className="min-h-8 text-sm text-fg-placeholder hover:bg-surface-1 [&>svg]:text-fg-placeholder group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:[&>svg]:text-fg-tertiary">
          <Search aria-hidden="true"/><span className="min-w-0 truncate">통합 검색</span>
          <kbd aria-hidden="true" className="ml-auto whitespace-nowrap group-data-[collapsible=icon]:hidden">⌘ K</kbd>
        </SidebarMenuButton>
      </SidebarMenuItem></SidebarMenu>}
    </SidebarHeader>
    <SidebarContent className="gap-1 px-1 group-data-[collapsible=icon]:px-0">
      <SidebarGroup className="py-1">
        <nav aria-label="워크스페이스"><SidebarMenu>
          {props.notifications && <SidebarMenuItem>{props.notifications(closeMobile)}</SidebarMenuItem>}
          <SidebarMenuItem><NavItem icon={Inbox} label="검토함·발행본" aria-label="검토함·발행본" active={location.view === 'publication'}
            count={props.publicationCount ? (props.publicationCount > 99 ? '99+' : props.publicationCount) : undefined}
            aria-description={props.publicationCount === null ? undefined : `배정된 검토 ${props.publicationCount}개`}
            onClick={() => { closeMobile(); props.onOpenPublication(); }}/></SidebarMenuItem>
          <SidebarMenuItem><NavItem icon={LayoutDashboard} label="팀 개요" active={group === 'team'} {...ganttFocus(ganttView)} onClick={() => onOpenGroup('team')}/></SidebarMenuItem>
          <SidebarMenuItem><NavItem icon={CircleDot} label="내 업무" active={location.view === 'mywork'} count={props.myWorkCount} onClick={() => onNavigate('mywork')}/></SidebarMenuItem>
          <SidebarMenuItem><NavItem icon={Star} label="즐겨찾기" active={location.view === 'favorites'} {...ganttFocus(ganttView)} onClick={() => onNavigate('favorites')}/></SidebarMenuItem>
        </SidebarMenu></nav>
      </SidebarGroup>
      <SidebarGroup className="py-1">
        <SidebarGroupLabel>프로젝트</SidebarGroupLabel>
        <SidebarGroupAction type="button" title="프로젝트 만들기" aria-label="프로젝트 만들기" className="top-2"
          onClick={() => { closeMobile(); props.onCreateProject(); }}><Plus/></SidebarGroupAction>
        <SidebarMenu>{props.projects.map(project => {
          const selected = project.id === props.selectedProjectId;
          return <SidebarMenuItem key={project.id}>
            <SidebarMenuButton type="button" tooltip={project.name} onClick={() => props.onSelectProject(project.id)}
              className={cn('project-item gap-2 px-2 group-data-[collapsible=icon]:p-1.5!', selected && 'font-medium text-fg-primary')}>
              <span className="flex size-5 shrink-0 items-center justify-center rounded-sm text-2xs font-bold"
                style={{ background: project.color + '17', color: readableTint(project.color, [mixHex(project.color, SURFACE_HEX, 0x17 / 255), mixHex(project.color, LAYER_1_HEX, 0x17 / 255)]) }}>{project.key.slice(0, 1)}</span>
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              {selected && <ChevronDown aria-hidden="true" className="size-3.5!"/>}
            </SidebarMenuButton>
            {selected && hasProject && selectedProject && <nav aria-label={`${selectedProject.name} 메뉴`} className="project-navigation">
              <SidebarMenuSub className={iconModeSub}>
                <SidebarMenuSubItem><NavItem icon={LayoutDashboard} label="개요" active={location.view === 'overview'} onClick={() => onNavigate('overview')}/></SidebarMenuSubItem>
                <SidebarMenuSubItem><NavItem icon={ListTodo} label="업무" count={props.issueCount} active={group === 'work'} {...ganttFocus(ganttView)} onClick={() => onOpenGroup('work')}/></SidebarMenuSubItem>
                <SidebarMenuSubItem><NavItem icon={CalendarRange} label="스프린트" active={group === 'cycle'} {...ganttFocus(ganttView)} onClick={() => onOpenGroup('cycle')}/></SidebarMenuSubItem>
                <SidebarMenuSubItem><NavItem icon={ClipboardList} label="업무 접수" active={location.view === 'intake'} onClick={() => onNavigate('intake')}/></SidebarMenuSubItem>
                <SidebarMenuSubItem><NavItem icon={BookOpen} label="문서" active={group === 'docs'} {...ganttFocus(ganttView)} onClick={() => onOpenGroup('docs')}/>
                  {documentTreeShown && <DocumentTreeSlot className="sidebar-document-tree"/>}
                </SidebarMenuSubItem>
                <Collapsible asChild open={moreExpanded} onOpenChange={setMoreOpen}><SidebarMenuSubItem>
                  <CollapsibleTrigger asChild>
                    <NavItem icon={MoreHorizontal} label="더보기" isActive={!moreExpanded && Boolean(moreView)}
                      aria-controls={moreExpanded ? 'project-navigation-more' : undefined} aria-current={!moreExpanded && moreView ? 'true' : undefined}>
                      {moreExpanded ? <ChevronDown aria-hidden="true" className="size-3.5!"/> : <ChevronRight aria-hidden="true" className="size-3.5!"/>}
                    </NavItem>
                  </CollapsibleTrigger>
                  <CollapsibleContent asChild id="project-navigation-more">
                    <SidebarMenu className="mt-0.5 pl-3 group-data-[collapsible=icon]:pl-0">
                      {MORE_NAV_ITEMS.map(item => <SidebarMenuItem key={item.id}><NavItem icon={item.id === 'reports' ? BarChart3 : GitBranch} label={item.label}
                        active={moreView === item.id} onClick={() => onNavigate(item.id)}/></SidebarMenuItem>)}
                    </SidebarMenu>
                  </CollapsibleContent>
                </SidebarMenuSubItem></Collapsible>
              </SidebarMenuSub>
            </nav>}
          </SidebarMenuItem>;
        })}</SidebarMenu>
      </SidebarGroup>
    </SidebarContent>
    <SidebarFooter className="gap-0.5 px-3 pt-3 pb-3 group-data-[collapsible=icon]:px-2">
      <SidebarMenu>
        <SidebarMenuItem><NavItem icon={Trash2} label="휴지통" active={location.view === 'trash'} onClick={() => onNavigate('trash')}/></SidebarMenuItem>
        <SidebarMenuItem><NavItem icon={Settings2} label="워크스페이스 설정" active={location.view === 'settings'} onClick={() => onNavigate('settings')}/></SidebarMenuItem>
        {props.pilotAccess && <SidebarMenuItem><SidebarMenuButton asChild tooltip="팀 접속" className="nav-item">
          <a href="/pilot-access" target="_blank" rel="noopener noreferrer"><KeyRound aria-hidden="true"/><span className="min-w-0 flex-1 truncate">팀 접속</span></a>
        </SidebarMenuButton></SidebarMenuItem>}
      </SidebarMenu>
      <div className="mt-2 border-t border-border-subtle pt-2 group-data-[collapsible=icon]:hidden">{props.user}</div>
      <div className="local-status flex items-center gap-1.5 px-2.5 pt-2 text-2xs text-fg-tertiary group-data-[collapsible=icon]:hidden">
        <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true"/>{props.environmentLabel}
        <span className="ml-auto">v0.1</span>
      </div>
    </SidebarFooter>
    <SidebarResizeHandle/>
  </Sidebar>;
}
