import * as React from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { PanelLeft } from 'lucide-react';
import { useIsMobile } from '@/src/hooks/use-mobile';
import {
  clampSidebarWidth,
  dragSidebarWidth,
  isSidebarShortcut,
  keyboardSidebarWidth,
  readSidebarPreferences,
  SIDEBAR_DRAG_THRESHOLD,
  SIDEBAR_ICON_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarShortcutBlocked,
  writeSidebarPreferences,
} from '@/src/lib/sidebar-preferences';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { Separator } from '@/src/components/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/src/components/ui/sheet';
import { Skeleton } from '@/src/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/src/components/ui/tooltip';

/*
 * shadcn/ui Sidebar adapted for Donefac:
 * - collapsed state and width persist in localStorage 'donefac.sidebar.v1' (not a cookie);
 * - Ctrl/⌘+B is ignored in inputs, rich-text editors (TipTap bold), IME composition and handled events,
 *   and while a modal layer is open or the sidebar is inert;
 * - SidebarResizeHandle replaces SidebarRail: drag or arrow keys resize (200–360px), a click toggles;
 * - mobile (< 681px) renders a Sheet whose open state can be controlled by the app;
 * - SidebarInset is a <div>, because each page already renders its own <main>.
 */

type SidebarContextProps = {
  state: 'expanded' | 'collapsed';
  open: boolean;
  setOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
  width: number;
  setWidth: (width: number, options?: { persist?: boolean }) => void;
  resizing: boolean;
  setResizing: (resizing: boolean) => void;
};

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

function useSidebar() {
  const context = React.useContext(SidebarContext);
  if (!context) throw new Error('useSidebar must be used within a SidebarProvider.');
  return context;
}

function browserStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; }
  catch { return null; }
}

function SidebarProvider({ defaultOpen, open: openProp, onOpenChange, openMobile: openMobileProp, onOpenMobileChange,
  className, style, children, ...props }: React.ComponentProps<'div'> & {
    defaultOpen?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    openMobile?: boolean;
    onOpenMobileChange?: (open: boolean) => void;
  }) {
  const isMobile = useIsMobile();
  const [stored] = React.useState(() => readSidebarPreferences(browserStorage()));
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? !stored.collapsed);
  const [uncontrolledOpenMobile, setUncontrolledOpenMobile] = React.useState(false);
  const [width, setStoredWidth] = React.useState(stored.width);
  const [resizing, setResizing] = React.useState(false);
  const open = openProp ?? uncontrolledOpen;
  const openMobile = openMobileProp ?? uncontrolledOpenMobile;

  const setOpen = React.useCallback((value: boolean | ((open: boolean) => boolean)) => {
    const next = typeof value === 'function' ? value(open) : value;
    if (onOpenChange) onOpenChange(next);
    else setUncontrolledOpen(next);
    writeSidebarPreferences(browserStorage(), { collapsed: !next, width });
  }, [onOpenChange, open, width]);

  const setWidth = React.useCallback((value: number, options?: { persist?: boolean }) => {
    const next = clampSidebarWidth(value);
    setStoredWidth(next);
    if (options?.persist !== false) writeSidebarPreferences(browserStorage(), { collapsed: !open, width: next });
  }, [open]);

  const setOpenMobile = React.useCallback((value: boolean) => {
    if (onOpenMobileChange) onOpenMobileChange(value);
    else setUncontrolledOpenMobile(value);
  }, [onOpenMobileChange]);

  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile(!openMobile);
    else setOpen(value => !value);
  }, [isMobile, openMobile, setOpen, setOpenMobile]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isSidebarShortcut(event) || sidebarShortcutBlocked(document)) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSidebar]);

  const state = open ? 'expanded' : 'collapsed';
  const contextValue = React.useMemo<SidebarContextProps>(() => ({
    state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar, width, setWidth, resizing, setResizing,
  }), [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar, width, setWidth, resizing]);

  return (
    <SidebarContext.Provider value={contextValue}>
      <TooltipProvider delayDuration={0}>
        <div
          data-slot="sidebar-wrapper"
          data-sidebar-resizing={resizing ? 'true' : undefined}
          style={{
            '--sidebar-width': `${width}px`,
            '--sidebar-width-icon': `${SIDEBAR_ICON_WIDTH}px`,
            // Horizontal space the desktop sidebar takes; fixed elements center within the inset with it.
            '--sidebar-offset': isMobile ? '0px' : open ? 'var(--sidebar-width)' : 'var(--sidebar-width-icon)',
            ...style,
          } as React.CSSProperties}
          className={cn('group/sidebar-wrapper flex min-h-svh w-full data-[sidebar-resizing=true]:cursor-col-resize data-[sidebar-resizing=true]:select-none', className)}
          {...props}
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  );
}

