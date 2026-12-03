'use client';

import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { BookOpen, ChevronRight, CircleDot, Star } from 'lucide-react';
import type { Favorite, FeatureProps, WorkspaceSnapshot } from '../../shared/types';
import { statusMeta } from '../../shared/workflow-helpers';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Toggle } from '@/src/components/ui/toggle';
import {
  searchIssueKey, searchResultArrow, searchResultButton, searchResultContent, searchResultList, searchResultPath, searchResultsHeading,
  searchResultsTitle, searchResultTitle,
} from './search-result-styles';

const card = 'min-w-0 rounded-xl border border-border-subtle bg-surface-1 shadow-xs';
const message = cn(card, 'm-0 mb-3.5 flex flex-wrap items-center justify-between gap-3 p-4 text-base text-fg-secondary [overflow-wrap:anywhere]');

type FavoriteButtonProps = {
  favorite: boolean;
  pending?: boolean;
  disabled?: boolean;
  itemLabel?: string;
  onToggle: () => void;
};

export function FavoriteButton({ favorite, pending, disabled, itemLabel, onToggle }: FavoriteButtonProps) {
  const action = favorite ? '즐겨찾기 해제' : '즐겨찾기 추가';
  const label = itemLabel ? `${itemLabel} ${action}` : action;
  return <Toggle className="favorite-button size-8 shrink-0 p-0 data-[state=on]:bg-warning-subtle data-[state=on]:text-warning-fg max-[520px]:size-11"
    aria-label={label} title={label} pressed={favorite} aria-busy={pending || undefined}
    disabled={disabled || pending} onPressedChange={onToggle}>
    <Star size={16} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
  </Toggle>;
}

type FavoritesViewProps = Pick<FeatureProps, 'openIssue' | 'openDocument'> & {
  data: WorkspaceSnapshot;
  favorites: readonly Favorite[];
  loading?: boolean;
  error?: string;
  isPending?: (resourceType: Favorite['resourceType'], resourceId: string) => boolean;
  toggle: (resourceType: Favorite['resourceType'], resourceId: string) => void;
  retry?: () => void;
};

export function FavoritesView({ data, favorites, loading, error, isPending, openIssue, openDocument, toggle, retry }: FavoritesViewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const listContainer = useRef<HTMLDivElement>(null);
  const lastRemovalButton = useRef<HTMLElement | null>(null);
  const issuesById = useMemo(() => new Map(data.issues.map(issue => [issue.id, issue])), [data.issues]);
  const documentsById = useMemo(() => new Map(data.documents.map(document => [document.id, document])), [data.documents]);
  const projectsById = useMemo(() => new Map(data.projects.map(project => [project.id, project.name])), [data.projects]);

  const issueRows: ReactNode[] = [], documentRows: ReactNode[] = [];
  for (const { resourceType, resourceId } of favorites) {
    const remove = () => {
      if (document.activeElement instanceof HTMLElement && listContainer.current?.contains(document.activeElement)) {
        lastRemovalButton.current = document.activeElement;
      }
      toggle(resourceType, resourceId);
    };
    const pending = isPending?.(resourceType, resourceId);
    if (resourceType === 'issue') {
      const issue = issuesById.get(resourceId);
      if (!issue) continue;
      const status = statusMeta(data, issue.projectId, issue.status);
      issueRows.push(<FavoriteRow key={issue.id} label={issue.key} openLabel={`${issue.key} 업무 열기`}
        icon={<CircleDot size={18} color={status.color} aria-hidden="true" />}
        title={<><span className={searchIssueKey}>{issue.key}</span><strong>{issue.title}</strong></>}
        subtitle={`${projectsById.get(issue.projectId) ?? '프로젝트'} · ${status.label}`}
        pending={pending} disabled={loading} open={() => openIssue(issue.id)} remove={remove} />);
    } else {
      const page = documentsById.get(resourceId);
      if (!page) continue;
      const title = page.title || '제목 없는 문서';
      const space = page.projectId ? projectsById.get(page.projectId) ?? '프로젝트' : '팀 공통';
      const parent = page.parentId ? documentsById.get(page.parentId) : undefined;
      const subtitle = parent?.projectId === page.projectId && parent.title ? `${space} › ${parent.title}` : space;
      documentRows.push(<FavoriteRow key={page.id} label={title} openLabel={`${title} 문서 열기`}
        icon={<BookOpen size={18} aria-hidden="true" />} title={<strong>{title}</strong>} subtitle={subtitle}
        pending={pending} disabled={loading} open={() => openDocument(page.id)} remove={remove} />);
    }
  }
  const hasItems = issueRows.length > 0 || documentRows.length > 0;

  useEffect(() => {
    const removed = lastRemovalButton.current;
    if (!removed || removed.isConnected) return;
    lastRemovalButton.current = null;
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [favorites, data.issues, data.documents]);

  return <div className="page max-w-[1120px]!" ref={listContainer}>
    <header className="page-heading"><h1 ref={heading} tabIndex={-1} className="rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2">즐겨찾기</h1></header>
    {error && <div className={message}>
      <p role="alert" className="m-0">{error}</p>
      {retry && <Button type="button" variant="outline" disabled={loading} onClick={retry}>즐겨찾기 다시 불러오기</Button>}
    </div>}
    {hasItems ? <div className="grid min-w-0 gap-3.5">
      {issueRows.length > 0 && <FavoriteGroup title="즐겨찾는 업무">{issueRows}</FavoriteGroup>}
      {documentRows.length > 0 && <FavoriteGroup title="즐겨찾는 문서">{documentRows}</FavoriteGroup>}
    </div> : loading ? <p className={message} role="status">즐겨찾기를 불러오는 중…</p> : !error &&
      <p className={message}>업무나 문서에서 별표를 눌러 즐겨찾기에 추가하세요.</p>}
  </div>;
}

function FavoriteGroup({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return <section data-slot="card" className={card} aria-labelledby={headingId}>
    <header className={searchResultsHeading}><h2 id={headingId} className={searchResultsTitle}>{title}</h2></header>
    <ul className={searchResultList} role="list">{children}</ul>
  </section>;
}

function FavoriteRow({ label, openLabel, icon, title, subtitle, pending, disabled, open, remove }: {
  label: string;
  openLabel: string;
  icon: ReactNode;
  title: ReactNode;
  subtitle: string;
  pending?: boolean;
  disabled?: boolean;
  open: () => void;
  remove: () => void;
}) {
  const descriptionId = useId();
  return <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 pe-3 max-[520px]:pe-2">
    <button type="button" className={searchResultButton} aria-label={openLabel} aria-describedby={descriptionId} onClick={open}>
      {icon}
      <span className={searchResultContent} id={descriptionId}>
        <span className={searchResultTitle}>{title}</span>
        <span className={searchResultPath}>{subtitle}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" className={searchResultArrow} />
    </button>
    <FavoriteButton favorite pending={pending} disabled={disabled} itemLabel={label} onToggle={remove} />
  </li>;
}
