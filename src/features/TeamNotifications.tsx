'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Archive, ArchiveRestore, Bell, Check, Mail, RefreshCw, X } from 'lucide-react';
import type { TeamNotification, TeamNotificationFilter, TeamNotificationInboxChange, TeamNotificationKind, TeamNotificationPage, User } from '../../shared/types';
import { api, relativeTime } from '../lib/api';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Toggle } from '@/src/components/ui/toggle';
import { SidebarMenuBadge, SidebarMenuButton } from '@/src/components/ui/sidebar';

const emptyText = 'm-0 px-3.5 py-5 text-center text-sm text-fg-tertiary';
const rowAction = 'text-brand-fg hover:text-brand-fg';
const meta = 'truncate text-2xs text-fg-tertiary';

interface TeamNotificationsProps {
  actorId: string;
  users: User[];
  onOpen: (notification: TeamNotification) => Promise<boolean>;
  /** `sidebar` renders the trigger as a sidebar menu item and opens the panel beside the sidebar. */
  variant?: 'icon' | 'sidebar' | 'sidebar-icon';
}

const PANEL_MAX_HEIGHT = 520;
const PANEL_GAP = 8;

const EVENT_LABELS: Record<TeamNotificationKind, string> = {
  'issue-created': '새 업무',
  'issue-assigned': '업무 배정',
  'issue-comment': '업무 댓글',
  'issue-comment-mentioned': '업무 댓글에서 멘션',
  'issue-status-changed': '업무 상태 변경',
  'issue-block-added': '업무 차단 추가',
  'issue-block-resolved': '업무 차단 원인 해소',
  'issue-deadline-postponed': '업무 종료일 연기',
  'issue-deadline-upcoming': '업무 종료일 임박',
  'issue-deadline-today': '업무 종료일 당일',
  'issue-deadline-overdue': '업무 종료일 지남',
  'intake-accepted': '접수 업무 등록',
  'intake-duplicate': '접수 기존 업무 연결',
  'intake-rejected': '접수 반려',
  'document-created': '새 문서',
  'document-comment': '문서 댓글',
  'document-comment-reply': '문장 댓글 답글',
  'document-comment-mentioned': '문서 댓글에서 멘션',
  'document-updated': '문서 변경',
  'document-review-requested': '검토 요청',
  'document-review-approved': '문서 검토 승인',
  'document-changes-requested': '수정 요청',
  'document-published': '문서 발행',
  'document-review-withdrawn': '검토 철회',
};

const FILTER_LABELS: Record<TeamNotificationFilter, string> = { all: '전체', unread: '읽지 않음', archived: '보관함' };
const FILTERS: TeamNotificationFilter[] = ['all', 'unread', 'archived'];
const EMPTY_LABELS: Record<TeamNotificationFilter, string> = {
  all: '아직 받은 알림이 없습니다.', unread: '읽지 않은 알림이 없습니다.', archived: '보관한 알림이 없습니다.',
};
type NotificationResults = Pick<TeamNotificationPage, 'items' | 'nextCursor'>;

function matchesFilter(item: TeamNotification, filter: TeamNotificationFilter) {
  if (filter === 'archived') return Boolean(item.archivedAt);
  return !item.archivedAt && (filter === 'all' || item.readAt === null);
}

export default function TeamNotifications(props: TeamNotificationsProps) {
  return <NotificationInbox key={props.actorId} {...props} />;
}