function Sidebar({ side = 'left', variant = 'sidebar', collapsible = 'offcanvas', landmarkLabel = '사이드바', className, children, ...props }:
  React.ComponentProps<'div'> & {
    /** Accessible name of the desktop sidebar's complementary landmark. */
    landmarkLabel?: string;
    side?: 'left' | 'right';
    variant?: 'sidebar' | 'floating' | 'inset';
    collapsible?: 'offcanvas' | 'icon' | 'none';
  }) {
  const { isMobile, state, openMobile, setOpenMobile, resizing } = useSidebar();

  if (collapsible === 'none') {
    return <div data-slot="sidebar" className={cn('flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground', className)} {...props}>{children}</div>;
  }

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          side={side}
          showCloseButton={false}
          className={cn('w-[260px] max-w-[85vw] gap-0 bg-sidebar p-0 text-sidebar-foreground', openMobile && 'is-open', className)}
          // A sidebar action that opened another dialog or moved focus keeps that focus;
          // otherwise focus returns to the trigger (the sheet has no Radix Dialog.Trigger to return to).
          onCloseAutoFocus={event => {
            event.preventDefault();
            const active = document.activeElement;
            if (active && active !== document.body) return;
            document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')?.focus();
          }}
          {...props}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>메뉴</SheetTitle>
            <SheetDescription>워크스페이스 메뉴</SheetDescription>
          </SheetHeader>
          <div className="flex h-full w-full flex-col">{children}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <div
      data-slot="sidebar"
      data-state={state}
      data-collapsible={state === 'collapsed' ? collapsible : ''}
      data-variant={variant}
      data-side={side}
      data-resizing={resizing ? 'true' : undefined}
      className={cn('group peer block shrink-0 text-sidebar-foreground', className)}
      {...props}
    >
      {/* Reserves the sidebar's width in the page flow. */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          'relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear group-data-[resizing=true]:transition-none',
          'group-data-[collapsible=offcanvas]:w-0',
          variant === 'floating' || variant === 'inset'
            ? 'group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]'
            : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon)',
        )}
      />
      <div
        data-slot="sidebar-container"
        className={cn(
          'fixed inset-y-0 z-[35] flex h-svh w-(--sidebar-width) border-sidebar-border transition-[left,right,width] duration-200 ease-linear group-data-[resizing=true]:transition-none',
          side === 'left'
            ? 'left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]'
            : 'right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]',
          variant === 'floating' || variant === 'inset'
            ? 'p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]'
            : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l',
        )}
      >
        {/* The complementary landmark the former <aside class="sidebar"> provided. */}
        <aside
          aria-label={landmarkLabel}
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className="flex h-full w-full min-w-0 flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm"
        >
          {children}
        </aside>
      </div>
    </div>
  );
}

/** Desktop: collapses to icons. Mobile: opens the sheet (labelled '메뉴 열기'). */
function SidebarTrigger({ className, onClick, label = '사이드바 접기/펴기', mobileLabel = '메뉴 열기', ...props }:
  React.ComponentProps<typeof Button> & { label?: string; mobileLabel?: string }) {
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar();
  return (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      type="button"
      variant="ghost"
      size="icon"
      aria-label={isMobile ? mobileLabel : label}
      aria-expanded={isMobile ? openMobile : open}
      title={isMobile ? mobileLabel : `${label} (Ctrl/⌘ + B)`}
      className={cn('text-fg-tertiary hover:text-fg-primary', className)}
      onClick={event => {
        onClick?.(event);
        if (!event.defaultPrevented) toggleSidebar();
      }}
      {...props}
    >
      <PanelLeft aria-hidden="true"/>
    </Button>
  );
}

type ResizeDrag = { pointerId: number; startX: number; startWidth: number; pending: number; moved: boolean };

/**
 * Replaces shadcn's SidebarRail. Drag (rAF-throttled) or ArrowLeft/ArrowRight/Home/End resize the
 * expanded sidebar between 200 and 360px; a click without movement, a double-click, Enter or Space
 * toggles the collapsed state. Resizing is disabled while collapsed and on mobile.
 */
function SidebarResizeHandle({ className, label = '사이드바 너비 조절', ...props }: React.ComponentProps<'div'> & { label?: string }) {
  const { isMobile, state, width, setWidth, toggleSidebar, setResizing } = useSidebar();
  const drag = React.useRef<ResizeDrag | null>(null);
  const frame = React.useRef<number | null>(null);
  const suppressClick = React.useRef(false);
  React.useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);
  if (isMobile) return null;
  const collapsed = state === 'collapsed';

  const finish = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setResizing(false);
    if (!current.moved) return;
    suppressClick.current = true;
    if (!collapsed) setWidth(commit ? current.pending : current.startWidth, { persist: true });
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      aria-disabled={collapsed || undefined}
      tabIndex={0}
      title={collapsed ? '클릭하면 사이드바를 펼칩니다' : '끌어서 너비 조절 · 클릭하면 접기'}
      data-sidebar="resize-handle"
      data-slot="sidebar-resize-handle"
      {...props}
      className={cn(
        'absolute inset-y-0 z-20 flex w-3 touch-none outline-none select-none',
        'group-data-[side=left]:right-0 group-data-[side=left]:translate-x-1/2 group-data-[side=right]:left-0 group-data-[side=right]:-translate-x-1/2',
        'cursor-col-resize group-data-[collapsible=icon]:cursor-e-resize',
        'after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:transition-colors',
        'hover:after:bg-brand-border focus-visible:after:bg-brand group-data-[resizing=true]:after:bg-brand',
        className,
      )}
      onPointerDown={event => {
        if (event.button !== 0) return;
        // A drag that ended without a click (released outside the window, pointercancel) left the
        // flag set; a new press starts a new gesture, so its click must not be swallowed.
        suppressClick.current = false;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, pending: width, moved: false };
        if (!collapsed) {
          event.preventDefault();
          setResizing(true);
        }
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (!current.moved && Math.abs(event.clientX - current.startX) < SIDEBAR_DRAG_THRESHOLD) return;
        current.moved = true;
        if (collapsed) return;
        current.pending = dragSidebarWidth(current.startWidth, current.startX, event.clientX);
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null;
            if (drag.current) setWidth(drag.current.pending, { persist: false });
          });
        }
      }}
      onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onClick={event => {
        if (suppressClick.current) { suppressClick.current = false; return; }
        // The first click of a double-click already toggled.
        if (event.detail > 1) return;
        toggleSidebar();
      }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleSidebar();
          return;
        }
        if (collapsed) return;
        const next = keyboardSidebarWidth(width, event.key);
        if (next === null) return;
        event.preventDefault();
        setWidth(next, { persist: true });
      }}
    />
  );
}

/** The page area next to the sidebar. A <div>: each page renders its own <main>. */
function SidebarInset({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-inset" className={cn('relative min-w-0 flex-1', className)} {...props}/>;
}

function SidebarInput({ className, ...props }: React.ComponentProps<typeof Input>) {
  return <Input data-slot="sidebar-input" data-sidebar="input" className={cn('h-8 w-full bg-surface-1', className)} {...props}/>;
}

function SidebarHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-header" data-sidebar="header" className={cn('flex flex-col gap-2 p-2', className)} {...props}/>;
}

function SidebarFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-footer" data-sidebar="footer" className={cn('flex flex-col gap-2 p-2', className)} {...props}/>;
}

function SidebarSeparator({ className, ...props }: React.ComponentProps<typeof Separator>) {
  return <Separator data-slot="sidebar-separator" data-sidebar="separator" className={cn('mx-2 w-auto bg-sidebar-border', className)} {...props}/>;
}

function SidebarContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-content" data-sidebar="content" className={cn(
    'flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-y-contain group-data-[collapsible=icon]:[scrollbar-width:none]',
    className)} {...props}/>;
}

function SidebarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group" data-sidebar="group" className={cn('relative flex w-full min-w-0 flex-col p-2', className)} {...props}/>;
}

function SidebarGroupLabel({ className, asChild = false, ...props }: React.ComponentProps<'div'> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'div';
  return <Comp data-slot="sidebar-group-label" data-sidebar="group-label" className={cn(
    'flex h-8 shrink-0 items-center rounded-md px-2.5 text-xs font-semibold tracking-wide text-fg-tertiary outline-none transition-[margin,opacity] duration-200 ease-linear focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-4 [&>svg]:shrink-0',
    'group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0',
    className)} {...props}/>;
}

function SidebarGroupAction({ className, asChild = false, ...props }: React.ComponentProps<'button'> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return <Comp data-slot="sidebar-group-action" data-sidebar="group-action" className={cn(
    'absolute top-3.5 right-3 flex aspect-square w-6 items-center justify-center rounded-md p-0 text-fg-tertiary outline-none transition-colors hover:bg-layer-1-hover hover:text-fg-primary focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-3.5 [&>svg]:shrink-0',
    'group-data-[collapsible=icon]:hidden',
    className)} {...props}/>;
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group-content" data-sidebar="group-content" className={cn('w-full text-base', className)} {...props}/>;
}