function NotificationInbox({ actorId, users, onOpen, variant = 'icon' }: TeamNotificationsProps) {
  const [open, setOpen] = useState(false);
  const [panelPosition, setPanelPosition] = useState<CSSProperties>();
  const [filter, setFilter] = useState<TeamNotificationFilter>('all');
  const [page, setPage] = useState<NotificationResults | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const readRequest = useRef<AbortController | null>(null);
  const writeRequest = useRef<AbortController | null>(null);
  const paged = useRef(false);
  const panelId = useId();

  // The sidebar scrolls and clips its content, so the sidebar panel is fixed beside the trigger instead.
  useLayoutEffect(() => {
    if (!open || variant === 'icon') return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect || window.innerWidth < 681) return setPanelPosition(undefined);
      const top = Math.max(PANEL_GAP, Math.min(rect.top, window.innerHeight - PANEL_MAX_HEIGHT - PANEL_GAP));
      setPanelPosition({ left: rect.right + PANEL_GAP, top });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, variant]);

  const load = useCallback(async (requestedFilter: TeamNotificationFilter | null, before?: string) => {
    readRequest.current?.abort();
    const controller = new AbortController();
    readRequest.current = controller;
    const options = { headers: { 'X-Actor-Id': actorId }, signal: controller.signal };
    try {
      if (requestedFilter === null) {
        const result = await api<{ unreadCount: number }>('/notifications/count', options);
        if (!controller.signal.aborted) setCount(result.unreadCount);
        return;
      }
      const params = new URLSearchParams({ filter: requestedFilter });
      if (before) params.set('before', before);
      const result = await api<TeamNotificationPage>(`/notifications?${params}`, options);
      if (controller.signal.aborted) return;
      if (before) paged.current = true;
      setPage(previous => ({
        nextCursor: result.nextCursor,
        items: before && previous ? [...previous.items, ...result.items] : result.items,
      }));
      setCount(result.unreadCount);
      setError('');
    } catch (cause) {
      if (!controller.signal.aborted && requestedFilter !== null) {
        setError(cause instanceof Error ? cause.message : '알림을 불러오지 못했습니다.');
      }
    } finally {
      if (readRequest.current === controller) {
        readRequest.current = null;
        if (before && !controller.signal.aborted) setLoadingMore(false);
      }
    }
  }, [actorId]);

  useEffect(() => {
    if (!actorId) return;
    const refresh = () => {
      if (document.visibilityState === 'visible' && !writeRequest.current && !readRequest.current) {
        void load(open && !paged.current ? filter : null);
      }
    };
    const imported = () => {
      writeRequest.current?.abort();
      writeRequest.current = null;
      paged.current = false;
      setBusy(false);
      setPage(null);
      setCount(null);
      setError('');
      setLoadingMore(false);
      void load(open ? filter : null);
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    window.addEventListener('donefac:notifications-updated', refresh);
    window.addEventListener('donefac:workspace-imported', imported);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      readRequest.current?.abort();
      readRequest.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('donefac:notifications-updated', refresh);
      window.removeEventListener('donefac:workspace-imported', imported);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [actorId, filter, load, open]);

  useEffect(() => () => writeRequest.current?.abort(), []);

  const dismiss = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) dismiss(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [dismiss, open]);

  function resetList() {
    paged.current = false;
    setPage(null);
    setError('');
    setLoadingMore(false);
  }

  async function writeInbox(action: (signal: AbortSignal) => Promise<void>) {
    if (writeRequest.current) return;
    readRequest.current?.abort();
    readRequest.current = null;
    setLoadingMore(false);
    setError('');
    const controller = new AbortController();
    writeRequest.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '알림을 처리하지 못했습니다.');
    } finally {
      if (writeRequest.current === controller) {
        writeRequest.current = null;
        setBusy(false);
      }
    }
  }

  function markRead(item?: TeamNotification, navigate = false) {
    const throughId = page?.items[0]?.id;
    if (!item && (!throughId || filter === 'archived')) return;
    return writeInbox(async signal => {
      if (navigate && item) {
        if (!(await onOpen(item)) || signal.aborted) return;
        dismiss(wrapper.current?.contains(document.activeElement) ?? false);
      }
      if (item?.readAt) return;
      const path = item ? `/notifications/${encodeURIComponent(item.id)}/read` : '/notifications/read-all';
      const result = await api<{ unreadCount: number }>(path, {
        method: 'PATCH', headers: { 'X-Actor-Id': actorId }, signal,
        body: item ? undefined : JSON.stringify({ throughId }),
      });
      if (signal.aborted) return;
      const readAt = new Date().toISOString();
      setCount(result.unreadCount);
      setPage(previous => previous && {
        nextCursor: !item && filter === 'unread' ? null : previous.nextCursor,
        items: previous.items
          .map(row => (!item || row.id === item.id) && !row.readAt ? { ...row, readAt } : row)
          .filter(row => matchesFilter(row, filter)),
      });
      if (!navigate) closeButton.current?.focus();
      if (!item && result.unreadCount > 0 && closeButton.current) {
        paged.current = false;
        void load(filter);
      }
    });
  }

  function changeInbox(item: TeamNotification, change: TeamNotificationInboxChange) {
    return writeInbox(async signal => {
      const result = await api<{ item: TeamNotification; unreadCount: number }>(`/notifications/${encodeURIComponent(item.id)}/inbox`, {
        method: 'PATCH', headers: { 'X-Actor-Id': actorId }, signal, body: JSON.stringify(change),
      });
      if (signal.aborted) return;
      // Move focus before the row is removed or its temporarily disabled button loses focus.
      closeButton.current?.focus();
      setCount(result.unreadCount);
      setPage(previous => previous && { ...previous,
        items: previous.items.map(row => row.id === item.id ? result.item : row).filter(row => matchesFilter(row, filter)),
      });
    });
  }

  function reload() {
    resetList();
    void load(filter);
  }

  function toggle() {
    if (open) return dismiss(true);
    if (busy) return;
    resetList();
    setFilter('all');
    setOpen(true);
  }

  const items = page?.items ?? [];
  const titleId = `${panelId}-title`;
  const countId = `${panelId}-count`;
  const unreadId = `${panelId}-unread`;
  /*
   * Intentionally a custom popover rather than Radix Popover: the panel stays inside the wrapper so
   * the wrapper's onBlur and outside-pointer checks dismiss it, and Escape returns focus to the trigger.
   */
  return (
    <div className="relative" ref={wrapper} onBlur={event => {
      if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) dismiss(false);
    }}>
      {variant === 'sidebar' ? <SidebarMenuButton ref={trigger} type="button" tooltip="알림" className="nav-item aria-expanded:bg-sidebar-accent"
        aria-label="알림" aria-describedby={count === null ? undefined : countId} aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={!actorId} onClick={toggle}>
        <Bell aria-hidden="true" /><span className="min-w-0 flex-1 truncate">알림</span>
        {count !== null && count > 0 && <SidebarMenuBadge className="rounded-2xl bg-brand px-1.5 font-bold text-fg-on-color" aria-hidden="true">{count > 99 ? '99+' : count}</SidebarMenuBadge>}
      </SidebarMenuButton> : <Button ref={trigger} variant="ghost" size="icon" className="relative text-fg-tertiary aria-expanded:bg-brand-subtle aria-expanded:text-brand-fg disabled:opacity-45" type="button" title="알림" aria-label="알림"
        aria-describedby={count === null ? undefined : countId} aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={!actorId}
        onClick={toggle}>
        <Bell size={18} aria-hidden="true" />
        {count !== null && count > 0 && <span className="pointer-events-none absolute -top-0.5 -right-1.5 min-w-4 rounded-2xl border border-surface-1 bg-brand px-0.75 text-2xs leading-[14px] font-bold text-fg-on-color" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
      </Button>}
      {count !== null && <span id={countId} className="sr-only">읽지 않은 알림 {count}개</span>}
      {open && <section className={cn('flex max-h-[min(520px,calc(100dvh-80px))] w-[min(364px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-border-default bg-surface-1 text-fg-primary shadow-md max-[680px]:fixed max-[680px]:top-[53px] max-[680px]:w-[min(364px,calc(100%-24px))]',
        variant !== 'icon' ? 'fixed z-[400] max-h-[min(520px,calc(100dvh-16px))] max-[680px]:left-3' : 'absolute top-[calc(100%+12px)] -right-8 z-[44] max-[680px]:right-3')}
        style={variant !== 'icon' ? panelPosition : undefined} id={panelId} role="dialog" aria-labelledby={titleId}>
        <span id={unreadId} hidden>읽지 않음</span>
        <header className="flex items-center gap-1 px-3 py-2">
          <h2 id={titleId} className="m-0 flex-1 text-lg">팀 알림</h2>
          <Button variant="ghost" size="icon" className="text-fg-tertiary" type="button" onClick={reload} aria-label="알림 새로고침" disabled={busy}>
            <RefreshCw size={16} aria-hidden="true" />
          </Button>
          <Button ref={closeButton} variant="ghost" size="icon" className="text-fg-tertiary" type="button" onClick={() => dismiss(true)} aria-label="알림함 닫기">
            <X size={18} aria-hidden="true" />
          </Button>
        </header>
        <div className="flex items-center justify-between gap-1 border-b border-border-subtle px-3 pb-2">
          <div className="flex gap-1" role="group" aria-label="알림 필터">
            {FILTERS.map(value => <Toggle key={value} size="sm" className="font-normal data-[state=on]:bg-brand-subtle" pressed={value === filter}
              disabled={busy} onPressedChange={() => {
                if (value === filter) return;
                readRequest.current?.abort();
                resetList();
                setFilter(value);
              }}>{FILTER_LABELS[value]}</Toggle>)}
          </div>
          {filter !== 'archived' && <Button variant="ghost" size="sm" className="font-semibold text-brand-fg hover:bg-brand-subtle hover:text-brand-fg" type="button" disabled={busy || !items.length || !count}
            onClick={() => void markRead()}>모두 읽음</Button>}
        </div>
        <div className="team-notifications-results min-h-0 overflow-auto overscroll-contain" aria-busy={busy || (page === null && !error)}>
          {error && <p className={cn(emptyText, 'text-danger-fg')} role="alert">{error}</p>}
          {!page && !error && <p className={emptyText} role="status">알림을 불러오는 중입니다.</p>}
          {page && !items.length && !error && !page.nextCursor && <p className={emptyText}>
            {EMPTY_LABELS[filter]}
          </p>}
          {!!items.length && <ul className="m-0 list-none p-0">
            {items.map(item => <li key={item.id} className={cn('group/notification flex items-center gap-0.5 border-b border-border-subtle pr-2', !item.readAt && 'is-unread bg-brand-subtle')}>
              <button className="grid min-w-0 [&:not([aria-disabled=true]):hover_strong]:text-brand-fg [&:not([aria-disabled=true]):hover_strong]:underline flex-auto grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 rounded-md border-0 bg-transparent py-2.5 pr-1 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset" type="button" aria-disabled={busy} onClick={() => void markRead(item, true)}
                aria-describedby={item.readAt ? undefined : unreadId}>
                <strong className="col-span-full truncate text-sm group-[.is-unread]/notification:before:mr-1.5 group-[.is-unread]/notification:before:inline-block group-[.is-unread]/notification:before:size-1.5 group-[.is-unread]/notification:before:rounded-full group-[.is-unread]/notification:before:bg-brand group-[.is-unread]/notification:before:align-[2px] group-[.is-unread]/notification:before:content-['']">{item.targetLabel}</strong>
                <span className={meta}>{EVENT_LABELS[item.kind]} · {item.actorId === null ? '자동 알림' : users.find(user => user.id === item.actorId)?.name ?? '팀원'}</span>
                <time className={meta} dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString('ko-KR')}>{relativeTime(item.createdAt)}</time>
                {item.detail && <span className="col-span-full text-xs leading-[1.45] [overflow-wrap:anywhere] text-fg-secondary">{item.detail}</span>}
              </button>
              {item.readAt ? <Button variant="ghost" size="icon" className={rowAction} type="button" title="읽지 않음으로 표시"
                aria-label={`${item.targetLabel} 읽지 않음으로 표시`} disabled={busy} onClick={() => void changeInbox(item, { read: false })}>
                <Mail size={16} aria-hidden="true" />
              </Button> : <Button variant="ghost" size="icon" className={rowAction} type="button" title="읽음 처리" aria-label={`${item.targetLabel} 읽음 처리`}
                disabled={busy} onClick={() => void markRead(item)}><Check size={16} aria-hidden="true" /></Button>}
              <Button variant="ghost" size="icon" className={rowAction} type="button" title={item.archivedAt ? '보관 해제' : '보관'}
                aria-label={`${item.targetLabel} ${item.archivedAt ? '보관 해제' : '보관'}`} disabled={busy}
                onClick={() => void changeInbox(item, { archived: !item.archivedAt })}>
                {item.archivedAt ? <ArchiveRestore size={16} aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
              </Button>
            </li>)}
          </ul>}
          {page?.nextCursor && <Button variant="outline" className="mx-auto my-2.5 flex" type="button" disabled={busy || loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void load(filter, page.nextCursor ?? undefined);
            }}>{loadingMore ? '불러오는 중…' : '이전 알림 더 보기'}</Button>}
        </div>
      </section>}
    </div>
  );
}