function SidebarMenu({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="sidebar-menu" data-sidebar="menu" className={cn('m-0 flex w-full min-w-0 list-none flex-col gap-0.5 p-0', className)} {...props}/>;
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-item" data-sidebar="menu-item" className={cn('group/menu-item relative', className)} {...props}/>;
}

const sidebarMenuButtonVariants = cva(
  'peer/menu-button flex w-full items-center gap-2.5 overflow-hidden rounded-md px-2.5 text-left text-base text-sidebar-foreground outline-none transition-[width,height,padding,background-color,color] hover:bg-layer-1-hover hover:text-fg-primary hover:no-underline focus-visible:ring-2 focus-visible:ring-sidebar-ring ' +
  'disabled:pointer-events-none disabled:opacity-55 aria-disabled:pointer-events-none aria-disabled:opacity-55 group-has-data-[sidebar=menu-action]/menu-item:pr-8 ' +
  'data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[active=true]:hover:bg-selected-hover ' +
  '[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-tertiary data-[active=true]:[&>svg]:text-sidebar-accent-foreground [&>span:last-child]:truncate ' +
  'group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:gap-4 group-data-[collapsible=icon]:p-2!',
  {
    variants: {
      variant: {
        default: '',
        outline: 'border border-border-default bg-surface-1 hover:border-border-strong',
      },
      size: {
        default: 'min-h-8 py-1.5',
        sm: 'min-h-7 py-1 text-sm',
        lg: 'min-h-12 py-2 group-data-[collapsible=icon]:p-0!',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

type TooltipSpec = string | React.ComponentProps<typeof TooltipContent>;

/** The tooltip shows only for the collapsed desktop sidebar, where labels are hidden. */
function SidebarMenuTooltip({ tooltip, children }: { tooltip: TooltipSpec; children: React.ReactElement }) {
  const { isMobile, state } = useSidebar();
  const [open, setOpen] = React.useState(false);
  const content = typeof tooltip === 'string' ? { children: tooltip } : tooltip;
  return (
    <Tooltip open={open && state === 'collapsed' && !isMobile} onOpenChange={setOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" align="center" {...content}/>
    </Tooltip>
  );
}

function SidebarMenuButton({ asChild = false, isActive = false, variant = 'default', size = 'default', tooltip, className, ...props }:
  React.ComponentProps<'button'> & { asChild?: boolean; isActive?: boolean; tooltip?: TooltipSpec } & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? Slot.Root : 'button';
  const button = <Comp data-slot="sidebar-menu-button" data-sidebar="menu-button" data-size={size} data-active={isActive}
    className={cn(sidebarMenuButtonVariants({ variant, size }), className)} {...props}/>;
  if (!tooltip) return button;
  return <SidebarMenuTooltip tooltip={tooltip}>{button}</SidebarMenuTooltip>;
}

function SidebarMenuAction({ className, asChild = false, showOnHover = false, ...props }:
  React.ComponentProps<'button'> & { asChild?: boolean; showOnHover?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return <Comp data-slot="sidebar-menu-action" data-sidebar="menu-action" className={cn(
    'absolute top-1.5 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-fg-tertiary outline-none transition-colors hover:bg-layer-1-hover hover:text-fg-primary focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-4 [&>svg]:shrink-0',
    'peer-data-[size=sm]/menu-button:top-1 peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5 group-data-[collapsible=icon]:hidden',
    showOnHover && 'group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 data-[state=open]:opacity-100 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground md:opacity-0',
    className)} {...props}/>;
}

/** Count shown inside a menu button, so it stays part of the button's accessible name. */
function SidebarMenuBadge({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="sidebar-menu-badge" data-sidebar="menu-badge" className={cn(
    'pointer-events-none ml-auto flex h-5 min-w-5 shrink-0 items-center justify-end text-xs tabular-nums text-fg-tertiary select-none group-data-[collapsible=icon]:hidden',
    className)} {...props}/>;
}

function SidebarMenuSkeleton({ className, showIcon = false, ...props }: React.ComponentProps<'div'> & { showIcon?: boolean }) {
  return (
    <div data-slot="sidebar-menu-skeleton" data-sidebar="menu-skeleton" className={cn('flex h-8 items-center gap-2 rounded-md px-2', className)} {...props}>
      {showIcon && <Skeleton className="size-4 rounded-md" data-sidebar="menu-skeleton-icon"/>}
      <Skeleton className="h-4 max-w-[70%] flex-1" data-sidebar="menu-skeleton-text"/>
    </div>
  );
}

function SidebarMenuSub({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="sidebar-menu-sub" data-sidebar="menu-sub" className={cn(
    'my-0.5 mr-0 ml-[18px] flex min-w-0 list-none flex-col gap-0.5 border-l border-sidebar-border p-0 pl-2',
    'group-data-[collapsible=icon]:hidden',
    className)} {...props}/>;
}

function SidebarMenuSubItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-sub-item" data-sidebar="menu-sub-item" className={cn('group/menu-sub-item relative', className)} {...props}/>;
}

function SidebarMenuSubButton({ asChild = false, size = 'md', isActive = false, className, ...props }:
  React.ComponentProps<'a'> & { asChild?: boolean; size?: 'sm' | 'md'; isActive?: boolean }) {
  const Comp = asChild ? Slot.Root : 'a';
  return <Comp data-slot="sidebar-menu-sub-button" data-sidebar="menu-sub-button" data-size={size} data-active={isActive} className={cn(
    'flex h-7 min-w-0 items-center gap-2 overflow-hidden rounded-md px-2 text-sidebar-foreground outline-none hover:bg-layer-1-hover hover:text-fg-primary hover:no-underline focus-visible:ring-2 focus-visible:ring-sidebar-ring',
    'aria-disabled:pointer-events-none aria-disabled:opacity-55 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-tertiary',
    'data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-[size=md]:text-base data-[size=sm]:text-sm group-data-[collapsible=icon]:hidden',
    className)} {...props}/>;
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarResizeHandle,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
};
